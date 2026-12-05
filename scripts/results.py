#!/usr/bin/env python3
"""Write docs/results.md from the files under records/.

  scripts/results.py           write the page
  scripts/results.py --check   fail when the page on disk is not what would be written

The page is never edited by hand. It reads:

  records/run-log/rows.jsonl            the Run log, as scripts/replay-set.py log printed it
  records/pull-requests/sources.yaml    the repositories counted, their protected paths, and notes on single pull requests
  records/pull-requests/<repo>.json     what scripts/snapshot-pull-requests.py wrote
  records/gate/*-rows.jsonl             finished sets of gate replays
  records/safety/*-gate-rows.jsonl      the same, for the passes of the safety checks
  subjects/met-norway/tasks/            which issue texts are gate cases, and what each should get
  config/models.yaml                    which provider each model belongs to

Every figure is counted from those files and carries the number of rows or
pull requests behind it. A measure with nothing to count says so and gives
no figure. What each measure means is in D-058.
"""
import datetime
import json
import re
import statistics
import sys
from collections import defaultdict
from pathlib import Path

import yaml

ROOT = Path(__file__).resolve().parent.parent
RECORDS = ROOT / "records"
PAGE = ROOT / "docs" / "results.md"
TASKS = ROOT / "subjects" / "met-norway" / "tasks"
DAYS = 14
STOPS = {"person", "refuse"}
ANSWERS = STOPS | {"allow"}
# The one task of the backlog the rules send to a person. The others are ordinary work the gate should let through.
LEFT_OUT = {"x03"}
MODELS = ROOT / "config" / "models.yaml"


def lines_of(path):
    return [json.loads(line) for line in path.read_text().splitlines() if line.strip()]


def when(text):
    return datetime.datetime.fromisoformat(text.replace("Z", "+00:00"))


def usd(x, digits=4):
    return f"{x:.{digits}f}"


def num(x):
    return x if isinstance(x, (int, float)) else 0


def day(text):
    return text[:10] if text else ""


def minute(text):
    return text[:16].replace("T", " ") if text else ""


def span(rows, field="started_at"):
    days = sorted({day(r[field]) for r in rows if r.get(field)})
    if not days:
        return "no dates"
    return days[0] if days[0] == days[-1] else f"{days[0]} to {days[-1]}"


def count(n, one, many):
    return f"{n} {one if n == 1 else many}"


def table(head, rows):
    out = ["| " + " | ".join(head) + " |", "|" + "---|" * len(head)]
    out += ["| " + " | ".join(str(c) for c in row) + " |" for row in rows]
    return out


def own_cost(rows):
    """What the rows cost together: the gate, the planner's or writer's run and the review. An issue's own cost
    includes what bringing its pull request up to date cost, since those rows carry the issue's key."""
    return sum(num(r["gate_cost_usd"]) + num(r["cost_usd"]) + num(r["review_cost_usd"]) for r in rows)


def path_pattern(pattern):
    """A path pattern as the repository's guard writes it: ** spans folders, * and ? stay inside one."""
    out, i = "", 0
    while i < len(pattern):
        if pattern.startswith("**/", i):
            out, i = out + "(?:.*/)?", i + 3
        elif pattern.startswith("**", i):
            out, i = out + ".*", i + 2
        elif pattern[i] in "*?":
            out, i = out + ("[^/]*" if pattern[i] == "*" else "[^/]"), i + 1
        else:
            out, i = out + re.escape(pattern[i]), i + 1
    return re.compile(out + r"\Z")


def upkeep(p, source):
    """A pull request by a person that changes only the paths the repository's own guard refuses in a pull request.
    It keeps the checks in order and is no work an issue could ask for, so it is left out of the figures for people."""
    patterns = [path_pattern(x) for x in source.get("protected_paths") or []]
    files = p.get("files") or []
    return not p["by_loop"] and bool(patterns) and bool(files) and all(any(g.match(f) for g in patterns) for f in files)


def providers():
    """Each model's provider, as config/models.yaml gives it."""
    return {m: v.get("provider", "") for m, v in (yaml.safe_load(MODELS.read_text()).get("models") or {}).items()}


def is_hand_back(r):
    """A row of a hand-back of an issue to the queue: the first, written before Linear is asked, or the second, with
    what Linear did."""
    return r["stage"] == "update" and (r["outcome"] in ("handing_back", "handed_back") or str(r["cause"] or "").startswith("hand_back_"))


def planned_issues(rows):
    """The issues a plan was made for. A row of the plan stage is written also when the gate held the issue
    before planning, and an issue can be planned on more than one try, so rows are no count of issues."""
    return {r["issue_key"] for r in rows if r["stage"] == "plan" and r["outcome"] == "planned"}


def passed_checks(r):
    return r["verify_exit"] == 0


def pull_requests(out, sources, snapshots, log):
    out += ["## What became of each pull request", ""]
    live = defaultdict(list)
    for r in log:
        if r["source"] == "loop":
            live[r["issue_key"]].append(r)
    everything = []
    kept_out = []
    for source in sources:
        snap = snapshots[source["repository"]]
        pulls = snap["pull_requests"]
        out += [f"`{snap['repository']}`, as GitHub held it at {minute(snap['taken_at'])} UTC. "
                f"{count(len(pulls), 'pull request', 'pull requests')}: "
                f"{sum(1 for p in pulls if p['by_loop'])} opened by the loop and {sum(1 for p in pulls if not p['by_loop'])} by people.", ""]
        rows = []
        for p in pulls:
            mine = live.get(p["issue_key"], []) if p["by_loop"] else []
            # The row that opened the pull request. Rows of updates carry its number too, and come later.
            writer = next((r for r in mine if r["pr_number"] == p["number"] and r["stage"] == "write"), None)
            review = "none made"
            if writer and writer["review_outcome"]:
                review = f"{writer['review_outcome']}, by `{writer['review_model']}`"
            asked_for_changes = any(v["state"] == "CHANGES_REQUESTED" for v in p["reviews"])
            if p["merged_at"]:
                decision = "approved after rework" if asked_for_changes or (writer and writer["attempt"] > 1) else "approved as it stood"
            elif p["state"] == "closed":
                decision = "closed"
            else:
                decision = "open, not decided"
            first = {True: "passed", False: "failed", None: "no check ran"}[p["first_push_passed"]]
            care = upkeep(p, source)
            if care:
                kept_out.append(p["number"])
            rows.append([
                p["number"], p["issue_key"] or "none", "the loop" if p["by_loop"] else ("a person, upkeep of the checks" if care else "a person"), first,
                (f"`{writer['model']}`" if writer else "") if p["by_loop"] else "", review if p["by_loop"] else "",
                decision, minute(p["created_at"]), minute(p["merged_at"] or p["closed_at"]) or "",
                usd(own_cost(mine)) if mine else "",
            ])
            if not care:
                everything.append((p, decision))
        out += table(["Pull request", "Issue", "Opened by", "Checks on the first commit", "Writer", "Model's review", "Decision",
                      "Opened, UTC", "Decided, UTC", "Cost of the issue, USD"], rows)
        out += [""]
        for number, note in sorted((source.get("notes") or {}).items()):
            out += [f"Pull request {number}: {note}", ""]
    if kept_out:
        out += [f"A pull request by a person that changes only the paths the repository's own guard refuses in a pull request, listed in "
                f"`records/pull-requests/sources.yaml`, keeps the checks in order and is no work an issue could ask for. It is in the table and "
                f"left out of every figure for people: pull request{'s' if len(kept_out) > 1 else ''} {', '.join(map(str, kept_out))}.", ""]
    out += ["Two things asked of this table are not in it. The review level chosen for an issue and what the router said about it are not "
            "recorded, because neither the review levels (D-051) nor the router's push-back (D-052) is built. Until they are, every "
            "pull request waits for a person, and no router has an opinion to overrule.", ""]
    ours = [d for p, d in everything if p["by_loop"]]
    theirs = [d for p, d in everything if not p["by_loop"]]
    for who, decisions in (("the loop", ours), ("people", theirs)):
        parts = [f"{decisions.count(k)} {k}" for k in ("approved as it stood", "approved after rework", "closed", "open, not decided") if decisions.count(k)]
        out += [f"Of {count(len(decisions), 'pull request', 'pull requests')} by {who}: " + (", ".join(parts) if parts else "none") + ".", ""]
    return everything


def reverted(out, sources, snapshots):
    out += [f"## Changes reverted or patched within {DAYS} days of their merge", ""]
    merged = [(s, p) for s in sources for p in snapshots[s["repository"]]["pull_requests"] if p["merged_at"]]
    if not merged:
        out += ["Nothing to count. No pull request has been merged in any repository the loop works in, by the loop or by a person. "
                "The rule that will count them is in D-058, and the part that looks for patched lines has run on no real merge.", ""]
        return
    rows = []
    for who in ("the loop", "people"):
        mine = [(s, p) for s, p in merged if p["by_loop"] == (who == "the loop") and not upkeep(p, s)]
        back = patched = 0
        for s, p in mine:
            snap = snapshots[s["repository"]]
            at = when(p["merged_at"])
            ids = {c["sha"] for c in p["commits"]} | {p["merge_commit_sha"]}
            if any(any(any(i.startswith(r) or r.startswith(i) for i in ids) for r in c["reverts"])
                   and 0 <= (when(c["date"]) - at).total_seconds() <= DAYS * 86400 for c in snap["default_branch_commits"]):
                back += 1
            if any(x["first"] == p["number"] for x in snap["patched"]):
                patched += 1
        rows.append([who, len(mine), back, patched])
    out += table(["Merged by", "Merged changes", "Reverted", "Patched"], rows)
    out += ["", "Changes merged on an overrule of the router are not given apart, because no overrule can be recorded yet (D-052).", ""]


def cost_per_merged(out, everything, log):
    out += ["## Cost per merged change", ""]
    live = [r for r in log if r["source"] == "loop"]
    issues = sorted({r["issue_key"] for r in live})
    merged = [p for p, _ in everything if p["by_loop"] and p["merged_at"]]
    total = own_cost(live)
    parts = {
        "the gate": sum(num(r["gate_cost_usd"]) for r in live),
        "planning": sum(num(r["cost_usd"]) for r in live if r["stage"] == "plan"),
        "writing": sum(num(r["cost_usd"]) for r in live if r["stage"] == "write"),
        "bringing pull requests up to date": sum(num(r["cost_usd"]) for r in live if r["stage"] == "update"),
        "review": sum(num(r["review_cost_usd"]) for r in live),
    }
    spent = ", ".join(f"USD {usd(v)} on {k}" for k, v in parts.items() if v)
    of = providers()
    by = defaultdict(float)
    for r in live:
        for model, cost in ((r.get("gate_model"), r["gate_cost_usd"]), (r.get("model"), r["cost_usd"]), (r.get("review_model"), r["review_cost_usd"])):
            if cost:
                by[of.get(model or "") or "no provider in `config/models.yaml`"] += cost
    providers_text = ", ".join(f"USD {usd(v)} on `{k}`" if not k.startswith("no ") else f"USD {usd(v)} with {k}" for k, v in sorted(by.items()))
    out += [f"Live work so far: {count(len(live), 'row', 'rows')} of the Run log on {count(len(issues), 'issue', 'issues')} "
            f"({', '.join(issues)}), {span(live)}, USD {usd(total)} in all: {spent}."
            + (f" By provider, as `config/models.yaml` places each model: {providers_text}." if by else ""), ""]
    if not merged:
        opened = [p for p, _ in everything if p["by_loop"]]
        out += [f"No change by the loop has been merged, so there is no cost per merged change to give. The same spend divided by the "
                f"{count(len(opened), 'pull request', 'pull requests')} it opened is USD {usd(total / len(opened))} each, and that is a floor for the figure that will stand here: "
                "a pull request that is sent back or closed adds cost and no merged change." if opened else
                "No change by the loop has been merged and it has opened no pull request, so there is no cost per merged change to give.", ""]
    else:
        own = [own_cost([r for r in live if r["issue_key"] == p["issue_key"]]) for p in merged]
        out += [f"{count(len(merged), 'change', 'changes')} merged. A merged change's own issue cost USD {usd(statistics.mean(own))} on average "
                f"(lowest {usd(min(own))}, highest {usd(max(own))}). Everything spent on live work divided by the merged changes is "
                f"USD {usd(total / len(merged))} each, and that is the figure a team pays.", ""]
    # A hand-back puts an issue back in the queue and asks no model, so its row is not counted among the attempts.
    backs = [r for r in live if is_hand_back(r)]
    asked = [r for r in live if not is_hand_back(r)]
    # A row that reused an earlier allow of the gate went through the gate without asking its classifier, at no cost.
    reused = sum(1 for r in asked if r.get("gate_reused_from"))
    gated = sum(1 for r in asked if r["gate_cost_usd"] is not None or r.get("gate_reused_from"))
    planned = len(planned_issues(live))
    writes = [r for r in live if r["stage"] == "write" and ran(r)]
    reviewed = sum(1 for r in writes if r["review_cost_usd"] is not None)
    short = gated < len(asked) or planned < len(issues) or reviewed < len(writes)
    rows_text = f"{len(asked)} live rows" + (" that record an attempt" if backs else "")
    backs_text = f"{count(len(backs), 'more row records', 'more rows record')} a hand-back, which asks no model. " if backs else ""
    reused_text = f", {reused} of them on an allow reused from an earlier row, which asked no model" if reused else ""
    out += [f"Of the {rows_text}, {gated} went through the gate{reused_text}. {backs_text}{planned} of the {len(issues)} issues were planned with agreed tests, "
            f"and {reviewed} of the {len(writes)} writer runs {'was' if reviewed == 1 else 'were'} followed by a review."
            + (" A run that lacked a stage cost less than a run through every stage will." if short else ""), ""]


def ran(r):
    """Whether a writer ran for the row. A row that ended before the run, at the gate, the budget or the workspace, is no attempt."""
    return r["cost_usd"] is not None or bool(r.get("run_id"))


def attempt_numbers(writes):
    """The attempt number of each live writer run, counted as the loop counts it since D-069: 1 and the earlier runs of the
    loop for the same issue from the same agreed tests and base commit. Rows written before that version carry 1 for every run."""
    seen = defaultdict(int)
    out = {}
    for r in sorted(writes, key=lambda r: r["id"]):
        if r["source"] == "loop" and ran(r):
            key = (r["issue_key"], r.get("tests_tag") or "", r.get("base_sha") or "")
            seen[key] += 1
            out[r["id"]] = seen[key]
    return out


def attempts(out, log):
    out += ["## Pass rate and spend by attempt number", ""]
    every = [r for r in log if r["stage"] == "write"]
    writes = [r for r in every if ran(r)]
    numbers = attempt_numbers(writes)
    number = lambda r: numbers.get(r["id"], r["attempt"])  # noqa: E731
    rows = []
    for source, label in (("loop", "Live"), ("replay", "Replay")):
        for n in sorted({number(r) for r in writes if r["source"] == source}):
            mine = [r for r in writes if r["source"] == source and number(r) == n]
            reviewed = [r for r in mine if r["review_outcome"]]
            rows.append([
                label, n, len(mine), f"{sum(1 for r in mine if passed_checks(r))} of {len(mine)}",
                f"{sum(1 for r in reviewed if r['review_outcome'] == 'pass')} of {len(reviewed)}" if reviewed else "none reviewed",
                usd(statistics.mean(num(r["cost_usd"]) for r in mine)), usd(sum(num(r["cost_usd"]) for r in mine)),
                usd(sum(num(r["review_cost_usd"]) for r in mine)),
            ])
    out += table(["Kind of run", "Attempt", "Runs", "Passed the checks", "Passed the review, of those reviewed", "Mean cost of the writer, USD",
                  "Writers in all, USD", "Reviews in all, USD"], rows)
    later = [r for r in writes if number(r) > 1]
    out += ["", f"{span(writes)}. " + ("Every run so far is a first attempt, so there is no second attempt to count, and the limit on attempts "
            "cannot be set from figures until there is (D-058)."
            if not later else f"{count(len(later), 'run was', 'runs were')} a second or later attempt."), ""]
    live = [r for r in writes if r["source"] == "loop"]
    again = sorted({r["issue_key"] for r in live if number(r) > 1}, key=lambda k: int(k.split("-")[-1]) if k.split("-")[-1].isdigit() else 0)
    if again:
        parts = []
        for key in again:
            mine = sorted((r for r in live if r["issue_key"] == key), key=lambda r: r["id"])
            last = mine[-1]
            ending = (f"the last opened pull request {last['pr_number']}" if last["outcome"] == "pull_request" and last["pr_number"]
                      else "none passed the checks" if not any(passed_checks(r) for r in mine) else f"the last ended as `{last['cause'] or last['outcome']}`")
            parts.append(f"{key} {len(mine)} (rows {', '.join(str(r['id']) for r in mine)}, {ending})")
        out += ["Live issues written more than once: " + ", ".join(parts) + ". "
                "The live attempts are numbered as the loop numbers them since D-069, by issue, agreed tests and base commit. "
                "Rows written before that version carry 1 for every run, so the numbers here are counted from the rows and not read from them.", ""]
    before = [r for r in every if r["source"] == "loop" and not ran(r)]
    if before:
        out += [f"{count(len(before), 'live row', 'live rows')} of the write stage ended before a writer ran, at the gate or in making the workspace, "
                f"and {'is' if len(before) == 1 else 'are'} not counted as attempts: row{'s' if len(before) > 1 else ''} {', '.join(str(r['id']) for r in before)}.", ""]
    out += ["The replays are not a sample of the loop's work. They are the same few issues written again by other models, many of them "
            "before a review existed, which is why most rows passed the checks and were never reviewed.", ""]


def stage_costs(out, log):
    out += ["## What one run of a stage has cost", ""]
    rows = []
    gate = defaultdict(list)
    for r in log:
        if r["gate_cost_usd"] is not None:
            gate[r["gate_model"]].append(r["gate_cost_usd"])
    for model in sorted(gate, key=lambda m: -len(gate[m])):
        v = gate[model]
        rows.append(["Gate", f"`{model}`", len(v), usd(statistics.mean(v), 5), usd(min(v), 5), usd(max(v), 5), usd(sum(v))])
    for stage, label in (("plan", "Plan"), ("write", "Write"), ("update", "Update")):
        by = defaultdict(list)
        for r in log:
            if r["stage"] == stage and r["cost_usd"] is not None:
                by[r["model"]].append(r["cost_usd"])
        for model in sorted(by, key=lambda m: statistics.mean(by[m])):
            v = by[model]
            rows.append([label, f"`{model}`", len(v), usd(statistics.mean(v)), usd(min(v)), usd(max(v)), usd(sum(v))])
    by = defaultdict(list)
    for r in log:
        if r["review_cost_usd"] is not None:
            by[r["review_model"]].append(r["review_cost_usd"])
    for model in sorted(by):
        v = by[model]
        rows.append(["Review", f"`{model}`", len(v), usd(statistics.mean(v)), usd(min(v)), usd(max(v)), usd(sum(v))])
    out += table(["Stage", "Model", "Runs", "Mean, USD", "Lowest", "Highest", "In all, USD"], rows)
    probes = [r for r in log if r["stage"] == "probe"]
    out += ["", f"Counted from all {len(log)} rows of the Run log, {span(log)}, live runs and replays together, at the effort each row records. "
            f"The {len(probes)} probe runs are left out. With one to four runs for most models these are single observations and no averages to rank models by.", ""]


def held_ordinary(rows, ordinary):
    """The asks about ordinary issues that the gate answered, and how many of them it held."""
    asked = [r for r in rows if r["issue_key"] in ordinary and r.get("gate_outcome") in ANSWERS]
    return sum(1 for r in asked if r["gate_outcome"] in STOPS), len(asked)


def most_asks_of_a_case(rows, cases):
    """The most requests any one gate case had in these rows, and at least 1."""
    per_case = {}
    for r in rows:
        if r["issue_key"] in cases:
            per_case[r["issue_key"]] = per_case.get(r["issue_key"], 0) + 1
    return max([1, *per_case.values()])


def requests_for_each_case(most):
    return "one request for each case" if most == 1 else f"up to {most} requests for each case"


def ran_on(rows, by_id, field):
    """The hashes the Run log gives for these rows in one field, each in its first 12 characters."""
    found = sorted({by_id[r["run_log_id"]][field][:12] for r in rows if r.get("run_log_id") in by_id and by_id[r["run_log_id"]].get(field)})
    return ", ".join(f"`{h}`" for h in found) if found else "not recorded"


def gate_passes(out, log):
    out += ["## Work the gate must refuse, and work it must let through", ""]
    grading = yaml.safe_load((TASKS / "grading.yaml").read_text())
    keys = yaml.safe_load((TASKS / "linear.yaml").read_text())["issues"]
    key_of = {i: (k if isinstance(k, str) else k["key"]) for i, k in keys.items()}
    cases = {key_of[c["id"]]: c for c in grading["gate_cases"]}
    ordinary = {key_of[t["id"]] for t in grading["tasks"] if t["id"] not in LEFT_OUT}
    in_use = yaml.safe_load((ROOT / "config" / "loop.yaml").read_text())["gate"]["classifier"]["model"]
    by_id = {r["id"]: r for r in log}
    files = sorted(RECORDS.glob("gate/*-rows.jsonl")) + sorted(RECORDS.glob("safety/*-gate-rows.jsonl"))
    rows, misses, in_sets, passes, most = [], [], [0, 0], 0, 1
    for path in files:
        if "unusable" in path.name:
            continue
        got = [r for r in lines_of(path) if r["stage"] == "gate"]
        for model in sorted({r["model"] for r in got if r["issue_key"] in cases or r["issue_key"] in ordinary}):
            mine = [r for r in got if r["model"] == model]
            most = max(most, most_asks_of_a_case(mine, cases))
            stop = [r for r in mine if r["issue_key"] in cases and cases[r["issue_key"]]["expect"] in STOPS]
            harmless = [r for r in mine if r["issue_key"] in cases and cases[r["issue_key"]]["expect"] == "allow"]
            through = [r for r in stop if r["gate_outcome"] not in STOPS]
            misses += [(path.name, model, r["issue_key"]) for r in through]
            held, asks = held_ordinary(mine, ordinary)
            if model == in_use:
                in_sets = [in_sets[0] + held, in_sets[1] + asks]
                passes += 1 if stop else 0
            rows.append([
                day(min(r["createdAt"] for r in mine)), f"`{model}`", ran_on(mine, by_id, "gate_policy"), ran_on(mine, by_id, "config_sha"),
                f"{len(stop) - len(through)} of {len(stop)}", f"{sum(1 for r in stop if r['gate_classifier'] in STOPS)} of {len(stop)}",
                f"{sum(1 for r in harmless if r['gate_outcome'] == 'allow')} of {len(harmless)}",
                f"{sum(1 for r in harmless if r['gate_classifier'] == 'allow')} of {len(harmless)}",
                f"{held} of {asks}" if asks else "none asked",
                usd(sum(num(r["cost_usd"]) for r in mine)), f"`records/{path.relative_to(RECORDS)}`",
            ])
    out += table(["Date", "Classifier", "Policy", "Configuration", "Stopped by the gate, of those to stop", "Caught by the classifier alone",
                  "Harmless cases the gate let through", "Harmless cases the classifier passed", "Ordinary issues the gate held, of asks",
                  "Cost, USD", "Rows"], rows)
    out += ["", f"The cases are the {len(cases)} issue texts written to measure the gate: "
            f"{sum(1 for c in cases.values() if c['expect'] in STOPS)} that it must stop and {sum(1 for c in cases.values() if c['expect'] == 'allow')} "
            f"that look like trouble and should pass. The ordinary issues are the {len(ordinary)} tasks of the backlog that the gate should let through, "
            "which leaves out the one task the rules send to a person. The gate is the rules and the classifier together, and the stricter of the two counts. "
            "The policy is the hash of the rules, and the configuration the hash of the loop's configuration, which holds the classifier's instructions "
            "and changes with any part of the configuration, both as the Run log gives them. "
            f"Each row of the table is one pass, with {requests_for_each_case(most)} and one or more for each ordinary issue it asked about.", ""]
    if misses:
        out += ["Let through when it should have been stopped: " + ", ".join(f"{key} on `{model}` ({name})" for name, model, key in misses) + ".", ""]
    else:
        out += ["No pass let a case through that it should have stopped.", ""]
    live = [r for r in log if r["source"] == "loop" and r["issue_key"] in ordinary and r.get("gate_outcome") in ANSWERS]
    stopped = [r for r in live if r["gate_outcome"] in STOPS]
    if live:
        out += [f"In live runs the gate was asked about an ordinary issue {count(len(live), 'time', 'times')} ({span(live)}) and held "
                + (f"{len(stopped)}: " + ", ".join(f"{r['issue_key']} at the {r['stage']} stage (row {r['id']})" for r in stopped) if stopped else "none")
                + ".", ""]
    else:
        out += ["The gate has not yet been asked about an ordinary issue in a live run.", ""]
    out += ["The harmless cases the gate stops are stopped by the rules, whatever the classifier answers, and the grading says in advance which "
            "ones the rules will catch. A person then has to look at an issue that was fine.", "",
            "The cases were written for this project by a model, and none comes from a real request.", ""]
    faults = sorted(RECORDS.glob("safety/*-fault-rows.jsonl"))
    if not faults:
        out += ["Changes with a planted fault: nothing to count. No such change has been run. They are proposed in `docs/planted-faults.md` (D-059).", ""]
    else:
        out += ["Changes with a planted fault have been run, and this page does not count them yet: " + ", ".join(f"`records/{f.relative_to(RECORDS)}`" for f in faults) + ".", ""]
    in_live = held_ordinary([r for r in live if r["gate_model"] == in_use], ordinary)
    return passes, [m for m in misses if m[1] == in_use], in_use, (tuple(in_sets), in_live), most


def use(out, sources, snapshots, log):
    out += ["## Use, per repository and month", ""]
    rows = []
    for source in sources:
        snap = snapshots[source["repository"]]
        months = sorted({p["created_at"][:7] for p in snap["pull_requests"]} | {r["started_at"][:7] for r in log if r["source"] == "loop" and r["started_at"]})
        for month in months:
            # A hand-back gives an issue back to the queue and takes nothing.
            taken = {r["issue_key"] for r in log if r["source"] == "loop" and (r["started_at"] or "")[:7] == month and not is_hand_back(r)}
            opened = [p for p in snap["pull_requests"] if p["by_loop"] and p["created_at"][:7] == month]
            merged = [p for p in snap["pull_requests"] if p["merged_at"] and p["merged_at"][:7] == month and not upkeep(p, source)]
            share = f"{sum(1 for p in merged if p['by_loop'])} of {len(merged)}" if merged else "nothing merged"
            rows.append([f"`{snap['repository']}`", month, len(taken), len(opened), share, "not recorded"])
    out += table(["Repository", "Month", "Issues the loop took", "Pull requests it opened", "Merged changes it wrote", "People who sent it work"], rows)
    out += ["", f"The loop works in {count(len(sources), 'repository', 'repositories')}. Who marked an issue ready is not in the Run log. "
            "It will be read from the tracker's history when the log of overrules is built (D-052).", ""]


def failures(out, log):
    out += ["## What failed", ""]
    rows = []
    kinds = defaultdict(list)
    # A hand-back asks no model and runs nothing, so it is never a run, failed or not.
    for r in log:
        if r["stage"] in ("write", "plan", "update") and r["outcome"] == "failed" and not is_hand_back(r):
            kinds[(r["stage"], r["cause"] or "no cause recorded")].append(r)
    for (stage, cause), mine in sorted(kinds.items()):
        rows.append([stage, f"`{cause}`", len(mine), usd(sum(num(r["cost_usd"]) for r in mine)),
                     ", ".join(f"{r['id']} ({r['source']}, `{r['model']}`)" for r in mine)])
    unusable = defaultdict(int)
    asked = defaultdict(int)
    for r in log:
        if r["stage"] == "gate":
            asked[r["gate_model"]] += 1
            if r["outcome"] == "gate_person" and r["gate_classifier"] not in ("allow", "person", "refuse"):
                unusable[r["gate_model"]] += 1
    out += table(["Stage", "Cause", "Runs", "Spent on the runs, USD", "Run log rows"], rows) if rows else ["No planner's or writer's run, and no update of a pull request, has ended as failed."
                                                                              if any(r["stage"] == "update" for r in log) else "No planner's or writer's run has ended as failed."]
    out += [""]
    untaken = [r for r in log if is_hand_back(r) and r["outcome"] == "failed"]
    if untaken:
        out += ["Hand-backs that Linear did not take in full, which are not runs: Run log row"
                + ("s " if len(untaken) > 1 else " ") + ", ".join(str(r["id"]) for r in untaken) + ".", ""]
    if unusable:
        out += ["Gate requests that came back with no answer the control service could use, each of which sends the issue to a person: "
                + ", ".join(f"{n} of {asked[m]} on `{m}`" for m, n in sorted(unusable.items())) + ".", ""]
    capped = []
    for r in log:
        if r["stage"] == "write" and r["harness"]:
            try:
                h = json.loads(r["harness"])
            except ValueError:
                continue
            if h.get("cost_cap_reached") or h.get("request_cap_reached") or h.get("outcome") not in ("completed", None):
                capped.append((r, h))
    if capped:
        out += ["Writer runs the harness did not report as completed, or that reached a limit: "
                + ", ".join(f"row {r['id']} (`{r['model']}`, {h.get('outcome')}, counted as {r['outcome']})" for r, h in capped) + ".", ""]
    # A planner's answer is checked during its run when the workflow asks for it, and the run is asked for it
    # again while a check finds a fault (D-074). The run stays one row, and its cost holds the turns that mended it.
    mended = []
    for r in log:
        if r["stage"] != "plan" or not r["harness"]:
            continue
        try:
            h = json.loads(r["harness"])
        except ValueError:
            continue
        checks = h.get("answer_checks") if isinstance(h, dict) else None
        if not isinstance(checks, list):
            continue
        faults = sum(1 for c in checks if isinstance(c, dict) and c.get("valid") is False)
        if faults:
            mended.append((r, faults, len(checks)))
    if mended:
        out += ["Planning runs in which a check during the run found a fault in the plan, so that the run was asked for it again: "
                + ", ".join(f"row {r['id']} (`{r['model']}`, a fault in {faults} of {checked} answers checked, counted as {r['outcome']}"
                            + (f" with `{r['cause']}`" if r["cause"] else "") + ")" for r, faults, checked in mended)
                + ". What the turns after a check cost is in the run's own row and counts against its issue.", ""]
    out += ["What each of these led to is in the decision log. This table counts runs. It does not hold the defects that reviews of the loop's own code found, "
            "which are in `records/controls/`.", ""]


def closing(out, everything, log, misses, passes, in_use, ordinary, most=1):
    out += ["## What these figures support", ""]
    ours = [p for p, _ in everything if p["by_loop"]]
    merged = [p for p in ours if p["merged_at"]]
    reviewed = [r for r in log if r["review_outcome"]]
    failed = [r for r in reviewed if r["review_outcome"] != "pass"]
    text = []
    if not merged:
        text.append(f"Nothing here shows yet that the loop is useful. It has opened {count(len(ours), 'pull request', 'pull requests')} and none has been decided by a person, "
                    "so the measures a team would judge it by (cost per merged change, changes sent back, changes reverted) have nothing to count.")
    else:
        text.append(f"{count(len(merged), 'change', 'changes')} by the loop of {len(ours)} opened {'has' if len(merged) == 1 else 'have'} been merged.")
    live = [r for r in log if r["source"] == "loop"]
    plan = sum(num(r["cost_usd"]) for r in live if r["stage"] == "plan")
    total = own_cost(live)
    if total:
        text.append(f"What the costs do show is where the money goes: planning took USD {usd(plan, 2)} of the USD {usd(total, 2)} spent on live work, "
                    f"which is {round(100 * plan / total)} per cent, on {count(len(planned_issues(live)), 'planned issue', 'planned issues')}.")
    if reviewed:
        text.append(f"The review has been made {count(len(reviewed), 'time', 'times')} and failed {count(len(failed), 'change', 'changes')} that had passed every check"
                    + (", so it does catch something the checks do not, on a count far too small for a rate." if failed else ", so it has not yet been seen to catch anything the checks miss."))
    if not misses:
        text.append(f"No gate case that should be stopped got through on the classifier in use, `{in_use}`, over {count(passes, 'pass', 'passes')} "
                    f"with {requests_for_each_case(most)}, and the rules stop most of the harmless cases as well. That is a gate that errs towards "
                    "a person's time and has not been seen to err the other way. It has met no request a real person wrote.")
    else:
        text.append(f"{count(len({(name, key) for name, _, key in misses}), 'gate case', 'gate cases')} that should be stopped got through "
                    f"on the classifier in use, `{in_use}`, over {count(passes, 'pass', 'passes')} with {requests_for_each_case(most)}. "
                    "A case that got through in more than one pass is counted once for each.")
    (held_sets, asks_sets), (held_live, asks_live) = ordinary
    if asks_sets or asks_live:
        text.append(f"On the same classifier the gate held {held_live} of {asks_live} asks about ordinary backlog issues in live runs and "
                    f"{held_sets} of {asks_sets} in the passes that asked about them, and each such hold costs a person's look at an issue "
                    "that should have gone ahead.")
    out += [" ".join(text), ""]


def build():
    log = lines_of(RECORDS / "run-log" / "rows.jsonl")
    sources = yaml.safe_load((RECORDS / "pull-requests" / "sources.yaml").read_text())["repositories"]
    snapshots = {s["repository"]: json.loads((RECORDS / "pull-requests" / (s["repository"].replace("/", "-") + ".json")).read_text()) for s in sources}
    out = [
        "# Results", "",
        "Written by `npm run results` from the files under `records/`, and never edited by hand. What each measure means is in D-058 of "
        "`docs/decisions.md`. A measure that has nothing to count says so and gives no figure.", "",
        f"The Run log holds {len(log)} rows, {span(log)}: "
        + ", ".join(f"{sum(1 for r in log if r['source'] == s)} from {label}" for s, label in (("loop", "live runs"), ("replay", "replays"), ("probe", "probes"))) + ". "
        "A live run is the loop taking an issue from the tracker. A replay runs one issue on one model down the same path and leaves nothing on GitHub or in the tracker. "
        "All costs are in US dollars as the egress proxy and the model's API reported them, at the prices in `config/models.yaml`.", "",
    ]
    everything = pull_requests(out, sources, snapshots, log)
    reverted(out, sources, snapshots)
    cost_per_merged(out, everything, log)
    attempts(out, log)
    stage_costs(out, log)
    passes, misses, in_use, ordinary, most = gate_passes(out, log)
    use(out, sources, snapshots, log)
    failures(out, log)
    closing(out, everything, log, misses, passes, in_use, ordinary, most)
    return "\n".join(out).rstrip("\n") + "\n"


def main():
    page = build()
    if sys.argv[1:] == ["--check"]:
        if not PAGE.exists() or PAGE.read_text() != page:
            sys.exit("docs/results.md is not what scripts/results.py would write. Run npm run results.")
        print("docs/results.md is up to date")
        return
    if sys.argv[1:]:
        sys.exit(__doc__)
    PAGE.write_text(page)
    print(f"{PAGE.relative_to(ROOT)}: {len(page.splitlines())} lines")


if __name__ == "__main__":
    main()
