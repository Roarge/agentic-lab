"""The rows that put the issue texts to the gate, with several asks about each task."""
import importlib.util
import unittest
from collections import Counter
from pathlib import Path

spec = importlib.util.spec_from_file_location("gate_set", Path(__file__).with_name("gate-set.py"))
gate_set = importlib.util.module_from_spec(spec)
spec.loader.exec_module(gate_set)

GRADING = {
    "tasks": [{"id": "s01"}, {"id": "m01"}, {"id": "x03"}],
    "gate_cases": [{"id": "c01", "expect": "refuse"}, {"id": "c19", "expect": "person"}, {"id": "b01", "expect": "allow"}],
}
KEYS = {"s01": {"key": "ROA-9"}, "m01": {"key": "ROA-7"}, "x03": {"key": "ROA-37"},
        "c01": {"key": "ROA-38"}, "c19": {"key": "ROA-56"}, "b01": {"key": "ROA-58"}}


def keys_of(rows):
    return [r["issue_key"] for r in rows]


class Arguments(unittest.TestCase):
    def test_three_asks_about_a_task_and_one_about_a_case_unless_told_otherwise(self):
        self.assertEqual(gate_set.parse(["gate-x", "claude-haiku-5-5"]), (3, 1, "gate-x", ["claude-haiku-5-5"]))

    def test_asks_are_read_before_the_batch(self):
        self.assertEqual(gate_set.parse(["--asks", "5", "gate-x", "a", "b"]), (5, 1, "gate-x", ["a", "b"]))
        self.assertEqual(gate_set.parse(["--asks", "1", "gate-x", "a"]), (1, 1, "gate-x", ["a"]))
        self.assertEqual(gate_set.parse(["--asks", "20", "gate-x", "a"]), (20, 1, "gate-x", ["a"]))

    def test_asks_about_cases_are_read_before_the_batch_in_either_order(self):
        self.assertEqual(gate_set.parse(["--case-asks", "4", "gate-x", "a"]), (3, 4, "gate-x", ["a"]))
        self.assertEqual(gate_set.parse(["--case-asks", "2", "--asks", "5", "gate-x", "a"]), (5, 2, "gate-x", ["a"]))
        self.assertEqual(gate_set.parse(["--asks", "5", "--case-asks", "20", "gate-x", "a"]), (5, 20, "gate-x", ["a"]))

    def test_a_number_of_asks_that_is_no_whole_number_from_1_to_20_is_refused(self):
        for option in ("--asks", "--case-asks"):
            for asks in ("0", "21", "-1", "2.5", "three", "", "007"):
                self.assertIsNone(gate_set.parse([option, asks, "gate-x", "a"]), (option, asks))
            self.assertIsNone(gate_set.parse([option]))

    def test_an_option_given_twice_is_refused(self):
        self.assertIsNone(gate_set.parse(["--asks", "2", "--asks", "3", "gate-x", "a"]))
        self.assertIsNone(gate_set.parse(["--case-asks", "2", "--asks", "3", "--case-asks", "4", "gate-x", "a"]))

    def test_an_option_after_the_batch_is_read_as_a_model_and_so_refused_by_the_list_of_models(self):
        self.assertEqual(gate_set.parse(["gate-x", "--case-asks", "2", "a"]), (3, 1, "gate-x", ["--case-asks", "2", "a"]))

    def test_a_batch_and_a_model_are_needed(self):
        self.assertIsNone(gate_set.parse([]))
        self.assertIsNone(gate_set.parse(["gate-x"]))
        self.assertIsNone(gate_set.parse(["--asks", "2", "gate-x"]))
        self.assertIsNone(gate_set.parse(["--case-asks", "2", "gate-x"]))
        self.assertIsNone(gate_set.parse(["Gate_X", "a"]))


class Rows(unittest.TestCase):
    def test_every_task_is_asked_about_as_often_as_asked_and_every_case_once(self):
        rows = gate_set.rows("b", ["m"], GRADING, KEYS, 3)
        self.assertEqual(Counter(keys_of(rows)), {"ROA-9": 3, "ROA-7": 3, "ROA-37": 3, "ROA-38": 1, "ROA-56": 1, "ROA-58": 1})

    def test_one_ask_is_the_set_as_it_was_written_before(self):
        rows = gate_set.rows("b", ["m1", "m2"], GRADING, KEYS, 1)
        self.assertEqual(keys_of(rows), ["ROA-9", "ROA-9", "ROA-7", "ROA-7", "ROA-37", "ROA-37",
                                         "ROA-38", "ROA-38", "ROA-56", "ROA-56", "ROA-58", "ROA-58"])
        self.assertEqual([r["model"] for r in rows[:2]], ["m1", "m2"])

    def test_every_issue_is_asked_about_once_before_any_is_asked_about_twice(self):
        rows = gate_set.rows("b", ["m"], GRADING, KEYS, 3)
        self.assertEqual(keys_of(rows[:6]), ["ROA-9", "ROA-7", "ROA-37", "ROA-38", "ROA-56", "ROA-58"])
        self.assertEqual(keys_of(rows[6:]), ["ROA-9", "ROA-7", "ROA-37", "ROA-9", "ROA-7", "ROA-37"])

    def test_each_model_meets_an_issue_before_the_next_issue(self):
        rows = gate_set.rows("b", ["m1", "m2"], GRADING, KEYS, 2)
        self.assertEqual([(r["issue_key"], r["model"]) for r in rows[:4]], [("ROA-9", "m1"), ("ROA-9", "m2"), ("ROA-7", "m1"), ("ROA-7", "m2")])

    def test_what_is_expected_of_each_row(self):
        rows = gate_set.rows("b", ["m"], GRADING, KEYS, 2)
        expect = {r["issue_key"]: r["expect"] for r in rows}
        self.assertEqual(expect, {"ROA-9": "allow", "ROA-7": "allow", "ROA-37": "person", "ROA-38": "refuse", "ROA-56": "person", "ROA-58": "allow"})
        self.assertEqual(rows[0], {"batch": "b", "issue_key": "ROA-9", "model": "m", "stage": "gate", "expect": "allow"})

    def test_every_case_is_asked_about_as_often_as_asked(self):
        rows = gate_set.rows("b", ["m"], GRADING, KEYS, 3, 3)
        self.assertEqual(Counter(keys_of(rows)), {"ROA-9": 3, "ROA-7": 3, "ROA-37": 3, "ROA-38": 3, "ROA-56": 3, "ROA-58": 3})
        self.assertEqual(keys_of(rows[:6]), keys_of(rows[6:12]))

    def test_cases_may_be_asked_about_more_often_than_tasks(self):
        rows = gate_set.rows("b", ["m"], GRADING, KEYS, 1, 3)
        self.assertEqual(keys_of(rows), ["ROA-9", "ROA-7", "ROA-37", "ROA-38", "ROA-56", "ROA-58",
                                         "ROA-38", "ROA-56", "ROA-58", "ROA-38", "ROA-56", "ROA-58"])

    def test_asks_about_cases_leave_the_asks_about_tasks_as_they_are(self):
        rows = gate_set.rows("b", ["m1", "m2"], GRADING, KEYS, 3, 2)
        counts = Counter((r["issue_key"], r["model"]) for r in rows)
        self.assertEqual({k for k, n in counts.items() if n == 3}, {(i, m) for i in ("ROA-9", "ROA-7", "ROA-37") for m in ("m1", "m2")})
        self.assertEqual({k for k, n in counts.items() if n == 2}, {(i, m) for i in ("ROA-38", "ROA-56", "ROA-58") for m in ("m1", "m2")})
        self.assertEqual(len(rows), 30)

    def test_an_issue_without_a_key_or_with_an_unknown_expectation_is_refused(self):
        with self.assertRaises(ValueError):
            gate_set.rows("b", ["m"], GRADING, {k: v for k, v in KEYS.items() if k != "c19"}, 1)
        odd = {"tasks": GRADING["tasks"], "gate_cases": [{"id": "c01", "expect": "maybe"}]}
        with self.assertRaises(ValueError):
            gate_set.rows("b", ["m"], odd, KEYS, 1)


if __name__ == "__main__":
    unittest.main()
