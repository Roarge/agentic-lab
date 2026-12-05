"""Tests of scripts/routing-table.py: the schema of config/routing.yaml, which writer runs count in a cell of the
routing table and which are left out, what a pass is, and the exact binomial bound the rule uses (D-030, D-078).

  python -m unittest discover -s scripts -p 'test_*.py'
"""
import copy
import importlib.util
import json
import math
import unittest
from pathlib import Path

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


if __name__ == "__main__":
    unittest.main()
