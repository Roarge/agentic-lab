"""Tests of scripts/routing-table.py: the schema of config/routing.yaml, which writer runs count in a cell of the
routing table and which are left out, what a pass is, and the exact binomial bound the rule uses (D-030, D-078).

  python -m unittest discover -s scripts -p 'test_*.py'
"""
import copy
import importlib.util
import json
import math
import os
import subprocess
import tempfile
import unittest
from pathlib import Path
from unittest import mock

HERE = Path(__file__).resolve().parent
spec = importlib.util.spec_from_file_location("routing_table", HERE / "routing-table.py")
rt = importlib.util.module_from_spec(spec)
spec.loader.exec_module(rt)

ROUTING, MODELS, LOOP, SEEDS = rt.load()


def wrong(change):
    routing = copy.deepcopy(ROUTING)
    change(routing)
    return rt.problems(routing, MODELS, LOOP, SEEDS)


class Schema(unittest.TestCase):
    def test_the_rules_in_the_repository_hold(self):
        self.assertEqual(rt.problems(ROUTING, MODELS, LOOP, SEEDS), [])

    def test_a_second_limit_on_attempts_is_refused(self):
        for old in ("maximum_attempts", "maximum_rework_rounds"):
            found = wrong(lambda r: r["escalation"].update({old: 3}))
            self.assertTrue(any(p.startswith(f"escalation.{old}") and "attempts.max" in p for p in found), found)

    def test_a_weakened_check_goes_to_a_person(self):
        found = wrong(lambda r: r["escalation"].update(review_weakened_check="same_variant"))
        self.assertTrue(any("D-077" in p for p in found), found)

    def test_each_step_is_one_of_three(self):
        self.assertTrue(wrong(lambda r: r["escalation"].update(check_failed="rework")))
        self.assertTrue(wrong(lambda r: r["escalation"]["review_blocking"].pop("none")))
        self.assertTrue(wrong(lambda r: r["escalation"].update(last_attempt="same_variant")))

    def test_the_fixed_period_is_required_and_names_the_loop_writer(self):
        self.assertIn("fixed_period: missing", wrong(lambda r: r.pop("fixed_period")))
        self.assertTrue(wrong(lambda r: r["fixed_period"].update(merged_changes=0)))
        self.assertTrue(wrong(lambda r: r["fixed_period"].update(merged_changes=True)))
        found = wrong(lambda r: r["fixed_period"].update(writer={"model": "claude-sonnet-5-5", "effort": "medium"}))
        self.assertTrue(any("without_router" in p for p in found), found)

    def test_the_planner_block_names_the_planner_in_use(self):
        self.assertIn("planner: missing", wrong(lambda r: r.pop("planner")))
        found = wrong(lambda r: r["planner"].update(reference={"model": "claude-opus-5-5", "effort": "medium"}))
        self.assertTrue(any("planner.reference" in p for p in found), found)

    def test_a_model_must_exist_and_a_variant_appear_once(self):
        self.assertTrue(wrong(lambda r: r["variants"].append({"model": "no-such-model", "effort": "medium"})))
        self.assertTrue(wrong(lambda r: r["variants"].append(dict(r["variants"][0]))))
        self.assertTrue(wrong(lambda r: r["variants"].append({"model": "claude-haiku-5-5", "effort": "huge"})))

    def test_a_held_out_model_is_a_variant_and_is_never_the_reference(self):
        self.assertTrue(wrong(lambda r: r["admission"]["held_out"].append({"model": "no-such-model", "decision": "D-028"})))
        self.assertTrue(wrong(lambda r: r["admission"]["held_out"].append({"model": "claude-opus-5-5", "decision": "D-999"})))
        self.assertTrue(wrong(lambda r: r["admission"]["held_out"].append({"model": "kimi-k3", "decision": "because"})))

    def test_a_seeded_model_needs_its_figure(self):
        def drop(r):
            r["seeds"]["without_seed"] = [m for m in r["seeds"]["without_seed"] if m != "qwen4-max"]
            r["seeds"]["benchmark"] = "Terminal-Bench 9"
        self.assertTrue(any("no Terminal-Bench 9 figure" in p for p in wrong(drop)))

    def test_numbers_are_numbers(self):
        self.assertTrue(wrong(lambda r: r["seeds"].update(weight_runs=True)))
        self.assertTrue(wrong(lambda r: r["seeds"]["failure_share"].update(simple=1.5)))
        self.assertTrue(wrong(lambda r: r["rule"].update(confidence=1)))
        self.assertTrue(wrong(lambda r: r["training"].update(maximum_runs_per_cell=2)))
        self.assertTrue(wrong(lambda r: r["training"].update(waits_for="the answer")))
        self.assertTrue(wrong(lambda r: r.update(extra=1)))


class Bound(unittest.TestCase):
    def test_no_failures_gives_the_closed_form(self):
        self.assertAlmostEqual(rt.lower_bound(5, 5, 0.95), 0.05 ** (1 / 5))
        self.assertAlmostEqual(round(rt.lower_bound(5, 5, 0.95), 4), 0.5493)
        self.assertAlmostEqual(round(rt.lower_bound(20, 20, 0.95), 4), 0.8609)

    def test_the_bound_leaves_five_per_cent_above_it(self):
        lb = rt.lower_bound(7, 12, 0.95)
        tail = sum(math.comb(12, k) * lb ** k * (1 - lb) ** (12 - k) for k in range(7, 13))
        self.assertAlmostEqual(tail, 0.05, places=6)
        self.assertAlmostEqual(lb, 0.3152, places=4)

    def test_no_pass_or_no_run_gives_zero(self):
        self.assertEqual(rt.lower_bound(0, 4, 0.95), 0.0)
        self.assertEqual(rt.lower_bound(0, 0, 0.95), 0.0)

    def test_the_estimate_counts_the_seed_as_runs_and_a_model_without_one_alone(self):
        self.assertAlmostEqual(rt.estimate(0.85, 2, 3, 3), 0.94)
        self.assertEqual(rt.estimate(None, 2, 3, 3), 1.0)
        self.assertEqual(rt.estimate(0.85, 2, 0, 0), 0.85)


def row(i, **kw):
    r = {"id": i, "stage": "write", "source": "loop", "issue_key": "ROA-1", "tests_tag": "tests/ROA-1/v1", "base_sha": "aaa",
         "head_sha": "", "model": "claude-haiku-5-5", "effort": "medium", "cost_usd": 0.05, "run_id": "r", "verify_exit": 0,
         "review_outcome": "pass", "review_cost_usd": 0.07, "ci_conclusion": "success", "cause": "", "outcome": "pull_request", "plan": ""}
    r.update(kw)
    return r


def plan(i, issue="ROA-1", level="simple"):
    return row(i, stage="plan", issue_key=issue, tests_tag=f"tests/{issue}/v1", head_sha="aaa", outcome="planned", model="claude-opus-5-5",
               effort="high", plan=json.dumps({"difficulty": level}), cost_usd=0.5, review_outcome="", review_cost_usd=None)


class Verdict(unittest.TestCase):
    def test_a_pass_needs_the_check_and_the_review(self):
        self.assertIs(rt.verdict(row(1)), True)
        self.assertIs(rt.verdict(row(1, verify_exit=1, cause="check_failed", review_outcome="")), False)
        self.assertIs(rt.verdict(row(1, verify_exit=None, cause="check_timed_out", review_outcome="")), False)
        self.assertIs(rt.verdict(row(1, review_outcome="fail", cause="review_weakened_check")), False)
        self.assertIs(rt.verdict(row(1, ci_conclusion="failure", review_outcome="")), False)
        self.assertIs(rt.verdict(row(1, cause="identity_leak", verify_exit=None, review_outcome="")), False)

    def test_a_run_without_a_verdict_on_its_change_has_none(self):
        self.assertIsNone(rt.verdict(row(1, review_outcome="", cause="review_error")))
        self.assertIsNone(rt.verdict(row(1, review_outcome=None)))
        self.assertIsNone(rt.verdict(row(1, verify_exit=None, review_outcome="", cause="run_failed")))

    def test_a_provider_that_gave_no_answer_is_not_held_against_the_writer(self):
        # A writer whose model's provider stopped answering made no change the loop could judge (D-146).
        self.assertNotIn("run_no_answer", rt.WRITER_CAUSES)
        self.assertIsNone(rt.verdict(row(1, verify_exit=None, review_outcome="", cause="run_no_answer")))
        self.assertIsNone(rt.verdict(row(1, review_outcome="", cause="review_no_answer")))


class WhichRunsCount(unittest.TestCase):
    SPLIT = {"ROA-1": "calibration", "ROA-2": "held_back", "ROA-3": "none"}
    VARIANTS = {("claude-haiku-5-5", "medium"), ("hy4-flash", "medium")}

    def reasons(self, log):
        return {run["row"]["id"]: run["reason"] for run in rt.sort_runs(log, self.SPLIT, self.VARIANTS)}

    def test_each_rule_of_the_header(self):
        log = [plan(1), plan(2, issue="ROA-2"), plan(3, issue="ROA-3"),
               row(10), row(11, source="replay", model="hy4-flash"),
               row(12, issue_key="ROA-2", tests_tag="tests/ROA-2/v1"), row(13, source="replay", issue_key="ROA-2", tests_tag="tests/ROA-2/v1"),
               row(14, issue_key="ROA-3", tests_tag="tests/ROA-3/v1"), row(15, issue_key="ROA-99", tests_tag=""),
               row(16, tests_tag=""), row(17, source="probe"), row(18, base_sha="bbb"), row(19, model="kimi-k3"),
               row(20, review_outcome="", cause="review_error"), row(21, cost_usd=None, run_id="", cause="gate_person")]
        self.assertEqual(self.reasons(log), {
            10: None, 11: None, 12: "held_back", 13: "held_back", 14: "outside", 15: "outside", 16: "untested", 17: "probe",
            18: "unplanned", 19: "unlisted", 20: "no_verdict"})

    def test_a_counted_run_has_its_cell_verdict_and_cost(self):
        runs = rt.sort_runs([plan(1, level="medium"), row(10, verify_exit=1, cause="check_failed", review_outcome="", review_cost_usd=None)],
                            self.SPLIT, self.VARIANTS)
        self.assertEqual(runs[0]["cell"], ("medium", ("claude-haiku-5-5", "medium")))
        self.assertIs(runs[0]["passed"], False)
        self.assertAlmostEqual(runs[0]["cost"], 0.05)

    def test_a_run_against_tests_no_change_can_pass_is_left_out(self):
        log = [plan(1), plan(2, issue="ROA-4"), row(10, verify_exit=1, cause="check_failed", review_outcome=""),
               row(11, issue_key="ROA-4", tests_tag="tests/ROA-4/v1")]
        split = dict(self.SPLIT, **{"ROA-4": "calibration"})
        finding = {"issue_key": "ROA-1", "tests_tag": "tests/ROA-1/v1", "tests_commit": "aaa", "kind": "not_passable"}
        reasons = {run["row"]["id"]: run["reason"] for run in rt.sort_runs(log, split, self.VARIANTS, [finding])}
        self.assertEqual(reasons, {10: "not_passable", 11: None})
        # Another kind of finding, or the same tag at another commit, leaves the run in the table.
        for other in (dict(finding, kind="clash"), dict(finding, tests_commit="bbb")):
            self.assertIsNone(rt.sort_runs(log, split, self.VARIANTS, [other])[0]["reason"])

    def test_a_run_a_fault_in_the_test_set_up_stopped_is_left_out_and_no_other(self):
        log = [plan(1), row(10, verify_exit=1, cause="check_failed", review_outcome=""), row(11)]
        finding = {"issue_key": "ROA-1", "tests_tag": "tests/ROA-1/v1", "tests_commit": "aaa", "kind": "set_up_fault", "evidence": {"rows": [10]}}
        reasons = {run["row"]["id"]: run["reason"] for run in rt.sort_runs(log, self.SPLIT, self.VARIANTS, [finding])}
        self.assertEqual(reasons, {10: "set_up", 11: None})
        # Unlike a set no change can pass, the finding names rows, so the set's other runs still count.
        both = [finding, dict(finding, kind="not_passable")]
        reasons = {run["row"]["id"]: run["reason"] for run in rt.sort_runs(log, self.SPLIT, self.VARIANTS, both)}
        self.assertEqual(reasons, {10: "set_up", 11: "not_passable"})

    def test_a_run_takes_the_last_set_before_it(self):
        log = [plan(1, level="simple"), plan(5, level="hard"), row(10)]
        self.assertEqual(rt.sort_runs(log, self.SPLIT, self.VARIANTS)[0]["cell"][0], "hard")
        log = [plan(1, level="simple"), row(3), plan(5, level="hard")]
        self.assertEqual(rt.sort_runs(log, self.SPLIT, self.VARIANTS)[0]["cell"][0], "simple")


# ---------------------------------------------------------------- the table the router reads, and its answers (D-082)

MODELS_FULL = rt.load_models()
ISSUE_KEY = __import__("re").compile(r"\b[A-Z][A-Z0-9]{0,9}-[0-9]{1,6}\b")


def real_table():
    log = rt.results.lines_of(rt.results.RECORDS / "run-log" / "rows.jsonl")
    return rt.table(ROUTING, SEEDS, MODELS_FULL, LOOP, log, rt.split_of_each_issue(), rt.results.load_findings(log), "0" * 64)


# The Run log copy and the findings as they stood at row 566, frozen (D-095). The cases that name particular rungs and
# links read these, so they test the rule on a ladder that does not move when the records grow. A change to the form of
# a row or a finding is made to these copies by hand.
FROZEN = HERE / "fixtures" / "records-566"


def frozen_table():
    log = rt.results.lines_of(FROZEN / "rows.jsonl")
    findings = rt.results.load_findings(log, FROZEN / "findings.yaml")
    return rt.table(ROUTING, SEEDS, MODELS_FULL, LOOP, log, rt.split_of_each_issue(), findings, "0" * 64)


def ask(**kw):
    a = {"source": "loop", "stage": "write", "mode": "shadow", "difficulty": "simple", "attempt": 1, "earlier": None, "pull_request_writer": None}
    a.update(kw)
    return a


PLENTY = {"anthropic": 100.0, "fireworks": 100.0}


def synthetic(ref_runs=0, ref_passes=0, challenger=None, held=(), status=None, rule=None):
    """A table on made-up rows: the reference with some counted runs at simple, and a challenger with some."""
    routing = copy.deepcopy(ROUTING)
    routing["rule"].update(rule or {})
    models = copy.deepcopy(MODELS_FULL)
    for m, st in (status or {}).items():
        models[m]["status"] = st
    routing["admission"]["held_out"] += [{"model": m, "decision": "D-000"} for m in held]
    log = [plan(1)]
    i = 10
    for k in range(ref_runs):
        log.append(row(i, model="claude-opus-5-5", effort="medium", cost_usd=0.6, review_cost_usd=0.08, input_tokens=1000, output_tokens=20000,
                       cache_read_tokens=500000, cache_write_tokens=40000, verify_exit=0 if k < ref_passes else 1,
                       review_outcome="pass" if k < ref_passes else "", cause="" if k < ref_passes else "check_failed"))
        i += 1
    if challenger:
        model, effort, n, passes, cost = challenger
        for k in range(n):
            log.append(row(i, model=model, effort=effort, cost_usd=cost, review_cost_usd=0.08, verify_exit=0 if k < passes else 1,
                           review_outcome="pass" if k < passes else "", cause="" if k < passes else "check_failed"))
            i += 1
    return rt.table(routing, SEEDS, models, LOOP, log, {"ROA-1": "calibration"}, [], "0" * 64)


class TheTable(unittest.TestCase):
    def test_on_the_records_the_rule_chooses_the_fixed_writer_at_simple_and_makes_no_choice_elsewhere(self):
        # The training grid of 11 December 2026 gave the reference counted runs at simple only (D-159).
        t = real_table()
        for d in rt.DIFFICULTIES:
            self.assertEqual(t["difficulties"][d]["rule"], "default" if d == "simple" else "no_choice", d)
            self.assertEqual(t["difficulties"][d]["default"], {"model": "claude-haiku-5-5", "effort": "medium"})
            if d == "simple":
                self.assertGreater(t["difficulties"][d]["e_reference"], 0)
            else:
                self.assertIsNone(t["difficulties"][d]["e_reference"])
        self.assertEqual(t["fixed_writer"], {"model": "claude-haiku-5-5", "effort": "medium"})
        self.assertEqual(t["reference"], {"model": "claude-opus-5-5", "effort": "medium"})
        self.assertEqual(t["planner"]["default"], {"model": "claude-opus-5-5", "effort": "high"})
        self.assertEqual(t["planner"]["rule"], "planner_reference")

    def test_a_held_out_model_and_a_candidate_are_not_admitted(self):
        t = real_table()
        qwen = next(v for v in t["variants"] if v["model"] == "qwen4-max")
        self.assertFalse(qwen["admitted"])
        self.assertEqual(qwen["why"], "held_out")
        t = synthetic(status={"kimi-k3": "candidate"})
        kimi = next(v for v in t["variants"] if v["model"] == "kimi-k3")
        self.assertEqual((kimi["admitted"], kimi["why"]), (False, "candidate"))
        for d in rt.DIFFICULTIES:
            links = t["difficulties"][d]["stronger"]
            # They have a link of their own, for an attempt after one of them, and no link goes to them.
            self.assertIn("kimi-k3@medium", links)
            self.assertFalse(any(x["model"] in ("kimi-k3", "qwen4-max") for x in links.values()))

    def test_the_table_holds_no_issue_key_and_says_where_it_came_from(self):
        t = real_table()
        self.assertIsNone(ISSUE_KEY.search(json.dumps(t)), ISSUE_KEY.search(json.dumps(t)))
        self.assertRegex(t["version"], r"\A[0-9]+-[0-9a-f]{12}\Z")
        self.assertEqual(t["version"], f"{t['last_row']}-{'0' * 12}")

    def test_a_cap_is_the_run_cap_unless_the_rules_give_one(self):
        t = real_table()
        own = {(v["model"], v["effort"]): v["cost_cap_usd"] for v in ROUTING["variants"] if "cost_cap_usd" in v}
        self.assertEqual(own, {("claude-opus-5-5", "medium"): 2.5, ("claude-opus-5-5", "high"): 2.5, ("kimi-k3", "medium"): 2.5,
                               ("glm-5p3", "medium"): 2.0, ("kimi-k3p1-pro", "medium"): 1.5, ("minimax-m3", "medium"): 1.5})
        self.assertTrue(all(v["cost_cap_usd"] == own.get((v["model"], v["effort"]), LOOP["run"]["caps"]["cost_usd"]) for v in t["variants"]))
        self.assertEqual(t["planner"]["cost_cap_usd"], LOOP["planner"]["caps"]["cost_usd"])
        routing = copy.deepcopy(ROUTING)
        for v in routing["variants"]:
            v.pop("cost_cap_usd", None)
        routing["variants"][2]["cost_cap_usd"] = 2.5
        self.assertEqual(rt.problems(routing, set(MODELS_FULL), LOOP, SEEDS), [])
        log = [plan(1)]
        t = rt.table(routing, SEEDS, MODELS_FULL, LOOP, log, {"ROA-1": "calibration"}, [], "0" * 64)
        self.assertEqual(next(v for v in t["variants"] if (v["model"], v["effort"]) == ("claude-opus-5-5", "medium"))["cost_cap_usd"], 2.5)
        for bad in (0, -1, "1", 99, True):
            routing["variants"][2]["cost_cap_usd"] = bad
            self.assertTrue(rt.problems(routing, set(MODELS_FULL), LOOP, SEEDS), bad)

    def test_each_cap_is_the_most_for_the_reference_and_else_twice_the_one_run_on_record(self):
        # The harness probe on ROA-5 wrote one change with each model, rows 14 to 23. A variant's cap is at least twice that
        # run, rounded up to the next USD 0.50 and at most replay.max_cost_usd, and the reference has the most at both efforts.
        log = {r["id"]: r for r in rt.results.lines_of(rt.results.RECORDS / "run-log" / "rows.jsonl")}
        most, run_cap = LOOP["replay"]["max_cost_usd"], LOOP["run"]["caps"]["cost_usd"]
        caps = {(v["model"], v["effort"]): v.get("cost_cap_usd", run_cap) for v in ROUTING["variants"]}
        reference = ROUTING["reference"]["model"]
        probed = set()
        for i in range(14, 24):
            r = log[i]
            self.assertEqual((r["issue_key"], r["stage"], r["source"]), ("ROA-5", "write", "replay"), i)
            want = most if r["model"] == reference else max(run_cap, min(most, math.ceil(2 * r["cost_usd"] / 0.5) * 0.5))
            self.assertEqual(caps[(r["model"], r["effort"])], want, i)
            probed.add(r["model"])
        self.assertEqual(caps[(reference, "high")], most)
        self.assertEqual(probed | {"claude-haiku-5-5"}, {v["model"] for v in ROUTING["variants"]})

    def test_with_counted_runs_of_the_reference_the_lowest_expected_cost_becomes_the_default(self):
        t = synthetic(ref_runs=2, ref_passes=2)
        simple = t["difficulties"]["simple"]
        self.assertEqual(simple["rule"], "default")
        self.assertIsNotNone(simple["e_reference"])
        # The other difficulties have no counted reference run and keep the fixed writer.
        self.assertEqual(t["difficulties"]["medium"]["rule"], "no_choice")
        # The first default is a seeded, admitted variant, never one without a seed.
        self.assertNotIn(simple["default"]["model"], ("hy4-flash", "minimax-m3", "qwen4-max"))

    def test_a_challenger_needs_the_minimum_runs_and_the_margin_at_its_lower_bound(self):
        base = synthetic(ref_runs=2, ref_passes=2)["difficulties"]["simple"]["default"]
        self.assertNotEqual(base["model"], "hy4-flash")
        # The default is the fixed writer, priced at the reference's tokens: E is about 0.21 against E(reference) 0.71.
        # Twenty clean runs at a tenth of a cent put the challenger's bound at 0.861 and its E below 0.9 of that, ten do not.
        twenty = synthetic(ref_runs=2, ref_passes=2, challenger=("hy4-flash", "medium", 20, 20, 0.001))
        self.assertEqual(twenty["difficulties"]["simple"]["default"], {"model": "hy4-flash", "effort": "medium"})
        ten = synthetic(ref_runs=2, ref_passes=2, challenger=("hy4-flash", "medium", 10, 10, 0.001))
        self.assertEqual(ten["difficulties"]["simple"]["default"], base)
        failing = synthetic(ref_runs=2, ref_passes=2, challenger=("hy4-flash", "medium", 20, 15, 0.001))
        self.assertEqual(failing["difficulties"]["simple"]["default"], base)
        fewer = synthetic(ref_runs=2, ref_passes=2, challenger=("hy4-flash", "medium", 20, 20, 0.001), rule={"minimum_runs": 21})
        self.assertEqual(fewer["difficulties"]["simple"]["default"], base)
        held = synthetic(ref_runs=2, ref_passes=2, challenger=("hy4-flash", "medium", 20, 20, 0.001), held=("hy4-flash",))
        self.assertEqual(held["difficulties"]["simple"]["default"], base)

    def test_every_variant_but_the_reference_has_a_link_and_none_steps_down(self):
        for t in (real_table(), synthetic(challenger=("claude-haiku-5-5", "medium", 20, 20, 0.01)), synthetic(status={"kimi-k3": "candidate"})):
            ref = rt.tag(t["reference"])
            for d in rt.DIFFICULTIES:
                links = t["difficulties"][d]["stronger"]
                self.assertEqual(sorted(links), sorted(rt.tag(v) for v in t["variants"] if rt.tag(v) != ref))
                est = {rt.tag(x): x["pass_estimate"] for x in t["difficulties"][d]["ladder"]}
                for v, up in links.items():
                    w = rt.tag(up)
                    self.assertFalse(rt.above(t, v, w), (d, v, w))
                    if w == v:
                        self.assertTrue(rt.above(t, v, ref), (d, v))
                    elif w != ref:
                        self.assertTrue(rt.above(t, w, v) and w in est and (v not in est or est[w] > est[v]), (d, v, w))

    def test_a_link_past_the_first_rung_that_qualifies_is_found(self):
        t = frozen_table()
        self.assertEqual(rt.wrong_links(t), [])
        for d, v, w in (("simple", "glm-5p3-flash@medium", "glm-5p3@medium"), ("hard", "claude-haiku-5-5@medium", "claude-opus-5-5@medium"),
                        ("medium", "kimi-k3@medium", "kimi-k3p1-pro@medium")):
            made = copy.deepcopy(t)
            model, _, effort = w.partition("@")
            made["difficulties"][d]["stronger"][v] = {"model": model, "effort": effort}
            self.assertEqual(rt.wrong_links(made), [(d, v)])

    def test_a_variant_with_the_same_estimate_is_no_step_up(self):
        # On the records to row 566, at hard, claude-sonnet-5-5 is above claude-haiku-5-5 by its figure and the next rung up.
        # Given haiku's estimate it ties with it, still after it on the ladder, since haiku comes first among the variants.
        # The link from haiku then skips sonnet, which has no higher estimate, and goes to the reference. kimi-k3p1-pro's
        # link to sonnet stays.
        t = frozen_table()
        hard = t["difficulties"]["hard"]
        steps = [rt.tag(x) for x in hard["ladder"]]
        i = steps.index("claude-haiku-5-5@medium")
        self.assertEqual(steps[i + 1], "claude-sonnet-5-5@medium")
        hard["ladder"][i + 1]["pass_estimate"] = hard["ladder"][i]["pass_estimate"]
        self.assertEqual(rt.rule_link(t, hard["ladder"], "claude-haiku-5-5@medium"), rt.tag(t["reference"]))
        self.assertEqual(rt.rule_link(t, hard["ladder"], "kimi-k3p1-pro@medium"), "claude-sonnet-5-5@medium")
        self.assertEqual(rt.wrong_links(t), [("hard", "claude-haiku-5-5@medium")])
        hard["stronger"]["claude-haiku-5-5@medium"] = dict(t["reference"])
        self.assertEqual(rt.wrong_links(t), [])

    def test_the_links_on_the_records_to_row_566(self):
        t = frozen_table()
        ref = t["reference"]
        links = {d: t["difficulties"][d]["stronger"] for d in rt.DIFFICULTIES}
        # At hard the fixed writer's estimate is 0.600, its seed of 0.400 and one counted pass, and claude-sonnet-5-5 is the
        # first above it on the ladder, at 0.639. At medium and simple its passes put it above every variant above it, so
        # the reference is next. hy4-flash has 3 counted passes in 3 at simple and no seed, and is no step for anything.
        self.assertEqual(links["hard"]["claude-haiku-5-5@medium"], {"model": "claude-sonnet-5-5", "effort": "medium"})
        self.assertEqual(links["medium"]["claude-haiku-5-5@medium"], ref)
        self.assertEqual(links["simple"]["claude-haiku-5-5@medium"], ref)
        # kimi-k3p1-pro's seed at hard is 0.597, just below the fixed writer's 0.600, whose figure is far below its own.
        self.assertEqual(links["hard"]["kimi-k3p1-pro@medium"], {"model": "claude-sonnet-5-5", "effort": "medium"})
        for d in rt.DIFFICULTIES:
            # Nothing is above claude-opus-5-5 at high, so a stronger attempt after it stays on it.
            self.assertEqual(links[d]["claude-opus-5-5@high"], {"model": "claude-opus-5-5", "effort": "high"})
            for v in ("hy4-flash@medium", "minimax-m3@medium", "qwen4-max@medium"):
                self.assertEqual(links[d][v], ref, (d, v))

    def test_the_two_frozen_copies_give_the_same_ladders_and_links(self):
        # The control service's suite edits its own copy of the table at row 566, which its image's test stage holds
        # without this directory. A hand edit to either copy that moves a ladder, a link, a variant or the reference
        # fails here, the frozen rows and findings included.
        written = json.loads((HERE.parent / "services" / "control" / "test" / "fixtures" / "routing-table-566.json").read_text())
        made = json.loads(json.dumps(frozen_table()))
        self.assertEqual(written["last_row"], 566)
        for d in rt.DIFFICULTIES:
            self.assertEqual(made["difficulties"][d]["ladder"], written["difficulties"][d]["ladder"], d)
            self.assertEqual(made["difficulties"][d]["stronger"], written["difficulties"][d]["stronger"], d)
        self.assertEqual(made["variants"], written["variants"])
        self.assertEqual(made["reference"], written["reference"])

    def test_above_is_the_published_figure_or_the_effort_of_one_model_and_the_reference_over_a_model_without_a_seed(self):
        t = real_table()
        self.assertEqual({v["model"]: v["figure"] for v in t["variants"]}["claude-haiku-5-5"], 0.4)
        self.assertTrue(rt.above(t, "claude-opus-5-5@high", "claude-opus-5-5@medium"))
        self.assertFalse(rt.above(t, "claude-opus-5-5@medium", "claude-opus-5-5@high"))
        self.assertTrue(rt.above(t, "kimi-k3p1-pro@medium", "claude-haiku-5-5@medium"))
        self.assertFalse(rt.above(t, "claude-haiku-5-5@medium", "kimi-k3p1-pro@medium"))
        self.assertTrue(rt.above(t, "claude-opus-5-5@medium", "hy4-flash@medium"))
        for other in ("claude-haiku-5-5@medium", "claude-opus-5-5@high", "kimi-k3@medium"):
            self.assertFalse(rt.above(t, other, "hy4-flash@medium"), other)
            self.assertFalse(rt.above(t, "hy4-flash@medium", other), other)
        self.assertFalse(rt.above(t, "no-such-model@medium", "kimi-k3@medium"))
        self.assertFalse(rt.above(t, "claude-opus-5-5@medium", "no-such-model@medium"))

    def test_a_variant_without_a_seed_is_no_step_however_many_runs_it_has_passed(self):
        # Twenty passes in twenty give it the highest estimate at simple, above claude-opus-5-5 at high, which nothing else is above.
        t = synthetic(challenger=("hy4-flash", "medium", 20, 20, 0.001))
        self.assertEqual(t["difficulties"]["simple"]["ladder"][-1]["model"], "hy4-flash")
        for v, up in t["difficulties"]["simple"]["stronger"].items():
            self.assertNotEqual(up["model"], "hy4-flash", v)

    def test_a_minimum_of_runs_for_the_ladder_is_no_longer_a_rule(self):
        routing = copy.deepcopy(ROUTING)
        routing["rule"]["ladder_minimum_runs"] = 5
        self.assertTrue(rt.problems(routing, set(MODELS_FULL), LOOP, SEEDS))


def every_ask(t):
    """Every ask a live run can make on the table, naming every variant of the table and one it lacks."""
    named = [{"model": v["model"], "effort": v["effort"]} for v in t["variants"]] + [{"model": "no-such-model", "effort": "medium"}]
    causes = ("check_failed", "check_timed_out", "review_blocking", "review_weakened_check", "identity_leak")
    for d in rt.DIFFICULTIES + (None,):
        yield ask(stage="plan", difficulty=d)
        yield ask(difficulty=d)
        for w in named:
            yield ask(stage="update", difficulty=d, pull_request_writer=w)
        for attempt in range(2, t["attempts_max"] + 1):
            for w in named:
                for cause in causes:
                    for said in rt.WORDS:
                        yield ask(difficulty=d, attempt=attempt, earlier=dict(w, cause=cause, review_next_attempt=said))


def rooms(t):
    providers = sorted({v["provider"] for v in t["variants"] if v["provider"]})
    out = [dict.fromkeys(providers, 100.0), {}]
    for p in providers:
        out.append({q: (0.0 if q == p else 100.0) for q in providers})
    return out


class Route(unittest.TestCase):
    T = None

    @classmethod
    def setUpClass(cls):
        cls.T = real_table()

    def go(self, headroom=PLENTY, **kw):
        return rt.route(self.T, ask(**kw), headroom)

    def test_a_first_attempt_takes_the_default_of_its_difficulty(self):
        a = self.go()
        self.assertEqual((a["rule"], a["model"], a["effort"], a["provider"]), ("default", "claude-haiku-5-5", "medium", "anthropic"))
        self.assertEqual(self.go(difficulty="medium")["rule"], "no_choice")
        self.assertEqual(a["cost_cap_usd"], 1.0)
        self.assertEqual(a["passed_over"], [])
        self.assertEqual(a["table"], self.T["version"])
        self.assertEqual(self.go(difficulty=None)["model"], "claude-haiku-5-5")

    def test_escalation_follows_the_rules(self):
        haiku = {"model": "claude-haiku-5-5", "effort": "medium"}
        for cause, word, rule in (("check_failed", "", "same_variant"), ("check_timed_out", "", "same_variant"),
                                  ("review_blocking", "same_author", "same_variant"), ("review_blocking", "", "same_variant"),
                                  ("review_blocking", "stronger_author", "stronger_variant"),
                                  ("review_weakened_check", "", "person"), ("identity_leak", "", "person")):
            a = self.go(attempt=2, earlier=dict(haiku, cause=cause, review_next_attempt=word))
            self.assertEqual(a["rule"], rule, cause)
            if rule == "same_variant":
                self.assertEqual((a["model"], a["effort"]), ("claude-haiku-5-5", "medium"))
            if rule == "stronger_variant":
                self.assertEqual({"model": a["model"], "effort": a["effort"]}, self.T["difficulties"]["simple"]["stronger"]["claude-haiku-5-5@medium"])
            if rule == "person":
                self.assertIsNone(a["model"])

    def test_the_last_attempt_goes_to_the_reference_unless_a_person_is_due(self):
        last = LOOP["attempts"]["max"]
        a = self.go(attempt=last, earlier={"model": "claude-haiku-5-5", "effort": "medium", "cause": "check_failed", "review_next_attempt": ""})
        self.assertEqual((a["rule"], a["model"], a["effort"]), ("reference_last", "claude-opus-5-5", "medium"))
        a = self.go(attempt=last, earlier={"model": "claude-haiku-5-5", "effort": "medium", "cause": "review_weakened_check", "review_next_attempt": ""})
        self.assertEqual(a["rule"], "person")

    def test_an_answer_never_goes_to_a_variant_the_one_it_starts_from_is_above(self):
        tables = (real_table(), synthetic(challenger=("claude-haiku-5-5", "medium", 20, 20, 0.01)), synthetic(status={"kimi-k3": "candidate"}))
        for t in tables:
            for room in rooms(t):
                for a in every_ask(t):
                    if a["stage"] == "plan":
                        continue
                    answer = rt.route(t, a, room)
                    if answer["model"] is None:
                        continue
                    d = a["difficulty"]
                    start = a["earlier"] or a["pull_request_writer"] or (t["difficulties"][d]["default"] if d else t["fixed_writer"])
                    self.assertFalse(rt.above(t, rt.tag(start), rt.tag(answer)), (a, answer))

    def test_after_a_variant_above_the_reference_the_last_attempt_stays_on_it(self):
        last = LOOP["attempts"]["max"]
        for d in rt.DIFFICULTIES + (None,):
            for cause, said, rule in (("check_failed", "", "same_variant"), ("review_blocking", "stronger_author", "stronger_variant")):
                for attempt in (2, last):
                    a = self.go(difficulty=d, attempt=attempt, earlier={"model": "claude-opus-5-5", "effort": "high", "cause": cause, "review_next_attempt": said})
                    self.assertEqual((a["rule"], a["model"], a["effort"], a["passed_over"]), (rule, "claude-opus-5-5", "high", []), (d, cause, attempt))
                    a = self.go(difficulty=d, attempt=attempt, earlier={"model": "claude-opus-5-5", "effort": "high", "cause": cause, "review_next_attempt": said},
                                headroom={"anthropic": 0.5, "fireworks": 100.0})
                    self.assertEqual((a["rule"], a["passed_over"]), ("budget", [{"model": "claude-opus-5-5", "effort": "high", "why": "budget"}]))

    def test_a_candidate_or_held_out_model_is_never_chosen(self):
        for model in ("qwen4-max", "no-such-model"):
            a = self.go(attempt=2, earlier={"model": model, "effort": "medium", "cause": "check_failed", "review_next_attempt": ""})
            self.assertNotIn(a["model"], ("qwen4-max", "no-such-model"))
            self.assertEqual(a["passed_over"][0]["model"], model)
            a = self.go(stage="update", pull_request_writer={"model": model, "effort": "medium"})
            self.assertNotIn(a["model"], ("qwen4-max", "no-such-model"))

    def test_a_provider_that_cannot_hold_the_cap_is_passed_over(self):
        a = self.go(headroom={"anthropic": 0.5, "fireworks": 100.0})
        self.assertNotEqual(a["provider"], "anthropic")
        self.assertEqual(a["passed_over"][0], {"model": "claude-haiku-5-5", "effort": "medium", "why": "budget"})
        a = self.go(headroom={"anthropic": 0.5, "fireworks": 0.5})
        self.assertEqual(a["rule"], "budget")
        self.assertIsNone(a["model"])
        a = self.go(headroom={"fireworks": 100.0})
        self.assertNotEqual(a["provider"], "anthropic")

    def test_planning_and_updates(self):
        a = self.go(stage="plan", difficulty=None)
        self.assertEqual((a["rule"], a["model"], a["effort"], a["cost_cap_usd"]), ("planner_reference", "claude-opus-5-5", "high", LOOP["planner"]["caps"]["cost_usd"]))
        self.assertEqual(self.go(stage="plan", difficulty=None, headroom={"anthropic": 1.0})["rule"], "budget")
        a = self.go(stage="update", pull_request_writer={"model": "claude-sonnet-5-5", "effort": "medium"})
        self.assertEqual((a["rule"], a["model"]), ("pull_request_writer", "claude-sonnet-5-5"))

    def test_an_ask_out_of_turn_is_refused(self):
        for bad in (dict(source="replay"), dict(source="probe"), dict(mode="off"), dict(stage="gate"), dict(attempt=0),
                    dict(attempt=LOOP["attempts"]["max"] + 1, earlier={"model": "claude-haiku-5-5", "effort": "medium", "cause": "check_failed", "review_next_attempt": ""}),
                    dict(attempt=2), dict(difficulty="trivial"), dict(stage="update"), dict(issue_key="ROA-1"),
                    dict(earlier={"model": "claude-haiku-5-5", "effort": "medium", "cause": "check_failed", "review_next_attempt": ""}),
                    dict(stage="plan", attempt=2, earlier={"model": "claude-haiku-5-5", "effort": "medium", "cause": "check_failed", "review_next_attempt": ""})):
            with self.assertRaises(ValueError, msg=bad):
                self.go(**bad)

    def test_the_examples_in_the_table_are_this_function_s_answers_and_cover_every_rule(self):
        t = real_table()
        # Every rule this table can give: `default` at simple, where the reference has counted runs, and `no_choice` elsewhere.
        self.assertEqual({e["answer"]["rule"] for e in t["examples"]["answers"]}, set(rt.RULES))
        for e in t["examples"]["answers"]:
            self.assertEqual(rt.route(t, e["ask"], e["headroom"]), e["answer"])
        self.assertEqual({e["ask"]["mode"] for e in t["examples"]["answers"]}, {"shadow", "on"})
        for bad in t["examples"]["refused"]:
            with self.assertRaises(ValueError, msg=bad):
                rt.route(t, bad, PLENTY)
        # Every reason a variant of the table is not admitted, and a variant the table lacks, is met by an example.
        for made, reasons in ((t, {"held_out", "not_configured"}), (synthetic(status={"kimi-k3": "candidate"}), {"held_out", "candidate", "not_configured"})):
            met = {p["why"] for e in made["examples"]["answers"] for p in e["answer"]["passed_over"]}
            self.assertEqual(met - {"budget"}, reasons)
            # And so is a variant above the reference, on its last attempt.
            self.assertTrue(any(e["ask"]["attempt"] == LOOP["attempts"]["max"] and e["answer"]["rule"] != "reference_last" and e["answer"]["model"]
                                for e in made["examples"]["answers"]))
        # A table with a default the rules chose has an example of it too.
        made = synthetic(ref_runs=2, ref_passes=2)
        self.assertIn("default", {e["answer"]["rule"] for e in made["examples"]["answers"]})

    def test_the_asks_the_workflow_makes_are_asks_the_router_takes(self):
        # The asks the cases of workflows/test/router-shadow.test.mjs compose from made-up rows (D-145).
        made = json.loads((HERE.parent / "workflows" / "test" / "fixtures" / "route-asks.json").read_text())["asks"]
        self.assertGreaterEqual(len(made), 10)
        for t in (self.T, frozen_table()):
            for case in made:
                with self.subTest(case=case["name"]):
                    rt.check_ask(t, case["ask"])
                    answer = rt.route(t, case["ask"], PLENTY)
                    self.assertIn(answer["rule"], rt.RULES)
        rule = {c["name"]: rt.route(self.T, c["ask"], PLENTY)["rule"] for c in made}
        self.assertEqual(rule["plan"], "planner_reference")
        self.assertEqual(rule["update"], "pull_request_writer")
        self.assertIn(rule["first write"], ("default", "no_choice"))
        # A person put the ready label back after an attempt the loop did not send round, so a person had already decided.
        self.assertEqual(rule["after a pull request, the label put back"], "person")
        self.assertEqual(rule["after a weakened check"], "person")
        self.assertEqual(rule["after the gate and the budget"], "same_variant")

    def test_the_generated_table_on_disk_is_the_one_that_would_be_written(self):
        on_disk = json.loads(rt.GENERATED.read_text())
        self.assertEqual(on_disk, rt.generated())


def shadow_row(i, ask_, answer, **kw):
    """A live row with the router's answer in shadow mode, as Build the record writes it (D-145)."""
    r = row(i, route_mode="shadow", route_rule=answer["rule"], route_model=answer["model"] or "", route_effort=answer["effort"] or "",
            route_cost_cap_usd=answer["cost_cap_usd"], route_difficulty=ask_["difficulty"] or "", route_ask=json.dumps(ask_),
            route_passed_over=json.dumps(answer["passed_over"]), route_table=answer["table"], route_detail="")
    r.update(kw)
    return r


class ShadowAnswers(unittest.TestCase):
    """The router's answers in shadow mode, held against route() on the same table (D-145)."""

    @classmethod
    def setUpClass(cls):
        cls.T = real_table()

    def test_an_answer_route_would_give_agrees_and_a_made_up_one_does_not(self):
        first = ask(difficulty="hard")
        right = rt.route(self.T, first, PLENTY)
        wrong = dict(right, model="kimi-k3", effort="high", rule="default")
        log = [shadow_row(700, first, right), shadow_row(701, first, wrong)]
        found = rt.shadow_answers(self.T, log)
        self.assertEqual([r["id"] for r in found["agreed"]], [700])
        self.assertEqual([r["id"] for r, _ in found["disagreed"]], [701])
        text = "\n".join(rt.shadow_section(self.T, log))
        self.assertIn("row 701", text)
        self.assertIn("`kimi-k3` high by `default`", text)

    def test_a_table_not_in_the_history_a_budget_and_an_error_are_kept_apart(self):
        first = ask(difficulty="simple")
        right = rt.route(self.T, first, PLENTY)
        budget = dict(right, rule="budget", model=None, effort=None, provider=None, cost_cap_usd=None,
                      passed_over=[{"model": right["model"], "effort": right["effort"], "why": "budget"}])
        log = [shadow_row(710, first, dict(right, table="1-0123456789ab")), shadow_row(711, first, budget),
               shadow_row(712, first, right, route_rule="error", route_model="", route_effort="", route_table="", route_detail="status 503: the loop is stopped"),
               row(713)]
        with mock.patch.object(rt, "tables_in_history", lambda versions: {}):
            found = rt.shadow_answers(self.T, log)
            text = "\n".join(rt.shadow_section(self.T, log))
        self.assertEqual([r["id"] for r in found["not_found"]], [710])
        self.assertEqual(found["earlier"], [])
        self.assertEqual([r["id"] for r in found["budget"]], [711])
        self.assertEqual(found["agreed"] + found["disagreed"], [])
        self.assertIn("`1-0123456789ab`, no commit of `config/generated/routing-table.json` holds", text)
        self.assertIn("row 711", text)

    def test_an_answer_from_an_earlier_table_is_put_to_that_table(self):
        # Two versions: the earlier gave the first write a cap of 0.5, the table now gives 1.0. The answer of the earlier
        # table agrees with that table and would disagree with this one, and one of a third version is not found.
        first = ask(difficulty="simple")
        old = copy.deepcopy(self.T)
        old["version"] = "1-0123456789ab"
        for v in old["variants"]:
            v["cost_cap_usd"] = 0.5
        then = rt.route(old, first, PLENTY)
        self.assertNotEqual(then["cost_cap_usd"], rt.route(self.T, first, PLENTY)["cost_cap_usd"])
        wrong = dict(then, cost_cap_usd=0.25)
        log = [shadow_row(720, first, then), shadow_row(721, first, wrong), shadow_row(722, first, dict(then, table="2-0123456789ab"))]
        asked = []

        def lookup(versions):
            asked.append(set(versions))
            return {"1-0123456789ab": old} if "1-0123456789ab" in versions else {}

        with mock.patch.object(rt, "tables_in_history", lookup):
            found = rt.shadow_answers(self.T, log)
            text = "\n".join(rt.shadow_section(self.T, log))
        self.assertEqual(asked[0], {"1-0123456789ab", "2-0123456789ab"})
        self.assertEqual([r["id"] for r in found["agreed"]], [720])
        self.assertEqual([r["id"] for r, _ in found["disagreed"]], [721])
        self.assertEqual([r["id"] for r in found["earlier"]], [720, 721])
        self.assertEqual([r["id"] for r in found["not_found"]], [722])
        self.assertIn("came from an earlier table, `1-0123456789ab`", text)
        self.assertIn("`2-0123456789ab`, no commit of", text)

    def test_more_than_one_version_is_named_in_the_plural(self):
        first = ask(difficulty="simple")
        tables = {}
        for n in (1, 2):
            old = copy.deepcopy(self.T)
            old["version"] = f"{n}-0123456789ab"
            tables[old["version"]] = old
        right = rt.route(self.T, first, PLENTY)
        log = [shadow_row(740, first, dict(right, table="1-0123456789ab")), shadow_row(741, first, dict(right, table="2-0123456789ab")),
               shadow_row(742, first, dict(right, table="3-0123456789ab")), shadow_row(743, first, dict(right, table="4-0123456789ab"))]
        with mock.patch.object(rt, "tables_in_history", lambda versions: {v: tables[v] for v in versions if v in tables}):
            text = "\n".join(rt.shadow_section(self.T, log))
        self.assertIn("came from earlier tables, `1-0123456789ab` and `2-0123456789ab`, which were read as they were committed", text)
        self.assertIn("From tables whose versions, `3-0123456789ab` and `4-0123456789ab`, no commit of", text)
        self.assertIn(f"only the {rt.HISTORY_COMMITS} latest commits", text)

    def test_a_takeover_and_the_handover_it_took_up_are_one_ask(self):
        # Build the record copies the handover row's route into the takeover's row (D-145).
        planning = ask(stage="plan", difficulty=None)
        first = ask(difficulty="simple")
        log = [shadow_row(730, planning, rt.route(self.T, planning, PLENTY), stage="plan", outcome="planned"),
               shadow_row(731, first, rt.route(self.T, first, PLENTY), outcome="reviewing"),
               shadow_row(732, first, rt.route(self.T, first, PLENTY), review_of=731)]
        found = rt.shadow_answers(self.T, log)
        self.assertEqual([r["id"] for r in found["agreed"]], [730, 732])
        text = "\n".join(rt.shadow_section(self.T, log))
        self.assertIn("holds 2 asks to the router", text)
        self.assertIn("2 answers were put to `route()`", text)

    def test_with_no_answer_the_section_says_so(self):
        self.assertIn("No row of the Run log holds an answer of the router in shadow mode.", "\n".join(rt.shadow_section(self.T, [row(1)])))


class TablesInHistory(unittest.TestCase):
    """The lookup of an earlier table by its version, on a made-up history of two versions."""

    def test_each_committed_version_is_found_and_another_is_not(self):
        env = {**os.environ, "GIT_AUTHOR_NAME": "Test", "GIT_AUTHOR_EMAIL": "test@example.invalid", "GIT_COMMITTER_NAME": "Test",
               "GIT_COMMITTER_EMAIL": "test@example.invalid", "GIT_CONFIG_GLOBAL": os.devnull, "GIT_CONFIG_NOSYSTEM": "1"}
        with tempfile.TemporaryDirectory() as d:
            root = Path(d)
            git = lambda *a: subprocess.run(["git", *a], cwd=root, env=env, check=True, capture_output=True, text=True)
            git("init", "-q", "-b", "main")
            path = root / "config" / "generated" / "routing-table.json"
            path.parent.mkdir(parents=True)
            for n in (1, 2):
                path.write_text(json.dumps({"version": f"{n}-0123456789ab", "n": n}))
                git("add", "-A")
                git("commit", "-q", "-m", f"Table {n}")
            path.write_text(json.dumps({"version": "3-0123456789ab", "n": 3}))
            with mock.patch.object(rt, "ROOT", root), mock.patch.object(rt, "GENERATED", path):
                found = rt.tables_in_history({"1-0123456789ab", "2-0123456789ab", "3-0123456789ab"})
                self.assertEqual(rt.tables_in_history(set()), {})
        self.assertEqual({v: t["n"] for v, t in found.items()}, {"1-0123456789ab": 1, "2-0123456789ab": 2})

    def test_only_the_latest_commits_are_read(self):
        env = {**os.environ, "GIT_AUTHOR_NAME": "Test", "GIT_AUTHOR_EMAIL": "test@example.invalid", "GIT_COMMITTER_NAME": "Test",
               "GIT_COMMITTER_EMAIL": "test@example.invalid", "GIT_CONFIG_GLOBAL": os.devnull, "GIT_CONFIG_NOSYSTEM": "1"}
        with tempfile.TemporaryDirectory() as d:
            root = Path(d)
            git = lambda *a: subprocess.run(["git", *a], cwd=root, env=env, check=True, capture_output=True, text=True)
            git("init", "-q", "-b", "main")
            path = root / "config" / "generated" / "routing-table.json"
            path.parent.mkdir(parents=True)
            for n in (1, 2):
                path.write_text(json.dumps({"version": f"{n}-0123456789ab", "n": n}))
                git("add", "-A")
                git("commit", "-q", "-m", f"Table {n}")
            with mock.patch.object(rt, "ROOT", root), mock.patch.object(rt, "GENERATED", path), mock.patch.object(rt, "HISTORY_COMMITS", 1):
                found = rt.tables_in_history({"1-0123456789ab", "2-0123456789ab"})
        self.assertEqual(sorted(found), ["2-0123456789ab"])

    def test_a_git_call_that_runs_out_of_time_finds_nothing_more(self):
        def slow(*a, **k):
            raise subprocess.TimeoutExpired(a[0], k.get("timeout"))
        with mock.patch.object(rt.subprocess, "run", slow):
            self.assertEqual(rt.tables_in_history({"1-0123456789ab"}), {})

    def test_outside_a_repository_nothing_is_found(self):
        with tempfile.TemporaryDirectory() as d:
            with mock.patch.object(rt, "ROOT", Path(d)), mock.patch.object(rt, "GENERATED", Path(d) / "config" / "generated" / "routing-table.json"):
                self.assertEqual(rt.tables_in_history({"1-0123456789ab"}), {})


class Record(unittest.TestCase):
    """What records/routing/table.md says of the router and of each cell."""

    @classmethod
    def setUpClass(cls):
        routing, _, loop, seeds = rt.load()
        log = rt.results.run_log()
        sources = rt.yaml.safe_load((rt.results.RECORDS / "pull-requests" / "sources.yaml").read_text())["repositories"]
        snapshots = [json.loads((rt.results.RECORDS / "pull-requests" / (s["repository"].replace("/", "-") + ".json")).read_text()) for s in sources]
        cls.log = log
        cls.page = rt.build(routing, seeds, loop, log, rt.split_of_each_issue(), snapshots, rt.results.load_findings(log), rt.generated())

    def test_each_counted_cell_gives_the_first_and_the_last_day_of_its_runs(self):
        section = self.page.split("## Counted runs in each cell", 1)[1].split("\n## ", 1)[0]
        lines = [l for l in section.splitlines() if l.startswith("| ")]
        head = [c.strip() for c in lines[0].strip("|").split("|")]
        self.assertIn("From", head)
        self.assertIn("To", head)
        by_id = {r["id"]: r for r in self.log}
        for line in lines[1:]:
            cells = dict(zip(head, (c.strip() for c in line.strip("|").split("|"))))
            ids = []
            for part in cells["Rows"].replace(" and ", ", ").split(", "):
                a, _, b = part.partition(" to ")
                ids += list(range(int(a), int(b) + 1)) if b else [int(a)]
            days = sorted(rt.results.day(by_id[i]["started_at"]) for i in ids if i in by_id)
            self.assertEqual((cells["From"], cells["To"]), (days[0], days[-1]), line)

    def test_the_record_no_longer_says_the_router_is_not_built(self):
        self.assertNotIn("designed and not built: no router reads them", self.page)
        self.assertNotIn("deploying the router, which is designed and not built", self.page)
        self.assertIn("## The router's answers against this script", self.page)


if __name__ == "__main__":
    unittest.main()
