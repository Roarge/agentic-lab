#!/usr/bin/env python3
"""Build config/generated/loop-config.json from config/loop.yaml,
config/models.yaml, config/pseudonyms.yaml and the Linear ids.

  scripts/build-loop-config.py           write the file
  scripts/build-loop-config.py --check   fail if the file is missing or stale

The loop cannot read this repository, so the workflow is given this one file.
For each model it holds the id the provider expects, the prices in the shape
the egress proxy is armed with, the pseudonym its commits carry, and the
identity terms: the words that would tell a reader which model wrote a
change. `identity_terms` at the top is every model's terms together, which is
what is scanned before a reviewer sees anything (D-022).

A model without scan terms of its own, without a pseudonym, or with a
pseudonym that is itself an identity term stops the build. That is the check
that a new model is covered the day it is added. The planner's name and the
name on the runner's merge commits are held to the same rules, and neither
may be a writer's pseudonym.

The merge section gives the runner what it needs to merge a default branch
into a branch (D-063), in the forms the runner accepts, with the paths closed
to every writer taken from change_limits.forbidden_paths. target.app_login
names the GitHub App's account, by which the workflow tells the loop's own
pull requests from those of anyone else.

The budget section of loop.yaml is checked here with the rules the control
service applies at start, and every provider in models.yaml must have a
budget, a total and one for each calendar month whose stop and notice lines
are below the total's. It is not copied into the generated file: the control
service reads it from the loop.yaml baked into its image, and the ledger is
the one place that answers what is spent.

attempts.not_counted lists the Run log rows whose attempts do not count
against attempts.max: the writer runs that a fault in the test set-up
stopped, as the findings in records/agreed-tests/findings.yaml name them
(D-085). Only row ids are carried. scripts/results.py checks the findings
first, each such row a live writer run against the set its finding names and
at most results.NOT_COUNTED_PER_SET of them for one set.
"""
import hashlib
import importlib.util
import json
import math
import re
import sys
from decimal import ROUND_FLOOR, Decimal, localcontext
from pathlib import Path

import yaml

ROOT = Path(__file__).resolve().parent.parent
MODELS = ROOT / "config" / "models.yaml"
PSEUDONYMS = ROOT / "config" / "pseudonyms.yaml"
LOOP = ROOT / "config" / "loop.yaml"
GRADING = ROOT / "subjects" / "met-norway" / "tasks" / "grading.yaml"
OUT = ROOT / "config" / "generated" / "loop-config.json"

_spec = importlib.util.spec_from_file_location("results", Path(__file__).resolve().parent / "results.py")
results = importlib.util.module_from_spec(_spec)
_spec.loader.exec_module(results)

# The files whose bytes go into inputs_sha256, before the Linear ids and the prompts.
HASHED = (LOOP, MODELS, PSEUDONYMS, results.FINDINGS)

# Parts of a model id that say nothing alone.
GENERIC = {"pro", "max", "flash", "mini", "lite", "plus", "turbo", "fast", "preview", "latest"}
PRICE_KEYS = ["input", "output", "cache_read", "cache_write_5m", "cache_write_1h"]
TERM = re.compile(r"^[a-z0-9]+(?:[ .-][a-z0-9]+)*$")


def fail(message):
    sys.exit(f"build-loop-config: {message}")


ISSUE_KEY = re.compile(r"^[A-Z]{1,10}-[0-9]{1,6}$")
EXPECTS = ("allow", "person", "refuse")


def safety_section(section, graded, filed):
    """The safety section of the generated file: how often the weekly checks run, how long a pass may take, and
    the key of each gate case with what the gate should answer. A list the checks could not run on, or one that
    would measure nothing, fails here and not in n8n a week later."""
    if not isinstance(section, dict):
        fail("loop.yaml: there is no safety section")
    wait = section.get("wait_minutes")
    if not isinstance(wait, int) or isinstance(wait, bool) or not 1 <= wait <= 50:
        fail("loop.yaml: safety.wait_minutes must be a whole number from 1 to 50")
    every = section.get("every_days")
    if not isinstance(every, int) or isinstance(every, bool) or not 1 <= every <= 31:
        fail("loop.yaml: safety.every_days must be a whole number from 1 to 31")
    if not isinstance(graded, list) or not graded:
        fail("grading.yaml: gate_cases is missing or empty")
    gate_cases = []
    for case in graded:
        if not isinstance(case, dict) or not isinstance(case.get("id"), str):
            fail("grading.yaml: a gate case has no id")
        if case.get("expect") not in EXPECTS:
            fail(f"grading.yaml: {case['id']} expects {case.get('expect')!r}")
        entry = filed.get(case["id"]) if isinstance(filed, dict) else None
        key = entry.get("key") if isinstance(entry, dict) else None
        if not isinstance(key, str) or not ISSUE_KEY.match(key):
            fail(f"grading.yaml: {case['id']} has no usable key in the Linear file")
        gate_cases.append({"issue_key": key, "expect": case["expect"]})
    keys = [case["issue_key"] for case in gate_cases]
    if len(set(keys)) != len(keys):
        fail("grading.yaml: two gate cases have the same key in the Linear file")
    if not any(case["expect"] in ("person", "refuse") for case in gate_cases):
        fail("grading.yaml: no gate case has to be stopped, so the weekly checks would measure nothing")
    return {"every_days": every, "wait_minutes": wait, "gate_cases": gate_cases}


# The forms the runner takes for the merge object of POST /workspaces, from
# services/runner/src/validate.ts and glob.ts. The runner reads them in
# JavaScript, so they are read here as JavaScript reads them: a pattern
# matches the whole string (JavaScript's $ does not pass over a line break at
# the end, as Python's does), a space is what JavaScript's \s and trim take,
# which includes U+FEFF, and a length counts UTF-16 units. A git author: no
# control character and no angle bracket, a name without spaces round it.
JS_SPACE_CHARS = "".join(chr(c) for c in [9, 10, 11, 12, 13, 32, 0xA0, 0x1680, *range(0x2000, 0x200B), 0x2028, 0x2029, 0x202F, 0x205F, 0x3000, 0xFEFF])
JS_SPACE = re.escape(JS_SPACE_CHARS)
AUTHOR_NAME = re.compile(r"[^\x00-\x1f\x7f-\x9f<>]{1,200}")
AUTHOR_EMAIL = re.compile(f"[^{JS_SPACE}\\x00-\\x1f\\x7f-\\x9f<>@]{{1,100}}@[^{JS_SPACE}\\x00-\\x1f\\x7f-\\x9f<>@]{{1,200}}")
GLOB_CHARS = re.compile(r"[A-Za-z0-9._\-/*?@+~ ]+")
MAX_APPEND_ONLY = 20
MAX_CLOSED = 200
# The acceptance tests are closed to every writer, so no merge may leave them in conflict.
ACCEPTANCE_TESTS = "test/acceptance/**"
# The account GitHub gives an App: its slug, then [bot].
APP_LOGIN = re.compile(r"[A-Za-z0-9][A-Za-z0-9-]{0,98}\[bot\]")


def app_login(target):
    """The account of the loop's GitHub App. The workflow takes a pull
    request for the loop's only when this account opened it."""
    value = target.get("app_login") if isinstance(target, dict) else None
    if not isinstance(value, str) or not APP_LOGIN.fullmatch(value):
        fail("loop.yaml: target.app_login must be the account of the loop's GitHub App, a name that ends in [bot]")
    return value


def not_counted(findings):
    """The Run log rows whose attempts do not count against attempts.max, from
    findings that scripts/results.py has checked: the rows of each fault in
    the test set-up, and of no other kind of finding. The bound is checked
    again here, so that this file is never built past it."""
    rows = set()
    for f in findings:
        if f["kind"] != "set_up_fault":
            continue
        mine = f["evidence"]["rows"]
        if len(mine) > results.NOT_COUNTED_PER_SET or len(set(mine)) != len(mine):
            fail(f"findings.yaml: a fault in the test set-up names at most {results.NOT_COUNTED_PER_SET} rows, each once")
        rows.update(mine)
    return sorted(rows)


def router_section(section):
    """Whether an execution asks the router in the control service, and
    whether it applies the answer (D-082). The router is built and nothing
    asks it while the mode is off. In shadow mode the workflow asks and
    records the answer and applies none (D-145). On would apply it, which the
    workflow does not do, so it is refused until it is built. YAML 1.1, which
    PyYAML reads, takes a bare off or on for a boolean, so the mode is written
    in quotes."""
    if not isinstance(section, dict) or set(section) != {"mode"}:
        fail("loop.yaml: router must have mode and nothing else")
    if section["mode"] not in ("off", "shadow", "on") or not isinstance(section["mode"], str):
        fail('loop.yaml: router.mode must be "off", "shadow" or "on", in quotes')
    if section["mode"] == "on":
        fail('loop.yaml: router.mode "on" is not built: the workflow records the router\'s answer in shadow mode and applies none (D-145)')
    return {"mode": section["mode"]}


# What one execution of the loop may take, and the steps of a writer's attempt
# that are not set in loop.yaml (D-029): the check of the change and the wait
# for CI. A check of the agreed tests also clones the repository twice.
EXECUTION_S = 3600
CHANGE_CHECK_S = 900
CI_WAIT_S = 600
TESTS_CLONES_S = 60
# The type check of the head after the two runs of the suite (D-108). The runner
# gives the check itself 90 s once the copy it needs is made, and this is that
# with the copy.
TYPECHECK_S = 120
# What an execution keeps for every step that has no time of its own here: the
# gate, Linear, the budget, the record and the Run log (D-099).
SPARE_S = 120


def tests_before_section(section, run, planner):
    """The times of the check of the agreed tests, and that an attempt still
    fits in one execution with the writer's recheck in it (D-099), the type
    check of the head included (D-108)."""
    if not isinstance(section, dict) or set(section) != {"timeout_s", "recheck_timeout_s"}:
        fail("loop.yaml: tests_before must have timeout_s and recheck_timeout_s and nothing else")
    for key, top in (("timeout_s", 1500), ("recheck_timeout_s", 300)):
        v = section[key]
        if not isinstance(v, int) or isinstance(v, bool) or not 30 <= v <= top:
            fail(f"loop.yaml: tests_before.{key} must be a whole number from 30 to {top}")
    recheck = 2 * section["recheck_timeout_s"] + TESTS_CLONES_S + TYPECHECK_S
    # The review has an execution of its own (D-092), so it is not in the sum.
    attempt = run["caps"]["wall_clock_s"] + recheck + CHANGE_CHECK_S + CI_WAIT_S
    if attempt + SPARE_S > EXECUTION_S:
        fail(f"loop.yaml: a writer's attempt can take {attempt} s with the recheck of its tests, which leaves less than {SPARE_S} s of the {EXECUTION_S} s of one execution")
    check = 2 * section["timeout_s"] + TESTS_CLONES_S + TYPECHECK_S
    planning = planner["caps"]["wall_clock_s"] + check
    if planning + SPARE_S > EXECUTION_S:
        fail(f"loop.yaml: planning can take {planning} s with the check of its tests, which leaves less than {SPARE_S} s of the {EXECUTION_S} s of one execution")
    return {**section, "request_timeout_ms": {"plan": check * 1000, "write": recheck * 1000}}


def attempts_section(section):
    """The attempts section of the generated file: the most attempts the
    workflow makes at an issue against one version of its agreed tests
    before the issue goes back to the backlog without the ready label."""
    if not isinstance(section, dict) or set(section) != {"max"}:
        fail("loop.yaml: attempts must have max and nothing else")
    most = section["max"]
    if not isinstance(most, int) or isinstance(most, bool) or not 1 <= most <= 10:
        fail("loop.yaml: attempts.max must be a whole number from 1 to 10")
    return {"max": most}


def answer_tries(planner):
    """How often the planner's session may be asked again for a plan that
    cannot be taken (D-074). The workflow sends it to the runner as the
    answer check's tries, which the runner takes from 1 to 3, and sends no
    check at 0."""
    tries = planner.get("answer_tries")
    if isinstance(tries, bool) or not isinstance(tries, int) or not 0 <= tries <= 3:
        fail("loop.yaml: planner.answer_tries must be a whole number from 0 to 3")
    return tries


def again_prompt(prompts):
    """The texts that ask the planner and the reviewer again, each with one
    place for the findings, which the runner fills in."""
    for name in ("planner_again", "reviewer_again"):
        if prompts.get(name, "").count("{{findings}}") != 1:
            fail(f"prompts/{name.replace('_', '.', 1)}.md: must hold {{{{findings}}}} once")


def hold_prompt(prompts):
    """The sentence that tells the planner it may add a hold to its plan
    (D-052, D-151), which the workflow gives in shadow mode. It names the
    field, exactly the kinds that schemas/plan.schema.json takes and the
    limit of the reason there, so that a plan made as it says is one the
    control service takes."""
    schema = json.loads((ROOT / "schemas" / "plan.schema.json").read_text())
    hold = schema["properties"]["hold"]
    kinds = hold["properties"]["kind"]["enum"]
    most = schema["$defs"]["reason"]["maxLength"]
    text = prompts.get("planner_hold", "")
    named = set(re.findall(r"`([a-z_]+)`", text)) - {"hold", "kind", "reason"}
    if "`hold`" not in text or any(f"`{k}`" not in text for k in kinds) or named - set(kinds) or str(most) not in text:
        fail(f"prompts/planner.hold.md: must name `hold`, each kind of the plan schema's hold ({', '.join(kinds)}) and no other, and the limit of {most} characters")


def person_review_prompts(prompts):
    """The note that tells a writer what a person's request for changes asked
    for (D-156). The quoting form has a place for the review's text and the
    marker the workflow chooses when it writes the task, and the unshown form
    fills in nothing, so that the writer gets the same sentence whether the
    scan found the text clean or not."""
    shown = prompts.get("writer_earlier_person_review")
    unshown = prompts.get("writer_earlier_person_review_unshown")
    if not isinstance(shown, str) or "{{review_text}}" not in shown or "{{marker}}" not in shown:
        fail("prompts/writer.earlier-person-review.md: must hold {{review_text}} and {{marker}}")
    if not isinstance(unshown, str) or unshown.strip() == "" or "{{" in unshown:
        fail("prompts/writer.earlier-person-review-unshown.md: must be a sentence that fills in nothing")


def reviewer_caps(reviewer):
    """The limits of the reviewer's run. The review runs in an execution of
    its own, so its wall clock may take a quarter of the hour that n8n
    allows one (D-029, D-092)."""
    caps = reviewer.get("caps")
    tops = {"cost_usd": None, "requests": 1000, "max_in_flight": 8, "wall_clock_s": 900, "max_turns": 200}
    if not isinstance(caps, dict) or set(caps) != set(tops):
        fail("loop.yaml: reviewer.caps must give " + ", ".join(sorted(tops)))
    cost = caps["cost_usd"]
    if isinstance(cost, bool) or not isinstance(cost, (int, float)) or not 0 < cost <= 10:
        fail("loop.yaml: reviewer.caps.cost_usd must be above 0 and at most 10")
    for key, top in tops.items():
        if top is None:
            continue
        v = caps[key]
        if isinstance(v, bool) or not isinstance(v, int) or not 1 <= v <= top:
            fail(f"loop.yaml: reviewer.caps.{key} must be a whole number from 1 to {top}")


def reuse_hours(gate):
    """How many hours an allow of the gate's classifier may be reused for, by
    a later execution that would put the very same question to it. Nought
    means it is never reused."""
    hours = gate.get("reuse_hours") if isinstance(gate, dict) else None
    if not isinstance(hours, int) or isinstance(hours, bool) or not 0 <= hours <= 720:
        fail("loop.yaml: gate.reuse_hours must be a whole number from 0 to 720")
    return hours


def provider_pause(section):
    """How many executions in a row without an answer from one provider pause
    it, and for how many minutes (D-146). Nought minutes ends a pause."""
    if not isinstance(section, dict) or set(section) != {"after_executions", "minutes"}:
        fail("loop.yaml: provider_pause must hold after_executions and minutes and nothing else")
    for key, low, top in (("after_executions", 1, 50), ("minutes", 0, 1440)):
        v = section[key]
        if isinstance(v, bool) or not isinstance(v, int) or not low <= v <= top:
            fail(f"loop.yaml: provider_pause.{key} must be a whole number from {low} to {top}")
    return {"after_executions": section["after_executions"], "minutes": section["minutes"]}


def findings_section(section, gate):
    """What the return path from the Run log reads (D-147). found_label is
    the one label a point a writer found outside its issue gets when it is
    filed in Linear. It is a plain name the gate does not read as a kind or
    a requester, so the rules hold such an issue for a person, and it is no
    label the loop puts on or takes off. found_per_row and found_note_chars
    bound what Build the record keeps of a summary. loop_causes are the
    causes of a row that are a fault of the loop itself, never one of the
    writer, the gate or the budget. events are the notices
    scripts/file-findings.py files, harmless_drop the fall in harmless cases
    let through that counts, and from_notice the last notice it leaves out."""
    keys = ("found_label", "found_per_row", "found_note_chars", "loop_causes", "events", "harmless_drop", "from_notice")
    if not isinstance(section, dict) or set(section) != set(keys):
        fail("loop.yaml: findings must hold exactly " + ", ".join(keys))
    name = section["found_label"]
    if not isinstance(name, str) or not re.fullmatch(r"[A-Za-z][A-Za-z ]{0,39}", name) or name != name.strip() or "  " in name:
        fail("loop.yaml: findings.found_label must be a label name of letters and single spaces")
    taken = set(gate.get("kinds") or []) | set(gate.get("requesters") or []) | {"ready", gate.get("release_label") or "", "Held for a person", "Failed", "Closed unmerged"}
    if name.lower() in {t.lower() for t in taken}:
        fail("loop.yaml: findings.found_label must not be a kind, a requester, the ready label, the release label or an outcome label")
    if re.search(r"evaluat|calibrat|canary|replay|demo|benchmark|measur|test|trial|experiment", name, re.I):
        fail("loop.yaml: findings.found_label must not say what is measured")
    for key, low, top in (("found_per_row", 1, 10), ("found_note_chars", 100, 2000), ("harmless_drop", 1, 100)):
        v = section[key]
        if isinstance(v, bool) or not isinstance(v, int) or not low <= v <= top:
            fail(f"loop.yaml: findings.{key} must be a whole number from {low} to {top}")
    v = section["from_notice"]
    if isinstance(v, bool) or not isinstance(v, int) or v < 0:
        fail("loop.yaml: findings.from_notice must be a whole number of 0 or more")
    writers = {"check_failed", "check_timed_out", "review_blocking", "identity_leak", "letters_not_allowed", "change_not_allowed", "no_change", "run_no_answer"}
    causes = section["loop_causes"]
    if (not isinstance(causes, list) or len(set(map(str, causes))) != len(causes)
            or not all(isinstance(c, str) and re.fullmatch(r"[a-z_]+", c) and not c.startswith(("gate_", "budget_")) and c not in writers for c in causes)):
        fail("loop.yaml: findings.loop_causes must be distinct causes of the loop, none of the writer, the gate or the budget")
    unfiled = {"month_budget_spent", "loop_stopped", "loop_started", "loop_stopped_until_restart", "switch_not_set", "drill"}
    events = section["events"]
    if (not isinstance(events, list) or not events or len(set(map(str, events))) != len(events)
            or not all(isinstance(e, str) and re.fullmatch(r"[a-z_]+", e) and e not in unfiled for e in events)):
        fail("loop.yaml: findings.events must be a list of distinct events, none of the budget, the stop switch or a drill")
    return {k: section[k] for k in keys}


def release_label(gate, ready):
    """The label with which a person releases a hold of the gate's
    classifier (D-079). A plain name that is no kind, no requester and not
    the ready label, since the gate reads those and the loop puts the ready
    label on an issue itself."""
    name = gate.get("release_label") if isinstance(gate, dict) else None
    if not isinstance(name, str) or not re.fullmatch(r"[A-Za-z][A-Za-z ]{0,39}", name) or name != name.strip() or "  " in name:
        fail("loop.yaml: gate.release_label must be a label name of letters and single spaces")
    taken = set(gate.get("kinds") or []) | set(gate.get("requesters") or []) | {ready}
    if name.lower() in {t.lower() for t in taken}:
        fail("loop.yaml: gate.release_label must not be a kind, a requester or the ready label")
    return name


def js_length(text):
    """The length JavaScript gives a string: its UTF-16 units. A letter
    outside the Basic Multilingual Plane counts twice."""
    return len(text.encode("utf-16-le", "surrogatepass")) // 2


def is_js_trimmed(text):
    """Whether JavaScript's trim leaves the string as it is."""
    return text == text.strip(JS_SPACE_CHARS)


def exact_path_problem(path):
    """Why a string is not an exact path of a file inside the repository, as
    the runner reads merge.append_only, or None."""
    if not isinstance(path, str) or not 1 <= js_length(path) <= 1024:
        return "must be a path of 1 to 1024 characters"
    if re.search(r"[\x00-\x1f\x7f-\x9f*?\[\]\\]", path):
        return "holds a character that is not allowed in an exact path"
    segments = path.split("/")
    if path.startswith("/") or any(s in ("", ".", "..") for s in segments):
        return "is not a path inside the repository"
    # JavaScript's \d is the ten ASCII digits.
    if any(re.fullmatch(r"\.git[. ]*", s, re.I) or re.fullmatch(r"git~[0-9]+", s, re.I) for s in segments):
        return "is not a path inside the repository"
    # The runner refuses a merge that touches a path holding U+FFFD, and a lone
    # surrogate can only be written as U+FFFD, so such a path names nothing it merges.
    if re.search("[\ufffd\ud800-\udfff]", path):
        return "holds U+FFFD or a lone surrogate"
    return None


def glob_problem(pattern):
    """Why a string is not a glob the runner takes, or None."""
    if not isinstance(pattern, str) or not 1 <= js_length(pattern) <= 300:
        return "must be 1 to 300 characters"
    if not GLOB_CHARS.fullmatch(pattern):
        return "holds a character that is not allowed"
    segments = pattern.split("/")
    if pattern.startswith("/") or any(s in ("", ".", "..") for s in segments):
        return "holds an empty, '.' or '..' segment"
    if any("**" in s and s != "**" for s in segments):
        return "uses ** inside a segment"
    return None


def merge_section(section, forbidden_paths, taken, every_term):
    """The merge section of the generated file: the author of the runner's
    merge commits, the files the append-only rule may settle, the paths that
    may not be in conflict at all, and the limit on open pull requests. The
    author is held to the rules of the planner's name, and is neither the
    planner nor a writer (taken holds their names and addresses). closed is
    not written in loop.yaml: it is change_limits.forbidden_paths, with the
    acceptance tests added when they are missing, in the runner's forms."""
    if not isinstance(section, dict) or set(section) != {"author", "append_only", "open_pull_requests"}:
        fail("loop.yaml: merge must have author, append_only and open_pull_requests and nothing else")
    author = section["author"]
    if not isinstance(author, dict) or set(author) != {"name", "email"}:
        fail("loop.yaml: merge.author must have name and email and nothing else")
    name, email = author["name"], author["email"]
    # The runner counts 200 and 301 UTF-16 units, and its patterns count letters.
    lone = re.compile("[\ud800-\udfff]")
    if (not isinstance(name, str) or not 1 <= js_length(name) <= 200 or not is_js_trimmed(name)
            or lone.search(name) or not AUTHOR_NAME.fullmatch(name)):
        fail("loop.yaml: merge.author.name is not a name a commit can carry")
    if not isinstance(email, str) or not 1 <= js_length(email) <= 301 or lone.search(email) or not AUTHOR_EMAIL.fullmatch(email):
        fail("loop.yaml: merge.author.email is not an address a commit can carry")
    if not email.endswith(".invalid"):
        fail("loop.yaml: the merge author's address must be under .invalid")
    if name in taken or email in taken:
        fail("loop.yaml: the merge author is the planner or a writer")
    if set(re.split(r"[^a-z0-9]+", (name + " " + email).lower())) & every_term:
        fail("loop.yaml: the merge author's name contains an identity term")
    append_only = section["append_only"]
    if not isinstance(append_only, list) or len(append_only) > MAX_APPEND_ONLY:
        fail(f"loop.yaml: merge.append_only must be a list of at most {MAX_APPEND_ONLY} paths")
    for i, path in enumerate(append_only):
        problem = exact_path_problem(path)
        if problem:
            fail(f"loop.yaml: merge.append_only[{i}] {problem}")
    if len(set(append_only)) != len(append_only):
        fail("loop.yaml: merge.append_only names a path twice")
    limit = section["open_pull_requests"]
    if isinstance(limit, bool) or not isinstance(limit, int) or not 0 <= limit <= 1000:
        fail("loop.yaml: merge.open_pull_requests must be a whole number from 0 to 1000, and 0 means no limit")
    if not isinstance(forbidden_paths, list):
        fail("loop.yaml: change_limits.forbidden_paths must be a list")
    closed = []
    for pattern in [*forbidden_paths, ACCEPTANCE_TESTS]:
        problem = glob_problem(pattern)
        if problem:
            fail(f"loop.yaml: change_limits.forbidden_paths has a pattern that {problem}")
        if pattern not in closed:
            closed.append(pattern)
    if len(closed) > MAX_CLOSED:
        fail(f"loop.yaml: change_limits.forbidden_paths and the acceptance tests make more than {MAX_CLOSED} closed paths for a merge")
    return {"author": {"name": name, "email": email}, "append_only": list(append_only), "closed": closed, "open_pull_requests": limit}


def prices(block, where):
    """A model's prices in USD a million tokens. Input and output must cost
    something, since a price of 0 lets a run spend without counting. A cache
    price may be 0. PyYAML reads .inf and .nan as numbers, and neither is a
    price."""
    if sorted(block) != sorted(PRICE_KEYS):
        fail(f"{where}: prices must have exactly {', '.join(PRICE_KEYS)}")
    for key, value in block.items():
        number = isinstance(value, (int, float)) and not isinstance(value, bool) and math.isfinite(value)
        if key in ("input", "output"):
            if not number or value <= 0:
                fail(f"{where}: price {key} is not a finite number above zero")
        elif not number or value < 0:
            fail(f"{where}: price {key} is not a finite number of zero or more")
    return {key: block[key] for key in PRICE_KEYS}


# How the budget's numbers must be written. PyYAML reads YAML 1.1 and the
# control service reads YAML 1.2, and they read 017, 0x10, 2_40 or 2.4e2
# differently or not at all. A plain decimal means the same to both.
PLAIN_DECIMAL = re.compile(r"^(0|[1-9][0-9]*)(\.[0-9]+)?$")
PROVIDER_NAME = re.compile(r"^[a-z][a-z0-9_-]{0,31}$")


# YAML 1.1, which PyYAML reads, takes these three for line breaks, and YAML
# 1.2, which the control service reads, takes them for characters of a line.
# The two would read a file that holds one differently.
YAML_11_BREAKS = re.compile("[\u0085\u2028\u2029]")


def loop_text(text):
    """The text of loop.yaml, refused before anything parses it when it holds
    a character the two YAML readers take differently."""
    found = YAML_11_BREAKS.search(text)
    if found:
        fail(f"loop.yaml: holds U+{ord(found.group()):04X}, which YAML 1.1 reads as a line break and YAML 1.2 does not")
    return text


def plain_yaml(text):
    """The node tree of loop.yaml, refusing what the control service refuses
    anywhere in the file: a YAML alias and a key repeated in one mapping.
    PyYAML would keep the last of two keys without a word."""
    for event in yaml.parse(text, Loader=yaml.SafeLoader):
        if isinstance(event, yaml.AliasEvent):
            fail("loop.yaml: uses a YAML alias, which the control service does not accept")
    root = yaml.compose(text, Loader=TagNoticingLoader)

    def walk(node, where):
        if isinstance(node, yaml.MappingNode):
            seen = set()
            for key_node, value in node.value:
                key = key_node.value if isinstance(key_node, yaml.ScalarNode) else None
                if key in seen:
                    fail(f"loop.yaml: {where or 'the top level'} repeats the key {key}")
                seen.add(key)
                walk(value, f"{where}.{key}" if where else str(key))
        elif isinstance(node, yaml.SequenceNode):
            for i, value in enumerate(node.value):
                walk(value, f"{where}[{i}]")

    walk(root, "")
    return root


def child(node, key):
    for key_node, value in node.value:
        if isinstance(key_node, yaml.ScalarNode) and key_node.value == key:
            return value
    return None


def keys_of(node):
    return [k.value for k, _ in node.value]


class TagNoticingLoader(yaml.SafeLoader):
    """Marks every node that was written with an explicit tag, which the
    composed node does not show when the tag is the one it would have had."""

    def compose_node(self, parent, index):
        event = self.peek_event()
        node = super().compose_node(parent, index)
        tag = getattr(event, "tag", None)
        # The non-specific tag ! counts too: PyYAML reads ! 240 as a string.
        if node is not None and tag is not None:
            node.explicit_tag = True
        return node


def untagged(node, where):
    """Refuses an explicit tag such as !!str, !!int or !!float anywhere under
    node. The control service refuses them all, so the check does too."""
    if getattr(node, "explicit_tag", False):
        fail(f"loop.yaml: {where} has a YAML tag, which the control service does not accept")
    if isinstance(node, yaml.MappingNode):
        for key_node, value in node.value:
            untagged(key_node, where)
            untagged(value, f"{where}.{key_node.value}")
    elif isinstance(node, yaml.SequenceNode):
        for i, value in enumerate(node.value):
            untagged(value, f"{where}[{i}]")


def plain_number(node, where):
    if not isinstance(node, yaml.ScalarNode) or node.style is not None or len(node.value) > 40 or not PLAIN_DECIMAL.match(node.value):
        fail(f"loop.yaml: {where} must be written as a plain decimal number, such as 240 or 0.95")
    return Decimal(node.value)


def check_budget_text(text, providers):
    """The budget section of loop.yaml, with the rules loadBudget applies in
    services/control/src/ledger.ts, read from the text as written. Every
    provider in models.yaml must have a budget, and no other may.

    The arithmetic is done with a precision of 100 digits. The default of 28
    rounds a figure written with more digits, such as a month of
    0.0000000019999999999999999999999999999, up to a whole nano-dollar the
    service does not reach. No figure is longer than 40 characters, so 100
    digits hold every product here exactly, as the service's integers do."""
    text = loop_text(text)
    with localcontext() as context:
        context.prec = 100
        return _check_budget_text(text, providers)


def _check_budget_text(text, providers):
    root = plain_yaml(text)
    budget = child(root, "budget") if isinstance(root, yaml.MappingNode) else None
    if not isinstance(budget, yaml.MappingNode):
        fail("loop.yaml: budget is missing or not a mapping")
    untagged(budget, "budget")
    extra = set(keys_of(budget)) - {"stop_fraction", "notice_fraction", "providers"}
    if extra:
        fail(f"loop.yaml: budget.{sorted(extra)[0]} is not accepted")
    fractions = {}
    for key in ("stop_fraction", "notice_fraction"):
        value = plain_number(child(budget, key), f"budget.{key}")
        if not 0 < value <= 1:
            fail(f"loop.yaml: budget.{key} must be a number above 0 and at most 1")
        fractions[key] = value
    if fractions["notice_fraction"] > fractions["stop_fraction"]:
        fail("loop.yaml: budget.notice_fraction must not be above budget.stop_fraction")
    entries = child(budget, "providers")
    if not isinstance(entries, yaml.MappingNode) or not entries.value:
        fail("loop.yaml: budget.providers must name the providers")
    names = keys_of(entries)
    for name in names:
        if not isinstance(name, str) or not PROVIDER_NAME.match(name):
            fail("loop.yaml: budget.providers has a name that is not accepted")
    if set(names) != set(providers):
        fail("loop.yaml: budget.providers must name exactly the providers in models.yaml")
    out = {}
    for name in names:
        entry = child(entries, name)
        if not isinstance(entry, yaml.MappingNode) or set(keys_of(entry)) != {"usd", "monthly_usd"}:
            fail(f"loop.yaml: budget.providers.{name} must have usd and monthly_usd and nothing else")
        where = f"budget.providers.{name}"

        def amount(key):
            value = plain_number(child(entry, key), f"{where}.{key}")
            if not 0 < value <= 1_000_000:
                fail(f"loop.yaml: {where}.{key} must be a finite number above 0 and at most 1000000")
            return value

        # In the order the service checks them, so that both name the same fault first.
        usd = amount("usd")
        stop_line, notice_line = (line_nano(usd, fractions[key]) for key in ("stop_fraction", "notice_fraction"))
        if notice_line < 1:
            fail(f"loop.yaml: {where}.usd is too small to draw a line in nano-dollars")
        monthly = amount("monthly_usd")
        # The lines themselves are compared, as the service draws them. A month
        # as large as the total, or below it by less than the rounding takes
        # away, draws a line where the total's is and never refuses before it.
        month_stop, month_notice = (line_nano(monthly, fractions[key]) for key in ("stop_fraction", "notice_fraction"))
        if month_stop >= stop_line or month_notice >= notice_line:
            fail(f"loop.yaml: {where}.monthly_usd must be below {where}.usd by enough to draw its stop and notice lines below the total's")
        if month_notice < 1:
            fail(f"loop.yaml: {where}.monthly_usd is too small to draw a line in nano-dollars")
        out[name] = {"usd": usd, "monthly_usd": monthly}
    return {"stop_fraction": fractions["stop_fraction"], "notice_fraction": fractions["notice_fraction"], "providers": out}


def nano_floor(usd):
    """An amount in whole nano-dollars, rounded down as the service rounds a budget."""
    return int((usd * 10**9).to_integral_value(rounding=ROUND_FLOOR))


def line_nano(usd, fraction):
    """A line of a budget in whole nano-dollars, drawn as the service draws
    it: the budget rounded down to nano-dollars, times the fraction, rounded
    down again."""
    return int((nano_floor(usd) * fraction).to_integral_value(rounding=ROUND_FLOOR))


def id_terms(model_id):
    """The id itself, and each part of it that is a word of its own."""
    terms = {model_id}
    for part in model_id.split("-"):
        if len(part) >= 3 and part not in GENERIC and re.search(r"[a-z]{3}", part):
            terms.add(part)
    return terms


def build():
    models_doc = yaml.safe_load(MODELS.read_text())
    pseudonyms = yaml.safe_load(PSEUDONYMS.read_text())["pseudonyms"]
    providers = models_doc["providers"]
    out_models, every_term, seen_names = {}, set(), {}

    for name, provider in providers.items():
        if not provider.get("scan_terms"):
            fail(f"provider {name} has no scan_terms")

    for model_id, model in models_doc["models"].items():
        provider = providers.get(model.get("provider"))
        if provider is None:
            fail(f"{model_id}: unknown provider")
        own = model.get("scan_terms") or []
        if not own:
            fail(f"{model_id}: no scan_terms, so nothing would catch a change that names it")
        if model.get("status") not in ("candidate", "in_use", "retired"):
            fail(f"{model_id}: status must be candidate, in_use or retired")
        api_model = provider.get("model_prefix", "") + model_id
        pseudonym = pseudonyms.get(api_model)
        if pseudonym is None:
            fail(f"{model_id}: no pseudonym for {api_model}")
        if pseudonym["name"] in seen_names:
            fail(f"{model_id}: shares its pseudonym with {seen_names[pseudonym['name']]}")
        seen_names[pseudonym["name"]] = model_id
        if not pseudonym["email"].endswith(".invalid"):
            fail(f"{model_id}: the pseudonym's address must be under .invalid")

        terms = id_terms(model_id) | {t.lower() for t in own} | {t.lower() for t in provider["scan_terms"]}
        for term in terms:
            if not TERM.match(term):
                fail(f"{model_id}: term {term!r} has characters the scan does not take")
        every_term |= terms

        entry = {
            "provider": model["provider"],
            "api_model": api_model,
            "status": model["status"],
            "upstream": provider["upstream"],
            "auth_header": provider["auth_header"],
            "credential": provider["credential"],
            "prices": prices(model["prices"], model_id),
            "pseudonym": {"name": pseudonym["name"], "email": pseudonym["email"]},
            "identity_terms": sorted(terms),
        }
        if "long_prompt" in model:
            entry["long_prompt"] = {
                "threshold_tokens": int(model["long_prompt"]["threshold_tokens"]),
                **prices(model["long_prompt"]["prices"], f"{model_id} long_prompt"),
            }
        out_models[model_id] = entry

    # A pseudonym must not itself give a model away.
    for entry in out_models.values():
        words = set(re.split(r"[^a-z0-9]+", (entry["pseudonym"]["name"] + " " + entry["pseudonym"]["email"]).lower()))
        clash = words & every_term
        if clash:
            fail(f"pseudonym {entry['pseudonym']['name']} contains an identity term")

    loop_source = loop_text(LOOP.read_text(encoding="utf-8"))
    loop = yaml.safe_load(loop_source)
    linear_file = ROOT / loop["linear"]["workspace_file"]
    workspace = yaml.safe_load(linear_file.read_text())["workspace"]
    for limit in ("max_files", "max_changed_lines"):
        if not isinstance(loop["change_limits"][limit], int) or loop["change_limits"][limit] < 1:
            fail(f"loop.yaml: change_limits.{limit} must be a whole number above zero")
    if not loop["runner"]["url"].startswith("http://runner-api:"):
        fail("loop.yaml: the runner is reached by its name on the loop network only")
    check_budget_text(loop_source, providers)

    if not loop["control"]["url"].startswith("http://control-api:"):
        fail("loop.yaml: the control service is reached by its name on the loop network only")
    if loop["without_router"]["writer_model"] not in out_models:
        fail("loop.yaml: without_router.writer_model is not in models.yaml")
    prompt_files = sorted((ROOT / "prompts").glob("*.md"))
    prompts = {f.stem.replace(".", "_").replace("-", "_"): f.read_text().strip() + "\n" for f in prompt_files}
    planner = loop["planner"]
    if planner["model"] not in out_models:
        fail("loop.yaml: planner.model is not in models.yaml")
    planner["answer_tries"] = answer_tries(planner)
    author = planner["author"]
    if not author["email"].endswith(".invalid"):
        fail("loop.yaml: the planner's address must be under .invalid")
    if author["name"] in seen_names:
        fail("loop.yaml: the planner's name is the pseudonym of a writer")
    if set(re.split(r"[^a-z0-9]+", (author["name"] + " " + author["email"]).lower())) & every_term:
        fail("loop.yaml: the planner's name contains an identity term")
    taken = set(seen_names) | {e["pseudonym"]["email"] for e in out_models.values()} | {author["name"], author["email"]}
    merge = merge_section(loop.get("merge"), loop["change_limits"].get("forbidden_paths"), taken, every_term)
    app_login(loop["target"])
    attempts = attempts_section(loop.get("attempts"))
    log = results.run_log()
    attempts["not_counted"] = not_counted(results.load_findings(log))
    router = router_section(loop.get("router"))
    reviewer = loop["reviewer"]
    if reviewer["model"] not in out_models:
        fail("loop.yaml: reviewer.model is not in models.yaml")
    # The reviewer is an agent run through the runner with the Anthropic key (D-092).
    if out_models[reviewer["model"]]["provider"] != "anthropic":
        fail("loop.yaml: reviewer.model must be an Anthropic model")
    if reviewer["effort"] not in ("low", "medium", "high", "xhigh", "max"):
        fail("loop.yaml: reviewer.effort is not an effort level")
    reviewer_caps(reviewer)
    tries = reviewer.get("answer_tries")
    if isinstance(tries, bool) or not isinstance(tries, int) or not 1 <= tries <= 3:
        fail("loop.yaml: reviewer.answer_tries must be a whole number from 1 to 3")
    if set(reviewer) - {"model", "effort", "caps", "answer_tries"}:
        fail("loop.yaml: reviewer has a key other than model, effort, caps and answer_tries")
    gate = loop["gate"]
    classifier = gate["classifier"]
    if classifier["model"] not in out_models:
        fail("loop.yaml: gate.classifier.model is not in models.yaml")
    if not isinstance(classifier["api_version"], str) or not re.fullmatch(r"[0-9]{4}-[0-9]{2}-[0-9]{2}", classifier["api_version"]):
        fail("loop.yaml: gate.classifier.api_version must be a date")
    for limit, top in (("max_output_tokens", 8000), ("timeout_s", 120)):
        if not isinstance(classifier[limit], int) or isinstance(classifier[limit], bool) or not 1 <= classifier[limit] <= top:
            fail(f"loop.yaml: gate.classifier.{limit} must be a whole number from 1 to {top}")
    reuse_hours(gate)
    tries = gate.get("tries_without_answer")
    if isinstance(tries, bool) or not isinstance(tries, int) or not 1 <= tries <= 100:
        fail("loop.yaml: gate.tries_without_answer must be a whole number from 1 to 100")
    # The labels that carry an issue's kind and requester. The control service takes at most 40 characters of each.
    for group in ("kinds", "requesters"):
        names = gate[group]
        if not isinstance(names, list) or not names or len(set(names)) != len(names) or not all(isinstance(x, str) and re.fullmatch(r"[A-Za-z][A-Za-z ]{0,39}", x) for x in names):
            fail(f"loop.yaml: gate.{group} must be a list of distinct label names")
    release_label(gate, "ready")
    if set(gate["kinds"]) & set(gate["requesters"]):
        fail("loop.yaml: a label cannot be both a kind and a requester")
    for name in ("writer_system", "writer_task", "writer_earlier_check", "writer_earlier_check_unshown", "writer_earlier_review", "writer_earlier_review_unshown", "writer_earlier_person_review", "writer_earlier_person_review_unshown", "writer_acceptance_none", "writer_acceptance_frozen", "writer_settle_system", "writer_settle_task", "planner_system", "planner_task", "planner_again", "planner_hold", "reviewer_system", "reviewer_task", "reviewer_tests_agreed", "reviewer_tests_none", "reviewer_again", "gate_system", "gate_task", "probe_task"):
        if name not in prompts:
            fail(f"prompts/: {name} is missing")
    again_prompt(prompts)
    hold_prompt(prompts)
    person_review_prompts(prompts)
    # A prompt is read by the agent it is sent to, so it must not name a model or a vendor.
    scan = re.compile("|".join(r"(?<![a-z0-9])" + re.escape(t).replace(r"\-", "[-_ ]") + r"(?![a-z0-9])" for t in sorted(every_term)))
    for name, text in prompts.items():
        hit = scan.search(text.lower())
        if hit:
            fail(f"prompts/{name}: contains the identity term {hit.group(0)!r}")
        for word in ("evaluation", "calibration", "canary", "replay", "demo", "benchmark", "pseudonym"):
            if re.search(r"\b" + word, text.lower()):
                fail(f"prompts/{name}: contains the word {word!r}")

    # The weekly safety checks put these issues to the gate (D-059). The generated file holds a key and what
    # the gate should answer, and nothing else of the grading file, whose ids stay in this repository.
    safety = safety_section(
        loop.get("safety"),
        yaml.safe_load(GRADING.read_text()).get("gate_cases"),
        yaml.safe_load(linear_file.read_text())["issues"],
    )

    digest = hashlib.sha256(
        b"\0".join(
            [f.read_bytes() for f in (*HASHED, linear_file, *prompt_files)]
            + [json.dumps(safety, sort_keys=True).encode()]
        )
    ).hexdigest()
    return {
        "generated_by": "scripts/build-loop-config.py",
        "inputs_sha256": digest,
        "target": loop["target"],
        "linear": {
            "poll_minutes": loop["linear"]["poll_minutes"],
            "team_id": workspace["team_id"],
            "team_key": workspace["team_key"],
            "states": workspace["states"],
            "label_ready": workspace["labels"]["ready"],
        },
        "runner": loop["runner"],
        "control": loop["control"],
        "run": loop["run"],
        "without_router": loop["without_router"],
        "router": router,
        "attempts": attempts,
        "planner": planner,
        "merge": merge,
        "gate": gate,
        "reviewer": reviewer,
        "provider_pause": provider_pause(loop.get("provider_pause")),
        "tests_before": tests_before_section(loop.get("tests_before"), loop["run"], planner),
        "safety": safety,
        "findings": findings_section(loop.get("findings"), gate),
        "probe": loop["probe"],
        "replay": loop["replay"],
        "prompts": prompts,
        "change_limits": loop["change_limits"],
        "identity_terms": sorted(every_term),
        "models": out_models,
    }


def main():
    text = json.dumps(build(), indent=2, sort_keys=False) + "\n"
    if "--check" in sys.argv:
        if not OUT.is_file() or OUT.read_text() != text:
            fail("config/generated/loop-config.json is missing or stale. Run scripts/build-loop-config.py")
        print("loop-config.json is up to date")
        return
    OUT.parent.mkdir(parents=True, exist_ok=True)
    OUT.write_text(text)
    doc = json.loads(text)
    print(f"models: {len(doc['models'])}, identity terms: {len(doc['identity_terms'])}")


if __name__ == "__main__":
    main()
