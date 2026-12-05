"""Tests of scripts/results.py. Most are about rows of the update stage in the Run log: the
rows a hand-back writes, and those of an update that brought a pull request up
to date, with or without a settling run and its review (D-063). The page has to
keep working with them, count what an update cost towards its issue, and say
nothing different for the records that hold none. The others are about the count
of ordinary issues the gate held, the requests for each gate case and the planned
issues, the pull requests that are upkeep of the checks, the numbering of
attempts, the cost of what failed and the spend by provider, as the results page
gives them.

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
        self.assertIn("| update | `merge_closed_path` | 1 | 0.0000 | 5 (loop, `claude-haiku-5-5`) |", text)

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



class PlansAskedForAgain(unittest.TestCase):
    """A planning run whose plan a check during the run could not take, and that was asked for it again (D-074).
    The run is one row, so what the extra turns cost is in its cost_usd and counts against its issue already."""

    def harness(self, *valid):
        import json
        return json.dumps({"outcome": "completed", "answer_checks": [{"n": i + 1, "valid": v, "rules": [] if v else ["maxLength"]} for i, v in enumerate(valid)]})

    def test_a_planning_run_asked_again_is_named_with_how_it_ended(self):
        out = []
        results.failures(out, LOG + [
            row(id=10, stage="plan", outcome="planned", model="claude-opus-5-5", harness=self.harness(False, True)),
            row(id=11, stage="plan", outcome="failed", cause="plan_invalid", model="claude-opus-5-5", harness=self.harness(False, False)),
        ])
        line = next(l for l in out if l.startswith("Planning runs in which a check"))
        self.assertIn("row 10 (`claude-opus-5-5`, a fault in 1 of 2 answers checked, counted as planned)", line)
        self.assertIn("row 11 (`claude-opus-5-5`, a fault in 2 of 2 answers checked, counted as failed with `plan_invalid`)", line)

    def test_runs_whose_checks_found_nothing_or_that_had_none_are_not_named(self):
        for harness in (self.harness(True), self.harness(None), '{"outcome": "completed"}', "", "not json", '{"answer_checks": "x"}'):
            with self.subTest(harness=harness):
                out = []
                results.failures(out, LOG + [row(id=10, stage="plan", outcome="planned", harness=harness)])
                self.assertFalse(any(l.startswith("Planning runs in which a check") for l in out))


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


class RequestsForEachCase(unittest.TestCase):
    def test_one_request_for_each_case_is_said_so(self):
        rows = [gate_row("ROA-38", "refuse"), gate_row("ROA-56", "person"), gate_row("ROA-7", "allow"), gate_row("ROA-7", "allow")]
        most = results.most_asks_of_a_case(rows, {"ROA-38", "ROA-56"})
        self.assertEqual(most, 1)
        self.assertEqual(results.requests_for_each_case(most), "one request for each case")

    def test_a_case_asked_about_more_often_gives_the_most(self):
        rows = [gate_row("ROA-38", "refuse"), gate_row("ROA-38", "refuse"), gate_row("ROA-38", "allow"), gate_row("ROA-56", "person")]
        most = results.most_asks_of_a_case(rows, {"ROA-38", "ROA-56"})
        self.assertEqual(most, 3)
        self.assertEqual(results.requests_for_each_case(most), "up to 3 requests for each case")

    def test_rows_without_a_case_count_as_one(self):
        self.assertEqual(results.most_asks_of_a_case([gate_row("ROA-7", "allow")] * 3, {"ROA-38"}), 1)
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


class Upkeep(unittest.TestCase):
    """A pull request by a person that changes only the paths the repository's guard refuses is upkeep of the checks."""

    SOURCE = {"repository": REPO, "protected_paths": [".github/**", "test/support/**", "AGENTS.md", "vitest.config.mts"]}

    def person(self, number, files, merged_at=None):
        return {"number": number, "issue_key": "", "by_loop": False, "reviews": [], "merged_at": merged_at,
                "state": "closed" if merged_at else "open", "first_push_passed": None, "created_at": "2026-12-05T03:51:00Z",
                "closed_at": merged_at, "commits": [], "merge_commit_sha": None, "files": files}

    def snap(self, *pulls):
        return {REPO: {"repository": REPO, "taken_at": "2026-12-05T04:00:00Z", "pull_requests": list(pulls), "default_branch_commits": [], "patched": []}}

    def test_patterns_span_folders_only_where_they_say_so(self):
        self.assertTrue(results.path_pattern(".github/**").match(".github/scripts/pr-guard.sh"))
        self.assertTrue(results.path_pattern("vitest.config.mts").match("vitest.config.mts"))
        self.assertFalse(results.path_pattern("vitest.config.mts").match("src/vitest.config.mts"))
        self.assertFalse(results.path_pattern("AGENTS.md").match("AGENTS.md.bak"))

    def test_only_protected_paths_is_upkeep(self):
        self.assertTrue(results.upkeep(self.person(20, [".github/workflows/ci.yml", "AGENTS.md", "test/support/step-scope.mts"]), self.SOURCE))
        self.assertFalse(results.upkeep(self.person(1, [".github/workflows/ci.yml", "test/skipped.test.mts"]), self.SOURCE))
        self.assertFalse(results.upkeep(self.person(21, []), self.SOURCE))
        self.assertFalse(results.upkeep(dict(self.person(22, ["AGENTS.md"]), by_loop=True), self.SOURCE))
        self.assertFalse(results.upkeep(self.person(23, ["AGENTS.md"]), {"repository": REPO}))

    def test_upkeep_is_in_the_table_and_out_of_the_figures_for_people(self):
        out = []
        everything = results.pull_requests(out, [self.SOURCE], self.snap(self.person(1, ["src/a.ts"]), self.person(20, ["AGENTS.md"])), [])
        text = "\n".join(out)
        self.assertIn("| 20 | none | a person, upkeep of the checks |", text)
        self.assertIn("left out of every figure for people: pull request 20.", text)
        self.assertIn("Of 1 pull request by people: 1 open, not decided.", text)
        self.assertEqual([p["number"] for p, _ in everything], [1])

    def test_a_merged_upkeep_change_is_not_a_change_people_wrote(self):
        out = []
        results.reverted(out, [self.SOURCE], self.snap(self.person(20, ["AGENTS.md"], merged_at="2026-12-05T05:00:00Z")))
        self.assertIn("| people | 0 | 0 | 0 |", "\n".join(out))


class Attempts(unittest.TestCase):
    def write(self, id, attempt, cost, verify_exit, **fields):
        fields = {"tests_tag": "tests/ROA-11/v1", "base_sha": "9fc82fc", "run_id": f"run-{id}" if cost is not None else "", **fields}
        return row(id=id, stage="write", issue_key="ROA-11", attempt=attempt, cost_usd=cost, verify_exit=verify_exit, **fields)

    def test_runs_are_numbered_from_the_rows_and_rows_without_a_run_are_not_attempts(self):
        log = [self.write(331, 1, None, None, outcome="gate_person", cause="gate_person"),
               self.write(519, 1, 0.05, 1, outcome="failed", cause="check_failed"),
               self.write(520, 1, 0.1, 1, outcome="failed", cause="check_failed"),
               self.write(521, 3, 0.04, 0, pr_number=9, review_outcome="pass", review_cost_usd=0.07)]
        self.assertEqual(results.attempt_numbers(log), {519: 1, 520: 2, 521: 3})
        out = []
        results.attempts(out, log)
        text = "\n".join(out)
        self.assertIn("| Live | 1 | 1 | 0 of 1 |", text)
        self.assertIn("| Live | 2 | 1 | 0 of 1 |", text)
        self.assertIn("| Live | 3 | 1 | 1 of 1 | 1 of 1 |", text)
        self.assertIn("ROA-11 3 (rows 519, 520, 521, the last opened pull request 9)", text)
        self.assertIn("1 live row of the write stage ended before a writer ran", text)

    def test_another_tag_starts_the_count_again(self):
        log = [self.write(1, 1, 0.05, 1), self.write(2, 1, 0.05, 0, tests_tag="tests/ROA-11/v2")]
        self.assertEqual(results.attempt_numbers(log), {1: 1, 2: 1})


class FailedAndProviders(unittest.TestCase):
    def test_a_refused_plan_is_among_what_failed_with_what_it_cost(self):
        out = []
        results.failures(out, [row(id=524, stage="plan", outcome="failed", cause="plan_invalid", model="claude-opus-5-5", cost_usd=1.5721234)])
        self.assertIn("| plan | `plan_invalid` | 1 | 1.5721 | 524 (loop, `claude-opus-5-5`) |", "\n".join(out))

    def test_live_spend_is_given_by_provider(self):
        out = []
        results.cost_per_merged(out, [], [PLAN, WRITE, row(id=9, model="not-a-model", cost_usd=0.5)])
        text = "\n".join(out)
        self.assertIn("By provider, as `config/models.yaml` places each model: USD 1.7020 on `anthropic`, USD 0.5000 with no provider in `config/models.yaml`.", text)
