#!/usr/bin/env python3
"""Check config/routing.yaml and write records/routing/table.md, the numbers that come with it, and
config/generated/routing-table.json, the table the router in the control service reads (D-082).

  scripts/routing-table.py           check the rules and write the record and the table
  scripts/routing-table.py --check   fail when the rules break their schema or the record or the table on disk is not what would be written

Neither file is ever edited by hand. They read:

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
never as results. The arithmetic of the rules is done here and nowhere else:
the table holds each difficulty's default and, for each variant, the one a
stronger attempt goes to, never one it is above, and the control service applies the steps
after a failed attempt, the admission and the budget to it (POST /route).
route() below is the same function written in Python, and the table carries
examples of its answers that the control service must give as well, or it
does not start.
"""
import hashlib
import importlib.util
import json
import re
import math
import re
import statistics
import subprocess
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
GENERATED = ROOT / "config" / "generated" / "routing-table.json"
# The commits of the generated table read for an earlier version, newest first, and how long one call to git may take.
HISTORY_COMMITS = 500
GIT_TIMEOUT_SECONDS = 30

DIFFICULTIES = ("simple", "medium", "hard")
# In order: a higher effort of the same model is above a lower one (D-082).
EFFORT_ORDER = ("low", "medium", "high", "xhigh", "max")
EFFORTS = set(EFFORT_ORDER)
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


def variant_problem(v, where, models, capped=False):
    """A variant is a model and an effort. One in the list of variants may also have its own cost cap."""
    if not isinstance(v, dict) or not {"model", "effort"} <= set(v) or set(v) - {"model", "effort"} - ({"cost_cap_usd"} if capped else set()):
        return f"{where}: a variant is a model and an effort" + (", with a cost cap or without one," if capped else "") + " and nothing else"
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
    ceiling = ((loop.get("replay") or {}).get("max_cost_usd")) if isinstance(loop, dict) else None
    for i, v in enumerate(variants):
        p = variant_problem(v, f"variants[{i}]", models, capped=True)
        if not p and "cost_cap_usd" in v and not (is_number(v["cost_cap_usd"]) and 0 < v["cost_cap_usd"] <= (ceiling or 0)):
            p = f"variants[{i}].cost_cap_usd: US dollars above 0 and at most replay.max_cost_usd in config/loop.yaml, {ceiling}"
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


# ---------------------------------------------------------------- the table the router reads (D-082)

# The rules a route can follow, in the words the Run log keeps.
CAUSES_WITH_A_STEP = ("check_failed", "check_timed_out", "review_blocking", "review_weakened_check")
RULES = ("default", "no_choice", "same_variant", "stronger_variant", "reference_last", "pull_request_writer", "person",
         "planner_reference", "budget")
STAGES = ("plan", "write", "update")
MODES = ("shadow", "on")
WORDS = ("", "same_author", "stronger_author")
ASK = {"source", "mode", "stage", "difficulty", "attempt", "earlier", "pull_request_writer"}
MODEL_ID = re.compile(r"\A[a-z0-9][a-z0-9.-]{0,63}\Z")
CAUSE = re.compile(r"\A[a-z][a-z_]{0,39}\Z")
TOKENS = (("input_tokens", "input"), ("output_tokens", "output"), ("cache_read_tokens", "cache_read"), ("cache_write_tokens", "cache_write_1h"))


def tag(v):
    return f"{v[0]}@{v[1]}" if isinstance(v, tuple) else f"{v['model']}@{v['effort']}"


def plain(v):
    return {"model": v[0], "effort": v[1]}


def above(t, w, v):
    """True when variant w is above variant v, both tags of variants of the table t: a reader would call w the stronger
    (D-082). It is the same model at a higher effort, or a model whose published figure is higher, or the reference over a
    variant whose model has no seed, whose figure says too little to place it. Nothing else is above anything."""
    by = {tag(x): x for x in t["variants"]}
    if w == v or w not in by or v not in by:
        return False
    a, b = by[w], by[v]
    if a["model"] == b["model"]:
        return EFFORT_ORDER.index(a["effort"]) > EFFORT_ORDER.index(b["effort"])
    if a["figure"] is not None and b["figure"] is not None:
        return a["figure"] > b["figure"]
    return w == tag(t["reference"]) and b["figure"] is None


def rule_link(t, ladder, v):
    """The variant a stronger attempt after v goes to, a tag, on a difficulty's ladder: the first variant up the ladder that
    is above v, with a higher estimate when v has one, else the reference, and v itself when v is above the reference."""
    ref = tag(t["reference"])
    est = next((x["pass_estimate"] for x in ladder if tag(x) == v), None)
    up = next((x for x in ladder if above(t, tag(x), v) and (est is None or x["pass_estimate"] > est)), None)
    return tag(up) if up else v if above(t, v, ref) else ref


def wrong_links(t):
    """Each difficulty and variant whose link in the table t is not the one the rule gives."""
    return [(d, v) for d in DIFFICULTIES for v, w in t["difficulties"][d]["stronger"].items()
            if tag(w) != rule_link(t, t["difficulties"][d]["ladder"], v)]


def estimated_cost(models, model, ref_runs):
    """What one attempt of the model would cost at the reference's mean token counts in the cell, at the model's own list
    prices, with the reference's mean review. The Run log keeps one count of cache writes, the two lifetimes together, so
    they are priced at the dearer one-hour price, as the proxy prices a write whose lifetime a response does not state
    (services/egress/src/usage.ts). A long prompt's prices are not applied, since the counts are a whole run's and say
    nothing of the size of one request."""
    prices = models[model]["prices"]
    writer = sum(statistics.mean(results.num(run["row"].get(col)) for run in ref_runs) * prices[price] for col, price in TOKENS) / 1e6
    return writer + statistics.mean(results.num(run["row"].get("review_cost_usd")) for run in ref_runs)


def table(routing, seeds, models, loop, log, split, findings, inputs_sha):
    """The table the router reads, as data. Everything that needs arithmetic is worked out here."""
    s = routing["seeds"]
    rule = routing["rule"]
    conf, margin, minimum, weight = rule["confidence"], rule["margin"], rule["minimum_runs"], s["weight_runs"]
    order = [key(v) for v in routing["variants"]]
    held = {h["model"] for h in routing["admission"]["held_out"]}
    run_cap = loop["run"]["caps"]["cost_usd"]
    variants = []
    for v in routing["variants"]:
        m = models.get(v["model"])
        why = "not_configured" if m is None else "held_out" if v["model"] in held else "candidate" if m.get("status") != "in_use" else ""
        figure = None if v["model"] in s["without_seed"] else benchmark_figure(seeds, v["model"], s["benchmark"])[0]
        variants.append({"model": v["model"], "effort": v["effort"], "provider": m["provider"] if m else "", "admitted": why == "",
                         "why": why, "cost_cap_usd": v.get("cost_cap_usd", run_cap), "figure": None if figure is None else round(figure, 6)})
    admitted = [key(v) for v in variants if v["admitted"]]
    ref = key(routing["reference"])
    known = {"variants": variants, "reference": plain(ref)}
    writer = key(routing["fixed_period"]["writer"])
    by_cell = cells(sort_runs(log, split, set(order), findings))

    difficulties = {}
    for d in DIFFICULTIES:
        def stats(v):
            mine = by_cell.get((d, v), [])
            passes = sum(1 for run in mine if run["passed"])
            seed = seed_pass(routing, seeds, v[0], d)
            return mine, passes, estimate(seed, weight, passes, len(mine)), seed
        ladder = []
        for v in admitted:
            mine, passes, est, seed = stats(v)
            if est is not None:
                ladder.append({"model": v[0], "effort": v[1], "pass_estimate": round(est, 6), "counted_runs": len(mine)})
        ladder.sort(key=lambda x: (x["pass_estimate"], order.index((x["model"], x["effort"]))))
        # A stronger attempt after v goes to the first variant up the ladder that is above v, with a higher estimate when v
        # has one, else to the reference, and stays on v when v is above the reference. So it never goes to a variant v is
        # above. Every variant but the reference has a link, the ones that are not admitted too.
        stronger = {}
        for v in order:
            if v != ref:
                model, _, effort = rule_link(known, ladder, tag(v)).partition("@")
                stronger[tag(v)] = {"model": model, "effort": effort}

        ref_runs, ref_passes, ref_est, _ = stats(ref)
        default, word, e_ref = writer, "no_choice", None
        if ref_runs and ref_est and ref_est > 0:
            e_ref = statistics.mean(run["cost"] for run in ref_runs) / ref_est

            def cost_of(v):
                mine = by_cell.get((d, v), [])
                return statistics.mean(run["cost"] for run in mine) if mine else estimated_cost(models, v[0], ref_runs)

            def e(v, bound=False):
                mine, passes, est, _ = stats(v)
                p = lower_bound(passes, len(mine), conf) if bound else est
                return cost_of(v) + (1 - p) * e_ref

            seeded = [v for v in admitted if stats(v)[3] is not None]
            default = min(seeded, key=lambda v: (e(v), order.index(v)))
            for _ in range(len(order)):
                rivals = [c for c in admitted if c != default and len(stats(c)[0]) >= minimum and e(c, True) < (1 - margin) * e(default)]
                if not rivals:
                    break
                default = min(rivals, key=lambda c: (e(c, True), order.index(c)))
            word = "default"
        difficulties[d] = {"default": plain(default), "rule": word, "e_reference": None if e_ref is None else round(e_ref, 6),
                           "stronger": stronger, "ladder": ladder}

    sets = Counter(results.planner(r) for r in results.agreed_sets(log))
    planner_ref = key(routing["planner"]["reference"])
    last = max((r["id"] for r in log), default=0)
    out = {
        "generated_by": "scripts/routing-table.py",
        "version": f"{last}-{inputs_sha[:12]}",
        "inputs_sha256": inputs_sha,
        "last_row": last,
        "reference": plain(ref),
        "fixed_writer": plain(writer),
        "attempts_max": loop["attempts"]["max"],
        "escalation": routing["escalation"],
        "variants": variants,
        "difficulties": difficulties,
        "planner": {"default": plain(planner_ref), "rule": "planner_reference", "cost_cap_usd": loop["planner"]["caps"]["cost_usd"],
                    "provider": models[planner_ref[0]]["provider"],
                    "sets": [{"model": m, "effort": e, "sets": n} for (m, e), n in sorted(sets.items())]},
    }
    out["examples"] = examples(out)
    return out


def a_variant(v, where, extra=()):
    if not isinstance(v, dict) or set(v) != {"model", "effort", *extra}:
        raise ValueError(f"{where} is a model and an effort" + (" with " + " and ".join(extra) if extra else "") + ", and nothing else")
    if not isinstance(v["model"], str) or not MODEL_ID.match(v["model"]):
        raise ValueError(f"{where}.model is not a model id")
    if not isinstance(v["effort"], str) or v["effort"] not in EFFORTS:
        raise ValueError(f"{where}.effort is not an effort")


def check_ask(t, ask):
    """Raise ValueError unless the ask is one a live run makes. Each field is checked, and no other field is taken."""
    if not isinstance(ask, dict) or set(ask) != ASK:
        raise ValueError("an ask has source, mode, stage, difficulty, attempt, earlier and pull_request_writer, and nothing else")
    if ask["source"] != "loop":
        raise ValueError("only a live run asks the router")
    if ask["mode"] not in MODES:
        raise ValueError("the mode is shadow or on")
    stage, d, attempt, earlier, writer = ask["stage"], ask["difficulty"], ask["attempt"], ask["earlier"], ask["pull_request_writer"]
    if stage not in STAGES:
        raise ValueError("the stage is plan, write or update")
    if d is not None and d not in DIFFICULTIES:
        raise ValueError("the difficulty is simple, medium, hard or null")
    if not (isinstance(attempt, int) and not isinstance(attempt, bool) and 1 <= attempt <= t["attempts_max"]):
        raise ValueError("the attempt is a whole number from 1 to attempts.max")
    if stage != "write" and attempt != 1:
        raise ValueError("only a write has a later attempt")
    if (attempt > 1) != (earlier is not None):
        raise ValueError("a later attempt names the attempt before it, and a first one names none")
    if earlier is not None:
        a_variant(earlier, "earlier", ("cause", "review_next_attempt"))
        if not isinstance(earlier["cause"], str) or not CAUSE.match(earlier["cause"]):
            raise ValueError("earlier.cause is not a cause")
        if earlier["review_next_attempt"] not in WORDS:
            raise ValueError("earlier.review_next_attempt is same_author, stronger_author or empty")
    if (stage == "update") != (writer is not None):
        raise ValueError("an update names the variant that wrote its pull request, and nothing else does")
    if writer is not None:
        a_variant(writer, "pull_request_writer")


def route(t, ask, headroom):
    """The router's answer to one ask, on the table t, with headroom the US dollars each provider can still hold now. It
    raises ValueError for an ask out of turn. The control service gives the same answer (POST /route)."""
    check_ask(t, ask)
    stage, d, attempt, earlier = ask["stage"], ask["difficulty"], ask["attempt"], ask["earlier"]
    by_tag = {tag(v): v for v in t["variants"]}
    out = {"rule": "", "model": None, "effort": None, "provider": None, "cost_cap_usd": None, "passed_over": [], "table": t["version"]}

    def take(v, word):
        out.update(rule=word, model=v["model"], effort=v["effort"], provider=v["provider"], cost_cap_usd=v["cost_cap_usd"])
        return out

    if stage == "plan":
        p = t["planner"]
        if headroom.get(p["provider"], 0) >= p["cost_cap_usd"]:
            return take(dict(p["default"], provider=p["provider"], cost_cap_usd=p["cost_cap_usd"]), "planner_reference")
        out["passed_over"].append(dict(p["default"], why="budget"))
        out["rule"] = "budget"
        return out

    links = t["difficulties"][d]["stronger"] if d else {}
    ref = tag(t["reference"])

    def stronger(at):
        # The table's link, and for a variant it has no link for, or without a difficulty, the reference, unless the variant
        # is above it.
        link = links.get(at)
        return tag(link) if link else at if above(t, at, ref) else ref

    def chain(start):
        seen, at = [], start
        while at not in seen:
            seen.append(at)
            at = stronger(at)
        return seen

    if stage == "update":
        start, word = tag(ask["pull_request_writer"]), "pull_request_writer"
    elif attempt == 1:
        start, word = tag(t["difficulties"][d]["default"] if d else t["fixed_writer"]), (t["difficulties"][d]["rule"] if d else "no_choice")
    else:
        # The rules name a step for some causes. Any other cause, and a weakened check whatever the rules say (D-077), is
        # a person's to decide, and the router names no variant.
        cause, said = earlier["cause"], earlier["review_next_attempt"] or "none"
        step = t["escalation"].get(cause) if cause in CAUSES_WITH_A_STEP else None
        if isinstance(step, dict):
            step = step.get(said)
        if step not in ("same_variant", "stronger_variant") or cause == "review_weakened_check":
            out["rule"] = "person"
            return out
        # The last counted attempt goes to the reference, unless the attempt before it was on a variant above the reference.
        if attempt == t["attempts_max"] and not above(t, tag(earlier), ref):
            start, word = ref, "reference_last"
        elif step == "same_variant":
            start, word = tag(earlier), "same_variant"
        else:
            start, word = stronger(tag(earlier)), "stronger_variant"
    for at in chain(start):
        v = by_tag.get(at)
        if v is None or not v["admitted"]:
            model, _, effort = at.partition("@")
            out["passed_over"].append({"model": model, "effort": effort, "why": (v or {}).get("why") or "not_configured"})
        elif headroom.get(v["provider"], 0) < v["cost_cap_usd"]:
            out["passed_over"].append({"model": v["model"], "effort": v["effort"], "why": "budget"})
        else:
            return take(v, word)
    out["rule"] = "budget"
    return out


def examples(t):
    """Asks of every kind, with this module's answers. The control service checks its own answers against them."""
    plenty = {"anthropic": 100.0, "fireworks": 100.0}
    writer = dict(t["fixed_writer"])
    ref = tag(t["reference"])
    asks = []
    for d in DIFFICULTIES + (None,):
        asks.append(({"stage": "write", "difficulty": d, "attempt": 1}, plenty))
    for cause, said in (("check_failed", ""), ("check_timed_out", ""), ("review_blocking", "same_author"), ("review_blocking", "stronger_author"),
                        ("review_blocking", ""), ("review_weakened_check", ""), ("identity_leak", "")):
        # The step after each cause at one difficulty, and the stronger variant, which differs by difficulty, at each.
        for d in (DIFFICULTIES if said == "stronger_author" else ("hard",)):
            asks.append(({"stage": "write", "difficulty": d, "attempt": 2, "earlier": dict(writer, cause=cause, review_next_attempt=said)}, plenty))
    asks.append(({"stage": "write", "difficulty": "hard", "attempt": t["attempts_max"], "earlier": dict(writer, cause="check_failed", review_next_attempt="")}, plenty))
    asks.append(({"stage": "write", "difficulty": "medium", "attempt": t["attempts_max"], "earlier": dict(writer, cause="review_weakened_check", review_next_attempt="")}, plenty))
    asks.append(({"stage": "update", "difficulty": "simple", "attempt": 1, "pull_request_writer": writer}, plenty))
    # Each variant that is not admitted, whatever its reason, and one the table lacks, is met by an update and a later write.
    for v in [v for v in t["variants"] if not v["admitted"]] + [{"model": "no-such-model", "effort": "medium"}]:
        me = {"model": v["model"], "effort": v["effort"]}
        asks.append(({"stage": "update", "difficulty": "simple", "attempt": 1, "pull_request_writer": me}, plenty))
        asks.append(({"stage": "write", "difficulty": "hard", "attempt": 2, "earlier": dict(me, cause="check_failed", review_next_attempt="")}, plenty))
    # Each admitted variant above the reference stays on itself, on the last attempt too, and is passed over alone.
    for v in t["variants"]:
        if v["admitted"] and above(t, tag(v), ref):
            me = {"model": v["model"], "effort": v["effort"]}
            asks.append(({"stage": "write", "difficulty": "medium", "attempt": t["attempts_max"], "earlier": dict(me, cause="check_failed", review_next_attempt="")}, plenty))
            asks.append(({"stage": "write", "difficulty": "simple", "attempt": 2, "earlier": dict(me, cause="review_blocking", review_next_attempt="stronger_author")},
                         {p: (0.5 if p == v["provider"] else 100.0) for p in plenty}))
    asks.append(({"stage": "plan", "difficulty": None, "attempt": 1}, plenty))
    asks.append(({"stage": "plan", "difficulty": None, "attempt": 1}, {"anthropic": 1.0, "fireworks": 100.0}))
    asks.append(({"stage": "write", "difficulty": "simple", "attempt": 1}, {"anthropic": 0.5, "fireworks": 100.0}))
    asks.append(({"stage": "write", "difficulty": "hard", "attempt": 2, "earlier": dict(writer, cause="review_blocking", review_next_attempt="stronger_author")},
                 {"anthropic": 0.5, "fireworks": 100.0}))
    asks.append(({"stage": "write", "difficulty": "simple", "attempt": 1}, {"anthropic": 0.5, "fireworks": 0.5}))
    asks.append(({"stage": "write", "difficulty": "simple", "attempt": 1}, {"fireworks": 100.0}))
    out = {"answers": [], "refused": []}
    for i, (a, room) in enumerate(asks):
        full = {"source": "loop", "stage": a["stage"], "mode": "on" if i % 2 else "shadow", "difficulty": a.get("difficulty"), "attempt": a["attempt"],
                "earlier": a.get("earlier"), "pull_request_writer": a.get("pull_request_writer")}
        out["answers"].append({"ask": full, "headroom": room, "answer": route(t, full, room)})
    first = out["answers"][0]["ask"]
    later = dict(first, attempt=2, earlier=dict(writer, cause="check_failed", review_next_attempt=""))
    for change in ({"source": "replay"}, {"source": "probe"}, {"mode": "off"}, {"stage": "gate"}, {"difficulty": "trivial"}, {"attempt": 0},
                   {"attempt": True}, {"attempt": 1.0}, {"attempt": t["attempts_max"] + 1}, {"attempt": 2}, {"earlier": later["earlier"]},
                   {"stage": "plan", "attempt": 2, "earlier": later["earlier"]}, {"stage": "update"}, {"pull_request_writer": writer},
                   {"issue_key": "x"}):
        out["refused"].append(dict(first, **change))
    for change in ({"model": "Claude Haiku"}, {"effort": "extreme"}, {"effort": ["medium"]}, {"cause": "Check failed"}, {"review_next_attempt": "none"}, {"extra": 1}):
        out["refused"].append(dict(later, earlier=dict(later["earlier"], **change)))
    del out["refused"][-1]["earlier"]["cause"]
    out["refused"].append({k: v for k, v in first.items() if k != "pull_request_writer"})
    for r in out["refused"]:
        try:
            route(t, r, plenty)
        except ValueError:
            continue
        raise AssertionError(f"an ask meant to be refused was answered: {r}")
    return out


def inputs_digest():
    """The SHA-256 of every file the table is made from, in a fixed order."""
    h = hashlib.sha256()
    for path in (ROUTING, SEEDS, MODELS, LOOP, results.RECORDS / "run-log" / "rows.jsonl", results.FINDINGS,
                 results.TASKS / "grading.yaml", results.TASKS / "linear.yaml"):
        data = path.read_bytes()
        h.update(str(path.relative_to(ROOT)).encode() + b"\0" + str(len(data)).encode() + b"\0" + data)
    return h.hexdigest()


def generated():
    routing, _, loop, seeds = load()
    log = results.run_log()
    return table(routing, seeds, load_models(), loop, log, split_of_each_issue(), results.load_findings(log), inputs_digest())


def build(routing, seeds, loop, log, split, snapshots, findings=(), the_table=None):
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
        "split of each task in `subjects/met-norway/tasks/grading.yaml`, and checked in CI. It is never edited by hand. The router in "
        "the control service answers from the table below (D-082). It is asked in shadow mode, where its answer is recorded beside what "
        "ran and chooses nothing, so no figure here chose a writer (D-145). D-030 and D-078 in `docs/decisions.md` give the reasoning.", "",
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
            days = sorted(results.day(run["row"]["started_at"]) for run in mine)
            rows.append([d, name(v), len(mine), passes, rate(estimate(seed, s["weight_runs"], passes, len(mine))),
                         rate(lower_bound(passes, len(mine), conf)), results.usd(statistics.mean(run["cost"] for run in mine)),
                         days[0], days[-1], results.row_list([run["row"]["id"] for run in mine])])
    filled = len(rows)
    out += results.table(["Difficulty", "Variant", "Counted runs", "Passed", "Pass estimate",
                          f"Lower bound, {conf:.0%}", "Mean cost of an attempt, USD", "From", "To", "Rows"], rows) + [""]
    out += [f"The pass estimate counts the seed as {s['weight_runs']} runs beside the counted ones, and a model without a seed has its counted "
            f"runs alone. The lower bound is on the counted runs alone. From and To are the days, in UTC, on which the first and the last "
            f"counted run of the cell started. "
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
    if the_table is not None:
        out += router_section(the_table, loop)
        out += shadow_section(the_table, log)
    return "\n".join(out).rstrip("\n") + "\n"


def said(answer):
    if answer["model"] is None:
        return f"`{answer['rule']}`" + (", passed over " + and_list(f"`{p['model']}` {p['effort']} ({p['why']})" for p in answer["passed_over"]) if answer["passed_over"] else "")
    return (f"{name((answer['model'], answer['effort']))} by `{answer['rule']}`, cap USD {answer['cost_cap_usd']:g}"
            + (", passed over " + and_list(f"`{p['model']}` {p['effort']} ({p['why']})" for p in answer["passed_over"]) if answer["passed_over"] else ""))


def router_section(t, loop):
    mode = ((loop.get("router") or {}).get("mode")) or "off"
    out = ["## The table the router reads", "",
           f"`config/generated/routing-table.json` is written with this record from the same files, as version `{t['version']}`: the last row "
           f"it read and the start of the SHA-256 of its inputs. The control service reads it and answers `POST /route` from it (D-082). "
           f"`router.mode` in `config/loop.yaml` is `{mode}`"
           + {"off": ", so no execution asks the router.",
              "shadow": ", so each live plan, write and update asks it once, before anything is held, and its answer is written to the Run log "
                        "row and changes nothing that runs (D-145)."}.get(mode, "."), ""]
    rows = []
    for d in DIFFICULTIES:
        x = t["difficulties"][d]
        rows.append([d, name((x["default"]["model"], x["default"]["effort"])), f"`{x['rule']}`",
                     "no value" if x["e_reference"] is None else f"{x['e_reference']:.3f}",
                     name((x["stronger"][tag(t["fixed_writer"])]["model"], x["stronger"][tag(t["fixed_writer"])]["effort"]))])
    out += results.table(["Difficulty", "Default", "Rule", "E(reference)", f"A stronger attempt after {name((t['fixed_writer']['model'], t['fixed_writer']['effort']))}"], rows) + [""]
    shut = [v for v in t["variants"] if not v["admitted"]]
    out += ["A stronger attempt goes to the first admitted variant up the ladder of the cell that is above the one before it and has a "
            "higher pass estimate, the seed and the counted runs together, else to the reference, and stays on a variant above the reference. "
            "One variant is above another when it is the same model at a higher effort or its model's published figure is higher, and the "
            "reference is above every variant without a seed, so a stronger attempt never goes to a variant that the one before it is above. "
            + ("The router never chooses " + and_list(f"`{v['model']}` {v['effort']} ({v['why'].replace('_', ' ')})" for v in shut) + ". " if shut else "")
            + f"The planner is {name((t['planner']['default']['model'], t['planner']['default']['effort']))} by `planner_reference`"
            + (", the only planner that has made a set." if len(t["planner"]["sets"]) == 1 else ".") , ""]
    rows = []
    for e in t["examples"]["answers"]:
        a = e["ask"]
        earlier = "" if not a.get("earlier") else (name((a["earlier"]["model"], a["earlier"]["effort"])) + f", `{a['earlier']['cause']}`"
                                                   + (f", `{a['earlier']['review_next_attempt']}`" if a["earlier"].get("review_next_attempt") else ""))
        if a.get("pull_request_writer"):
            earlier = "pull request by " + name((a["pull_request_writer"]["model"], a["pull_request_writer"]["effort"]))
        room = ", ".join(f"{p} {u:g}" for p, u in sorted(e["headroom"].items()))
        rows.append([a["stage"], a["difficulty"] or "none", a["attempt"], earlier or "first", room, said(e["answer"])])
    out += ["What it answers, on this table. The control service gives the same answer to each of these asks, or it does not start.", ""]
    out += results.table(["Stage", "Difficulty", "Attempt", "Before it", "Can hold, USD", "Answer"], rows) + [""]
    return out


def tables_in_history(versions):
    """The tables of the given versions, as committed in config/generated/routing-table.json, found by reading the file at
    each commit that changed it, newest first, until every version is found. Only the HISTORY_COMMITS latest such commits are
    read, and each call to git may take GIT_TIMEOUT_SECONDS. A version that was never committed, one older than those commits,
    one not reached before a call ran out of time, or a clone without the history, gives nothing for it."""
    want, found = set(versions), {}
    if not want:
        return found
    path = GENERATED.relative_to(ROOT).as_posix()
    try:
        commits = subprocess.run(["git", "-C", str(ROOT), "log", "-n", str(HISTORY_COMMITS), "--format=%H", "--", path],
                                 capture_output=True, text=True, check=True, timeout=GIT_TIMEOUT_SECONDS).stdout.split()
    except (OSError, subprocess.CalledProcessError, subprocess.TimeoutExpired):
        return found
    for commit in commits:
        if want <= found.keys():
            break
        try:
            shown = subprocess.run(["git", "-C", str(ROOT), "show", f"{commit}:{path}"], capture_output=True, text=True,
                                   timeout=GIT_TIMEOUT_SECONDS)
        except (OSError, subprocess.TimeoutExpired):
            break
        if shown.returncode != 0:
            continue
        try:
            table = json.loads(shown.stdout)
        except ValueError:
            continue
        version = table.get("version") if isinstance(table, dict) else None
        if version in want and version not in found:
            found[version] = table
    return found


def shadow_answers(t, log):
    """The router's answers in shadow mode (D-145), each held against route() here on the table that gave it: this one, or an
    earlier one as it was committed, found by its version in the history of config/generated/routing-table.json. An answer
    whose table is not found there is listed apart, and so is one that passed a variant over for budget, since what a
    provider could hold at the time is not kept. Both are given plenty of headroom here, so the rule, the variant and its
    cap are compared. A takeover's row and the handover row it took up hold one ask, which is counted once."""
    out = {"agreed": [], "disagreed": [], "earlier": [], "not_found": [], "budget": [], "unreadable": []}
    rows = [r for r in sorted(results.one_row_per_attempt(log), key=lambda r: r["id"])
            if r.get("route_mode") == "shadow" and r.get("route_rule") not in (None, "", "error")]
    older = {r.get("route_table") for r in rows if r.get("route_table") != t["version"]}
    tables = {**tables_in_history(older - {None, ""}), t["version"]: t}
    for r in rows:
        table = tables.get(r.get("route_table"))
        if table is None:
            out["not_found"].append(r)
            continue
        try:
            ask = json.loads(r.get("route_ask") or "")
            passed = json.loads(r.get("route_passed_over") or "[]")
            if r["route_rule"] == "budget" or any(isinstance(p, dict) and p.get("why") == "budget" for p in passed):
                out["budget"].append(r)
                continue
            plenty = {p: 1e9 for p in {v["provider"] for v in table["variants"] if v["provider"]} | {table["planner"]["provider"]}}
            mine = route(table, ask, plenty)
        except (ValueError, TypeError, KeyError, AttributeError):
            out["unreadable"].append(r)
            continue
        if table is not t:
            out["earlier"].append(r)
        theirs = (r["route_rule"], r.get("route_model") or None, r.get("route_effort") or None, r.get("route_cost_cap_usd"))
        if (mine["rule"], mine["model"], mine["effort"], mine["cost_cap_usd"]) == theirs:
            out["agreed"].append(r)
        else:
            out["disagreed"].append((r, mine))
    return out


def recorded(r):
    if not r.get("route_model"):
        return f"`{r['route_rule']}`"
    return f"{name((r['route_model'], r['route_effort']))} by `{r['route_rule']}`"


def shadow_section(t, log):
    out = ["## The router's answers against this script", ""]
    found = shadow_answers(t, log)
    asked = [r for r in results.one_row_per_attempt(log) if r.get("route_mode") == "shadow"]
    if not asked:
        return out + ["No row of the Run log holds an answer of the router in shadow mode.", ""]
    errors = [r for r in asked if r.get("route_rule") == "error"]
    compared = len(found["agreed"]) + len(found["disagreed"])
    plural = lambda rows: "s" if len(rows) > 1 else ""
    text = [f"The Run log holds {results.count(len(asked), 'ask', 'asks')} to the router in shadow mode, {results.span(asked)}. A takeover's "
            "row carries the answer of the handover row it took up, and the two count as one ask."]
    if errors:
        text.append(f"{len(errors)} got no answer that was a route, which the results page lists.")
    text.append(f"{compared} {'answer was' if compared == 1 else 'answers were'} put to `route()` here with plenty of headroom, each on the "
                f"table that gave it, and {len(found['agreed'])} gave the same rule, variant and cap.")
    if found["earlier"]:
        versions = sorted({r["route_table"] for r in found["earlier"]})
        many = len(versions) > 1
        text.append(f"The table now is version `{t['version']}`. Row{plural(found['earlier'])} {results.row_list([r['id'] for r in found['earlier']])} "
                    f"came from {'earlier tables' if many else 'an earlier table'}, {and_list(f'`{v}`' for v in versions)}, "
                    f"which {'were read as they were' if many else 'was read as it was'} committed in `config/generated/routing-table.json`.")
    out += [" ".join(text), ""]
    if found["disagreed"]:
        out += ["Answers this script gives otherwise: " + and_list(f"row {r['id']}, {recorded(r)} where this script gives {said(mine)}"
                                                                  for r, mine in found["disagreed"]) + ".", ""]
    if found["budget"]:
        out += [f"Passed a variant over for budget, which depends on what each provider could hold at the time, and not compared: "
                f"row{plural(found['budget'])} {results.row_list([r['id'] for r in found['budget']])}.", ""]
    if found["not_found"]:
        versions = sorted({r.get("route_table") or "none" for r in found["not_found"]})
        many = len(versions) > 1
        out += [f"From {'tables whose versions' if many else 'a table whose version'}, {and_list(f'`{v}`' for v in versions)}, "
                f"no commit of `config/generated/routing-table.json` holds, so this script cannot answer for "
                f"{'them' if len(found['not_found']) > 1 else 'it'}: row{plural(found['not_found'])} "
                f"{results.row_list([r['id'] for r in found['not_found']])}. The control service bakes its table into its image, which may be "
                "built from a table that was never committed, and the history is missing from a shallow clone. This script reads only the "
                f"{HISTORY_COMMITS} latest commits that changed the file, and an answer from a table older than those is listed here as not found.", ""]
    if found["unreadable"]:
        out += [f"With an ask this script refuses or cannot read: row{plural(found['unreadable'])} "
                f"{results.row_list([r['id'] for r in found['unreadable']])}.", ""]
    return out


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
    out += [f"The cell holds {count_runs(len(mine))}, rows {results.row_list([run['row']['id'] for run in mine])}, and {passes} passed. "
            f"Its pass estimate is ({s['weight_runs']} x {seed_v:.4f} + {passes}) / ({s['weight_runs']} + {len(mine)}) = {pass_v:.3f}, and one "
            f"attempt costs USD {cost_v:.4f} on average, the writer's run and its review.", ""]
    ref_runs = by_cell.get((level, ref), [])
    ref_passes = sum(1 for run in ref_runs if run["passed"])
    ref_est = estimate(seed_r, s["weight_runs"], ref_passes, len(ref_runs)) if ref_runs else None
    if ref_est:
        # E(reference) as the rule works it out for the table, from the reference's own counted runs in the cell.
        cost_r = statistics.mean(run["cost"] for run in ref_runs)
        e_r = cost_r / ref_est
        out += [f"The reference, {name(ref)}, holds {count_runs(len(ref_runs))} at {level}, rows "
                f"{results.row_list([run['row']['id'] for run in ref_runs])}, and {ref_passes} passed. Its pass estimate is "
                f"({s['weight_runs']} x {seed_r:.4f} + {ref_passes}) / ({s['weight_runs']} + {len(ref_runs)}) = {ref_est:.3f}, and one attempt "
                f"costs USD {cost_r:.4f} on average, so E(reference) = {cost_r:.4f} / {ref_est:.3f} = {e_r:.3f}, as the rule works it out "
                f"for the table.", ""]
    else:
        stand_ins = [r for r in log if r["stage"] == "write" and results.ran(r) and (r["model"], r.get("effort")) == ref]
        if not stand_ins:
            return out + ["The reference has no writer run in the Run log, so E(reference) cannot be worked out even as an illustration.", ""]
        ref_writer = statistics.mean(results.num(r["cost_usd"]) for r in stand_ins)
        cost_r = ref_writer + review
        e_r = cost_r / seed_r
        out += [f"The reference has no counted run here, so its cost has no value under the rules. To show the arithmetic only, a stand-in: "
                f"its writer run{'s' if len(stand_ins) > 1 else ''} in the Run log, row{'s' if len(stand_ins) > 1 else ''} "
                f"{results.row_list([r['id'] for r in stand_ins])} at USD {ref_writer:.4f}, which enter{'' if len(stand_ins) > 1 else 's'} no cell, and the mean of "
                f"the {len(reviews)} reviews in the Run log, USD {review:.4f}, all by "
                + " and ".join(f"`{m}` at {e} effort" for m, e in reviewers)
                + f". That makes cost(reference) {cost_r:.4f} and E(reference) = {cost_r:.4f} / {seed_r:.4f} = {e_r:.3f}.", ""]
    e_v = cost_v + (1 - pass_v) * e_r
    lb = lower_bound(minimum, minimum, conf)
    e_lb = cost_v + (1 - lb) * e_r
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
                + ". The router is asked in shadow mode at most, where its answer chooses nothing, so every issue still goes to the "
                "writer of the period until a person switches it on (D-082, D-145).", ""]
    return out


def load_models():
    return (yaml.safe_load(MODELS.read_text()) or {}).get("models") or {}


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
    log = results.run_log()
    sources = yaml.safe_load((results.RECORDS / "pull-requests" / "sources.yaml").read_text())["repositories"]
    snapshots = [json.loads((results.RECORDS / "pull-requests" / (s["repository"].replace("/", "-") + ".json")).read_text()) for s in sources]
    the_table = generated()
    page = build(routing, seeds, loop, log, split_of_each_issue(), snapshots, results.load_findings(log), the_table)
    text = json.dumps(the_table, indent=2, ensure_ascii=True) + "\n"
    if sys.argv[1:] == ["--check"]:
        if not RECORD.exists() or RECORD.read_text() != page:
            sys.exit("records/routing/table.md is not what scripts/routing-table.py would write. Run npm run results.")
        if not GENERATED.exists() or GENERATED.read_text() != text:
            sys.exit("config/generated/routing-table.json is not what scripts/routing-table.py would write. Run npm run results.")
        if wrong_links(the_table):
            sys.exit("config/generated/routing-table.json has a stronger link that is not the one the rule gives.")
        print("config/routing.yaml holds, and records/routing/table.md and config/generated/routing-table.json are up to date")
        return
    if sys.argv[1:]:
        sys.exit(__doc__)
    RECORD.parent.mkdir(parents=True, exist_ok=True)
    RECORD.write_text(page)
    GENERATED.write_text(text)
    print(f"{RECORD.relative_to(ROOT)}: {len(page.splitlines())} lines, {GENERATED.relative_to(ROOT)}: version {the_table['version']}")


if __name__ == "__main__":
    main()
