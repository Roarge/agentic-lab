"""What scripts/replay-set.py says of the rows of a set that a run left without an outcome. A replay that found no run
slot holds nothing, writes its row in the Run log with the cause no_run_slot or slot_unavailable and leaves its row of
the set without an outcome (D-152), so the script names each such row once the run has ended, with the cause from the
Run log, and says nothing of a set whose rows all have their outcome.

  python -m unittest discover -s scripts -p 'test_*.py'
"""
import contextlib
import datetime
import importlib.util
import io
import json
import unittest
from collections import Counter
from pathlib import Path
from unittest import mock

import yaml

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


class FakeN8n:
    """The webhook of `Run a replay set`, with the set and the Run log in memory, and a clock that only sleep moves.

    Each start takes the next word of `plans` for the rows of the set that have no outcome when it is made. Two reads of
    the set later the word acts: an outcome (verified or failed) gives the row its outcome and writes its Run log row, a
    cause (no_run_slot, slot_unavailable, budget_month, execution_stopped) writes a Run log row with that cause and leaves
    the row without one, `logged` writes a verified Run log row and leaves the set's row as it was, and `nothing` does
    nothing. A start with no word left is refused, as n8n refuses one while another run is under way. `fail` names how
    many of the next asks of an action raise an error of the network, as urlopen does when n8n is down."""

    def __init__(self, set_rows=(), log_rows=(), plans=(), fail=None):
        self.fail = dict(fail or {})
        self.set = [dict(r) for r in set_rows]
        self.log = [dict(r) for r in log_rows]
        self.plans = list(plans)
        self.calls = []
        self.added = []
        self.starts = 0
        self.pending = []
        self.clock = 0

    def stamp(self):
        return (datetime.datetime(2026, 12, 11, 9, 0, tzinfo=datetime.timezone.utc)
                + datetime.timedelta(seconds=self.clock)).strftime("%Y-%m-%dT%H:%M:%S.000Z")

    def sleep(self, seconds):
        self.clock += seconds

    def now(self):
        return self.clock

    def act(self):
        for job in list(self.pending):
            job["reads"] -= 1
            if job["reads"] > 0:
                continue
            self.pending.remove(job)
            for row in job["rows"]:
                word = job["word"]
                if word == "nothing":
                    continue
                log_id = max([r["id"] for r in self.log] + [900]) + 1
                cause = "" if word in ("verified", "failed", "logged") else word
                outcome = "verified" if word in ("verified", "logged") else "failed"
                self.log.append({"id": log_id, "source": "replay", "issue_key": row["issue_key"], "model": row["model"],
                                 "stage": "" if word == "execution_stopped" else row["stage"], "outcome": outcome,
                                 "cause": "review_blocking" if word == "failed" else cause, "started_at": self.stamp()})
                if word in ("verified", "failed"):
                    row.update(outcome=word, cost_usd=0.1, run_log_id=log_id)

    def ask(self, body):
        action = body["action"]
        self.calls.append(action)
        if self.fail.get(action):
            self.fail[action] -= 1
            raise ConnectionRefusedError(111, "refused at http://127.0.0.1:5678/webhook/secret-path")
        if action == "add":
            first = max([r["id"] for r in self.set] + [0]) + 1
            for i, row in enumerate(body["rows"]):
                self.set.append({**row, "id": first + i, "outcome": "", "createdAt": self.stamp()})
                self.added.append(first + i)
            return 200, {"added": len(body["rows"]), "first_id": first, "last_id": first + len(body["rows"]) - 1}
        if action == "start":
            if not self.plans:
                return 409, {"message": "a run is under way"}
            self.starts += 1
            self.pending.append({"rows": [r for r in self.set if not r["outcome"]], "word": self.plans.pop(0), "reads": 2})
            return 201, {"id": f"run{self.starts}"}
        if action == "rows":
            if body.get("table") == "log":
                return 200, {"rows": [dict(r) for r in self.log]}
            self.act()
            return 200, {"rows": [dict(r) for r in self.set]}
        raise AssertionError(body)


def grid_row(issue_key="ROA-9", model="hy4-flash", batch="training-simple-1"):
    return {"batch": batch, "issue_key": issue_key, "model": model, "stage": "write", "effort": "medium", "expect": "verified"}


class Drive(unittest.TestCase):
    """`drive` puts the rows of a file to the set one at a time and waits for each row, not for n8n's run of the set. In
    n8n 3.4.3 a run of the set takes a case as finished once its execution waits at a Wait node, so a run that held
    every row would start the next write while the first still runs, and the run slots would refuse it (D-159)."""

    def drive(self, n8n, rows, batch=None):
        out, err = io.StringIO(), io.StringIO()
        with contextlib.redirect_stdout(out), contextlib.redirect_stderr(err):
            code = replay_set.drive(rows, batch, n8n.ask, n8n.sleep, n8n.now)
        return code, out.getvalue(), err.getvalue()

    def test_each_row_is_added_alone_and_waited_for_before_the_next_is_added(self):
        n8n = FakeN8n(plans=["verified", "failed"])
        code, out, _ = self.drive(n8n, [grid_row("ROA-9"), grid_row("ROA-10")])
        self.assertEqual(code, 0)
        self.assertEqual(n8n.added, [1, 2])
        self.assertEqual(n8n.starts, 2)
        # The second row went in only after the first had its outcome.
        first_start, second_add = n8n.calls.index("start"), [i for i, c in enumerate(n8n.calls) if c == "add"][1]
        self.assertTrue(first_start < second_add)
        self.assertEqual([r["outcome"] for r in n8n.set], ["verified", "failed"])
        self.assertIn("Row 1 of the set (ROA-9 on hy4-flash, training-simple-1): verified", out)
        self.assertIn("Row 2 of the set (ROA-10 on hy4-flash, training-simple-1): failed", out)
        self.assertTrue(out.endswith("2 rows ran in this drive, for USD 0.2000 together, writers and reviews.\n"), out)

    def test_a_row_whose_replay_found_no_run_slot_is_started_again_and_not_added_twice(self):
        n8n = FakeN8n(plans=["no_run_slot", "no_run_slot", "verified"])
        code, out, err = self.drive(n8n, [grid_row()])
        self.assertEqual(code, 0)
        self.assertEqual(n8n.added, [1])
        self.assertEqual(n8n.starts, 3)
        self.assertEqual(n8n.set[0]["outcome"], "verified")
        self.assertEqual(err.count("found no run slot"), 2)

    def test_a_row_that_never_gets_a_slot_stops_the_drive_after_the_most_tries(self):
        n8n = FakeN8n(plans=["no_run_slot"] * (replay_set.MOST_TRIES + 5))
        code, _, err = self.drive(n8n, [grid_row(), grid_row("ROA-10")])
        self.assertEqual(code, 1)
        self.assertEqual(n8n.starts, replay_set.MOST_TRIES)
        self.assertEqual(n8n.added, [1])
        self.assertIn("no run slot", err)

    def test_a_refused_budget_stops_the_drive_before_the_next_row(self):
        for cause in ("budget_month", "budget_stop"):
            with self.subTest(cause=cause):
                n8n = FakeN8n(plans=[cause, "verified"])
                code, _, err = self.drive(n8n, [grid_row(), grid_row("ROA-10")])
                self.assertEqual(code, 1)
                self.assertEqual(n8n.added, [1])
                self.assertEqual(n8n.starts, 1)
                self.assertIn(cause, err)

    def test_an_execution_that_stopped_stops_the_drive(self):
        n8n = FakeN8n(plans=["execution_stopped", "verified"])
        code, _, err = self.drive(n8n, [grid_row(), grid_row("ROA-10")])
        self.assertEqual(code, 1)
        self.assertEqual(n8n.added, [1])
        self.assertIn("execution_stopped", err)

    def test_a_row_the_run_log_has_and_the_set_never_shows_stops_the_drive(self):
        n8n = FakeN8n(plans=["logged", "verified"])
        code, _, err = self.drive(n8n, [grid_row(), grid_row("ROA-10")])
        self.assertEqual(code, 1)
        self.assertEqual(n8n.added, [1])
        self.assertIn("Run log row 901", err)

    def test_a_row_that_shows_nothing_within_the_limit_stops_the_drive(self):
        n8n = FakeN8n(plans=["nothing", "verified"])
        code, _, err = self.drive(n8n, [grid_row(), grid_row("ROA-10")])
        self.assertEqual(code, 1)
        self.assertEqual(n8n.added, [1])
        self.assertGreaterEqual(n8n.clock, replay_set.ROW_LIMIT_S)
        self.assertIn("Look at its execution in n8n", err)

    def test_a_start_that_n8n_refuses_stops_the_drive(self):
        n8n = FakeN8n(plans=[])
        code, _, err = self.drive(n8n, [grid_row()])
        self.assertEqual(code, 1)
        self.assertEqual(n8n.added, [1])
        self.assertIn("409", err)

    def test_a_set_with_a_row_without_an_outcome_is_refused_before_anything_is_added(self):
        n8n = FakeN8n(set_rows=[set_row(7)], plans=["verified"])
        code, _, err = self.drive(n8n, [grid_row()])
        self.assertEqual(code, 1)
        self.assertEqual(n8n.added, [])
        self.assertEqual(n8n.starts, 0)
        self.assertIn("Row 7", err)

    def test_rows_that_another_run_added_meanwhile_are_waited_for(self):
        # A pass of the weekly checks adds its rows and runs them. The drive waits until they have their outcome.
        n8n = FakeN8n(plans=["verified", "verified"])
        real_ask = n8n.ask
        state = {"pass_added": False}

        def ask(body):
            answer = real_ask(body)
            if body["action"] == "rows" and not state["pass_added"] and n8n.set and n8n.set[0]["outcome"]:
                state["pass_added"] = True
                n8n.set.append({**set_row(50, stage="gate", issue_key="ROA-40"), "createdAt": n8n.stamp()})
            elif state["pass_added"] and n8n.clock > 600:
                for r in n8n.set:
                    if r["id"] == 50:
                        r["outcome"] = "gate_refuse"
            return answer

        n8n.ask = ask
        code, _, _ = self.drive(n8n, [grid_row(), grid_row("ROA-10")])
        self.assertEqual(code, 0)
        self.assertEqual(n8n.added, [1, 51])
        self.assertGreater(n8n.clock, 600)

    def test_rows_already_run_are_passed_over_so_that_a_drive_can_be_taken_up_again(self):
        done = {**grid_row(), "id": 4, "outcome": "verified", "createdAt": "2026-12-11T08:00:00.000Z"}
        n8n = FakeN8n(set_rows=[done], plans=["verified"])
        code, out, _ = self.drive(n8n, [grid_row(), grid_row("ROA-10")])
        self.assertEqual(code, 0)
        self.assertEqual(n8n.added, [5])
        self.assertIn("ROA-9 on hy4-flash, training-simple-1, has its outcome in row 4", out)

    def test_only_the_rows_of_the_named_batch_are_driven(self):
        n8n = FakeN8n(plans=["verified"])
        code, _, _ = self.drive(n8n, [grid_row(batch="training-simple-1"), grid_row(batch="training-medium", issue_key="ROA-12")], "training-medium")
        self.assertEqual(code, 0)
        self.assertEqual([(r["batch"], r["issue_key"]) for r in n8n.set], [("training-medium", "ROA-12")])

    def test_a_row_the_file_names_twice_runs_twice(self):
        # The fifth replay of the reference is a second run on one of the four simple issues (D-159).
        n8n = FakeN8n(plans=["verified", "verified"])
        code, out, _ = self.drive(n8n, [grid_row(), grid_row()])
        self.assertEqual(code, 0)
        self.assertEqual(n8n.added, [1, 2])
        self.assertEqual([r["outcome"] for r in n8n.set], ["verified", "verified"])
        self.assertIn("2 rows ran in this drive", out)

    def test_rows_of_one_issue_that_name_other_prepared_changes_are_told_apart(self):
        # Three changes of one issue on one model, in one batch, are three rows and not three runs of one (D-157).
        def review_row(change):
            return {"batch": "pf-1", "issue_key": "ROA-10", "model": "claude-haiku-5-5", "stage": "review", "expect": "failed",
                    "change": change, "start_sha": "a" * 40}
        done = {**review_row("pf01"), "id": 4, "outcome": "failed", "createdAt": "2026-12-11T08:00:00.000Z"}
        n8n = FakeN8n(set_rows=[done], plans=["failed", "failed"])
        code, out, _ = self.drive(n8n, [review_row("pf01"), review_row("pf02"), review_row("pf03")])
        self.assertEqual(code, 0)
        self.assertEqual(n8n.added, [5, 6])
        self.assertEqual([r.get("change") for r in n8n.set], ["pf01", "pf02", "pf03"])
        self.assertIn("ROA-10 on claude-haiku-5-5, pf-1, pf01, has its outcome in row 4", out)
        # Taken up again with all three done, the drive adds nothing, and a row the file names twice still runs twice.
        n8n = FakeN8n(set_rows=[done, {**done, "id": 5, "change": "pf02"}, {**done, "id": 6, "change": "pf03"}], plans=["failed"])
        code, out, _ = self.drive(n8n, [review_row("pf01"), review_row("pf02"), review_row("pf03"), review_row("pf03")])
        self.assertEqual(code, 0)
        self.assertEqual(n8n.added, [7])

    def test_a_row_without_a_change_matches_a_row_of_the_set_whose_change_is_empty(self):
        # Once the set has the column, n8n gives an empty string for a row of a write, and the file of the grid names none.
        done = {**grid_row(), "change": "", "start_sha": "", "id": 4, "outcome": "verified", "createdAt": "2026-12-11T08:00:00.000Z"}
        n8n = FakeN8n(set_rows=[done], plans=["verified"])
        code, out, _ = self.drive(n8n, [grid_row(), grid_row()])
        self.assertEqual(code, 0)
        self.assertEqual(n8n.added, [5])
        self.assertIn("ROA-9 on hy4-flash, training-simple-1, has its outcome in row 4", out)
        n8n = FakeN8n(set_rows=[done, {**done, "id": 5, "change": None}], plans=[])
        code, _, _ = self.drive(n8n, [grid_row(), grid_row()])
        self.assertEqual(code, 0)
        self.assertEqual(n8n.added, [])

    def test_a_drive_taken_up_again_passes_over_only_as_many_runs_of_a_row_as_the_set_holds(self):
        done = {**grid_row(), "id": 4, "outcome": "verified", "createdAt": "2026-12-11T08:00:00.000Z"}
        n8n = FakeN8n(set_rows=[done], plans=["verified"])
        code, out, _ = self.drive(n8n, [grid_row(), grid_row()])
        self.assertEqual(code, 0)
        self.assertEqual(n8n.added, [5])
        self.assertIn("ROA-9 on hy4-flash, training-simple-1, has its outcome in row 4", out)
        n8n = FakeN8n(set_rows=[done, {**done, "id": 5}], plans=[])
        code, out, _ = self.drive(n8n, [grid_row(), grid_row()])
        self.assertEqual(code, 0)
        self.assertEqual(n8n.added, [])
        self.assertIn("has its outcome in row 5", out)

    def test_a_read_that_gets_no_answer_is_tried_again_20_seconds_later(self):
        n8n = FakeN8n(plans=["verified"], fail={"rows": 3})
        code, out, _ = self.drive(n8n, [grid_row()])
        self.assertEqual(code, 0)
        self.assertEqual(n8n.set[0]["outcome"], "verified")
        self.assertEqual(n8n.calls[:4], ["rows"] * 4)
        self.assertEqual(n8n.clock, 60 + 2 * replay_set.POLL_S)

    def test_a_read_that_gets_no_answer_four_times_stops_the_drive(self):
        n8n = FakeN8n(plans=["verified"], fail={"rows": 4})
        code, _, err = self.drive(n8n, [grid_row()])
        self.assertEqual(code, 1)
        self.assertEqual(n8n.added, [])
        self.assertIn("n8n did not answer", err)
        self.assertNotIn("secret-path", err)

    def test_an_add_or_a_start_that_gets_no_answer_stops_the_drive_at_once(self):
        n8n = FakeN8n(plans=["verified"], fail={"add": 1})
        code, _, err = self.drive(n8n, [grid_row()])
        self.assertEqual((code, n8n.calls.count("add"), n8n.starts), (1, 1, 0))
        self.assertIn("n8n did not answer", err)
        self.assertNotIn("secret-path", err)
        n8n = FakeN8n(plans=["verified"], fail={"start": 1})
        code, _, err = self.drive(n8n, [grid_row()])
        self.assertEqual((code, n8n.calls.count("start")), (1, 1))
        self.assertIn("n8n did not answer the start of a run for Row 1", err)
        self.assertNotIn("secret-path", err)

    def test_the_command_reads_a_file_of_json_lines(self):
        n8n = FakeN8n(plans=["verified"])
        with mock.patch("builtins.open", mock.mock_open(read_data=json.dumps(grid_row()) + "\n\n")), \
                mock.patch.object(replay_set, "ask", n8n.ask), mock.patch.object(replay_set.time, "sleep", n8n.sleep), \
                mock.patch.object(replay_set.time, "monotonic", n8n.now), mock.patch("sys.argv", ["replay-set.py", "drive", "grid.jsonl"]), \
                contextlib.redirect_stdout(io.StringIO()), contextlib.redirect_stderr(io.StringIO()), self.assertRaises(SystemExit) as ended:
            replay_set.main()
        self.assertEqual(ended.exception.code, 0)
        self.assertEqual(n8n.added, [1])


class Ask(unittest.TestCase):
    """The address of the webhook carries its path, which is as good as a key while `Run a replay set` is published, so
    no message of the script holds it."""

    def run_main(self, url, error=None):
        out, err = io.StringIO(), io.StringIO()
        opened = mock.MagicMock(side_effect=error)
        with mock.patch.dict("os.environ", {"REPLAY_SET_HOOK_URL": url}), mock.patch.object(replay_set.urllib.request, "urlopen", opened), \
                mock.patch("sys.argv", ["replay-set.py", "rows"]), contextlib.redirect_stdout(out), contextlib.redirect_stderr(err), \
                self.assertRaises(SystemExit) as ended:
            replay_set.main()
        return str(ended.exception.code) + out.getvalue() + err.getvalue(), opened

    def test_an_address_that_is_not_a_webhook_of_n8n_on_this_machine_is_refused_without_being_printed(self):
        for url in ("http://127.0.0.1:5678/rest/secret-path", "http://127.0.0.1:5678/webhook/secret-path?x=1",
                    "http://127.0.0.1.example:5678/webhook/secret-path", "https://127.0.0.1:5678/webhook/secret-path",
                    "http://127.0.0.1:5678/webhook/secret-path\n"):
            text, opened = self.run_main(url)
            self.assertIn("REPLAY_SET_HOOK_URL", text)
            self.assertNotIn("secret-path", text)
            opened.assert_not_called()

    def test_n8n_that_does_not_answer_is_named_without_the_address(self):
        url = "http://127.0.0.1:5678/webhook/secret-path"
        errors = [replay_set.urllib.error.URLError(f"refused at {url}"),
                  replay_set.urllib.error.HTTPError(url, 404, f"no webhook at {url}", {}, None),
                  replay_set.http.client.RemoteDisconnected(f"closed at {url}"), TimeoutError(f"timed out at {url}")]
        for error in errors:
            text, opened = self.run_main(url, error)
            opened.assert_called_once()
            self.assertIn("n8n did not answer", text)
            self.assertNotIn("secret-path", text)

    def test_a_webhook_of_n8n_on_this_machine_is_asked(self):
        for url in ("http://127.0.0.1:5678/webhook/3f2a-b_c/run", "http://127.0.0.1:5678/webhook-test/3f2a"):
            answer = mock.MagicMock()
            answer.__enter__.return_value.read.return_value = json.dumps({"status": 200, "body": {"rows": []}}).encode()
            with mock.patch.dict("os.environ", {"REPLAY_SET_HOOK_URL": url}), \
                    mock.patch.object(replay_set.urllib.request, "urlopen", return_value=answer) as opened:
                self.assertEqual(replay_set.ask({"action": "rows"}), (200, {"rows": []}))
            self.assertEqual(opened.call_args[0][0].full_url, url)


ROOT = Path(__file__).resolve().parent.parent
GRID = ROOT / "records" / "training" / "2026-12-11-grid-set.jsonl"


class TheGrid(unittest.TestCase):
    """The rows D-159 decided, as `drive` will put them to the set: first five replays of the reference variant on the
    four calibration issues the planner judged simple, the first of them twice (D-082), then two of the three cheap open
    models of `config/models.yaml` on the same four issues, three times each, cheapest model first, and one medium issue
    on five models. `hy4-flash` writes no simple issue, since its cell at simple already holds about as many runs as
    `training.maximum_runs_per_cell` allows, from the trials of 9 December 2026. Every issue has agreed tests that a planning row of the Run log made and no finding against them, and
    every row passes the check that `Run a replay set` makes of a row."""

    SIMPLE = ["ROA-9", "ROA-10", "ROA-17", "ROA-16"]

    @classmethod
    def setUpClass(cls):
        cls.rows = [json.loads(line) for line in GRID.read_text().splitlines() if line.strip()]
        cls.models = yaml.safe_load((ROOT / "config" / "models.yaml").read_text())["models"]
        cls.routing = yaml.safe_load((ROOT / "config" / "routing.yaml").read_text())
        cls.loop = yaml.safe_load((ROOT / "config" / "loop.yaml").read_text())
        tasks = ROOT / "subjects" / "met-norway" / "tasks"
        keys = yaml.safe_load((tasks / "linear.yaml").read_text())["issues"]
        key_of = {i: (k if isinstance(k, str) else k["key"]) for i, k in keys.items()}
        cls.split = {key_of[t["id"]]: t for t in yaml.safe_load((tasks / "grading.yaml").read_text())["tasks"] if t["id"] in key_of}
        cls.log = [json.loads(line) for line in (ROOT / "records" / "run-log" / "rows.jsonl").read_text().splitlines() if line.strip()]
        cls.findings = yaml.safe_load((ROOT / "records" / "agreed-tests" / "findings.yaml").read_text())["findings"]

    def batch(self, name):
        return [r for r in self.rows if r["batch"] == name]

    def test_every_row_passes_the_check_of_run_a_replay_set(self):
        for r in self.rows:
            fields = {"batch", "issue_key", "model", "stage", "effort", "expect"}
            self.assertEqual(set(r), fields | ({"cost_cap_usd"} if r["batch"] == "training-reference" else set()))
            self.assertRegex(r["batch"], r"^[a-z0-9][a-z0-9-]{0,62}$")
            self.assertRegex(r["issue_key"], r"^[A-Z]{1,10}-[0-9]{1,6}$")
            self.assertRegex(r["model"], r"^[a-z0-9][a-z0-9.-]{0,62}$")
            self.assertEqual((r["stage"], r["effort"], r["expect"]), ("write", "medium", "verified"))
            if "cost_cap_usd" in r:
                self.assertTrue(isinstance(r["cost_cap_usd"], (int, float)) and 0 < r["cost_cap_usd"] <= 5)

    def test_the_reference_runs_first_five_times_on_the_four_simple_issues_at_the_cap_the_router_gives_it(self):
        rows = self.batch("training-reference")
        ref = self.routing["reference"]
        self.assertEqual([r["issue_key"] for r in rows], self.SIMPLE + ["ROA-9"])
        self.assertEqual({(r["model"], r["effort"]) for r in rows}, {(ref["model"], ref["effort"])})
        self.assertEqual(self.models[ref["model"]]["provider"], "anthropic")
        # The variant's own cap in the routing rules, which a replay may ask for up to replay.max_cost_usd.
        cap = next(v["cost_cap_usd"] for v in self.routing["variants"] if (v["model"], v["effort"]) == (ref["model"], ref["effort"]))
        self.assertLessEqual(cap, self.loop["replay"]["max_cost_usd"])
        self.assertEqual({r["cost_cap_usd"] for r in rows}, {cap})
        self.assertGreaterEqual(len(rows), self.routing["rule"]["minimum_runs"])

    def test_the_simple_grid_is_four_issues_by_two_cheap_models_by_three_repeats_cheapest_first(self):
        cheap = ["deepseek-v4p1-flash-1017", "glm-5p3-flash"]
        for n in (1, 2, 3):
            rows = self.batch(f"training-simple-{n}")
            self.assertEqual([(r["model"], r["issue_key"]) for r in rows], [(m, k) for m in cheap for k in self.SIMPLE])
        for m in cheap:
            self.assertEqual((self.models[m]["provider"], self.models[m]["status"]), ("fireworks", "in_use"))
        # Lowest cost(v) first (config/routing.yaml, training), by each model's first run on the one issue all eleven
        # models wrote, ROA-5 on 4 December 2026 (rows 15 and 16).
        first = {m: min((r for r in self.log if r["issue_key"] == "ROA-5" and r["source"] == "replay" and r["model"] == m), key=lambda r: r["id"])
                 for m in cheap}
        self.assertEqual([first[m]["id"] for m in cheap], [16, 15])
        self.assertEqual(cheap, sorted(cheap, key=lambda m: first[m]["cost_usd"]))

    def test_hy4_flash_writes_no_simple_issue(self):
        # Its cell at simple holds 3 counted runs in the export to row 808, and the 14 replays of ROA-17 in the trials of
        # 9 December 2026 (rows 815 to 831, records/trials/) bring it to about 17 at the next refresh, against 18.
        simple = [r for r in self.rows if r["batch"] != "training-medium"]
        self.assertNotIn("hy4-flash", {r["model"] for r in simple})
        self.assertEqual(self.routing["training"]["maximum_runs_per_cell"], 18)

    def test_the_medium_issue_runs_once_on_five_models(self):
        rows = self.batch("training-medium")
        self.assertEqual([r["issue_key"] for r in rows], ["ROA-12"] * 5)
        self.assertEqual([r["model"] for r in rows], ["hy4-flash", "deepseek-v4p1-flash-1017", "claude-haiku-5-5", "glm-5p3-flash", "claude-sonnet-5-5"])

    def test_the_batches_come_in_the_order_they_are_driven(self):
        order = []
        for r in self.rows:
            if not order or order[-1] != r["batch"]:
                order.append(r["batch"])
        self.assertEqual(order, ["training-reference", "training-simple-1", "training-medium", "training-simple-2", "training-simple-3"])

    def test_each_issue_is_a_calibration_issue_with_agreed_tests_of_its_difficulty_and_no_finding(self):
        for r in self.rows:
            want = "medium" if r["batch"] == "training-medium" else "simple"
            task = self.split[r["issue_key"]]
            self.assertEqual((task["split"], task["tier"]), ("calibration", want), r["issue_key"])
            plans = [p for p in self.log if p["issue_key"] == r["issue_key"] and p["stage"] == "plan" and p["outcome"] == "planned"]
            self.assertEqual(len(plans), 1, r["issue_key"])
            self.assertEqual(plans[0]["tests_tag"], f"tests/{r['issue_key']}/v1")
            self.assertEqual(json.loads(plans[0]["plan"])["difficulty"], want, r["issue_key"])
            self.assertFalse([f for f in self.findings if f["issue_key"] == r["issue_key"]], r["issue_key"])

    def test_only_the_reference_on_the_first_issue_is_named_twice(self):
        keys = Counter((r["batch"], r["issue_key"], r["model"]) for r in self.rows)
        self.assertEqual({k: n for k, n in keys.items() if n > 1}, {("training-reference", "ROA-9", "claude-opus-5-5"): 2})
        self.assertEqual(len(self.rows), 34)


if __name__ == "__main__":
    unittest.main()
