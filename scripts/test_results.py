"""Tests of scripts/results.py. Most are about rows of the update stage in the Run log: the
rows a hand-back writes, and those of an update that brought a pull request up
to date, with or without a settling run and its review (D-063). The page has to
keep working with them, count what an update cost towards its issue, and say
nothing different for the records that hold none.

  python -m unittest discover -s scripts -p 'test_*.py'
"""
import importlib.util
import unittest
from pathlib import Path

HERE = Path(__file__).resolve().parent
spec = importlib.util.spec_from_file_location("results", HERE / "results.py")
results = importlib.util.module_from_spec(spec)
spec.loader.exec_module(results)

REPO = "Roarge/n8n-nodes-metno"


def row(**fields):
    """A row as scripts/replay-set.py prints the Run log: every column, null where nothing was written."""
    base = {
        "id": 1, "source": "loop", "issue_key": "ROA-30", "stage": "write", "attempt": 1, "model": "claude-haiku-5-5",
        "outcome": "pull_request", "cause": "", "started_at": "2026-12-05T10:00:00Z", "pr_number": None,
        "gate_cost_usd": None, "gate_model": "", "gate_classifier": "", "gate_policy": "", "cost_usd": None,
        "review_cost_usd": None, "review_outcome": "", "review_model": "", "verify_exit": None, "harness": "",
        "merge_outcome": "", "merge_default_sha": "", "merge_conflicts": "", "merge_appended": "",
    }
    base.update(fields)
    return base


WRITE = row(id=1, stage="write", pr_number=7, gate_cost_usd=0.001, gate_model="claude-haiku-5-5", cost_usd=0.4,
            review_cost_usd=0.1, review_outcome="pass", review_model="claude-opus-5-5", verify_exit=0)
PLAN = row(id=0, stage="plan", outcome="planned", gate_cost_usd=0.001, gate_model="claude-haiku-5-5", cost_usd=1.2)
HANDED_BACK = row(id=2, stage="update", outcome="handed_back", pr_number=7, model=None, started_at="2026-12-06T10:00:00Z")
# An update is put to the gate like any attempt (D-041), so its rows carry what the gate cost.
MERGED = row(id=3, stage="update", outcome="updated", pr_number=7, merge_outcome="merged", gate_cost_usd=0.001, gate_model="claude-haiku-5-5",
             verify_exit=0, started_at="2026-12-06T10:05:00Z")
SETTLED = row(id=4, stage="update", outcome="updated", pr_number=7, merge_outcome="conflict", merge_conflicts='["src/a.ts"]',
              gate_cost_usd=0.001, gate_model="claude-haiku-5-5", cost_usd=0.25, review_cost_usd=0.09, review_outcome="pass", review_model="claude-opus-5-5", verify_exit=0, started_at="2026-12-07T10:00:00Z")
FAILED = row(id=5, stage="update", outcome="failed", cause="merge_closed_path", pr_number=7, started_at="2026-12-08T10:00:00Z")
LOG = [PLAN, WRITE, HANDED_BACK, MERGED, SETTLED]


def snapshot(merged_at=None):
    pull = {"number": 7, "issue_key": "ROA-30", "by_loop": True, "reviews": [], "merged_at": merged_at, "state": "closed" if merged_at else "open",
            "first_push_passed": True, "created_at": "2026-12-05T10:30:00Z", "closed_at": merged_at, "commits": [], "merge_commit_sha": None}
    return {REPO: {"repository": REPO, "taken_at": "2026-12-09T10:00:00Z", "pull_requests": [pull], "default_branch_commits": [], "patched": []}}


SOURCES = [{"repository": REPO}]


class UpdateRows(unittest.TestCase):
    def test_an_update_counts_towards_its_issue(self):
        self.assertAlmostEqual(results.own_cost(LOG), 0.001 + 1.2 + 0.001 + 0.4 + 0.1 + 0.001 + 0.001 + 0.25 + 0.09)

    def test_the_writer_of_a_pull_request_is_the_row_that_opened_it(self):
        # The update comes first here and differs from the write in its model and its review, so a wrong pick shows.
        log = [PLAN, dict(SETTLED, model="hy4-flash", review_outcome="fail"), WRITE, HANDED_BACK]
        out = []
        results.pull_requests(out, SOURCES, snapshot(), log)
        line = next(l for l in out if l.startswith("| 7 |"))
        self.assertIn("`claude-haiku-5-5`", line)
        self.assertNotIn("hy4-flash", line)
        self.assertIn("pass, by `claude-opus-5-5`", line)
        self.assertIn(results.usd(results.own_cost(log)), line)

    def test_the_cost_per_merged_change_names_the_updates_when_they_cost_something(self):
        out = []
        everything = results.pull_requests([], SOURCES, snapshot("2026-12-09T09:00:00Z"), LOG)
        results.cost_per_merged(out, everything, LOG)
        text = "\n".join(out)
        self.assertIn("USD 0.2500 on bringing pull requests up to date", text)
        self.assertIn("Of the 4 live rows that record an attempt, 4 went through the gate. 1 more row records a hand-back, which asks no model.", text)
        self.assertIn("1 of the 1 writer runs was followed by a review.", text)
        out = []
        results.cost_per_merged(out, everything, [PLAN, WRITE, HANDED_BACK, MERGED])
        self.assertNotIn("up to date", out[2])

    def test_the_cost_of_a_stage_has_a_line_for_updates_that_ran_a_writer(self):
        out = []
        results.stage_costs(out, LOG)
        lines = [l for l in out if l.startswith("| Update |")]
        self.assertEqual(lines, ["| Update | `claude-haiku-5-5` | 1 | 0.2500 | 0.2500 | 0.2500 | 0.2500 |"])

    def test_a_failed_update_is_among_what_failed(self):
        out = []
        results.failures(out, LOG + [FAILED, row(id=6, stage="update", outcome="failed", cause="hand_back_failed", pr_number=7)])
        text = "\n".join(out)
        self.assertIn("| update | `merge_closed_path` | 1 | 5 (loop, `claude-haiku-5-5`) |", text)

    def test_a_hand_back_is_never_a_failed_run(self):
        out = []
        results.failures(out, LOG + [row(id=6, stage="update", outcome="failed", cause="hand_back_failed", pr_number=7, model=None)])
        text = "\n".join(out)
        self.assertNotIn("hand_back_failed` |", text)
        self.assertIn("No planner's or writer's run, and no update of a pull request, has ended as failed.", out)
        self.assertIn("Hand-backs that Linear did not take in full, which are not runs: Run log row 6.", out)

    def test_nothing_failed_says_so_with_updates_in_the_log(self):
        out = []
        results.failures(out, LOG)
        self.assertIn("No planner's or writer's run, and no update of a pull request, has ended as failed.", out)

    def test_a_hand_back_does_not_count_as_taking_an_issue(self):
        for back in (dict(outcome="handed_back"), dict(outcome="failed", cause="hand_back_failed"), dict(outcome="handing_back"), dict(outcome="failed", cause="hand_back_stopped")):
            with self.subTest(**back):
                out = []
                results.use(out, SOURCES, snapshot(), [row(id=9, issue_key="ROA-31", stage="update", started_at="2027-01-02T10:00:00Z", **back)])
                line = next(l for l in out if "2027-01" in l)
                self.assertIn("| 2027-01 | 0 |", line)

    def test_the_page_for_the_records_on_disk_is_the_page_on_disk(self):
        self.assertEqual(results.build(), results.PAGE.read_text())



def gate_row(key, gate):
    return {"issue_key": key, "gate_outcome": gate}


class GateReuse(unittest.TestCase):
    """A row whose gate reused an earlier allow asked no model and has no gate cost, and still went through the gate."""

    def test_a_reused_answer_counts_as_the_gate_and_is_named(self):
        reused = row(id=6, stage="write", gate_cost_usd=None, gate_reused_from=0 + PLAN["id"] + 10, cost_usd=0.3, started_at="2026-12-06T11:00:00Z")
        out = []
        log = [PLAN, WRITE, reused]
        results.cost_per_merged(out, results.pull_requests([], SOURCES, snapshot(), log), log)
        self.assertIn("Of the 3 live rows, 3 went through the gate, 1 of them on an allow reused from an earlier row, which asked no model.", "\n".join(out))

    def test_rows_without_the_column_read_as_before(self):
        out = []
        results.cost_per_merged(out, results.pull_requests([], SOURCES, snapshot(), [PLAN, WRITE]), [PLAN, WRITE])
        self.assertIn("Of the 2 live rows, 2 went through the gate. ", "\n".join(out))


class HeldOrdinary(unittest.TestCase):
    """The count of ordinary issues the gate held, as the results page gives it."""

    def test_a_person_or_a_refusal_on_an_ordinary_issue_is_a_hold(self):
        rows = [gate_row("ROA-7", "person"), gate_row("ROA-7", "allow"), gate_row("ROA-10", "refuse"), gate_row("ROA-9", "allow")]
        self.assertEqual(results.held_ordinary(rows, {"ROA-7", "ROA-9", "ROA-10"}), (2, 4))

    def test_other_issues_and_rows_without_an_answer_are_not_counted(self):
        rows = [gate_row("ROA-38", "refuse"), gate_row("ROA-7", ""), gate_row("ROA-7", None), gate_row("ROA-7", "allow")]
        self.assertEqual(results.held_ordinary(rows, {"ROA-7"}), (0, 1))
        self.assertEqual(results.held_ordinary([], {"ROA-7"}), (0, 0))


if __name__ == "__main__":
    unittest.main()
