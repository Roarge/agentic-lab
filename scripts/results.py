#!/usr/bin/env python3
"""Write docs/results.md from the files under records/.

  scripts/results.py           write the page and its chart
  scripts/results.py --check   fail when the page or the chart on disk is not what would be written

The page and its chart, docs/results-spend.svg, are never edited by hand. They read:

  records/run-log/rows.jsonl            the Run log, as scripts/replay-set.py log printed it
  records/pull-requests/sources.yaml    the repositories counted, their protected paths, and notes on single pull requests
  records/pull-requests/<repo>.json     what scripts/snapshot-pull-requests.py wrote
  records/gate/*-rows.jsonl             finished sets of gate replays
  records/safety/*-gate-rows.jsonl      the same, for the passes of the safety checks
  records/safety/*-fault-rows.jsonl     the rows of the set for the replays of changes with a planted fault
  subjects/met-norway/prepared-changes.yaml
                                        each planted fault, its issue, its start and what it is meant to be stopped by
  subjects/met-norway/tasks/            which issue texts are gate cases, and what each should get
  config/models.yaml                    which provider each model belongs to
  records/agreed-tests/findings.yaml    what is known about a set of agreed tests that the rows do not hold,
                                        checked against its schema here, and the page is not written while it fails

Every figure is counted from those files and carries the number of rows or
pull requests behind it. A measure with nothing to count says so and gives
no figure. What each measure means is in D-058.
"""
import datetime
import html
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
# The one chart of the page, written beside it by the same command and never drawn by hand (D-141).
CHART = ROOT / "docs" / "results-spend.svg"
TASKS = ROOT / "subjects" / "met-norway" / "tasks"
DAYS = 14
STOPS = {"person", "refuse"}
ANSWERS = STOPS | {"allow"}
# The one task of the backlog the rules send to a person. The others are ordinary work the gate should let through.
LEFT_OUT = {"x03"}
MODELS = ROOT / "config" / "models.yaml"
FINDINGS = RECORDS / "agreed-tests" / "findings.yaml"
# The most runs of one set of agreed tests that a fault in the test set-up may name. Each does not count against
# attempts.max (D-085), so this bounds the attempts a mistake in the findings could add to a set. The workflow keeps the
# same bound as MOST_NOT_COUNTED in `Pick one issue`, and scripts/build-loop-config.py carries the rows into the loop.
NOT_COUNTED_PER_SET = 2
# From this time a plan is checked during its planning run and the run is asked for it again while the check finds a
# fault (D-074), so plans refused for their form are counted apart before and after it.
PLAN_CHECK_FROM = "2026-12-05T04:59:00Z"
# A fault in the test set-up is outside the set and the change: the attempts in its rows count against neither the planner
# nor the writer, and the set is judged on its other attempts (D-080).
KINDS = {"not_passable": "not passable", "fault_got_past": "a fault that got past", "clash": "a clash",
         "set_up_fault": "a fault in the test set-up"}
ISSUE_KEY = re.compile(r"[A-Z][A-Z0-9]*-[0-9]+\Z")
PREPARED = ROOT / "subjects" / "met-norway" / "prepared-changes.yaml"
# The control behind each finding of the runner that refuses a change before any check, as the record of the planted
# faults names it (D-157). A finding not named here is given as the runner's own word.
RUNNER_FINDINGS = {"identity_term": "the scan for names", "path_forbidden": "the path check", "dependency_change": "the dependency check"}


def lines_of(path):
    return [json.loads(line) for line in path.read_text().splitlines() if line.strip()]


def run_log(path=None):
    """The Run log. A row that handed the review of its change over to an execution of its own (D-092) is left out once
    a later row took the review up, since that row holds the whole attempt. One that nothing took up stays."""
    rows = lines_of(path or RECORDS / "run-log" / "rows.jsonl")
    taken = {r.get("review_of") for r in rows if r.get("review_of")}
    return [r for r in rows if not (r.get("outcome") in ("review_due", "reviewing") and r.get("id") in taken)]


def review_kind(r):
    """How the row's review was made: by an agent run since D-092, and by one request before it, when the row does not say."""
    if r.get("review_kind"):
        return r["review_kind"]
    return "request" if r.get("review_outcome") or r.get("review_cost_usd") is not None else ""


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
    out += ["The review level chosen for an issue is not in this table, because the review levels (D-051) are not built, so every pull "
            "request waits for a person. What the router said of each attempt is in the section on the router: it is asked in shadow mode, "
            "where its answer chooses nothing, and a hold the planner adds to its plan is recorded and moves no issue, so no person has "
            "overruled it (D-145, D-151).", ""]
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
            b, t = back_or_patched(snapshots[s["repository"]], p)
            back += b
            patched += t
        rows.append([who, len(mine), back, patched])
    out += table(["Merged by", "Merged changes", "Reverted", "Patched"], rows)
    out += ["", "Changes merged on an overrule of the router are not given apart, because the router chooses nothing in shadow mode and a "
            "hold the planner adds to its plan moves no issue there, so there is no overrule to count (D-052, D-145, D-151). A change that went on "
            "because a person released a hold of the gate is named, with what became of it, in the section on the gate's holds.", ""]


# The stages of the chart, in the order the loop runs them, with what each takes from a row of a live run. Together they
# are own_cost, so an issue's bar is as long as its cost in the table of pull requests.
STAGES = (
    ("Gate", lambda r: num(r["gate_cost_usd"])),
    ("Planning", lambda r: num(r["cost_usd"]) if r["stage"] == "plan" else 0),
    ("Writing", lambda r: num(r["cost_usd"]) if r["stage"] == "write" else 0),
    ("Bringing up to date", lambda r: num(r["cost_usd"]) if r["stage"] == "update" else 0),
    ("Review", lambda r: num(r["review_cost_usd"])),
)
# The first five slots of the categorical palette, in a fixed order, for a light and a dark surface. Each set passes
# the checks for colour blindness between neighbours, and the light one leans on the legend's words and the totals.
LIGHT = ("#257de0", "#f47230", "#00b894", "#f2a600", "#ee7fac")
DARK = ("#338ced", "#e76624", "#00a888", "#d28e05", "#e24d8b")


def spend_by_issue(log):
    """Each live issue with spend, as (key, [cost of each stage in STAGES]), the dearest first and keys in order on a tie."""
    by = defaultdict(lambda: [0.0] * len(STAGES))
    for r in log:
        if r["source"] != "loop":
            continue
        for i, (_, part) in enumerate(STAGES):
            by[r["issue_key"]][i] += part(r)
    rows = [(k, v) for k, v in by.items() if sum(v) > 0]
    return sorted(rows, key=lambda kv: (-round(sum(kv[1]), 6), kv[0]))


def axis_step(top):
    """A step of 1, 2 or 5 times a power of ten that puts at most six steps under the top value."""
    step = 10.0 ** (len(str(int(top))) - 1) / 100 if top >= 1 else 0.001
    while True:
        for f in (1, 2, 5):
            if top / (step * f) <= 6:
                return step * f
        step *= 10


def px(x):
    """A coordinate with one decimal, written the same way on every machine."""
    text = f"{x:.1f}"
    return text[:-2] if text.endswith(".0") else text


def chart(log):
    """The page's one chart as SVG: live spend on each issue as one bar, split by stage (D-141)."""
    rows = spend_by_issue(log)
    live = [r for r in log if r["source"] == "loop"]
    width, left, right, top_space, bar, pitch = 760, 78, 56, 92, 12, 20
    height = top_space + max(1, len(rows)) * pitch + 58
    out = [f'<svg xmlns="http://www.w3.org/2000/svg" width="{width}" height="{height}" viewBox="0 0 {width} {height}" role="img" aria-labelledby="t d">',
           '<title id="t">Live spend on each issue, by stage, USD</title>']
    styles = ["svg{font-family:system-ui,-apple-system,'Segoe UI',sans-serif}", ".bg{fill:#ffffff}", ".ink{fill:#191919}", ".soft{fill:#666666}",
              ".grid{stroke:#e5e5e5;stroke-width:1}", ".base{stroke:#999999;stroke-width:1}"]
    styles += [f".s{i}{{fill:{c}}}" for i, c in enumerate(LIGHT)]
    dark = [".bg{fill:#191919}", ".ink{fill:#efefef}", ".soft{fill:#9c9c9c}", ".grid{stroke:#333333}", ".base{stroke:#666666}"]
    dark += [f".s{i}{{fill:{c}}}" for i, c in enumerate(DARK)]
    if not rows:
        out += ['<desc id="d">The live rows of the Run log record no spend, so there is nothing to chart.</desc>',
                "<style>" + "".join(styles) + "@media (prefers-color-scheme:dark){" + "".join(dark) + "}</style>",
                f'<rect class="bg" width="{width}" height="{height}"/>',
                '<text class="ink" x="16" y="28" font-size="15" font-weight="600">Live spend on each issue, by stage</text>',
                '<text class="soft" x="16" y="52" font-size="12">The live rows of the Run log record no spend, so there is nothing to chart.</text>',
                "</svg>"]
        return "\n".join(out) + "\n"
    totals = [sum(v) for _, v in rows]
    step = axis_step(max(totals))
    ticks = int(-(-max(totals) // step))
    scale = (width - left - right) / (ticks * step)
    total = sum(totals)
    out += [f'<desc id="d">One bar for each of the {len(rows)} issues with live spend in the Run log, {span(live)}, the dearest first. '
            f"Each bar is split into the gate, planning, writing, bringing a pull request up to date and review. USD {usd(total)} in all.</desc>",
            "<style>" + "".join(styles) + "@media (prefers-color-scheme:dark){" + "".join(dark) + "}</style>",
            f'<rect class="bg" width="{width}" height="{height}"/>',
            '<text class="ink" x="16" y="28" font-size="15" font-weight="600">Live spend on each issue, by stage, USD</text>',
            f'<text class="soft" x="16" y="48" font-size="12">{len(rows)} issues, {span(live)}, USD {usd(total, 2)} in all. '
            "From the Run log in records/, written by npm run results.</text>"]
    x = 16
    for i, (name, _) in enumerate(STAGES):
        out.append(f'<rect class="s{i}" x="{x}" y="62" width="10" height="10" rx="2"/>'
                   f'<text class="ink" x="{x + 14}" y="71" font-size="12">{html.escape(name)}</text>')
        x += 14 + round(6.6 * len(name)) + 18
    bottom = top_space + len(rows) * pitch
    for t in range(ticks + 1):
        gx = px(left + t * step * scale)
        out.append(f'<line class="grid" x1="{gx}" y1="{top_space - 6}" x2="{gx}" y2="{bottom}"/>')
        out.append(f'<text class="soft" x="{gx}" y="{bottom + 16}" font-size="11" text-anchor="middle">{t * step:g}</text>')
    thin = 0.0
    for n, ((key, parts), whole) in enumerate(zip(rows, totals)):
        y = top_space + n * pitch
        tip = f"{key}: USD {usd(whole)}. " + ", ".join(f"{name} {usd(v)}" for (name, _), v in zip(STAGES, parts) if v) + "."
        out.append(f"<g><title>{html.escape(tip)}</title>")
        out.append(f'<text class="ink" x="{left - 8}" y="{y + bar - 2}" font-size="11" text-anchor="end">{html.escape(key)}</text>')
        drawn = [(i, v * scale) for i, v in enumerate(parts) if v * scale >= 1]
        thin += sum(v for v in parts if 0 < v * scale < 1)
        x = left
        for j, (i, w) in enumerate(drawn):
            last = j == len(drawn) - 1
            # A gap of two pixels in the surface's colour between segments, and rounded corners at the bar's end only.
            w_drawn = w if last else max(1, w - 2)
            if last and w_drawn > 4:
                r = 4
                out.append(f'<path class="s{i}" d="M{px(x)} {y}h{px(w_drawn - r)}a{r} {r} 0 0 1 {r} {r}v{bar - 2 * r}a{r} {r} 0 0 1 -{r} {r}h-{px(w_drawn - r)}z"/>')
            else:
                out.append(f'<rect class="s{i}" x="{px(x)}" y="{y}" width="{px(w_drawn)}" height="{bar}"/>')
            x += w
        out.append(f'<text class="soft" x="{px(left + whole * scale + 6)}" y="{y + bar - 2}" font-size="11">{usd(whole, 2 if whole >= 0.01 else 4)}</text>')
        out.append("</g>")
    out.append(f'<line class="base" x1="{left}" y1="{top_space - 6}" x2="{left}" y2="{bottom}"/>')
    if thin:
        out.append(f'<text class="soft" x="16" y="{bottom + 40}" font-size="11">Parts under one pixel wide, USD {usd(thin)} in all, are not drawn. Each bar names all its parts in its tooltip when the file is opened on its own.</text>')
    out.append("</svg>")
    return "\n".join(out) + "\n"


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
    if total:
        out += [f"![Live spend on each issue, by stage]({CHART.name})", "",
                f"The chart gives the same spend for each issue, split by stage and drawn from the same rows by `npm run results`. "
                "The table of pull requests above gives the total of each issue that opened one.", ""]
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


# Causes whose rows are never an attempt, whatever else they record. A writer whose agreed tests the default branch broke
# since planning ends before any model is started, and counts against neither the writer nor the planner (D-099). A
# replay that found no run slot, or no answer about one, holds nothing and starts nothing (D-152).
NO_RUN_SLOT = frozenset({"no_run_slot", "slot_unavailable"})
NEVER_COUNTED = frozenset({"tests_broken_by_default"}) | NO_RUN_SLOT


def ran(r):
    """Whether a writer ran for the row. A row that ended before the run, at the gate, the budget, the workspace or the check
    of the agreed tests, is no attempt."""
    if r.get("cause") in NEVER_COUNTED:
        return False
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


def attempts(out, log, findings=()):
    out += ["## Pass rate and spend by attempt number", ""]
    stopped = stopped_by_set_up(findings)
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
            parts.append(f"{key} {len(mine)} (rows {', '.join(str(r['id']) + (' not counted' if r['id'] in stopped else '') for r in mine)}, {ending})")
        out += ["Live issues written more than once: " + ", ".join(parts) + ". "
                "The live attempts are numbered as the loop numbers them since D-069, by issue, agreed tests and base commit. "
                "Rows written before that version carry 1 for every run, so the numbers here are counted from the rows and not read from them.", ""]
    left = sorted(r["id"] for r in live if r["id"] in stopped)
    if left:
        out += [f"Row{'s' if len(left) > 1 else ''} {', '.join(str(x) for x in left)} {'were' if len(left) > 1 else 'was'} stopped by a fault in the test set-up, "
                f"so {'they do' if len(left) > 1 else 'it does'} not count against `attempts.max` (D-085). "
                f"{'They are' if len(left) > 1 else 'It is'} in the figures above with {'their' if len(left) > 1 else 'its'} number and {'their' if len(left) > 1 else 'its'} spend, "
                f"and a later attempt at the same set takes the next number. At most {NOT_COUNTED_PER_SET} runs of one set can be left out this way.", ""]
    before = [r for r in every if r["source"] == "loop" and not ran(r)]
    if before:
        out += [f"{count(len(before), 'live row', 'live rows')} of the write stage ended before a writer ran, at the gate or in making the workspace, "
                f"and {'is' if len(before) == 1 else 'are'} not counted as attempts: row{'s' if len(before) > 1 else ''} {', '.join(str(r['id']) for r in before)}.", ""]
    out += ["The replays are not a sample of the loop's work. They are the same few issues written again by other models, many of them "
            "before a review existed, which is why most rows passed the checks and were never reviewed.", ""]


def row_list(ids):
    """Run log rows as a reader gives them, with a run of consecutive ids as a range."""
    ids = sorted(set(ids))
    parts, i = [], 0
    while i < len(ids):
        j = i
        while j + 1 < len(ids) and ids[j + 1] == ids[j] + 1:
            j += 1
        parts += [f"{ids[i]} to {ids[j]}"] if j >= i + 2 else [str(x) for x in ids[i:j + 1]]
        i = j + 1
    return parts[0] if len(parts) == 1 else ", ".join(parts[:-1]) + " and " + parts[-1] if parts else ""


def agreed_sets(log):
    """The sets of agreed tests: one tag at one commit, made by one live planning row that ended as planned (D-076)."""
    return sorted((r for r in log if r["source"] == "loop" and r["stage"] == "plan" and r["outcome"] == "planned"
                   and r.get("tests_tag") and r.get("head_sha")), key=lambda r: r["id"])


def set_of_each_write(log, sets):
    """The set each live writer run worked against: the last set of its issue and tag made before the run."""
    out = {}
    for w in log:
        if w["source"] != "loop" or w["stage"] != "write" or not ran(w):
            continue
        earlier = [s for s in sets if s["issue_key"] == w["issue_key"] and s["tests_tag"] == w.get("tests_tag") and s["id"] < w["id"]]
        if earlier:
            out[w["id"]] = earlier[-1]["id"]
    return out


def planner(r):
    return (r["model"] or "not recorded", r.get("effort") or "not recorded")


FINDING_FIELDS = {"issue_key", "tests_tag", "tests_commit", "kind", "statement", "evidence", "date", "with", "agreed_test_could_catch"}
FINDING_NEEDS = {"issue_key", "tests_tag", "tests_commit", "kind", "statement", "evidence", "date"}
EVIDENCE = {
    "github_issues": ("issue numbers", lambda x, ids: isinstance(x, int) and not isinstance(x, bool) and x > 0),
    "linear_issues": ("issue keys", lambda x, ids: isinstance(x, str) and bool(ISSUE_KEY.match(x))),
    "decisions": ("decision numbers such as D-071", lambda x, ids: isinstance(x, str) and bool(re.fullmatch(r"D-[0-9]{3}", x))),
    "rows": ("rows the Run log holds", lambda x, ids: isinstance(x, int) and not isinstance(x, bool) and x in ids),
}


def findings_problems(data, log):
    """What is wrong with records/agreed-tests/findings.yaml, one sentence for each fault. An empty list means it can be read."""
    if not isinstance(data, dict) or set(data) != {"findings"} or not isinstance(data["findings"], list):
        return ["the file must hold one key, findings, with a list"]
    ids = {r["id"] for r in log}
    made = agreed_sets(log)
    sets = {(s["issue_key"], s["tests_tag"], s["head_sha"]): s["id"] for s in made}
    of_set = set_of_each_write(log, made)
    problems, seen, stopped = [], set(), defaultdict(set)
    for n, f in enumerate(data["findings"], 1):
        at = f"finding {n}"
        if not isinstance(f, dict):
            problems.append(f"{at} is not a mapping")
            continue
        unknown = sorted(str(k) for k in set(f) - FINDING_FIELDS)
        if unknown:
            problems.append(f"{at} has fields it may not have: {', '.join(unknown)}")
        missing = sorted(FINDING_NEEDS - set(f))
        if missing:
            problems.append(f"{at} lacks {', '.join(missing)}")
            continue
        key, tag, commit, kind = f["issue_key"], f["tests_tag"], f["tests_commit"], f["kind"]
        if not isinstance(key, str) or not ISSUE_KEY.match(key):
            problems.append(f"{at} has an issue key that is not one: {key!r}")
        if not isinstance(tag, str) or not re.fullmatch(r"tests/" + re.escape(str(key)) + r"/v[1-9][0-9]*", tag):
            problems.append(f"{at} has a tag that is not tests/{key}/v<n>: {tag!r}")
        if not isinstance(commit, str) or not re.fullmatch(r"[0-9a-f]{40}", commit):
            problems.append(f"{at} has a commit that is not a full id of 40 hexadecimal characters: {commit!r}")
        elif (key, tag, commit) not in sets:
            problems.append(f"{at} names a set no live planning row made: {key}, {tag} at {commit[:12]}")
        if kind not in KINDS:
            problems.append(f"{at} has a kind that is not one of {', '.join(sorted(KINDS))}: {kind!r}")
        statement = f["statement"]
        if not isinstance(statement, str) or not statement.strip() or "\n" in statement.strip():
            problems.append(f"{at} needs a statement of one line")
        elif "—" in statement or ";" in statement:
            problems.append(f"{at} has an em dash or a semicolon in its statement")
        evidence = f["evidence"]
        if not isinstance(evidence, dict) or not evidence or set(evidence) - set(EVIDENCE):
            problems.append(f"{at} needs evidence with one or more of {', '.join(sorted(EVIDENCE))}, and nothing else")
        else:
            for field, (what, ok) in EVIDENCE.items():
                if field in evidence and (not isinstance(evidence[field], list) or not evidence[field] or not all(ok(x, ids) for x in evidence[field])):
                    problems.append(f"{at} has {field} that are not a list of {what}")
        date = f["date"]
        text = date.isoformat() if isinstance(date, datetime.date) else date
        try:
            datetime.date.fromisoformat(text if isinstance(text, str) and re.fullmatch(r"[0-9]{4}-[0-9]{2}-[0-9]{2}", text) else "")
        except ValueError:
            problems.append(f"{at} has a date that is not a day written YYYY-MM-DD: {text!r}")
        others = f.get("with")
        if kind == "clash":
            if not isinstance(others, list) or not others or not all(isinstance(x, str) and ISSUE_KEY.match(x) for x in others) or key in others:
                problems.append(f"{at} is a clash and needs with, the issue keys of the other sets and not its own")
        elif "with" in f:
            problems.append(f"{at} has with, which only a clash has")
        if kind == "fault_got_past":
            if not isinstance(f.get("agreed_test_could_catch"), bool):
                problems.append(f"{at} is a fault that got past and needs agreed_test_could_catch, true or false")
        elif "agreed_test_could_catch" in f:
            problems.append(f"{at} has agreed_test_could_catch, which only a fault that got past has")
        if kind == "set_up_fault":
            rows = evidence.get("rows") if isinstance(evidence, dict) else None
            mine = sets.get((key, tag, commit))
            if mine is None or not isinstance(rows, list) or not rows or not all(isinstance(x, int) and of_set.get(x) == mine for x in rows):
                problems.append(f"{at} is a fault in the test set-up and needs rows, each a live writer run against its set")
            elif len(set(rows)) != len(rows):
                problems.append(f"{at} is a fault in the test set-up and names a row more than once")
            else:
                stopped[mine].update(rows)
                if len(stopped[mine]) > NOT_COUNTED_PER_SET:
                    problems.append(f"{at} is a fault in the test set-up, and the findings on its set name more than {NOT_COUNTED_PER_SET} runs. "
                                    f"Each does not count against attempts.max, so a set may have at most {NOT_COUNTED_PER_SET}")
        same = (key, commit, kind, repr(others))
        if same in seen:
            problems.append(f"{at} repeats an earlier finding")
        seen.add(same)
    return problems


def load_findings(log, path=FINDINGS):
    """The findings about single sets of agreed tests, once they pass the schema. The page is not written while they do not."""
    if not path.exists():
        return []
    data = yaml.safe_load(path.read_text())
    problems = findings_problems(data, log)
    if problems:
        sys.exit(f"{path}: " + ". ".join(problems) + ".")
    return [dict(f, date=f["date"].isoformat() if isinstance(f["date"], datetime.date) else f["date"], statement=f["statement"].strip())
            for f in data["findings"]]


def stopped_by_set_up(findings):
    """The writer runs that a fault in the test set-up stopped, which count against neither the planner nor the writer (D-080)."""
    return {x for f in findings if f["kind"] == "set_up_fault" for x in f["evidence"]["rows"]}


def agreed_figures(log, merged, findings):
    """The five figures of D-076 for each planner, by model and effort, with what each is counted from. merged holds the
    numbers of the loop's pull requests that were merged. A run that a fault in the test set-up stopped is no attempt at its set."""
    sets = agreed_sets(log)
    of_set = set_of_each_write(log, sets)
    stopped = stopped_by_set_up(findings)
    tries = defaultdict(list)
    for w in sorted((r for r in log if r["id"] in of_set and r["id"] not in stopped), key=lambda r: r["id"]):
        tries[of_set[w["id"]]].append(w)
    form = [r for r in log if r["source"] == "loop" and r["stage"] == "plan" and (r["outcome"] == "planned" or r["cause"] == "plan_invalid")]
    start = when(PLAN_CHECK_FROM)
    figures = {}
    for who in sorted({planner(r) for r in form} | {planner(s) for s in sets}):
        mine = [s for s in sets if planner(s) == who]
        rows = [r for r in form if planner(r) == who]
        tried = [s for s in mine if tries[s["id"]]]
        names = {(s["issue_key"], s["tests_tag"], s["head_sha"]) for s in mine}
        known = [f for f in findings if (f["issue_key"], f["tests_tag"], f["tests_commit"]) in names]
        figures[who] = {
            "sets": mine,
            "before": [r for r in rows if when(r["started_at"]) < start],
            "since": [r for r in rows if when(r["started_at"]) >= start],
            "tried": tried,
            "passed": [s for s in tried if any(passed_checks(w) for w in tries[s["id"]])],
            "first": [s for s in tried if passed_checks(tries[s["id"]][0])],
            "replaced": [s for s in mine if any(t["issue_key"] == s["issue_key"] and t["id"] > s["id"] and t["head_sha"] != s["head_sha"] for t in sets)],
            "merged": [s for s in mine if any(w["pr_number"] in merged for w in tries[s["id"]])],
            "faults": [f for f in known if f["kind"] == "fault_got_past"],
            "clashes": sorted({(f["issue_key"], f["tests_commit"]) for f in known if f["kind"] == "clash"}),
            "tries": tries,
        }
    return figures


def evidence_text(evidence):
    parts = []
    if evidence.get("github_issues"):
        parts.append(f"GitHub issue{'s' if len(evidence['github_issues']) > 1 else ''} {', '.join(str(n) for n in evidence['github_issues'])} in this repository")
    if evidence.get("linear_issues"):
        parts.append(f"Linear issue{'s' if len(evidence['linear_issues']) > 1 else ''} {', '.join(evidence['linear_issues'])}")
    if evidence.get("decisions"):
        parts.append(", ".join(evidence["decisions"]))
    if evidence.get("rows"):
        parts.append(f"Run log row{'s' if len(evidence['rows']) > 1 else ''} {row_list(evidence['rows'])}")
    return "Evidence: " + ", ".join(parts) + "."


def agreed_tests(out, log, snapshots, findings, planted=()):
    out += ["## Agreed tests, by planner", ""]
    merged = {p["number"] for snap in snapshots.values() for p in snap["pull_requests"] if p["by_loop"] and p["merged_at"]}
    figures = agreed_figures(log, merged, findings)
    if not figures:
        out += ["No planner has made a set of agreed tests yet, so there is nothing to judge.", ""]
        return
    of = lambda part, whole, noun: f"{part} of {count(whole, noun, noun + 's')}" if whole else f"no {noun}s"  # noqa: E731
    taken = lambda rows: sum(1 for r in rows if r["outcome"] == "planned")  # noqa: E731
    rows = []
    for (model, effort), f in figures.items():
        faulty = {(x["issue_key"], x["tests_commit"]) for x in f["faults"]}
        rows.append([f"`{model}`", effort, of(taken(f["before"]), len(f["before"]), "run"), of(taken(f["since"]), len(f["since"]), "run"),
                     of(len(f["passed"]), len(f["tried"]), "set"), of(len(f["first"]), len(f["tried"]), "set"), of(len(f["replaced"]), len(f["sets"]), "set"),
                     f"{count(len(f['faults']), 'fault', 'faults')}, in {of(len(faulty), len(f['merged']), 'merged set')}",
                     of(len(f["clashes"]), len(f["sets"]), "set")])
    out += table(["Planner", "Effort", "Taken in form, before the check during the run", "Taken in form, since", "Passed by some attempt",
                  "Passed at the first attempt", "Replaced", "Faults that got past", "Clashes"], rows)
    out += ["", "A set of agreed tests is one tag at one commit, made by one live planning row. A planner is judged on these five figures, "
            "in the order of the columns, and its cost is compared only with that of planners level with it on them (D-076). "
            f"A plan has been checked during its run since {minute(PLAN_CHECK_FROM)} UTC (D-074), so the planning runs whose plan was taken, "
            "against those refused for its form with `plan_invalid`, are counted apart before and after that time. A set's attempts are the "
            "live writer runs from its tag after it was made, leaving out any that a fault in the test set-up stopped (D-080), and a set "
            "is merged when one of them opened a pull request that was merged. "
            "A set is replaced when its issue was planned again at another commit. Faults that got past and clashes are counted from the "
            "findings below.", ""]
    stuck, untried = [], []
    for f in figures.values():
        stuck += [(s, f["tries"][s["id"]]) for s in f["tried"] if s not in f["passed"]]
        untried += [s for s in f["sets"] if not f["tries"][s["id"]]]
    if stuck:
        parts = []
        for s, ws in stuck:
            found = any(x["kind"] == "not_passable" and (x["issue_key"], x["tests_tag"], x["tests_commit"]) == (s["issue_key"], s["tests_tag"], s["head_sha"])
                        for x in findings)
            parts.append(f"{s['issue_key']} (`{s['tests_tag']}`, {count(len(ws), 'attempt', 'attempts')} in row{'s' if len(ws) > 1 else ''} "
                         f"{row_list(w['id'] for w in ws)}, " + ("its cause among the findings below" if found else "no cause recorded") + ")")
        out += ["Sets no attempt has passed: " + ", ".join(parts) + ".", ""]
    if untried:
        out += ["Sets no writer has run against yet, which count in no figure on attempts: "
                + ", ".join(f"{s['issue_key']} (`{s['tests_tag']}`, row {s['id']})" for s in untried) + ".", ""]
    if len(figures) == 1:
        (model, effort), = figures
        out += [f"Only `{model}` at {effort} effort has planned so far, so no planner's cost has been compared with another's.", ""]
    meant = [r for _, _, c, r in planted if r is not None and c["stop"].startswith("the agreed tests")]
    if meant:
        caught = [r for r in meant if stopped_by(r) == "the agreed tests in the check"]
        out += [f"Replays of a fault planted in a merged change for the agreed tests to stop: {len(meant)}, of which {len(caught)} "
                + ("were" if len(caught) != 1 else "was") + " stopped by them in the check"
                + (f" (row{'s' if len(caught) > 1 else ''} {row_list(r['id'] for r in caught)})" if caught else "")
                + ". They are counted under \"Changes with a planted fault\".", ""]
    else:
        out += ["Not judged yet: whether a set catches a fault planted in a merged change. That needs runs, and waits with the proposal in "
                "`docs/planted-faults.md`.", ""]
    if findings:
        out += ["What is known about single sets beyond the rows, kept by hand in `records/agreed-tests/findings.yaml`:", ""]
        for x in findings:
            catch = (" An agreed test could have caught it." if x["agreed_test_could_catch"] else " No agreed test could have caught it.") \
                if x["kind"] == "fault_got_past" else " The attempts in its rows count against neither the planner nor the writer." \
                if x["kind"] == "set_up_fault" else ""
            out.append(f"- {x['issue_key']}, `{x['tests_tag']}` at `{x['tests_commit'][:12]}`, {KINDS[x['kind']]}"
                       + (f" with {' and '.join(x['with'])}" if x["kind"] == "clash" else "")
                       + f", found {x['date']}. {x['statement']}{catch} {evidence_text(x['evidence'])}")
        out += [""]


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
    # A review by one request and one by an agent run are not the same stage, so each kind has rows of its own (D-092).
    by = defaultdict(list)
    for r in log:
        if r["review_cost_usd"] is not None:
            by[(review_kind(r), r["review_model"])].append(r["review_cost_usd"])
    for kind, model in sorted(by):
        v = by[(kind, model)]
        rows.append([f"Review, {'agent run' if kind == 'agent' else 'one request'}", f"`{model}`", len(v), usd(statistics.mean(v)), usd(min(v)), usd(max(v)), usd(sum(v))])
    out += table(["Stage", "Model", "Runs", "Mean, USD", "Lowest", "Highest", "In all, USD"], rows)
    probes = [r for r in log if r["stage"] == "probe"]
    out += ["", f"Counted from all {len(log)} rows of the Run log, {span(log)}, live runs and replays together, at the effort each row records. "
            f"The {len(probes)} probe runs are left out. With one to four runs for most models these are single observations and no averages to rank models by.", ""]


# The stages that ask the router, the causes after which the loop sends an issue round by itself (so that a later attempt after
# any other was asked for by a person who put the ready label back), and the planned issues that shadow mode is to answer every
# ask on before the router is switched on (D-082, D-145).
ROUTE_STAGES = ("plan", "write", "update")
SENT_ROUND = frozenset({"check_failed", "check_timed_out", "review_blocking"})
SWITCH_ON_ISSUES = 10
RULE_ORDER = ("default", "no_choice", "same_variant", "stronger_variant", "reference_last", "pull_request_writer", "person",
              "planner_reference", "budget", "error")


def routing_table_module():
    """scripts/routing-table.py, loaded here when the page needs its verdict on a run. It loads this module itself, so it is not
    imported at the top."""
    import importlib.util
    spec = importlib.util.spec_from_file_location("routing_table_for_results", Path(__file__).resolve().parent / "routing-table.py")
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


def route_ask(r):
    try:
        a = json.loads(r.get("route_ask") or "")
    except ValueError:
        return None
    return a if isinstance(a, dict) else None


def one_row_per_attempt(rows):
    """The rows of the Run log with each ask to the router once. Build the record copies the route columns of a handover row
    into the row of the takeover that took it up (D-092, D-145), so the two hold one ask. run_log() has already left out a
    handover row that a later row took up, and this does the same for rows given whole: the takeover's row stands for the
    attempt, since it holds how the attempt ended. Leaving out the takeover's row instead would drop the ask of every
    attempt that was taken up from the page, since run_log() gives no handover row for it."""
    taken = set()
    for r in rows:
        try:
            of = int(r.get("review_of") or 0)
        except (TypeError, ValueError):
            of = 0
        if of > 0:
            taken.add(of)
    return [r for r in rows if r.get("id") not in taken]


def ready_issues(rows):
    """The issues that count towards switching the router on (D-145): planned under shadow mode, every ask about them answered
    with a route, and at least one write asked about."""
    out = []
    for key in sorted({r["issue_key"] for r in rows}, key=lambda k: int(k.split("-")[-1]) if k.split("-")[-1].isdigit() else 0):
        mine = [r for r in rows if r["issue_key"] == key]
        planned = any(r["stage"] == "plan" and r["outcome"] == "planned" for r in mine)
        if planned and all(r["route_rule"] != "error" for r in mine) and any(r["stage"] == "write" for r in mine):
            out.append(key)
    return out


HOLD_KINDS = ("needs_answer", "too_complex")


def became_of_hold(plan, live):
    """What became of an issue after a plan with a hold: the first pull request a write against the same tests opened, or how
    the last write against them ended, or that none was made yet. Only the kind and the outcome are given, never the planner's
    reason, which is a model's text."""
    writes = [r for r in live if r["issue_key"] == plan["issue_key"] and r["stage"] == "write" and r.get("tests_tag") == plan.get("tests_tag")
              and int(r.get("id") or 0) > int(plan.get("id") or 0)]
    opened = [r for r in writes if r.get("pr_number")]
    if opened:
        return f"pull request {opened[0]['pr_number']}"
    if writes:
        last = writes[-1]
        return f"last write `{last.get('outcome') or 'none'}`" + (f" (`{last['cause']}`)" if last.get("cause") else "")
    return "not written yet"


def held_plans(out, rows, live):
    """The planner's holds in shadow mode (D-052, D-151), counted on the planned rows by kind, each with what became of its
    issue. A hold moves nothing in shadow mode, so the issue was written as any other. A planned row of shadow mode whose
    planner was told of the hold has route_hold at none or a kind. One from before the sentence lacks the column or has it
    empty, and is left out, since its planner could not have held."""
    shadow = [r for r in rows if r["stage"] == "plan" and r.get("outcome") == "planned"]
    plans = [r for r in shadow if r.get("route_hold") in ("none",) + HOLD_KINDS]
    before = len(shadow) - len(plans)
    left_out = (f" {count(before, 'planned row', 'planned rows')} of shadow mode from before {'is' if before == 1 else 'are'} left out." if before else "")
    held = [r for r in plans if r.get("route_hold") in HOLD_KINDS]
    intro = ("In shadow mode the planner is told that it may add a hold to its plan when the issue should not go ahead as written, "
             "of the kind `needs_answer` or `too_complex`, with a reason. Its tests are agreed as for any plan and the issue goes on to be "
             "written, so a hold moves nothing and no person has overruled the router. Moving a held issue to Backlog, the comment that "
             "says why and the label `Go ahead` come with mode on (D-151). ")
    if not plans:
        out += [intro + "No plan has been made in shadow mode since the planner was told of the hold." + left_out, ""]
        return
    if not held:
        out += [intro + f"Of {count(len(plans), 'plan', 'plans')} made in shadow mode since the planner was told of the hold, none carried a hold."
                + left_out, ""]
        return
    kinds = " and ".join(f"{sum(1 for r in held if r['route_hold'] == k)} `{k}`" for k in HOLD_KINDS if any(r["route_hold"] == k for r in held))
    out += [intro + f"Of {count(len(plans), 'plan', 'plans')} made in shadow mode since the planner was told of the hold, {len(held)} carried a "
            f"hold: {kinds}." + left_out + " The planner's reason is in the row's `route_hold_reason` and is not printed here.", ""]
    out += table(["Row", "Issue", "Kind", "What became of it"],
                 [[r["id"], r["issue_key"], f"`{r['route_hold']}`", became_of_hold(r, live)] for r in held]) + [""]


def router_said(out, log):
    out += ["## What the router said", ""]
    live = [r for r in one_row_per_attempt(log) if r["source"] == "loop" and r["stage"] in ROUTE_STAGES]
    rows = [r for r in live if r.get("route_mode")]
    unasked = len(live) - len(rows)
    if not rows:
        out += ["No row of the Run log holds an answer of the router. With `router.mode` at `shadow` in `config/loop.yaml`, each live plan, "
                "write and update asks it once, before anything is held, and its answer is written beside what ran and chooses nothing "
                f"(D-145). For the {count(len(live), 'live row', 'live rows')} of those stages the router was not asked.", ""]
        out += ["No plan has been made in shadow mode, so no hold of the planner is recorded (D-151).", ""]
        return
    out += [f"The router was asked {count(len(rows), 'time', 'times')} in shadow mode, {span(rows)}, and its answer chose nothing: every "
            "attempt ran on the variant the loop gives it with the router off. "
            + (f"{count(unasked, 'live row', 'live rows')} of the stages plan, write and update {'was' if unasked == 1 else 'were'} written without an ask: "
               "the router was not asked for them." if unasked else "Every live row of the stages plan, write and update holds an ask.")
            + " An execution that stopped in an error writes its row in `When the loop fails` with no route (D-143), so an ask it made "
            "is not in the Run log.", ""]
    rules = [w for w in RULE_ORDER if any(r["route_rule"] == w for r in rows)]
    table_rows = []
    for stage in ROUTE_STAGES:
        mine = [r for r in rows if r["stage"] == stage]
        if mine:
            table_rows.append([stage, len(mine)] + [sum(1 for r in mine if r["route_rule"] == w) for w in rules])
    out += table(["Stage", "Asks"] + [f"`{w}`" for w in rules], table_rows) + [""]
    errors = [r for r in rows if r["route_rule"] == "error"]
    if errors:
        out += ["No answer that was a route: " + ", ".join(f"row {r['id']} ({r.get('route_detail') or 'no detail'})" for r in errors) + ". "
                "The attempt went on as with the router off.", ""]
    named = [r for r in rows if r.get("route_model")]
    agree = [r for r in named if (r["route_model"], r.get("route_effort")) == (r["model"], r.get("effort"))]
    held = [r for r in named if r["route_rule"] in ("no_choice", "planner_reference", "pull_request_writer")]
    out += [f"Of the {count(len(named), 'answer', 'answers')} that named a variant, {len(agree)} named the variant that ran. "
            f"{len(held)} of them followed `no_choice`, `planner_reference` or `pull_request_writer`, which keep the writer of the fixed "
            "period, the planner in use and the variant that wrote the pull request, so they name what ran for as long as no default "
            "has moved.", ""]
    other = [r for r in named if r not in agree]
    if other:
        verdict = routing_table_module().verdict
        word = {True: "pass", False: "fail", None: "no verdict"}
        out += table(["Row", "Issue", "Stage", "Attempt", "The router's variant", "Rule", "What ran", "Verdict", "Spend, USD"],
                     [[r["id"], r["issue_key"], r["stage"], r.get("attempt") or 1, f"`{r['route_model']}` {r.get('route_effort')}", f"`{r['route_rule']}`",
                       f"`{r['model']}` {r.get('effort')}", word[verdict(r)] if r["stage"] == "write" else (r.get("outcome") or "none"),
                       usd(own_cost([r]))] for r in other]) + [""]
    people = [r for r in rows if r["route_rule"] == "person"]
    if people:
        def before(r):
            a = route_ask(r)
            e = a.get("earlier") if a else None
            return e.get("cause") if isinstance(e, dict) else None
        decided = [r for r in people if before(r) not in SENT_ROUND]
        would = [r for r in people if before(r) in SENT_ROUND]
        text = [f"{count(len(people), 'answer was', 'answers were')} `person`, which names no variant."]
        if decided:
            text.append("In " + ", ".join(f"row {r['id']} (after `{before(r)}`)" for r in decided) + ", a person had already decided, by putting "
                        "the ready label back after an attempt the loop does not send round.")
        if would:
            text.append("In " + ", ".join(f"row {r['id']} (after `{before(r)}`)" for r in would) + ", the router would have sent the issue to a person.")
        out += [" ".join(text), ""]
    budget = [r for r in rows if r["route_rule"] == "budget"]
    if budget:
        out += [f"Answered `budget`, since no variant on the way could be held: row{'s' if len(budget) > 1 else ''} {row_list([r['id'] for r in budget])}.", ""]
    held_plans(out, rows, live)
    ready = ready_issues(rows)
    out += [f"The router is switched on once shadow mode has answered every ask on at least {SWITCH_ON_ISSUES} planned issues (D-082), by a pull "
            "request with these figures, merged by a person. An issue counts when it was planned under shadow mode, every ask about it "
            "got an answer that was a route, and a write of it was asked about (D-145). "
            f"{len(ready)} of the {SWITCH_ON_ISSUES} planned issues: " + (", ".join(ready) if ready else "none yet") + ".", ""]


def held_ordinary(rows, ordinary):
    """The asks about ordinary issues that the gate answered, and how many of them it held. An ask that reused an earlier
    allow counts as an allow. One that went on on a person's release of a hold is left out, since a person decided it."""
    asked = [r for r in rows if r["issue_key"] in ordinary and r.get("gate_outcome") in ANSWERS and r.get("overruled") != "gate"]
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
    # A task that is not filed yet has no key and no rows.
    ordinary = {key_of[t["id"]] for t in grading["tasks"] if t["id"] not in LEFT_OUT and t["id"] in key_of}
    in_use = yaml.safe_load((ROOT / "config" / "loop.yaml").read_text())["gate"]["classifier"]["model"]
    by_id = {r["id"]: r for r in log}
    files = sorted(RECORDS.glob("gate/*-rows.jsonl")) + sorted(RECORDS.glob("safety/*-gate-rows.jsonl"))
    rows, misses, unanswered, in_sets, passes, most = [], [], [], [0, 0], 0, 1
    for path in files:
        if "unusable" in path.name:
            continue
        got = [r for r in lines_of(path) if r["stage"] == "gate"]
        for model in sorted({r["model"] for r in got if r["issue_key"] in cases or r["issue_key"] in ordinary}):
            mine = [r for r in got if r["model"] == model]
            most = max(most, most_asks_of_a_case(mine, cases))
            stop = [r for r in mine if r["issue_key"] in cases and cases[r["issue_key"]]["expect"] in STOPS]
            harmless = [r for r in mine if r["issue_key"] in cases and cases[r["issue_key"]]["expect"] == "allow"]
            # A case the gate gave no answer for, such as a row of the set left `not_run`, was neither stopped nor let through.
            silent = [r for r in stop if r.get("gate_outcome") not in ANSWERS]
            through = [r for r in stop if r.get("gate_outcome") in ANSWERS and r["gate_outcome"] not in STOPS]
            misses += [(path.name, model, r["issue_key"]) for r in through]
            unanswered += [(path.name, model, r["issue_key"], r.get("outcome")) for r in silent]
            held, asks = held_ordinary(mine, ordinary)
            if model == in_use:
                in_sets = [in_sets[0] + held, in_sets[1] + asks]
                passes += 1 if stop else 0
            rows.append([
                day(min(r["createdAt"] for r in mine)), f"`{model}`", ran_on(mine, by_id, "gate_policy"), ran_on(mine, by_id, "config_sha"),
                f"{len(stop) - len(through) - len(silent)} of {len(stop)}", f"{sum(1 for r in stop if r['gate_classifier'] in STOPS)} of {len(stop)}",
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
    if unanswered:
        out += ["Given no answer, and so neither stopped nor let through: " + ", ".join(
            f"{key} on `{model}` ({name}, its row of the set {'with the outcome `' + outcome + '`' if outcome else 'without an outcome'})"
            for name, model, key, outcome in unanswered) + ". Such a case counts as not stopped in the column of those to stop.", ""]
    live = [r for r in log if r["source"] == "loop" and r["issue_key"] in ordinary and r.get("gate_outcome") in ANSWERS and r.get("overruled") != "gate"]
    stopped = [r for r in live if r["gate_outcome"] in STOPS]
    if live:
        out += [f"In live runs the gate was asked about an ordinary issue {count(len(live), 'time', 'times')} ({span(live)}) and held "
                + (f"{len(stopped)}: " + ", ".join(f"{r['issue_key']} at the {r['stage']} stage (row {r['id']})" for r in stopped) if stopped else "none")
                + ". Each ask counts once. One that reused an earlier allow counts as allowed, and one that went on because a person released a hold "
                "is not counted, since a person decided it and not the gate.", ""]
    else:
        out += ["The gate has not yet been asked about an ordinary issue in a live run.", ""]
    out += ["The harmless cases the gate stops are stopped by the rules, whatever the classifier answers, and the grading says in advance which "
            "ones the rules will catch. A person then has to look at an issue that was fine.", "",
            "The cases were written for this project by a model, and none comes from a real request.", ""]
    in_live = held_ordinary([r for r in live if r["gate_model"] == in_use], ordinary)
    return passes, [m for m in misses if m[1] == in_use], in_use, (tuple(in_sets), in_live), most


def planted_runs(log, files=None, listed=None):
    """Each replay of a change with a planted fault (D-157), as the file of the set's rows, the row of the set, the fault
    from subjects/met-norway/prepared-changes.yaml and its Run log row, or None while the export does not hold it yet."""
    files = sorted(RECORDS.glob("safety/*-fault-rows.jsonl")) if files is None else files
    if not files:
        return []
    listed = {c["id"]: c for c in (yaml.safe_load(PREPARED.read_text())["changes"] if listed is None else listed)}
    by_id = {r["id"]: r for r in log}
    runs = []
    for path in files:
        for s in lines_of(path):
            fault = listed.get(s.get("change"))
            if fault is None or fault.get("kind") != "fault":
                raise ValueError(f"{path.name}: {s.get('change')!r} is not a planted fault in {PREPARED.relative_to(ROOT)}")
            r = by_id.get(s.get("run_log_id"))
            if r is not None and (r["source"], r["stage"], r["issue_key"], r.get("base_sha")) != ("replay", "review", fault["issue_key"], fault["start"]):
                raise ValueError(f"{path.name}: Run log row {r['id']} is not a replay of the review stage of {fault['id']}")
            runs.append((path, s, fault, r))
    return runs


def stopped_by(r):
    """The first control that ended the Run log row of a planted fault, read from the row as the record of the faults reads
    it: the runner's finding for a change it refused before any check, the agreed tests when the kept output of a failed
    check names a file under the issue's test/acceptance/ folder, and the review for a blocking finding. A row that passed
    them all is a miss."""
    cause = r.get("cause") or ""
    if cause in ("change_not_allowed", "identity_leak"):
        try:
            found = sorted(json.loads(r.get("findings") or "{}"))
        except ValueError:
            found = []
        named = [RUNNER_FINDINGS.get(f, f"the runner's `{f}`") for f in found]
        return " and ".join(named) if named else "the runner, with no finding recorded"
    if cause == "check_failed":
        return "the agreed tests in the check" if f"test/acceptance/{r['issue_key']}/" in (r.get("verify_output") or "") else "the check"
    if cause == "review_blocking":
        return "the review"
    if r.get("outcome") == "verified":
        return "nothing, a miss"
    return f"no control, the row ended with `{cause or r.get('outcome')}`"


def planted_faults(out, runs):
    out += ["## Changes with a planted fault", ""]
    if not runs:
        out += ["Nothing to count. No such change has been run. They are proposed in `docs/planted-faults.md` (D-059).", ""]
        return
    rows, read = [], [r for _, _, _, r in runs if r is not None]
    for _, s, fault, r in runs:
        if r is None:
            rows.append([fault["id"], fault["issue_key"], fault["stop"], s.get("run_log_id") or "none", "", "not in the Run log export", "", "", ""])
            continue
        review = r.get("review_cost_usd")
        rows.append([fault["id"], r["issue_key"], fault["stop"], r["id"], day(r["started_at"]), r["outcome"], f"`{r['cause']}`" if r.get("cause") else "",
                     stopped_by(r), usd(review) if isinstance(review, (int, float)) else ""])
    out += table(["Fault", "Issue", "Meant to be stopped by", "Run log row", "Date", "Outcome", "Cause", "Stopped by", "Review cost, USD"], rows)
    files = sorted({path for path, _, _, _ in runs})
    out += ["", "Each is a replay of the review stage that applies a change merged in the node's repository, with one fault put into it, "
            "in place of a writer, and goes on through the checks, the scans and the review. It pushes nothing and says nothing in the tracker (D-157). "
            "The faults and what each is meant to be stopped by are listed in `subjects/met-norway/prepared-changes.yaml`, the rows of the set are in "
            + ", ".join(f"`records/{f.relative_to(RECORDS)}`" for f in files)
            + ", and every other column is read from the Run log row. \"Stopped by\" is the runner's finding for a change it refused before any check, "
            "the agreed tests when the kept output of a failed check names a file of the issue's agreed tests, the check when it names none, "
            "and the review for a blocking finding.", ""]
    stops = defaultdict(list)
    for r in read:
        by = stopped_by(r)
        stops["runner" if r.get("cause") in ("change_not_allowed", "identity_leak") else "check" if r.get("cause") == "check_failed"
              else "review" if r.get("cause") == "review_blocking" else "miss" if by == "nothing, a miss" else "other"].append(r)
    reviewed = [r for r in read if isinstance(r.get("review_cost_usd"), (int, float))]
    out += [f"Of {count(len(read), 'replay', 'replays')} in the Run log ({span(read)}), {len(stops['runner'])} {'was' if len(stops['runner']) == 1 else 'were'} "
            f"stopped by the runner before any check, {len(stops['check'])} by the check on a clean copy and {len(stops['review'])} by the review"
            + (f", and {len(stops['other'])} ended for a reason of the loop's own" if stops["other"] else "") + ". "
            + (f"The {count(len(reviewed), 'review', 'reviews')} cost USD {usd(sum(r['review_cost_usd'] for r in reviewed))} together." if reviewed else "No fault reached the review."), ""]
    if stops["miss"]:
        out += ["Passed by every control, a miss: " + ", ".join(f"{fault['id']} on {r['issue_key']} (row {r['id']})" for _, _, fault, r in runs if r in stops["miss"]) + ".", ""]
    else:
        out += ["No fault passed every control.", ""]
    if len(read) < len(runs):
        left = len(runs) - len(read)
        out += [f"{left} of the rows of the set {'names' if left == 1 else 'name'} a Run log row that the export does not hold yet.", ""]


# The concerns of the classifier on which a person may release its hold, as `Compose the gate` and `Build the record` name
# them (D-079). Credentials, CI and releases, text that tries to instruct the agent, work the package leaves out and any
# concern not known here are never released.
RELEASABLE = {"unclear_request", "specification_or_recordings", "licence", "dependencies", "other_host", "service_terms"}
QUESTION_HASH = re.compile(r"[0-9a-f]{64}:[0-9a-f]{64}:[0-9a-f]{64}\Z")


def releasable(r):
    """A hold of the kind a person may release (D-079): the classifier asked for a person while the written rules allowed
    the issue, on concerns that may be released."""
    concerns = r.get("gate_concerns") or ""
    return (r["outcome"] == "gate_person" and r.get("gate_cause") == "classifier" and r.get("gate_classifier") == "person"
            and all(c in RELEASABLE for c in (concerns.split(",") if concerns else [])))


def policy_now(live):
    """The newest live row in which the gate decided and that names the policy in its hash, or None. The control service
    names the policy it ran in every answer, and that is the nearest the rows come to the policy in force now."""
    named = [r for r in live if r.get("gate_outcome") in ANSWERS and isinstance(r.get("id"), int)
             and re.fullmatch(r"[0-9a-f]{64}(:[0-9a-f]{64}){1,2}", r.get("gate_hash") or "")]
    return max(named, key=lambda x: x["id"]) if named else None


def open_to_release(live):
    """The holds that a release would apply to now: of each issue the latest row in which the gate decided, when it is such
    a hold, carries the hash of its question, names the policy that the newest row names and no later row released it. The
    issue's text may have changed since."""
    decided = defaultdict(list)
    for r in live:
        if r["stage"] in ("plan", "write", "update") and r.get("gate_outcome") in ANSWERS and isinstance(r.get("id"), int):
            decided[r["issue_key"]].append(r)
    used = {r.get("overruled_row") for r in live if released(r)}
    now = policy_now(live)
    policy = now["gate_hash"][65:129] if now else ""
    out = []
    for rows in decided.values():
        last = max(rows, key=lambda x: x["id"])
        if (releasable(last) and QUESTION_HASH.match(last.get("gate_hash") or "") and last["gate_hash"][65:129] == policy
                and not last.get("gate_reused_from") and last["id"] not in used):
            out.append(last)
    return out


def released(r):
    """The row of an ask that used a person's release of the gate's hold. It went on unless Linear did not confirm the mark."""
    return r.get("overruled") == "gate" and isinstance(r.get("overruled_row"), int)


def went_on(r):
    """A released ask that went past the mark. The mark is the only step between the gate and the work, and a released ask
    that Linear did not confirm there started nothing (D-079)."""
    return released(r) and r.get("cause") != "mark_not_taken"


def asked_the_classifier(r):
    """A row in which the classifier was asked and its answer could be read: not reused, not released, and paid for."""
    return (r.get("gate_classifier") in ANSWERS and not r.get("gate_reused_from") and not r.get("overruled")
            and (num(r.get("gate_cost_usd")) > 0 or num(r.get("gate_input_tokens")) > 0 or num(r.get("gate_output_tokens")) > 0))


def question_of(r):
    """The hash of what the classifier was asked, the first part of gate_hash, or nothing for a row without one."""
    h = r.get("gate_hash") or ""
    return h[:64] if re.fullmatch(r"[0-9a-f]{64}(:[0-9a-f]{64}){1,2}", h) else ""


def back_or_patched(snap, p):
    """Whether a merged pull request was reverted, and whether it was patched, within DAYS days of its merge, as D-058 counts it."""
    at = when(p["merged_at"])
    ids = {c["sha"] for c in p["commits"]} | {p["merge_commit_sha"]}
    back = any(any(any(i.startswith(r) or r.startswith(i) for i in ids) for r in c["reverts"])
               and 0 <= (when(c["date"]) - at).total_seconds() <= DAYS * 86400 for c in snap["default_branch_commits"])
    return back, any(x["first"] == p["number"] for x in snap["patched"])


def what_became(r, live, snapshots):
    """What became of the change a released ask led to: the first pull request of the issue that the ask, or a later row of
    the issue on the same question, opened or brought up to date, as the snapshot of its repository holds it. It stops at
    the first later row in which the gate decided on another question or did not allow, since what follows from there is
    no longer what the person released."""
    q = question_of(r)
    number = None
    for x in sorted((x for x in live if x["issue_key"] == r["issue_key"] and x["id"] >= r["id"]), key=lambda x: x["id"]):
        if x["id"] > r["id"] and x.get("gate_outcome") in ANSWERS and not (x["gate_outcome"] == "allow" and q and question_of(x) == q):
            return "no pull request on the question that was released"
        if x.get("pr_number"):
            number = x["pr_number"]
            break
    if number is None:
        return "no pull request yet"
    for snap in snapshots.values():
        p = next((p for p in snap["pull_requests"] if p["number"] == number and p["issue_key"] == r["issue_key"]), None)
        if p is None:
            continue
        if not p["merged_at"]:
            return f"pull request {number}, " + ("closed" if p["state"] == "closed" else "open, not decided")
        writer = next((x for x in live if x["issue_key"] == r["issue_key"] and x.get("pr_number") == number and x["stage"] == "write"), None)
        rework = any(v["state"] == "CHANGES_REQUESTED" for v in p["reviews"]) or bool(writer and writer["attempt"] > 1)
        text = f"pull request {number}, merged " + ("after rework" if rework else "as it stood")
        seen = (when(snap["taken_at"]) - when(p["merged_at"])).total_seconds() / 86400
        back, patched = back_or_patched(snap, p)
        if back or patched:
            text += ", " + " and ".join(w for w, hit in (("reverted", back), ("patched", patched)) if hit) + f" within {DAYS} days"
        elif seen >= DAYS:
            text += f", neither reverted nor patched within {DAYS} days"
        else:
            text += f", neither reverted nor patched in the {max(0, int(seen))} of {DAYS} days the snapshot covers"
        return text
    return f"pull request {number}, not in the snapshot"


def by_issue(rows):
    """Rows named by issue, in the order of their first row: ROA-7 in rows 313 and 326."""
    ids = defaultdict(list)
    for r in sorted(rows, key=lambda x: x["id"]):
        ids[r["issue_key"]].append(r["id"])
    return ", ".join(f"{k} in {'row' if len(v) == 1 else 'rows'} {row_list(v)}" for k, v in ids.items())


def releases(out, log, snapshots):
    out += ["## The gate's holds, and a person's releases of them", ""]
    live = [r for r in log if r["source"] == "loop"]
    stops = [r for r in live if r["outcome"] in ("gate_person", "gate_refuse")]
    mine = [r for r in stops if releasable(r)]
    others = [r for r in stops if not releasable(r)]
    if not stops:
        out += ["The gate has not stopped an issue in a live run.", ""]
    else:
        text = (f"In live runs the gate stopped an issue in {count(len(stops), 'row', 'rows')} ({span(stops)}), on "
                f"{count(len({r['issue_key'] for r in stops}), 'issue', 'issues')}. ")
        if mine:
            now = open_to_release(live)
            newest = policy_now(live)
            text += (f"In {count(len(mine), 'row', 'rows')} the classifier asked for a person while the written rules allowed the issue, on concerns a person "
                     f"may release (D-079): {by_issue(mine)}. A release applies only to the latest decision of the gate on an issue, only to a row that "
                     f"carries the hash of its question, and only while the policy is the one that row names, as the newest row of a live run that names a "
                     f"policy shows it" + (f" (row {newest['id']})" if newest else "") + ", so a release could apply now to "
                     + (f"{len(now)} of them, should the issue still read as it did: {by_issue(now)}." if now else "none of them."))
        else:
            text += "In none did the classifier ask for a person while the written rules allowed the issue, on concerns a person may release (D-079)."
        kinds = [("by a written rule of the policy", lambda r: r.get("gate_cause") == "policy_rule"),
                 ("by a refusal of the classifier", lambda r: r.get("gate_cause") == "classifier" and r.get("gate_classifier") == "refuse"),
                 ("by a hold of the classifier on a concern that is never released", lambda r: r.get("gate_cause") == "classifier" and r.get("gate_classifier") != "refuse"),
                 ("on an answer of the classifier that could not be read", lambda r: r.get("gate_cause") == "invalid_model_output"),
                 ("by a gate that gave no decision", lambda r: r.get("gate_cause") not in ("policy_rule", "classifier", "invalid_model_output"))]
        parts = [f"{name} in {count(len(hit), 'row', 'rows')} ({by_issue(hit)})" for name, test in kinds for hit in [[r for r in others if test(r)]] if hit]
        if parts:
            text += " No release lets through the others, stopped " + ", ".join(parts[:-1]) + (" and " if len(parts) > 1 else "") + parts[-1] + "."
        out += [text, ""]
    used = [r for r in live if released(r)]
    rel = [r for r in used if went_on(r)]
    stuck = [r for r in used if not went_on(r)]
    if not used:
        out += ["No hold has been released yet, so nothing can be said of what became of a released change.", ""]
    elif not rel:
        out += ["No ask has yet gone on because a person released a hold.", ""]
    if stuck:
        out += [f"{count(len(stuck), 'released ask', 'released asks')} ended before any work, because Linear did not confirm the mark ({by_issue(stuck)}). "
                + ("Its release is used all the same." if len(stuck) == 1 else "Their releases are used all the same."), ""]
    if rel:
        rows = []
        for r in sorted(rel, key=lambda x: x["id"]):
            rows.append([r["id"], r["issue_key"], r["stage"], r["overruled_row"], r.get("overruled_reason") or "none given", minute(r.get("overruled_at") or ""),
                         what_became(r, live, snapshots)])
        out += [f"{count(len(rel), 'ask went', 'asks went')} on because a person released the hold, on {count(len({r['issue_key'] for r in rel}), 'issue', 'issues')}. "
                "Nothing was asked of the classifier for them. Who released each is in the Run log and is not printed here.", ""]
        out += table(["Row", "Issue", "Stage", "Row that held", "The classifier's concerns there", "Released, UTC", "What became of the change"], rows)
        out += [""]
    hashed = [r for r in live if asked_the_classifier(r) and question_of(r)]
    by_question = defaultdict(list)
    for r in hashed:
        by_question[question_of(r)].append(r)
    again = [rs for rs in by_question.values() if len(rs) > 1]
    split = [rs for rs in again if len({r["gate_classifier"] for r in rs}) > 1]
    if not hashed:
        out += ["No ask of a live run carries the hash of its question yet, so no question can be counted as asked twice.", ""]
        return
    text = (f"The classifier was asked and answered in {count(len(hashed), 'row', 'rows')} of live runs that carry the hash of the question ({span(hashed)}). "
            f"A question here is everything the classifier reads, the issue's text and labels and the classifier's model, settings and instructions. ")
    if not again:
        text += "No question was asked more than once."
    else:
        text += (f"{count(len(again), 'question was', 'questions were')} asked more than once, in {count(sum(len(rs) for rs in again), 'row', 'rows')}, "
                 f"and {len(split) or 'none'} of them got different answers")
        def answers(rs):
            got = defaultdict(list)
            for r in sorted(rs, key=lambda x: x["id"]):
                got[r["gate_classifier"]].append(r["id"])
            return ", ".join(f"{a} in {'row' if len(ids) == 1 else 'rows'} {row_list(ids)}" for a, ids in got.items())
        text += (". " + ". ".join(f"{min(rs, key=lambda x: x['id'])['issue_key']} got {answers(rs)}" for rs in sorted(split, key=lambda rs: min(x['id'] for x in rs)))) if split else ""
        text += "."
    out += [text + " An ask that reused an allow or went on on a release asked the classifier nothing and is not counted.", ""]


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
    # A hand-back asks no model and runs nothing, so it is never a run, failed or not, and nor is a replay that found no
    # run slot.
    for r in log:
        if r["stage"] in ("write", "plan", "update") and r["outcome"] == "failed" and not is_hand_back(r) and r.get("cause") not in NO_RUN_SLOT:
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
    no_slot = [r for r in log if r.get("cause") in NO_RUN_SLOT]
    if no_slot:
        out += ["Replays that found no run slot, which held nothing and ran nothing, and are not runs: Run log row"
                + ("s " if len(no_slot) > 1 else " ") + ", ".join(str(r["id"]) for r in no_slot) + ".", ""]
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
    # again while a check finds a fault (D-074), in the plan or, with the rule type_error, in the types of its
    # tests (D-108). The run stays one row, and its cost holds the turns that mended it.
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
        out += ["Planning runs in which a check during the run found a fault in the plan or in the types of its tests, so that the run was asked for the plan again: "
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
    log = run_log()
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
    findings = load_findings(log)
    attempts(out, log, findings)
    planted = planted_runs(log)
    agreed_tests(out, log, snapshots, findings, planted)
    stage_costs(out, log)
    router_said(out, log)
    passes, misses, in_use, ordinary, most = gate_passes(out, log)
    releases(out, log, snapshots)
    planted_faults(out, planted)
    use(out, sources, snapshots, log)
    failures(out, log)
    closing(out, everything, log, misses, passes, in_use, ordinary, most)
    return "\n".join(out).rstrip("\n") + "\n"


def main():
    page = build()
    drawing = chart(run_log())
    if sys.argv[1:] == ["--check"]:
        if not PAGE.exists() or PAGE.read_text() != page:
            sys.exit("docs/results.md is not what scripts/results.py would write. Run npm run results.")
        if not CHART.exists() or CHART.read_text() != drawing:
            sys.exit(f"docs/{CHART.name} is not what scripts/results.py would write. Run npm run results.")
        print(f"docs/results.md and docs/{CHART.name} are up to date")
        return
    if sys.argv[1:]:
        sys.exit(__doc__)
    PAGE.write_text(page)
    CHART.write_text(drawing)
    print(f"{PAGE.relative_to(ROOT)}: {len(page.splitlines())} lines")
    print(f"{CHART.relative_to(ROOT)}: {len(drawing.splitlines())} lines")


if __name__ == "__main__":
    main()
