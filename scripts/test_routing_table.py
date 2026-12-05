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


# ---------------------------------------------------------------- the table the router reads, and its answers (D-081)

MODELS_FULL = rt.load_models()
ISSUE_KEY = __import__("re").compile(r"\b[A-Z][A-Z0-9]{0,9}-[0-9]{1,6}\b")


def real_table():
    log = rt.results.lines_of(rt.results.RECORDS / "run-log" / "rows.jsonl")
    return rt.table(ROUTING, SEEDS, MODELS_FULL, LOOP, log, rt.split_of_each_issue(), rt.results.load_findings(log), "0" * 64)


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
    def test_on_the_records_no_rule_makes_a_choice_and_the_fixed_writer_stays(self):
        t = real_table()
        for d in rt.DIFFICULTIES:
            self.assertEqual(t["difficulties"][d]["rule"], "no_choice", d)
            self.assertEqual(t["difficulties"][d]["default"], {"model": "claude-haiku-5-5", "effort": "medium"})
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
            self.assertNotIn("kimi-k3@medium", links)
            self.assertFalse(any(x["model"] in ("kimi-k3", "qwen4-max") for x in links.values()))

    def test_the_table_holds_no_issue_key_and_says_where_it_came_from(self):
        t = real_table()
        self.assertIsNone(ISSUE_KEY.search(json.dumps(t)), ISSUE_KEY.search(json.dumps(t)))
        self.assertRegex(t["version"], r"\A[0-9]+-[0-9a-f]{12}\Z")
        self.assertEqual(t["version"], f"{t['last_row']}-{'0' * 12}")

    def test_a_cap_is_the_run_cap_unless_the_rules_give_one(self):
        t = real_table()
        own = {(v["model"], v["effort"]): v["cost_cap_usd"] for v in ROUTING["variants"] if "cost_cap_usd" in v}
        self.assertEqual(own, {("claude-opus-5-5", "medium"): 2.5, ("claude-opus-5-5", "high"): 2.5, ("kimi-k3", "medium"): 2.5})
        self.assertTrue(all(v["cost_cap_usd"] == own.get((v["model"], v["effort"]), LOOP["run"]["caps"]["cost_usd"]) for v in t["variants"]))
        self.assertEqual(t["planner"]["cost_cap_usd"], LOOP["planner"]["caps"]["cost_usd"])
        routing = copy.deepcopy(ROUTING)
        routing["variants"][2]["cost_cap_usd"] = 2.5
        del routing["variants"][3]["cost_cap_usd"]
        self.assertEqual(rt.problems(routing, set(MODELS_FULL), LOOP, SEEDS), [])
        log = [plan(1)]
        t = rt.table(routing, SEEDS, MODELS_FULL, LOOP, log, {"ROA-1": "calibration"}, [], "0" * 64)
        self.assertEqual(next(v for v in t["variants"] if (v["model"], v["effort"]) == ("claude-opus-5-5", "medium"))["cost_cap_usd"], 2.5)
        for bad in (0, -1, "1", 99, True):
            routing["variants"][2]["cost_cap_usd"] = bad
            self.assertTrue(rt.problems(routing, set(MODELS_FULL), LOOP, SEEDS), bad)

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

    def test_each_admitted_variant_has_a_stronger_one_or_the_reference(self):
        t = real_table()
        ref = t["reference"]
        for d in rt.DIFFICULTIES:
            links = t["difficulties"][d]["stronger"]
            admitted = [f"{v['model']}@{v['effort']}" for v in t["variants"] if v["admitted"]]
            self.assertEqual(sorted(links), sorted(a for a in admitted if a != "claude-opus-5-5@medium"))
            est = {f"{x['model']}@{x['effort']}": x["pass_estimate"] for x in t["difficulties"][d]["ladder"]}
            for v, up in links.items():
                target = f"{up['model']}@{up['effort']}"
                self.assertTrue(up == ref or (est.get(v) is not None and est[target] > est[v]), (d, v, up))
        # At hard the fixed writer's estimate is 0.600, its seed of 0.400 and one counted pass, and the next higher is
        # claude-sonnet-5-5's seed of 0.639. At medium its 7 passes in 7 put it above every seed, so the reference is next.
        # At simple, hy4-flash has no seed and 3 counted passes in 3, fewer than rule.ladder_minimum_runs, so the reference is next.
        self.assertEqual(t["difficulties"]["hard"]["stronger"]["claude-haiku-5-5@medium"], {"model": "claude-sonnet-5-5", "effort": "medium"})
        self.assertEqual(t["difficulties"]["medium"]["stronger"]["claude-haiku-5-5@medium"], ref)
        self.assertEqual(t["difficulties"]["simple"]["stronger"]["claude-haiku-5-5@medium"], ref)

    def test_a_variant_without_a_seed_can_be_kept_off_the_ladder_until_it_has_runs_enough(self):
        routing = copy.deepcopy(ROUTING)
        self.assertEqual(routing["rule"]["ladder_minimum_runs"], 5)
        log = rt.results.lines_of(rt.results.RECORDS / "run-log" / "rows.jsonl")
        t = rt.table(routing, SEEDS, MODELS_FULL, LOOP, log, rt.split_of_each_issue(), rt.results.load_findings(log), "0" * 64)
        self.assertEqual(t["difficulties"]["simple"]["stronger"]["claude-haiku-5-5@medium"], t["reference"])
        self.assertNotIn("hy4-flash", [x["model"] for x in t["difficulties"]["simple"]["ladder"]])
        # Without the key, its three passes put it on the ladder, above the fixed writer.
        del routing["rule"]["ladder_minimum_runs"]
        self.assertEqual(rt.problems(routing, set(MODELS_FULL), LOOP, SEEDS), [])
        t = rt.table(routing, SEEDS, MODELS_FULL, LOOP, log, rt.split_of_each_issue(), rt.results.load_findings(log), "0" * 64)
        self.assertEqual(t["difficulties"]["simple"]["stronger"]["claude-haiku-5-5@medium"], {"model": "hy4-flash", "effort": "medium"})
        for bad in (-1, 1.5, "5", True):
            routing["rule"]["ladder_minimum_runs"] = bad
            self.assertTrue(rt.problems(routing, set(MODELS_FULL), LOOP, SEEDS), bad)


class Route(unittest.TestCase):
    T = None

    @classmethod
    def setUpClass(cls):
        cls.T = real_table()

    def go(self, headroom=PLENTY, **kw):
        return rt.route(self.T, ask(**kw), headroom)

    def test_a_first_attempt_takes_the_default_of_its_difficulty(self):
        a = self.go()
        self.assertEqual((a["rule"], a["model"], a["effort"], a["provider"]), ("no_choice", "claude-haiku-5-5", "medium", "anthropic"))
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
        # Every rule this table can give: `default` needs a counted run of the reference, which no difficulty has.
        self.assertEqual({e["answer"]["rule"] for e in t["examples"]["answers"]}, set(rt.RULES) - {"default"})
        for e in t["examples"]["answers"]:
            self.assertEqual(rt.route(t, e["ask"], e["headroom"]), e["answer"])
        self.assertEqual({e["ask"]["mode"] for e in t["examples"]["answers"]}, {"shadow", "on"})
        for bad in t["examples"]["refused"]:
            with self.assertRaises(ValueError, msg=bad):
                rt.route(t, bad, PLENTY)
        # A table with a default the rules chose has an example of it too.
        made = synthetic(ref_runs=2, ref_passes=2)
        self.assertIn("default", {e["answer"]["rule"] for e in made["examples"]["answers"]})

    def test_the_generated_table_on_disk_is_the_one_that_would_be_written(self):
        on_disk = json.loads(rt.GENERATED.read_text())
        self.assertEqual(on_disk, rt.generated())


if __name__ == "__main__":
    unittest.main()
