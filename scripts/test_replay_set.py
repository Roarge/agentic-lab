"""What scripts/replay-set.py says of the rows of a set that a run left without an outcome. A replay that found no run
slot holds nothing, writes its row in the Run log with the cause no_run_slot or slot_unavailable and leaves its row of
the set without an outcome (D-152), so the script names each such row once the run has ended, with the cause from the
Run log, and says nothing of a set whose rows all have their outcome.

  python -m unittest discover -s scripts -p 'test_*.py'
"""
import contextlib
import importlib.util
import io
import unittest
from pathlib import Path
from unittest import mock

spec = importlib.util.spec_from_file_location("replay_set", Path(__file__).with_name("replay-set.py"))
replay_set = importlib.util.module_from_spec(spec)
spec.loader.exec_module(replay_set)


def set_row(id, outcome="", stage="write", issue_key="ROA-11", model="hy4-flash", created="2026-12-09T10:00:00.000Z"):
    return {"id": id, "batch": "b1", "issue_key": issue_key, "model": model, "stage": stage, "outcome": outcome, "createdAt": created}


def log_row(id, cause, stage="write", issue_key="ROA-11", model="hy4-flash", started="2026-12-09T10:05:00.000Z", source="replay"):
    return {"id": id, "source": source, "issue_key": issue_key, "model": model, "stage": stage, "outcome": "failed" if cause else "verified",
            "cause": cause, "started_at": started, "run_slot": "refused 1/1" if cause == "no_run_slot" else ""}


class LeftWithoutAnOutcome(unittest.TestCase):
    def test_a_row_whose_replay_found_no_run_slot_is_named_with_its_cause_and_its_row(self):
        lines = replay_set.left_without_outcome([set_row(3), set_row(4, outcome="verified")], [log_row(40, "no_run_slot")])
        self.assertEqual(lines, ["Row 3 of the set (ROA-11 on hy4-flash, write) has no outcome: its replay ended with no_run_slot in Run log row 40, "
                                 "held nothing and runs again with the next run of the set."])

    def test_slot_unavailable_and_a_refused_budget_are_named_the_same_way(self):
        for cause in ("slot_unavailable", "budget_month"):
            with self.subTest(cause=cause):
                lines = replay_set.left_without_outcome([set_row(3)], [log_row(40, cause)])
                self.assertEqual(len(lines), 1)
                self.assertIn(f"ended with {cause} in Run log row 40", lines[0])

    def test_the_latest_replay_of_the_same_issue_model_and_stage_since_the_row_was_added_is_the_one_read(self):
        log = [log_row(30, "no_run_slot", started="2026-12-09T09:00:00.000Z"),
               log_row(41, "no_run_slot"), log_row(42, "slot_unavailable", started="2026-12-09T10:06:00.000Z"),
               log_row(43, "no_run_slot", model="claude-haiku-5-5", started="2026-12-09T10:07:00.000Z"),
               log_row(44, "no_run_slot", stage="gate", started="2026-12-09T10:08:00.000Z"),
               log_row(45, "no_run_slot", source="loop", started="2026-12-09T10:09:00.000Z")]
        lines = replay_set.left_without_outcome([set_row(3)], log)
        self.assertEqual(len(lines), 1)
        self.assertIn("ended with slot_unavailable in Run log row 42", lines[0])

    def test_a_row_whose_stage_is_left_empty_is_a_write(self):
        lines = replay_set.left_without_outcome([set_row(3, stage="")], [log_row(40, "no_run_slot")])
        self.assertIn("Run log row 40", lines[0])

    def test_a_row_without_a_replay_in_the_run_log_is_named_as_such(self):
        lines = replay_set.left_without_outcome([set_row(3)], [log_row(30, "no_run_slot", started="2026-12-09T09:00:00.000Z")])
        self.assertEqual(lines, ["Row 3 of the set (ROA-11 on hy4-flash, write) has no outcome, and no replay of it is in the Run log since it was added."])

    def test_a_set_whose_rows_all_have_their_outcome_says_nothing(self):
        self.assertEqual(replay_set.left_without_outcome([set_row(3, outcome="verified"), set_row(4, outcome="gate_allow", stage="gate")], [log_row(40, "")]), [])


class Wait(unittest.TestCase):
    def run_wait(self, set_rows, log_rows):
        def ask(body):
            if body["action"] == "status":
                return 200, {"status": "completed"}
            if body["action"] == "rows":
                return 200, {"rows": log_rows if body.get("table") == "log" else set_rows}
            raise AssertionError(body)

        err = io.StringIO()
        with mock.patch.object(replay_set, "ask", ask), mock.patch("sys.argv", ["replay-set.py", "wait", "run1"]), contextlib.redirect_stderr(err), \
                contextlib.redirect_stdout(io.StringIO()), self.assertRaises(SystemExit) as ended:
            replay_set.main()
        return ended.exception.code, err.getvalue()

    def test_wait_names_the_rows_left_without_an_outcome_once_the_run_has_ended(self):
        code, err = self.run_wait([set_row(3)], [log_row(40, "no_run_slot")])
        self.assertEqual(code, 0)
        self.assertIn("Row 3 of the set (ROA-11 on hy4-flash, write) has no outcome: its replay ended with no_run_slot in Run log row 40", err)

    def test_wait_says_nothing_more_when_every_row_has_its_outcome(self):
        code, err = self.run_wait([set_row(3, outcome="verified")], [])
        self.assertEqual(code, 0)
        self.assertEqual(err, "")


if __name__ == "__main__":
    unittest.main()
