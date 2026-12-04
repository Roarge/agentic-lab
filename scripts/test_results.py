"""The count of ordinary issues the gate held, as the results page gives it."""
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


if __name__ == "__main__":
    unittest.main()
