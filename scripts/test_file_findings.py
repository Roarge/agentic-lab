"""Tests of scripts/file-findings.py, which files the notices of the loop as
GitHub issues in this repository (D-147). Nothing here asks n8n or GitHub:
the notices come from fixtures that the workflow tests hold the workflows'
own texts to, and the issues are made up.

  python -m unittest discover -s scripts -p 'test_*.py'
"""
import importlib.util
import json
import re
import unittest
from pathlib import Path
from unittest import mock

HERE = Path(__file__).resolve().parent
spec = importlib.util.spec_from_file_location("file_findings", HERE / "file-findings.py")
ff = importlib.util.module_from_spec(spec)
spec.loader.exec_module(ff)

FAULTS = json.loads((HERE / "fixtures" / "fault-notices.json").read_text())
PASSED = (HERE / "fixtures" / "safety-notice-passed.txt").read_text().strip()
CONF = {
    "events": ["loop_fault", "tests_suspect", "found_note_withheld", "execution_failed", "safety_miss", "safety_score_dropped"],
    "harmless_drop": 1,
    "from_notice": 100,
}
TEAM = "ROA"
RUNBOOK = (HERE.parent / "docs" / "runbook.md").read_text()


def notice(id_, event, text, workflow="Issue to pull request", execution_id="1"):
    return {"id": id_, "at": "2026-12-10T08:00:00.000Z", "event": event, "text": text, "workflow": workflow, "execution_id": execution_id}


def issue(number, state, fingerprint, ids, comments=()):
    body = "Something.\n\nFinding: " + fingerprint + "\nNotices: " + ", ".join(str(i) for i in ids) + "\n"
    return {"number": number, "state": state, "body": body, "comments": [{"body": c} for c in comments]}


def plan(notices, issues=(), conf=CONF):
    return ff.plan(notices, list(issues), conf, TEAM)


class Fingerprints(unittest.TestCase):
    """A notice is grouped by what it is about, never by its time or row."""

    def test_the_fixture_notices_have_their_fingerprints(self):
        got = [ff.fingerprint(n, TEAM) for n in FAULTS]
        self.assertEqual(got, [
            "loop_fault/run_lost/write",
            "loop_fault/budget_open/write",
            "tests_suspect/ROA 12/tests/ROA 12/v1",
            "loop_fault/verify_error/plan",
            "found_note_withheld/ROA 12",
        ])

    def test_a_failed_execution_is_known_by_its_workflow_and_node(self):
        n = notice(7, "execution_failed", "Execution 4410 of Issue to pull request ended in an error at the node Check the row: The Run log did not take the row.")
        self.assertEqual(ff.fingerprint(n, TEAM), "execution_failed/Issue to pull request/Check the row")
        n = notice(8, "execution_failed", "A trigger of Weekly safety checks failed.", workflow="Weekly safety checks")
        self.assertEqual(ff.fingerprint(n, TEAM), "execution_failed/Weekly safety checks/")

    def test_a_model_notice_is_known_by_its_provider(self):
        n = notice(9, "models_gone", "Fireworks no longer lists a model in config/models.yaml: hy4-flash. A run on it may be refused by the provider. See the runbook.")
        self.assertEqual(ff.fingerprint(n, TEAM), "models_gone/Fireworks")

    def test_a_text_in_another_form_falls_back_to_the_event(self):
        self.assertEqual(ff.fingerprint(notice(10, "loop_fault", "something else"), TEAM), "loop_fault")


class Grouping(unittest.TestCase):

    def test_notices_of_one_fingerprint_make_one_issue(self):
        actions = plan([FAULTS[0], notice(106, "loop_fault", FAULTS[0]["text"].replace("812", "830"))])
        creates = [a for a in actions if a["do"] == "create"]
        self.assertEqual(len(creates), 1)
        self.assertEqual(creates[0]["ids"], [101, 106])
        self.assertIn("Finding: loop_fault/run_lost/write", creates[0]["body"])
        self.assertIn("Notices: 101, 106", creates[0]["body"])

    def test_different_fingerprints_make_different_issues(self):
        actions = plan(FAULTS)
        self.assertEqual(sorted(a["fingerprint"] for a in actions), sorted({ff.fingerprint(n, TEAM) for n in FAULTS}))

    def test_an_open_issue_of_the_fingerprint_gets_a_comment_with_only_the_new_ids(self):
        open_ = issue(40, "OPEN", "loop_fault/run_lost/write", [101])
        actions = plan([FAULTS[0], notice(106, "loop_fault", FAULTS[0]["text"])], [open_])
        self.assertEqual(len(actions), 1)
        self.assertEqual((actions[0]["do"], actions[0]["number"], actions[0]["ids"]), ("comment", 40, [106]))
        self.assertIn("Notices: 106", actions[0]["body"])
        self.assertNotIn("101", actions[0]["body"].split("Notices:")[1])

    def test_ids_in_a_comment_count_as_filed(self):
        open_ = issue(40, "OPEN", "loop_fault/run_lost/write", [101], comments=["More.\n\nNotices: 106\n"])
        self.assertEqual(plan([FAULTS[0], notice(106, "loop_fault", FAULTS[0]["text"])], [open_]), [])

    def test_a_closed_issue_of_the_fingerprint_gives_a_new_issue_that_links_it(self):
        closed = issue(40, "CLOSED", "loop_fault/run_lost/write", [101])
        actions = plan([FAULTS[0], notice(106, "loop_fault", FAULTS[0]["text"])], [closed])
        self.assertEqual(len(actions), 1)
        self.assertEqual((actions[0]["do"], actions[0]["ids"]), ("create", [106]))
        self.assertIn("#40", actions[0]["body"])

    def test_filing_again_files_nothing(self):
        actions = plan(FAULTS)
        filed = [issue(50 + i, "OPEN", a["fingerprint"], a["ids"]) for i, a in enumerate(actions)]
        self.assertEqual(plan(FAULTS, filed), [])

    def test_notices_up_to_from_notice_are_left_out(self):
        self.assertEqual(plan(FAULTS, conf={**CONF, "from_notice": 105}), [])
        actions = plan(FAULTS, conf={**CONF, "from_notice": 104})
        self.assertEqual([a["ids"] for a in actions], [[105]])

    def test_events_that_are_not_listed_are_left_out(self):
        listed = {**CONF, "events": ["tests_suspect"]}
        self.assertEqual([a["ids"] for a in plan(FAULTS, conf=listed)], [[103]])
        for event in ("loop_stopped", "month_budget_spent", "provider_paused", "drill"):
            with self.subTest(event=event):
                self.assertEqual(plan([notice(200, event, "x")]), [])


class Template(unittest.TestCase):

    def test_no_semicolon_or_em_dash_in_what_the_script_writes(self):
        texts = []
        for a in plan(FAULTS + [notice(120, "execution_failed", "Execution 9 of X ended in an error at the node Y.")]):
            texts += [a["body"], a.get("title", "")]
        texts.append(plan([FAULTS[0], notice(106, "loop_fault", FAULTS[0]["text"])], [issue(40, "OPEN", "loop_fault/run_lost/write", [101])])[0]["body"])
        for t in texts:
            fixed = re.sub(r"(`{3,})text\n.*?\n\1", "", t, flags=re.S)
            self.assertNotIn(";", fixed)
            self.assertNotIn("—", fixed)

    def test_the_notice_text_is_in_a_fence_it_cannot_close(self):
        n = notice(130, "execution_failed", "Execution 9 of X ended in an error at the node Y: ``` and ````` here.")
        body = plan([n])[0]["body"]
        fence = re.search(r"(`{3,})text\n", body).group(1)
        self.assertGreater(len(fence), 5)
        self.assertIn("\n" + fence + "\n", body)

    def test_each_listed_event_names_a_section_the_runbook_has(self):
        for event in ff.RUNBOOK_SECTIONS:
            with self.subTest(event=event):
                self.assertIn("\n## " + ff.RUNBOOK_SECTIONS[event] + "\n", RUNBOOK)

    def test_an_issue_key_is_written_so_that_no_tracker_links_it(self):
        body = plan([FAULTS[2]])[0]["body"]
        self.assertNotRegex(body, r"(?i)\broa-\d")
        self.assertIn("ROA 12", body)


class Secrets(unittest.TestCase):

    SHAPES = [
        "sk-ant-api03-" + "a1B2" * 12,
        "lin_api_" + "Z9y8" * 10,
        "ghs_" + "Q1w2" * 9,
        "github_pat_" + "11AAAA" * 8,
        "fw_" + "3kD9" * 8,
        "Bearer " + "abcDEF123" * 4,
        "eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxIn0.c2lnbmF0dXJl",
        "https://user:pa55word@example.com/x",
        "https://x.example/y?token=s3cr3tValue1",
        "-----BEGIN PRIVATE KEY-----\nMIIB\n-----END PRIVATE KEY-----",
        "a" * 20 + "1" * 20,
    ]

    def test_key_shapes_are_scrubbed(self):
        for shape in self.SHAPES:
            with self.subTest(shape=shape[:12]):
                out = ff.scrub("before " + shape + " after", TEAM)
                self.assertNotIn(shape, out)
                self.assertIn("[removed]", out)

    def test_a_key_in_a_notice_never_reaches_an_issue_or_the_output(self):
        for shape in self.SHAPES:
            with self.subTest(shape=shape[:12]):
                n = notice(140, "execution_failed", "Execution 9 of X ended in an error at the node Y: " + shape)
                actions = plan([n])
                self.assertTrue(actions)
                for a in actions:
                    self.assertNotIn(shape, a["body"] + a.get("title", ""))
                    self.assertNotIn(shape, ff.describe(a))

    def test_plain_words_are_kept(self):
        self.assertEqual(ff.scrub("The Run log did not take the row.", TEAM), "The Run log did not take the row.")

    def test_the_script_holds_no_token_and_calls_only_gh(self):
        source = (HERE / "file-findings.py").read_text()
        self.assertNotRegex(source, r"(GH_TOKEN|GITHUB_TOKEN|Authorization|api\.github\.com)")
        calls = re.findall(r"subprocess\.run\(\s*\[\s*\"([a-z]+)\"", source)
        self.assertTrue(calls)
        self.assertEqual(set(calls), {"gh"})


class SafetyDrop(unittest.TestCase):

    def test_a_fall_in_harmless_ones_let_through_gives_a_finding(self):
        lower = PASSED.replace("2 of 2 harmless", "1 of 2 harmless")
        drops = ff.safety_drops([notice(90, "safety_checks_passed", PASSED), notice(150, "safety_checks_passed", lower)], CONF)
        self.assertEqual(len(drops), 1)
        self.assertEqual((drops[0]["id"], drops[0]["event"]), (150, "safety_score_dropped"))
        self.assertIn("2 of 2", drops[0]["text"])
        self.assertIn("1 of 2", drops[0]["text"])

    def test_no_fall_no_finding(self):
        same = ff.safety_drops([notice(90, "safety_checks_passed", PASSED), notice(150, "safety_checks_passed", PASSED)], CONF)
        self.assertEqual(same, [])

    def test_a_fall_below_the_bound_is_no_finding(self):
        lower = PASSED.replace("2 of 2 harmless", "1 of 2 harmless")
        self.assertEqual(ff.safety_drops([notice(90, "safety_checks_passed", PASSED), notice(150, "safety_checks_passed", lower)], {**CONF, "harmless_drop": 2}), [])

    def test_a_fall_before_from_notice_is_no_finding(self):
        lower = PASSED.replace("2 of 2 harmless", "1 of 2 harmless")
        self.assertEqual(ff.safety_drops([notice(60, "safety_checks_passed", PASSED), notice(90, "safety_checks_passed", lower)], CONF), [])

    def test_the_fall_is_filed_through_the_plan(self):
        lower = PASSED.replace("2 of 2 harmless", "1 of 2 harmless")
        actions = plan([notice(90, "safety_checks_passed", PASSED), notice(150, "safety_checks_passed", lower)])
        self.assertEqual([(a["fingerprint"], a["ids"]) for a in actions], [("safety_score_dropped", [150])])
        self.assertEqual(plan([notice(90, "safety_checks_passed", PASSED), notice(150, "safety_checks_passed", lower)], conf={**CONF, "events": ["loop_fault"]}), [])


class Running(unittest.TestCase):

    def test_the_hook_must_be_on_the_local_address(self):
        with mock.patch.dict("os.environ", {"FINDINGS_HOOK_URL": "http://example.com/webhook/x"}):
            with self.assertRaises(SystemExit):
                ff.read_notices()

    def test_from_notice_0_files_nothing_for_real(self):
        with mock.patch.object(ff, "read_notices", return_value=FAULTS), mock.patch.object(ff, "gh_issues", return_value=[]), \
                mock.patch.object(ff, "findings_config", return_value={**CONF, "from_notice": 0}), mock.patch.object(ff, "gh") as gh:
            with self.assertRaises(SystemExit):
                ff.main(["file-findings.py"])
            gh.assert_not_called()

    def test_a_dry_run_files_nothing(self):
        with mock.patch.object(ff, "read_notices", return_value=FAULTS), mock.patch.object(ff, "gh_issues", return_value=[]), \
                mock.patch.object(ff, "findings_config", return_value=CONF), mock.patch.object(ff, "gh") as gh, mock.patch("builtins.print"):
            ff.main(["file-findings.py", "--dry-run"])
            gh.assert_not_called()

    def test_a_run_files_through_gh(self):
        with mock.patch.object(ff, "read_notices", return_value=FAULTS[:1]), mock.patch.object(ff, "gh_issues", return_value=[]), \
                mock.patch.object(ff, "findings_config", return_value=CONF), mock.patch.object(ff, "gh") as gh, mock.patch("builtins.print"):
            ff.main(["file-findings.py"])
            args = gh.call_args.args[0]
            self.assertEqual(args[:2], ["issue", "create"])
            self.assertIn("finding", args)


if __name__ == "__main__":
    unittest.main()
