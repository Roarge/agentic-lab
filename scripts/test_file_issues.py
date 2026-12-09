"""Tests of the guard in scripts/file-issues.py that keeps the marker line of
an issue Report found work filed when it is adopted as an original (D-147).
Nothing here asks n8n or Linear.

  python -m unittest discover -s scripts -p 'test_*.py'
"""
import importlib.util
import unittest
from pathlib import Path
from unittest import mock

HERE = Path(__file__).resolve().parent
spec = importlib.util.spec_from_file_location("file_issues", HERE / "file-issues.py")
fi = importlib.util.module_from_spec(spec)
spec.loader.exec_module(fi)

MARKER = "Noted with pull request #5 of Owner/node, point 1."
# Linear writes a stored description back with a backslash before some punctuation.
STORED = "While working on it, a point was noted.\n\n> the point\n\nNoted with pull request \\#5 of Owner/node, point 1\\."
RUNBOOK = (HERE.parent / "docs" / "runbook.md").read_text()


class LostMarker(unittest.TestCase):

    def test_an_issue_without_a_marker_loses_nothing(self):
        self.assertIsNone(fi.lost_marker("Any text.", "Other text.\n"))

    def test_an_original_that_ends_with_the_marker_keeps_it(self):
        self.assertIsNone(fi.lost_marker(STORED, "## What to do\n\nFix it.\n\n" + MARKER + "\n"))

    def test_an_original_without_the_marker_loses_it(self):
        self.assertEqual(fi.lost_marker(STORED, "## What to do\n\nFix it.\n"), MARKER)

    def test_the_marker_has_to_be_the_last_line(self):
        self.assertEqual(fi.lost_marker(STORED, MARKER + "\n\nFix it.\n"), MARKER)

    def test_a_token_is_put_in_before_the_comparison(self):
        keys = {"s01": {"key": "ROA-9", "uuid": "u9"}}
        self.assertIsNone(fi.lost_marker(STORED, fi.text_for({"body": "See {{s01}}.\n\n" + MARKER + "\n"}, keys)))


    def test_a_marker_counts_only_as_the_last_line(self):
        quoted = "While working on it, a point was noted.\n\n> Noted with pull request #7 of Owner/node, point 1.\n\nThe rest."
        self.assertIsNone(fi.lost_marker(quoted, "Fix it.\n"))
        faked = "A note.\n\n> Noted with pull request \\#5 of Owner/node, point 1\\.\n\n" + "Noted with pull request \\#7 of Owner/node, point 1\\."
        self.assertEqual(fi.lost_marker(faked, "Fix it.\n"), "Noted with pull request #7 of Owner/node, point 1.")

    def test_a_token_of_an_issue_not_created_yet_is_no_error(self):
        self.assertIsNone(fi.lost_marker(STORED, "See {{s01}}.\n\n" + MARKER + "\n"))


class Filing(unittest.TestCase):

    def run_main(self, bodies, stored, missing=()):
        issues = {i: {"title": i, "kind": "Bug", "requester": "Maintainer", "depends_on": [], "body": b, "rank": n} for n, (i, b) in enumerate(bodies.items())}
        cfg = {"workspace": {"team_id": "t", "state_backlog": "b", "labels": {"Bug": "l1", "Maintainer": "l2"}},
               "issues": {i: {"key": "ROA-" + str(n), "uuid": "u" + i} for n, i in enumerate(bodies) if i not in missing}}
        calls = []

        def call(op, variables):
            calls.append(op)
            if op == "create":
                return {"issueCreate": {"issue": {"identifier": "ROA-99", "id": "u" + variables["input"]["title"]}}}
            if op == "read":
                i = variables["id"][1:]
                return {"issue": {"identifier": cfg["issues"][i]["key"], "title": i, "description": stored[i],
                                  "labels": {"nodes": [{"name": "Bug"}, {"name": "Maintainer"}]}, "state": {"name": "Backlog"}}}
            return {}
        with mock.patch.object(fi, "load", return_value=(cfg, issues)), mock.patch.object(fi, "call", side_effect=call), \
                mock.patch.object(fi.sys, "argv", ["file-issues.py"]), mock.patch.object(fi, "KEYS") as keys_file:
            with self.assertRaises(SystemExit) as stop:
                fi.main()
        return calls, stop.exception.code

    def test_an_original_that_drops_the_marker_stops_the_script_before_any_description_is_set(self):
        calls, code = self.run_main({"s01": "Plain.\n", "s02": "Fix it.\n"}, {"s01": "Plain.", "s02": STORED})
        self.assertNotIn("update", calls)
        self.assertIn(MARKER, str(code))

    def test_the_guard_comes_before_a_missing_issue_is_created(self):
        calls, code = self.run_main({"s01": "Plain.\n", "s02": "Fix it.\n"}, {"s02": STORED}, missing=("s01",))
        self.assertNotIn("create", calls)
        self.assertNotIn("update", calls)
        self.assertIn(MARKER, str(code))

    def test_an_existing_issue_whose_body_names_a_new_one_passes_the_guard(self):
        calls, _ = self.run_main({"s01": "Plain.\n", "s02": "See {{s01}}.\n\n" + MARKER + "\n"}, {"s01": "Plain.", "s02": STORED}, missing=("s01",))
        self.assertIn("create", calls)
        self.assertEqual(calls.count("update"), 2)

    def test_an_original_that_keeps_it_is_set(self):
        calls, _ = self.run_main({"s01": "Plain.\n", "s02": "Fix it.\n\n" + MARKER + "\n"}, {"s01": "Plain.", "s02": STORED})
        self.assertEqual(calls.count("update"), 2)


class Runbook(unittest.TestCase):

    def test_the_adoption_step_keeps_the_marker_line(self):
        section = RUNBOOK.split("## Work found outside an issue", 1)[1].split("\n## ", 1)[0]
        step = next(line for line in section.splitlines() if line.startswith("1. "))
        self.assertIn("End the original's text with the found issue's marker line exactly as it stands", step)
        self.assertIn("Noted with pull request #N of <repository>, point k.", step)


if __name__ == "__main__":
    unittest.main()
