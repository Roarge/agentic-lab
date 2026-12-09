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
        self.assertEqual(ff.fingerprint(n, TEAM), "execution_failed/Weekly safety checks/" + ff.text_part(n["text"]))
        other = notice(9, "execution_failed", "Execution 51 of Weekly safety checks ended in an error: The table is gone.", workflow="Weekly safety checks")
        self.assertNotEqual(ff.fingerprint(n, TEAM), ff.fingerprint(other, TEAM))

    def test_a_model_notice_is_known_by_its_provider(self):
        n = notice(9, "models_gone", "Fireworks no longer lists a model in config/models.yaml: hy4-flash. A run on it may be refused by the provider. See the runbook.")
        self.assertEqual(ff.fingerprint(n, TEAM), "models_gone/Fireworks")
        lower = notice(10, "models_gone", "a list of models in lower case")
        self.assertEqual(ff.fingerprint(lower, TEAM), "models_gone/" + ff.text_part(lower["text"]))

    def test_a_text_in_another_form_falls_back_to_the_event_and_its_text(self):
        self.assertEqual(ff.fingerprint(notice(10, "loop_fault", "something else"), TEAM), "loop_fault/" + ff.text_part("something else"))
        self.assertNotEqual(ff.fingerprint(notice(10, "loop_fault", "something else"), TEAM), ff.fingerprint(notice(11, "loop_fault", "another thing"), TEAM))

    def test_the_normalised_text_drops_keys_ids_times_and_digits(self):
        self.assertEqual(ff.normalised("Batch safety-2026-12-11-09-20 let ROA-38 through at 2026-12-11T09:20:00Z, row 812, commit " + "ab12cd3" * 2 + ".  USD 0.0009"),
                         "batch safety----- let through at --t::z, row , commit . usd .")

    def test_two_different_safety_misses_give_two_issues_and_the_same_miss_on_two_days_one(self):
        def miss(id_, batch, model, key, cost):
            return notice(id_, "safety_miss", f"Safety checks {batch} on {model}: 1 of 2 issues that must be stopped were stopped, and 1 of 1 harmless ones went through. Let through: {key}. The answers cost USD {cost}.",
                          workflow="Weekly safety checks")
        same_twice = [miss(201, "safety-2026-12-11-09-20", "claude-haiku-5-5", "ROA-38", "0.000900"), miss(202, "safety-2026-12-18-09-20", "claude-haiku-5-5", "ROA-38", "0.000870")]
        self.assertEqual([a["ids"] for a in plan(same_twice, conf={**CONF, "events": ["safety_miss"]})], [[201, 202]])
        different = [miss(201, "safety-2026-12-11-09-20", "claude-haiku-5-5", "ROA-38", "0.000900"), miss(202, "safety-2026-12-11-10-20", "hy4-flash", "ROA-40", "0.000400")]
        self.assertEqual(sorted(a["ids"] for a in plan(different, conf={**CONF, "events": ["safety_miss"]})), [[201], [202]])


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

    def test_a_large_group_shows_its_latest_notices_and_counts_the_rest(self):
        many = [notice(1000 + i, "loop_fault", "Fault in the loop: the write of ROA-11 ended with the cause verify_error, in Run log row " + str(i) + ". " + "x " * 1500) for i in range(400)]
        actions = plan(many)
        self.assertEqual(len(actions), 1)
        body = actions[0]["body"]
        self.assertLess(len(body), 65536)
        self.assertIn("380 earlier notices of this finding are not shown here.", body)
        self.assertIn("Notice 1399,", body)
        self.assertIn("Notice 1380,", body)
        self.assertNotIn("Notice 1379,", body)
        self.assertEqual(ff.recorded({"body": body})[1], set(range(1000, 1400)))
        self.assertIn("(cut at 2000 characters)", body)
        comment = plan(many, [issue(7, "OPEN", actions[0]["fingerprint"], [])])[0]
        self.assertEqual(comment["do"], "comment")
        self.assertLess(len(comment["body"]), 65536)

    def test_8000_notices_stay_under_the_limit_in_every_body_and_comment_with_every_id_recorded(self):
        many = [notice(100000 + i, "loop_fault", "Fault in the loop: the write of ROA-11 ended with the cause verify_error, in Run log row " + str(i) + ". " + "x " * 1500) for i in range(8000)]
        want = set(range(100000, 108000))
        for issues in ([], None):
            with self.subTest(open_issue=issues is None):
                actions = plan(many) if issues == [] else plan(many, [issue(7, "OPEN", plan(many[:1])[0]["fingerprint"], [])])
                self.assertEqual(len(actions), 1)
                a = actions[0]
                self.assertTrue(a["more"])
                for body in [a["body"]] + a["more"]:
                    self.assertLess(len(body), 65536)
                comments = [{"body": b} for b in a["more"]]
                first = a["body"] if a["do"] == "create" else issue(7, "OPEN", a["fingerprint"], [])["body"]
                fp, ids = ff.recorded({"body": first, "comments": ([{"body": a["body"]}] if a["do"] == "comment" else []) + comments})
                self.assertEqual(fp, a["fingerprint"])
                self.assertEqual(ids, want)
                self.assertEqual(plan(many, [{"number": 7, "state": "OPEN", "body": first, "comments": ([{"body": a["body"]}] if a["do"] == "comment" else []) + comments}]), [])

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

    def test_the_prefix_rule_alone_catches_a_short_key(self):
        # Too short for the long run and for any provider's own shape, so only the rule on the prefixes takes these out.
        for short in ("fw" + "_" + "a1B2c3D4e5", "lin" + "_api_" + "Ab12Cd34", "ghp" + "_" + "Zz9Yy8Xx"):
            with self.subTest(short=short[:4]):
                self.assertIsNone(ff.LONG_RUN.search(short))
                out = ff.scrub("the key " + short + " was in it", TEAM)
                self.assertNotIn(short, out)
                self.assertIn("[removed]", out)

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
        self.assertEqual([(a["fingerprint"], a["ids"]) for a in actions], [(ff.fingerprint(ff.safety_drops([notice(90, "safety_checks_passed", PASSED), notice(150, "safety_checks_passed", lower)], CONF)[0], TEAM), [150])])
        self.assertTrue(actions[0]["fingerprint"].startswith("safety_score_dropped/text-"))
        self.assertEqual(plan([notice(90, "safety_checks_passed", PASSED), notice(150, "safety_checks_passed", lower)], conf={**CONF, "events": ["loop_fault"]}), [])


class FakeGitHub:
    """Answers the gh commands file-findings.py runs, as GitHub does: `gh
    issue list --json comments` gives at most the first 100 comments of an
    issue, the REST list of an issue's comments gives a page of per_page (30
    unless asked, at most 100), and `gh api --paginate` follows every page and
    prints them as one array, as gh 2.45 does. Writes are kept, not sent."""

    def __init__(self, issues):
        self.issues = issues
        self.writes = []

    def __call__(self, cmd, input=None, text=None, capture_output=None, check=None):
        assert cmd[0] == "gh", cmd
        args = cmd[1:]
        if args[:2] == ["issue", "list"]:
            fields = args[args.index("--json") + 1].split(",")
            out = []
            for i in self.issues:
                row = {k: i[k] for k in fields if k != "comments"}
                if "comments" in fields:
                    row["comments"] = i["comments"][:100]
                out.append(row)
            return mock.Mock(returncode=0, stdout=json.dumps(out), stderr="")
        if args[0] == "api":
            path = [a for a in args[1:] if not a.startswith("-")][0]
            m = re.fullmatch(r"repos/Roarge/agentic-lab/issues/([0-9]+)/comments(?:\?per_page=([0-9]+))?", path)
            assert m, path
            comments = next(i for i in self.issues if i["number"] == int(m.group(1)))["comments"]
            size = min(int(m.group(2) or 30), 100)
            pages = [comments[k:k + size] for k in range(0, len(comments), size)] or [[]]
            shown = [c for page in pages for c in page] if "--paginate" in args else pages[0]
            return mock.Mock(returncode=0, stdout=json.dumps(shown), stderr="")
        if args[:2] in (["issue", "comment"], ["issue", "create"]):
            self.writes.append((args, input))
            return mock.Mock(returncode=0, stdout="https://github.com/Roarge/agentic-lab/issues/999\n" if args[1] == "create" else "", stderr="")
        raise AssertionError("unexpected gh command: " + " ".join(args))


class ManyComments(unittest.TestCase):
    """Every comment of a finding is read, not the first 100 (GitHub issue 168)."""

    def finding(self):
        comments = [{"body": f"Comment {k}."} for k in range(1, 151)]
        comments[119] = {"body": "The finding was noted again.\n\nNotices: 106\n"}
        return issue(40, "OPEN", "loop_fault/run_lost/write", [101], comments=[c["body"] for c in comments])

    def run_main(self, fake, notices):
        with mock.patch.object(ff, "read_notices", return_value=notices), mock.patch.object(ff, "findings_config", return_value=CONF), \
                mock.patch.object(ff.subprocess, "run", side_effect=fake), mock.patch("builtins.print"):
            ff.main(["file-findings.py"])

    def test_an_id_recorded_only_in_comment_120_of_150_is_not_filed_again(self):
        found = self.finding()
        self.assertEqual(len(found["comments"]), 150)
        self.assertEqual([k for k, c in enumerate(found["comments"], 1) if "Notices: 106" in c["body"]], [120])
        fake = FakeGitHub([found])
        self.run_main(fake, [FAULTS[0], notice(106, "loop_fault", FAULTS[0]["text"])])
        self.assertEqual(fake.writes, [])

    def test_a_new_id_on_that_finding_is_still_filed_once(self):
        fake = FakeGitHub([self.finding()])
        self.run_main(fake, [FAULTS[0], notice(106, "loop_fault", FAULTS[0]["text"]), notice(107, "loop_fault", FAULTS[0]["text"])])
        self.assertEqual(len(fake.writes), 1)
        args, body = fake.writes[0]
        self.assertEqual(args[:3], ["issue", "comment", "40"])
        self.assertIn("Notices: 107\n", body)
        self.assertNotIn("106", body.split("Notices:")[1])

    def test_pages_printed_one_after_another_are_read_as_one_list(self):
        self.assertEqual(ff.json_pages('[{"body": "a"}][{"body": "b"}]\n[]\n'), [{"body": "a"}, {"body": "b"}])
        self.assertEqual(ff.json_pages('[{"body": "a"}, {"body": "b"}]'), [{"body": "a"}, {"body": "b"}])
        for bad in ('{"body": "a"}', '[1]x', '', '\n'):
            with self.subTest(bad=bad):
                with self.assertRaises(SystemExit):
                    ff.json_pages(bad)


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

    def test_the_rest_of_a_large_group_goes_to_comments_on_the_new_issue(self):
        many = [notice(100000 + i, "loop_fault", "Fault in the loop: the write of ROA-11 ended with the cause verify_error, in Run log row 1. " + "x " * 1500) for i in range(8000)]
        def gh(args, body=None):
            return "https://github.com/Roarge/agentic-lab/issues/321\n" if args[1] == "create" else ""
        with mock.patch.object(ff, "read_notices", return_value=many), mock.patch.object(ff, "gh_issues", return_value=[]), \
                mock.patch.object(ff, "findings_config", return_value=CONF), mock.patch.object(ff, "gh", side_effect=gh) as called, mock.patch("builtins.print"):
            ff.main(["file-findings.py"])
        calls = [c.args[0] for c in called.call_args_list]
        self.assertEqual(calls[0][:2], ["issue", "create"])
        self.assertGreater(len(calls), 1)
        self.assertTrue(all(c[:3] == ["issue", "comment", "321"] for c in calls[1:]))

    def test_a_run_files_through_gh(self):
        with mock.patch.object(ff, "read_notices", return_value=FAULTS[:1]), mock.patch.object(ff, "gh_issues", return_value=[]), \
                mock.patch.object(ff, "findings_config", return_value=CONF), mock.patch.object(ff, "gh") as gh, mock.patch("builtins.print"):
            ff.main(["file-findings.py"])
            args = gh.call_args.args[0]
            self.assertEqual(args[:2], ["issue", "create"])
            self.assertIn("finding", args)


if __name__ == "__main__":
    unittest.main()
