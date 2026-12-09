"""The run slots in scripts/ledger.py: reading them and giving one back by hand (D-152). The control service is not asked:
each case answers in its place and records what would have been sent."""
import contextlib
import importlib.util
import io
import json
import unittest
from pathlib import Path
from unittest import mock

spec = importlib.util.spec_from_file_location("ledger_script", Path(__file__).with_name("ledger.py"))
ledger = importlib.util.module_from_spec(spec)
spec.loader.exec_module(ledger)

HOLDER = "e101-20261209T100000"
VIEW = {
    "limit": 2,
    "lease_minutes": 70,
    "state": "ok",
    "held": [
        {"holder": HOLDER, "issue_key": "ROA-1", "claimed": True, "stage": "write", "source": "loop",
         "since": "2026-12-09T10:00:00.000Z", "expires_at": "2026-12-09T11:10:00.000Z"},
        {"holder": "e102-20261209T100500", "issue_key": "ROA-17", "claimed": False, "stage": "write", "source": "replay",
         "since": "2026-12-09T10:05:00.000Z", "expires_at": "2026-12-09T11:15:00.000Z"},
    ],
}


def run(args, answers):
    """Runs the script with args, answering each request from answers in turn. Gives the requests, what was printed and
    the exit status."""
    sent = []

    def call(method, path, body=""):
        sent.append((method, path, body))
        return answers[len(sent) - 1]

    out = io.StringIO()
    status = 0
    with mock.patch.object(ledger, "call", call), mock.patch.object(ledger.sys, "argv", ["ledger.py", *args]), \
            contextlib.redirect_stdout(out):
        try:
            ledger.main()
        except SystemExit as e:
            status = e.code
    return sent, out.getvalue(), status


class Slots(unittest.TestCase):
    def test_lists_each_slot_with_its_issue_and_when_it_frees_itself(self):
        sent, out, status = run(["slots"], [(200, VIEW)])
        self.assertEqual(sent, [("GET", "/slots", "")])
        self.assertIn(status, (0, None))
        lines = out.splitlines()
        self.assertEqual(lines[0], "2 of 2 run slots held, a lease lasts 70 minutes, file ok")
        self.assertEqual(lines[1], f"2026-12-09T10:00:00.000Z  until 2026-12-09T11:10:00.000Z  {HOLDER}  ROA-1 claimed  write loop")
        self.assertEqual(lines[2], "2026-12-09T10:05:00.000Z  until 2026-12-09T11:15:00.000Z  e102-20261209T100500  ROA-17  write replay")
        self.assertEqual(len(lines), 3)

    def test_counts_only_the_leases_that_hold_a_slot_and_names_the_claims_of_a_hand_back(self):
        # A hand-back claims its issue with a lease that holds no slot (D-154), so it is not one of the slots held.
        view = {
            "limit": 1,
            "lease_minutes": 70,
            "state": "ok",
            "held": [
                {"holder": HOLDER, "issue_key": "ROA-1", "claimed": True, "slot": True, "stage": "write", "source": "loop",
                 "since": "2026-12-09T10:00:00.000Z", "expires_at": "2026-12-09T11:10:00.000Z"},
                {"holder": "e103-20261209T100600", "issue_key": "ROA-12", "claimed": True, "slot": False, "stage": "hand_back",
                 "source": "loop", "since": "2026-12-09T10:06:00.000Z", "expires_at": "2026-12-09T11:16:00.000Z"},
            ],
        }
        _, out, _ = run(["slots"], [(200, view)])
        lines = out.splitlines()
        self.assertEqual(lines[0], "1 of 1 run slots held, and 1 claim(s) of a hand-back without a slot, a lease lasts 70 minutes, file ok")
        self.assertEqual(lines[1], f"2026-12-09T10:00:00.000Z  until 2026-12-09T11:10:00.000Z  {HOLDER}  ROA-1 claimed  write loop")
        self.assertEqual(lines[2], "2026-12-09T10:06:00.000Z  until 2026-12-09T11:16:00.000Z  e103-20261209T100600  ROA-12 claimed no slot  hand_back loop")

    def test_says_when_the_file_could_not_be_read(self):
        _, out, _ = run(["slots"], [(200, {**VIEW, "state": "unreadable", "held": []})])
        self.assertIn("file unreadable", out)
        self.assertIn("no slot is given until a person has looked", out)

    def test_a_service_without_slots_ends_with_its_answer(self):
        sent, _, status = run(["slots"], [(404, {"error": "no such route"})])
        self.assertEqual(len(sent), 1)
        self.assertIn("status 404", str(status))


class ReleaseSlot(unittest.TestCase):
    def test_gives_one_holder_back_and_prints_the_answer(self):
        answer = {"released": True, "holders": [HOLDER], "written": True}
        sent, out, status = run(["release-slot", HOLDER], [(200, answer)])
        self.assertEqual(sent, [("POST", "/slots/release", json.dumps({"holder": HOLDER}))])
        self.assertEqual(out.strip(), "200 " + json.dumps(answer))
        self.assertEqual(status, 0)

    def test_fails_when_the_file_did_not_take_the_release(self):
        _, _, status = run(["release-slot", HOLDER], [(200, {"released": True, "holders": [HOLDER], "written": False})])
        self.assertEqual(status, 1)

    def test_a_holder_out_of_form_is_refused_before_anything_is_sent(self):
        for bad in ["e101", "p101-20261209T100000", "e101-20261209T10000", "e101-20261209T100000 ", "ROA-1"]:
            sent, _, status = run(["release-slot", bad], [])
            self.assertEqual(sent, [], bad)
            self.assertIn("holder", str(status), bad)


if __name__ == "__main__":
    unittest.main()
