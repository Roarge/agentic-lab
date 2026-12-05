#!/usr/bin/env python3
"""Check config/routing.yaml and write records/routing/table.md, the numbers that come with it.

  scripts/routing-table.py           check the rules and write the record
  scripts/routing-table.py --check   fail when the rules break their schema or the record on disk is not what would be written

The record is never edited by hand. It reads:

  config/routing.yaml                   the rules, checked here, and the record is not written while they fail
  config/seeds.yaml                     the published figure each seed comes from
  config/models.yaml                    which models exist
  config/loop.yaml                      the writer of the fixed period and the planner in use
  records/run-log/rows.jsonl            the Run log, as scripts/replay-set.py log printed it
  records/pull-requests/                the snapshots of pull requests, for the merged changes of the fixed period
  records/agreed-tests/findings.yaml    the sets of agreed tests no change can pass, read and checked by scripts/results.py
  subjects/met-norway/tasks/            the split of each task, by its Linear key

Which runs count in a cell, and what a pass is, are in the header of
config/routing.yaml (D-078). Seeds are shown in a table of their own and
never as results. Nothing here chooses a writer: the router is designed and
not built.
"""
import importlib.util
import json
import math
import re
import statistics
import sys
from collections import Counter, defaultdict
from pathlib import Path

import yaml

HERE = Path(__file__).resolve().parent
spec = importlib.util.spec_from_file_location("results", HERE / "results.py")
results = importlib.util.module_from_spec(spec)
spec.loader.exec_module(results)

ROOT = HERE.parent
ROUTING = ROOT / "config" / "routing.yaml"
SEEDS = ROOT / "config" / "seeds.yaml"
MODELS = ROOT / "config" / "models.yaml"
LOOP = ROOT / "config" / "loop.yaml"
RECORD = ROOT / "records" / "routing" / "table.md"

DIFFICULTIES = ("simple", "medium", "hard")
EFFORTS = {"low", "medium", "high", "xhigh", "max"}
NEXT = {"same_variant", "stronger_variant", "person"}
DECISION = re.compile(r"D-[0-9]{3}\Z")
PERCENT = re.compile(r"\s*([0-9]+(?:\.[0-9]+)?)\s*%")
TOP = {"variants", "admission", "reference", "seeds", "cost", "rule", "training", "escalation", "override", "fixed_period", "planner"}
# Causes that count against the writer, as docs/runbook.md says. A run that ended on one of them failed.
WRITER_CAUSES = {"identity_leak", "letters_not_allowed", "change_not_allowed", "no_change"}
REASONS = (
    ("probe", "Probes"),
    ("held_back", "On held-back issues"),
    ("outside", "Outside the set of thirty"),
    ("untested", "Without agreed tests"),
    ("unplanned", "Without a set or a difficulty"),
    ("set_up", "Stopped by a fault in the test set-up"),
    ("not_passable", "Against tests no change can pass"),
    ("unlisted", "Variant not in the rules"),
    ("no_verdict", "Without a verdict"),
)
BECAUSE = {
    "probe": "it is a probe",
    "held_back": "its issue is held back",
    "outside": "its task is outside the set of thirty",
    "untested": "it had no agreed tests",
    "unplanned": "no set of agreed tests or difficulty is found for it",
    "set_up": "a fault in the test set-up stopped it",
    "not_passable": "it ran against agreed tests that no change can pass",
    "unlisted": "its variant is not in the rules",
    "no_verdict": "it ended without a verdict on its change",
}


def is_int(x):
    return isinstance(x, int) and not isinstance(x, bool)


def is_number(x):
    return isinstance(x, (int, float)) and not isinstance(x, bool)


def key(v):
    return (v["model"], v["effort"])


def name(v):
    return f"`{v[0]}` {v[1]}" if isinstance(v, tuple) else f"`{v['model']}` {v['effort']}"


def benchmark_figure(seeds, model, benchmark):
    """The share the benchmark gives the model, as a fraction, or None when the seeds hold no figure that reads as a percentage."""
    for f in ((seeds.get("models") or {}).get(model) or {}).get("figures") or []:
        if f.get("benchmark") == benchmark:
            m = PERCENT.match(str(f.get("value")))
            if m:
                return float(m.group(1)) / 100, f.get("read")
    return None, None


def variant_problem(v, where, models):
    if not isinstance(v, dict) or set(v) != {"model", "effort"}:
        return f"{where}: a variant is a model and an effort and nothing else"
    if v["model"] not in models:
        return f"{where}: {v['model']} is not a model in config/models.yaml"
    if v["effort"] not in EFFORTS:
        return f"{where}: effort {v['effort']!r} is not one of {', '.join(sorted(EFFORTS))}"
    return None


def problems(routing, models, loop, seeds):
    """What is wrong with config/routing.yaml, against the models, the loop's configuration and the seeds. Empty when nothing is."""
    if not isinstance(routing, dict):
        return ["config/routing.yaml is not a mapping"]
    out = []
    for k in sorted(set(routing) - TOP):
        out.append(f"{k}: not a part of the rules")
    for k in sorted(TOP - set(routing)):
        out.append(f"{k}: missing")
    if out:
        return out

    variants = routing["variants"]
    if not isinstance(variants, list) or not variants:
        return ["variants: a list of at least one variant"]
    listed = []
    for i, v in enumerate(variants):
        p = variant_problem(v, f"variants[{i}]", models)
        if p:
            out.append(p)
        elif key(v) in listed:
            out.append(f"variants[{i}]: {v['model']} at {v['effort']} is listed twice")
        else:
            listed.append(key(v))
    if out:
        return out
    listed_models = {m for m, _ in listed}

    admission = routing["admission"]
    held = set()
    if not isinstance(admission, dict) or set(admission) != {"held_out"} or not isinstance(admission["held_out"], list):
        out.append("admission: held_out, a list, and nothing else")
    else:
        for i, h in enumerate(admission["held_out"]):
            if not isinstance(h, dict) or set(h) != {"model", "decision"}:
                out.append(f"admission.held_out[{i}]: a model and the decision that holds it out")
            elif h["model"] not in listed_models:
                out.append(f"admission.held_out[{i}]: {h['model']} is not a model of the variants")
            elif not isinstance(h["decision"], str) or not DECISION.match(h["decision"]):
                out.append(f"admission.held_out[{i}]: the decision is named as D-nnn")
            else:
                held.add(h["model"])

    p = variant_problem(routing["reference"], "reference", models)
    if p:
        out.append(p)
    elif key(routing["reference"]) not in listed:
        out.append("reference: not one of the variants")
    elif routing["reference"]["model"] in held:
        out.append("reference: its model is held out")

    s = routing["seeds"]
    if not isinstance(s, dict) or set(s) != {"benchmark", "weight_runs", "failure_share", "without_seed"}:
        out.append("seeds: benchmark, weight_runs, failure_share and without_seed, and nothing else")
    else:
        if not is_int(s["weight_runs"]) or s["weight_runs"] < 0:
            out.append("seeds.weight_runs: a whole number of runs, 0 or more")
        share = s["failure_share"]
        if not isinstance(share, dict) or set(share) != set(DIFFICULTIES):
            out.append(f"seeds.failure_share: one factor for each of {', '.join(DIFFICULTIES)}")
        elif any(not is_number(share[d]) or not 0 <= share[d] <= 1 for d in DIFFICULTIES):
            out.append("seeds.failure_share: each factor from 0 to 1")
        without = s["without_seed"]
        if not isinstance(without, list) or any(m not in listed_models for m in without):
            out.append("seeds.without_seed: a list of models of the variants")
        else:
            for m in sorted(listed_models - set(without)):
                if benchmark_figure(seeds, m, s["benchmark"])[0] is None:
                    out.append(f"seeds: {m} has no {s['benchmark']} figure in config/seeds.yaml and is not under without_seed")

    c = routing["cost"]
    if not isinstance(c, dict) or set(c) != {"includes", "time_usd_per_hour"}:
        out.append("cost: includes and time_usd_per_hour, and nothing else")
    else:
        if c["includes"] != ["writer", "review"]:
            out.append("cost.includes: an attempt costs the writer's run and its review, [writer, review]")
        if not is_number(c["time_usd_per_hour"]) or c["time_usd_per_hour"] < 0:
            out.append("cost.time_usd_per_hour: a price, 0 or more")

    r = routing["rule"]
    minimum = None
    if not isinstance(r, dict) or set(r) != {"confidence", "margin", "minimum_runs"}:
        out.append("rule: confidence, margin and minimum_runs, and nothing else")
    else:
        if not is_number(r["confidence"]) or not 0 < r["confidence"] < 1:
            out.append("rule.confidence: above 0 and below 1")
        if not is_number(r["margin"]) or not 0 <= r["margin"] < 1:
            out.append("rule.margin: from 0 to below 1")
        if not is_int(r["minimum_runs"]) or r["minimum_runs"] < 1:
            out.append("rule.minimum_runs: a whole number of runs, 1 or more")
        else:
            minimum = r["minimum_runs"]

    t = routing["training"]
    if not isinstance(t, dict) or set(t) != {"maximum_runs_per_cell", "waits_for"}:
        out.append("training: maximum_runs_per_cell and waits_for, and nothing else")
    else:
        if not is_int(t["maximum_runs_per_cell"]) or (minimum and t["maximum_runs_per_cell"] < minimum):
            out.append("training.maximum_runs_per_cell: a whole number of runs, at least rule.minimum_runs")
        if t["waits_for"] is not None and (not isinstance(t["waits_for"], str) or not DECISION.match(t["waits_for"])):
            out.append("training.waits_for: the decision training waits for, as D-nnn, or null once it waits for none")

    e = routing["escalation"]
    for old in ("maximum_attempts", "maximum_rework_rounds"):
        if isinstance(e, dict) and old in e:
            out.append(f"escalation.{old}: attempts.max in config/loop.yaml is the one limit, and every attempt starts from the agreed tests (D-069)")
    steps = {"check_failed", "check_timed_out", "review_blocking", "review_weakened_check", "last_attempt"}
    if not isinstance(e, dict) or set(e) - {"maximum_attempts", "maximum_rework_rounds"} != steps:
        out.append(f"escalation: {', '.join(sorted(steps))}, and nothing else")
    else:
        for cause in ("check_failed", "check_timed_out"):
            if e[cause] not in NEXT:
                out.append(f"escalation.{cause}: one of {', '.join(sorted(NEXT))}")
        b = e["review_blocking"]
        if not isinstance(b, dict) or set(b) != {"same_author", "stronger_author", "none"} or any(x not in NEXT for x in b.values()):
            out.append(f"escalation.review_blocking: same_author, stronger_author and none, each one of {', '.join(sorted(NEXT))}")
        if e["review_weakened_check"] != "person":
            out.append("escalation.review_weakened_check: person, since such a change goes to a person (D-077)")
        if e["last_attempt"] != "reference":
            out.append("escalation.last_attempt: reference")

    o = routing["override"]
    if not isinstance(o, dict) or set(o) != {"allowed"} or not isinstance(o["allowed"], bool):
        out.append("override: allowed, true or false, and nothing else")

    f = routing["fixed_period"]
    if not isinstance(f, dict) or set(f) != {"merged_changes", "writer"}:
        out.append("fixed_period: merged_changes and writer, and nothing else")
    else:
        if not is_int(f["merged_changes"]) or f["merged_changes"] < 1:
            out.append("fixed_period.merged_changes: a whole number of changes, 1 or more")
        p = variant_problem(f["writer"], "fixed_period.writer", models)
        if p:
            out.append(p)
        elif f["writer"]["model"] != (loop.get("without_router") or {}).get("writer_model"):
            out.append("fixed_period.writer: not the writer under without_router in config/loop.yaml")
        elif key(f["writer"]) not in listed:
            out.append("fixed_period.writer: not one of the variants")

    pl = routing["planner"]
    if not isinstance(pl, dict) or set(pl) != {"reference", "includes"}:
        out.append("planner: reference and includes, and nothing else")
    else:
        p = variant_problem(pl["reference"], "planner.reference", models)
        if p:
            out.append(p)
        elif key(pl["reference"]) != ((loop.get("planner") or {}).get("model"), (loop.get("planner") or {}).get("effort")):
            out.append("planner.reference: not the planner in config/loop.yaml")
        if pl["includes"] != ["planner"]:
            out.append("planner.includes: a plan costs the planning run, [planner]")
    return out


def lower_bound(passes, runs, confidence):
    """The exact one-sided binomial lower bound on a pass rate: the rate at which as many passes or more come up with
    probability 1 - confidence. With no failures it is (1 - confidence) to the power 1/runs."""
    if runs == 0 or passes == 0:
        return 0.0
    if passes == runs:
        return (1 - confidence) ** (1 / runs)
    tail = lambda p: sum(math.comb(runs, k) * p ** k * (1 - p) ** (runs - k) for k in range(passes, runs + 1))
    lo, hi = 0.0, 1.0
    for _ in range(100):
        mid = (lo + hi) / 2
        lo, hi = (mid, hi) if tail(mid) < 1 - confidence else (lo, mid)
    return lo


def verdict(r):
    """True for a pass, False for a fail, None for a run that ended without a verdict on its change."""
    exit_code = r.get("verify_exit")
    if r.get("cause") in ("check_failed", "check_timed_out") or exit_code not in (None, "", 0):
        return False
    if r.get("review_outcome") == "fail" or r.get("ci_conclusion") not in (None, "", "success") or r.get("cause") in WRITER_CAUSES:
        return False
    if exit_code == 0 and r.get("review_outcome") == "pass":
        return True
    return None


def split_of_each_issue():
    grading = yaml.safe_load((results.TASKS / "grading.yaml").read_text())
    keys = yaml.safe_load((results.TASKS / "linear.yaml").read_text())["issues"]
    key_of = {i: (k if isinstance(k, str) else k["key"]) for i, k in keys.items()}
    return {key_of[t["id"]]: t["split"] for t in grading["tasks"] if t["id"] in key_of}


def difficulty(plan_row):
    try:
        d = json.loads(plan_row.get("plan") or "")
    except (TypeError, ValueError):
        return None
    return d.get("difficulty") if isinstance(d, dict) and d.get("difficulty") in DIFFICULTIES else None


def sort_runs(log, split, variants, findings=()):
    """Each writer run that ran, with the reason it is left out of the table or, when it counts, its cell, verdict and cost.
    A run against a set of agreed tests that a finding marks not passable is left out: its failures are the planner's (D-076).
    So is a run that a fault in the test set-up stopped, which is neither the writer's failure nor the planner's (D-080)."""
    sets = results.agreed_sets(log)
    blocked = {(f["issue_key"], f["tests_tag"], f["tests_commit"]) for f in findings if f["kind"] == "not_passable"}
    stopped = results.stopped_by_set_up(findings)
    out = []
    for r in sorted(log, key=lambda r: r["id"]):
        if r["stage"] != "write" or not results.ran(r):
            continue
        run = {"row": r, "reason": None}
        where = split.get(r["issue_key"])
        mine = [s for s in sets if s["issue_key"] == r["issue_key"] and s["tests_tag"] == r.get("tests_tag")
                and s["head_sha"] == r.get("base_sha") and s["id"] < r["id"]]
        level = difficulty(mine[-1]) if mine else None
        if r["source"] not in ("loop", "replay"):
            run["reason"] = "probe"
        elif where == "held_back":
            run["reason"] = "held_back"
        elif where != "calibration":
            run["reason"] = "outside"
        elif not r.get("tests_tag"):
            run["reason"] = "untested"
        elif level is None:
            run["reason"] = "unplanned"
        elif r["id"] in stopped:
            run["reason"] = "set_up"
        elif (mine[-1]["issue_key"], mine[-1]["tests_tag"], mine[-1]["head_sha"]) in blocked:
            run["reason"] = "not_passable"
        elif (r["model"], r.get("effort")) not in variants:
            run["reason"] = "unlisted"
        elif verdict(r) is None:
            run["reason"] = "no_verdict"
        else:
            run.update(cell=(level, (r["model"], r["effort"])), passed=verdict(r),
                       cost=results.num(r["cost_usd"]) + results.num(r.get("review_cost_usd")))
        out.append(run)
    return out


def seed_pass(routing, seeds, model, level):
    s = routing["seeds"]
    if model in s["without_seed"]:
        return None
    figure, _ = benchmark_figure(seeds, model, s["benchmark"])
    return 1 - s["failure_share"][level] * (1 - figure)


def cells(runs):
    out = defaultdict(list)
    for run in runs:
        if run["reason"] is None:
            out[run["cell"]].append(run)
    return out


def estimate(seed, weight, passes, n):
    if seed is None:
        return passes / n if n else None
    return (weight * seed + passes) / (weight + n)


def rate(x):
    return "none" if x is None else f"{x:.3f}"


def build(routing, seeds, loop, log, split, snapshots, findings=()):
    variants = [key(v) for v in routing["variants"]]
    held = {h["model"] for h in routing["admission"]["held_out"]}
    s = routing["seeds"]
    rule = routing["rule"]
    conf, margin, minimum = rule["confidence"], rule["margin"], rule["minimum_runs"]
    ref = key(routing["reference"])
    writer = key(routing["fixed_period"]["writer"])
    runs = sort_runs(log, split, set(variants), findings)
    by_cell = cells(runs)
    last = max(log, key=lambda r: r["id"])

    out = [
        "# The routing table and the runs behind it", "",
        "Written by `scripts/routing-table.py` from `config/routing.yaml`, `config/seeds.yaml`, `config/loop.yaml`, the Run log and the "
        "split of each task in `subjects/met-norway/tasks/grading.yaml`, and checked in CI. It is never edited by hand. The rules are "
        "designed and not built: no router reads them, and no figure here chose a writer. D-030 and D-078 in `docs/decisions.md` give "
        "the reasoning.", "",
        f"The Run log holds {len(log)} rows, {results.span(log)}. The last is row {last['id']}, started at {results.minute(last['started_at'])} UTC. "
        "All costs are in US dollars as the egress proxy and the model's API reported them.", "",
    ]

    out += ["## Which writer runs count", ""]
    out += ["A writer run is a row of the stage `write` with a cost or a run id. It counts in the table when it comes from a live run or a "
            "replay, has agreed tests that a change can pass, is on a calibration issue, and ended with a verdict on its change. A run that misses more than one "
            "of these is put under the first column that fits it, from the left.", ""]
    used = [(r, label) for r, label in REASONS if any(run["reason"] == r for run in runs) or r in ("held_back", "outside", "untested", "no_verdict")]
    rows = []
    for source in ("loop", "replay", "probe"):
        mine = [run for run in runs if run["row"]["source"] == source]
        rows.append([{"loop": "Live", "replay": "Replay", "probe": "Probe"}[source], len(mine)]
                    + [sum(1 for run in mine if run["reason"] == r) for r, _ in used]
                    + [sum(1 for run in mine if run["reason"] is None)])
    out += results.table(["Source", "Writer runs"] + [label for _, label in used] + ["Counted"], rows) + [""]
    live = [run for run in runs if run["row"]["source"] == "loop"]
    parts = []
    for reason, said in (("held_back", "held-back issues"), ("outside", "tasks outside the set of thirty")):
        mine = [run["row"] for run in live if run["reason"] == reason]
        if mine:
            issues = sorted({r["issue_key"] for r in mine}, key=lambda k: int(k.split("-")[1]))
            parts.append(f"{len(mine)} {'' if parts else ('is ' if len(mine) == 1 else 'are ')}on {said} (rows {results.row_list([r['id'] for r in mine])}, on {and_list(issues)})")
    if parts:
        out += [f"Of the {len(live)} live writer runs, {' and '.join(parts)}. None of them sets the table.", ""]
    untested = [run["row"]["id"] for run in runs if run["reason"] == "untested"]
    if untested:
        out += [f"Without agreed tests, on calibration issues: rows {results.row_list(untested)}.", ""]
    unpassable = [run["row"] for run in runs if run["reason"] == "not_passable"]
    if unpassable:
        by_set = defaultdict(list)
        for r in unpassable:
            by_set[(r["issue_key"], r["tests_tag"])].append(r["id"])
        issues = {(f["issue_key"], f["tests_tag"]): (f.get("evidence") or {}).get("github_issues") or [] for f in findings if f["kind"] == "not_passable"}
        out += ["Against agreed tests that `records/agreed-tests/findings.yaml` marks as not passable, whose failures D-076 counts against the "
                "planner: " + and_list(f"rows {results.row_list(ids)} on `{tag}`" + (" (GitHub issue " + and_list(str(n) for n in issues.get((key_, tag), [])) + ")"
                                                                                     if issues.get((key_, tag)) else "")
                                      for (key_, tag), ids in sorted(by_set.items())) + ".", ""]
    stopped = [run["row"] for run in runs if run["reason"] == "set_up"]
    if stopped:
        by_set = defaultdict(list)
        for r in stopped:
            by_set[r["tests_tag"]].append(r["id"])
        out += ["Stopped by a fault in the test set-up that `records/agreed-tests/findings.yaml` records, which counts against neither the "
                "writer nor the planner (D-080): " + and_list(f"row{'s' if len(ids) > 1 else ''} {results.row_list(ids)} on `{tag}`" for tag, ids in sorted(by_set.items())) + ".", ""]
    silent = [run["row"] for run in runs if run["reason"] == "no_verdict"]
    if silent:
        out += ["Without a verdict on the change: " + ", ".join(
            f"row {r['id']} ({'`' + r['cause'] + '`' if r.get('cause') else 'no review was made'})" for r in silent) + ".", ""]
    out += ["A counted run passes when its check on a clean copy passed and its review found no blocking finding. CI is no condition of "
            "its own: a live run is reviewed only after CI passed, and a replay pushes nothing. It fails when its check failed or timed "
            "out, its review failed the change, its CI did not pass, or it ended on a cause that counts against the writer.", ""]

    out += ["## The seeded table", ""]
    read = sorted({benchmark_figure(seeds, m, s["benchmark"])[1] for m, _ in variants if benchmark_figure(seeds, m, s["benchmark"])[1]})
    out += [f"The seeds come from {s['benchmark']}, read on {', '.join(map(str, read))} and kept in `config/seeds.yaml`. A seed is the "
            f"figure as it stands for hard issues, with the share of failures cut to "
            + " and ".join(f"{s['failure_share'][d]:g} for {d}" for d in DIFFICULTIES if d != "hard")
            + f" issues, and counts as {s['weight_runs']} runs. It is somebody else's measurement on other tasks and no result of this project.", ""]
    rows = []
    for v in variants:
        figure, _ = benchmark_figure(seeds, v[0], s["benchmark"])
        seeded = v[0] not in s["without_seed"]
        rows.append([name(v), f"{figure:.1%}" if figure is not None else "none",
                     *[rate(seed_pass(routing, seeds, v[0], d)) if seeded else "no seed" for d in DIFFICULTIES],
                     f"held out ({next(h['decision'] for h in routing['admission']['held_out'] if h['model'] == v[0])})" if v[0] in held else "yes"])
    out += results.table(["Variant", s["benchmark"], "Seed, simple", "Seed, medium", "Seed, hard", "Admitted"], rows) + [""]

    out += ["## Counted runs in each cell", ""]
    rows = []
    for d in DIFFICULTIES:
        for v in variants:
            mine = by_cell.get((d, v))
            if not mine:
                continue
            passes = sum(1 for run in mine if run["passed"])
            seed = seed_pass(routing, seeds, v[0], d)
            rows.append([d, name(v), len(mine), passes, rate(estimate(seed, s["weight_runs"], passes, len(mine))),
                         rate(lower_bound(passes, len(mine), conf)), results.usd(statistics.mean(run["cost"] for run in mine)),
                         results.row_list([run["row"]["id"] for run in mine])])
    filled = len(rows)
    out += results.table(["Difficulty", "Variant", "Counted runs", "Passed", "Pass estimate",
                          f"Lower bound, {conf:.0%}", "Mean cost of an attempt, USD", "Rows"], rows) + [""]
    out += [f"The pass estimate counts the seed as {s['weight_runs']} runs beside the counted ones, and a model without a seed has its counted "
            f"runs alone. The lower bound is on the counted runs alone. "
            f"{filled} of the {len(DIFFICULTIES) * len(variants)} cells hold counted runs, and every other cell is empty. A cell with fewer "
            f"than {minimum} counted runs moves no default. The bound with no failures in n runs is {1 - conf:.2f} to the power 1/n: "
            f"{lower_bound(5, 5, conf):.4f} at 5 runs and {lower_bound(20, 20, conf):.4f} at 20, against 1 minus 3/n, 0.4 and 0.85.", ""]

    out += ["## Empty cells and the reference", ""]
    ref_counted = sum(len(by_cell.get((d, ref), [])) for d in DIFFICULTIES)
    ref_rows = [run["row"] for run in runs if (run["row"]["model"], run["row"].get("effort")) == ref]
    out += [f"The reference variant, {name(ref)}, has " + (count_runs(ref_counted) + " counted" if ref_counted else "no counted run") + ". "
            + (("Its one writer run in the Run log is " if len(ref_rows) == 1 else "Its writer runs in the Run log are ") + and_list(
                f"row {r['id']}, a {'live run' if r['source'] == 'loop' else r['source']} of {r['issue_key']} on {results.day(r['started_at'])} "
                f"for USD {results.usd(results.num(r['cost_usd']))}, "
                + ("counted" if run_reason(runs, r) == "counted" else f"left out because {BECAUSE[run_reason(runs, r)]}")
                for r in ref_rows) + "." if ref_rows else "It has no writer run in the Run log.")]
    priced = sorted({(d, v) for (d, v) in by_cell}, key=lambda c: (DIFFICULTIES.index(c[0]), variants.index(c[1])))
    out[-1] += (" So E(reference) has no value at any difficulty that lacks a counted reference run, no cell there without runs of its own can "
                "be priced, and the rule makes no choice there: when the router is switched on with these records, such a difficulty keeps "
                f"the writer of the fixed period, {name(writer)}. The cells priced from counted runs of their own are "
                + and_list(f"{d} on {name(v)}" for d, v in priced) + ".")
    out += ["", "An empty cell has its seed and no cost of its own, or nothing at all for a model without a seed, and is evidence for "
            "neither side. It can become the first default at its difficulty only through an estimated cost, which needs a counted "
            "reference run there.", ""]

    out += worked(routing, seeds, log, by_cell, ref, writer, conf, margin, minimum)
    out += fixed_period(routing, log, snapshots, writer)
    sets = results.agreed_sets(log)
    planners = Counter(results.planner(r) for r in sets)
    out += ["## The planner", "",
            f"`rule.minimum_runs`, {minimum}, is the number of sets of agreed tests each of two planners needs before D-076 compares "
            f"their cost. The Run log holds {len(sets)} sets, "
            + (f"all from `{next(iter(planners))[0]}` at {next(iter(planners))[1]} effort" if len(planners) == 1 else
               and_list(f"{n} from `{m}` at {e} effort" for (m, e), n in sorted(planners.items())))
            + f", and no second planner's. {name(key(routing['planner']['reference']))} stays the planner.", ""]
    return "\n".join(out).rstrip("\n") + "\n"


def and_list(items):
    items = list(items)
    return items[0] if len(items) == 1 else ", ".join(items[:-1]) + " and " + items[-1] if items else ""


def count_runs(n):
    return results.count(n, "run", "runs")


def run_reason(runs, r):
    return next(run["reason"] for run in runs if run["row"] is r) or "counted"


def worked(routing, seeds, log, by_cell, ref, writer, conf, margin, minimum):
    s = routing["seeds"]
    level = "simple"
    out = [f"## One cell worked through: {level}, {name(writer)} against the reference", ""]
    mine = by_cell.get((level, writer), [])
    seed_v, seed_r = seed_pass(routing, seeds, writer[0], level), seed_pass(routing, seeds, ref[0], level)
    tb_v, _ = benchmark_figure(seeds, writer[0], s["benchmark"])
    tb_r, _ = benchmark_figure(seeds, ref[0], s["benchmark"])
    out += [f"Seeds at {level}: {writer[0]} 1 - {s['failure_share'][level]:g} x (1 - {tb_v:.3f}) = {seed_v:.4f}, and the reference "
            f"1 - {s['failure_share'][level]:g} x (1 - {tb_r:.3f}) = {seed_r:.4f}.", ""]
    if not mine:
        return out + ["The cell holds no counted run, so nothing more can be worked out.", ""]
    passes = sum(1 for run in mine if run["passed"])
    cost_v = statistics.mean(run["cost"] for run in mine)
    pass_v = estimate(seed_v, s["weight_runs"], passes, len(mine))
    reviews = [r for r in log if r.get("review_cost_usd") is not None]
    review = statistics.mean(r["review_cost_usd"] for r in reviews)
    reviewers = sorted({(r.get("review_model"), r.get("review_effort")) for r in reviews})
    stand_ins = [r for r in log if r["stage"] == "write" and results.ran(r) and (r["model"], r.get("effort")) == ref]
    out += [f"The cell holds {count_runs(len(mine))}, rows {results.row_list([run['row']['id'] for run in mine])}, and {passes} passed. "
            f"Its pass estimate is ({s['weight_runs']} x {seed_v:.4f} + {passes}) / ({s['weight_runs']} + {len(mine)}) = {pass_v:.3f}, and one "
            f"attempt costs USD {cost_v:.4f} on average, the writer's run and its review.", ""]
    if not stand_ins:
        return out + ["The reference has no writer run in the Run log, so E(reference) cannot be worked out even as an illustration.", ""]
    ref_writer = statistics.mean(results.num(r["cost_usd"]) for r in stand_ins)
    cost_r = ref_writer + review
    e_r = cost_r / seed_r
    e_v = cost_v + (1 - pass_v) * e_r
    lb = lower_bound(minimum, minimum, conf)
    e_lb = cost_v + (1 - lb) * e_r
    out += [f"The reference has no counted run here, so its cost has no value under the rules. To show the arithmetic only, a stand-in: "
            f"its writer run{'s' if len(stand_ins) > 1 else ''} in the Run log, row{'s' if len(stand_ins) > 1 else ''} "
            f"{results.row_list([r['id'] for r in stand_ins])} at USD {ref_writer:.4f}, which enter{'' if len(stand_ins) > 1 else 's'} no cell, and the mean of "
            f"the {len(reviews)} reviews in the Run log, USD {review:.4f}, all by "
            + " and ".join(f"`{m}` at {e} effort" for m, e in reviewers)
            + f". That makes cost(reference) {cost_r:.4f} and E(reference) = {cost_r:.4f} / {seed_r:.4f} = {e_r:.3f}.", ""]
    out += [f"With it, E({writer[0]}) = {cost_v:.4f} + (1 - {pass_v:.3f}) x {e_r:.3f} = {e_v:.3f}, and {writer[0]} is the cheaper of the "
            f"two while its pass rate is above {cost_v:.4f} / {e_r:.3f} = {cost_v / e_r:.3f}. With {count_runs(len(mine))} the cell is "
            + ("below" if len(mine) < minimum else "at or above")
            + f" rule.minimum_runs, {minimum}. At {minimum} passes in {minimum} the lower bound is {lb:.4f}, which gives "
            f"{cost_v:.4f} + (1 - {lb:.4f}) x {e_r:.3f} = {e_lb:.3f} against (1 - {margin:g}) x {e_r:.3f} = {(1 - margin) * e_r:.3f}. "
            + (f"So {minimum} clean counted runs would beat the reference at {level}." if e_lb < (1 - margin) * e_r else
               f"So even {minimum} clean counted runs would not beat the reference at {level}."), ""]
    every = [r for r in log if r["stage"] == "write" and results.ran(r) and (r["model"], r.get("effort")) == writer]
    if every:
        cost_all = statistics.mean(results.num(r["cost_usd"]) for r in every) + review
        out += [f"The same arithmetic on every writer run of {name(writer)} in the Run log, {len(every)} at a mean of USD "
                f"{statistics.mean(results.num(r['cost_usd']) for r in every):.4f}, and every review gives an attempt cost of {cost_all:.4f}, "
                f"E = {cost_all:.4f} + (1 - {seed_v:.4f}) x {e_r:.3f} = {cost_all + (1 - seed_v) * e_r:.3f} on the seed alone, a pass rate to "
                f"beat of {cost_all / e_r:.3f}, and {cost_all + (1 - lb) * e_r:.3f} at {minimum} in {minimum}. Those runs take in held-back "
                f"issues, tasks outside the set and other difficulties, so the rules do not use them.", ""]
    return out


def fixed_period(routing, log, snapshots, writer):
    need = routing["fixed_period"]["merged_changes"]
    out = ["## The fixed period", ""]
    for snap in snapshots:
        merged = [p for p in snap["pull_requests"] if p["by_loop"] and p["merged_at"]]
        numbers = {p["number"] for p in merged}
        writers = Counter((r["model"], r.get("effort")) for r in log
                          if r["source"] == "loop" and r["stage"] == "write" and r.get("pr_number") in numbers)
        out += [f"`fixed_period.merged_changes` is {need}. By the snapshot of `{snap['repository']}` at {results.minute(snap['taken_at'])} UTC "
                f"the loop's merged pull requests number {len(merged)}, written by "
                + and_list(f"{name(v)} ({n})" for v, n in sorted(writers.items()))
                + f". The writer of the period is {name(writer)}. "
                + ("The condition is met" if len(merged) >= need else "The condition is not met")
                + ". Routing is switched on by deploying the router, which is designed and not built, so every issue still goes to the "
                "writer of the period.", ""]
    return out


def load():
    routing = yaml.safe_load(ROUTING.read_text())
    models = set((yaml.safe_load(MODELS.read_text()) or {}).get("models") or {})
    loop = yaml.safe_load(LOOP.read_text())
    seeds = yaml.safe_load(SEEDS.read_text())
    return routing, models, loop, seeds


def main():
    routing, models, loop, seeds = load()
    wrong = problems(routing, models, loop, seeds)
    if wrong:
        sys.exit("config/routing.yaml:\n" + "\n".join(f"  {w}" for w in wrong))
    log = results.lines_of(results.RECORDS / "run-log" / "rows.jsonl")
    sources = yaml.safe_load((results.RECORDS / "pull-requests" / "sources.yaml").read_text())["repositories"]
    snapshots = [json.loads((results.RECORDS / "pull-requests" / (s["repository"].replace("/", "-") + ".json")).read_text()) for s in sources]
    page = build(routing, seeds, loop, log, split_of_each_issue(), snapshots, results.load_findings(log))
    if sys.argv[1:] == ["--check"]:
        if not RECORD.exists() or RECORD.read_text() != page:
            sys.exit("records/routing/table.md is not what scripts/routing-table.py would write. Run npm run results.")
        print("config/routing.yaml holds, and records/routing/table.md is up to date")
        return
    if sys.argv[1:]:
        sys.exit(__doc__)
    RECORD.parent.mkdir(parents=True, exist_ok=True)
    RECORD.write_text(page)
    print(f"{RECORD.relative_to(ROOT)}: {len(page.splitlines())} lines")


if __name__ == "__main__":
    main()
