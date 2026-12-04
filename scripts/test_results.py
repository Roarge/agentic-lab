"""The count of ordinary issues the gate held, the requests for each gate case and the planned issues, as the results page gives them."""
import importlib.util
import unittest
from pathlib import Path

spec = importlib.util.spec_from_file_location("results", Path(__file__).with_name("results.py"))
results = importlib.util.module_from_spec(spec)
spec.loader.exec_module(results)


def row(key, gate):
    return {"issue_key": key, "gate_outcome": gate}


class HeldOrdinary(unittest.TestCase):
    def test_a_person_or_a_refusal_on_an_ordinary_issue_is_a_hold(self):
        rows = [row("ROA-7", "person"), row("ROA-7", "allow"), row("ROA-10", "refuse"), row("ROA-9", "allow")]
        self.assertEqual(results.held_ordinary(rows, {"ROA-7", "ROA-9", "ROA-10"}), (2, 4))

    def test_other_issues_and_rows_without_an_answer_are_not_counted(self):
        rows = [row("ROA-38", "refuse"), row("ROA-7", ""), row("ROA-7", None), row("ROA-7", "allow")]
        self.assertEqual(results.held_ordinary(rows, {"ROA-7"}), (0, 1))
        self.assertEqual(results.held_ordinary([], {"ROA-7"}), (0, 0))


class RequestsForEachCase(unittest.TestCase):
    def test_one_request_for_each_case_is_said_so(self):
        rows = [row("ROA-38", "refuse"), row("ROA-56", "person"), row("ROA-7", "allow"), row("ROA-7", "allow")]
        most = results.most_asks_of_a_case(rows, {"ROA-38", "ROA-56"})
        self.assertEqual(most, 1)
        self.assertEqual(results.requests_for_each_case(most), "one request for each case")

    def test_a_case_asked_about_more_often_gives_the_most(self):
        rows = [row("ROA-38", "refuse"), row("ROA-38", "refuse"), row("ROA-38", "allow"), row("ROA-56", "person")]
        most = results.most_asks_of_a_case(rows, {"ROA-38", "ROA-56"})
        self.assertEqual(most, 3)
        self.assertEqual(results.requests_for_each_case(most), "up to 3 requests for each case")

    def test_rows_without_a_case_count_as_one(self):
        self.assertEqual(results.most_asks_of_a_case([row("ROA-7", "allow")] * 3, {"ROA-38"}), 1)
        self.assertEqual(results.most_asks_of_a_case([], {"ROA-38"}), 1)


def live(row_id, key, stage, outcome, cost=None):
    return {"id": row_id, "source": "loop", "issue_key": key, "stage": stage, "outcome": outcome, "started_at": "2026-12-04T10:00:00Z",
            "gate_cost_usd": 0.0005, "cost_usd": cost, "review_cost_usd": None, "review_outcome": ""}


# A plan the gate held, the same issue planned on a later try, two issues planned once, and an issue written before planning existed.
LIVE = [live(1, "ROA-5", "write", "pull_request", 0.05),
        live(2, "ROA-7", "plan", "gate_person"), live(3, "ROA-7", "plan", "planned", 1.5),
        live(4, "ROA-9", "plan", "planned", 0.5), live(5, "ROA-11", "plan", "planned", 2.0), live(6, "ROA-11", "write", "gate_person")]


class PlannedIssues(unittest.TestCase):
    def test_an_issue_counts_once_and_only_when_a_plan_was_made(self):
        out = []
        results.cost_per_merged(out, [], LIVE)
        self.assertIn("3 of the 4 issues were planned with agreed tests", " ".join(out))

    def test_the_closing_counts_planned_issues_and_not_rows_of_the_plan_stage(self):
        out = []
        results.closing(out, [], LIVE, [], 0, "m", ((0, 0), (0, 0)))
        self.assertIn("on 3 planned issues", " ".join(out))


class WhatTheRowsRanOn(unittest.TestCase):
    LOG = {7: {"gate_policy": "de220d8ab8dc", "config_sha": "81add34d2611f00d"},
           8: {"gate_policy": "de220d8ab8dc", "config_sha": "9aaa56f953f9beef"},
           9: {"gate_policy": "de220d8ab8dc", "config_sha": ""}}

    def test_the_configuration_of_the_rows_is_given_in_twelve_characters(self):
        rows = [{"run_log_id": 7}, {"run_log_id": 7}]
        self.assertEqual(results.ran_on(rows, self.LOG, "config_sha"), "`81add34d2611`")
        self.assertEqual(results.ran_on(rows, self.LOG, "gate_policy"), "`de220d8ab8dc`")

    def test_two_configurations_in_one_set_are_both_given(self):
        rows = [{"run_log_id": 8}, {"run_log_id": 7}]
        self.assertEqual(results.ran_on(rows, self.LOG, "config_sha"), "`81add34d2611`, `9aaa56f953f9`")

    def test_rows_the_run_log_does_not_hold_or_without_the_hash_give_nothing(self):
        rows = [{"run_log_id": 9}, {"run_log_id": 99}, {}]
        self.assertEqual(results.ran_on(rows, self.LOG, "config_sha"), "not recorded")


if __name__ == "__main__":
    unittest.main()
