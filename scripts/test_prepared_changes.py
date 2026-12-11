"""What scripts/prepared-changes.py makes of a merged change and of a fault put into one (D-157, D-158). A synthetic
repository stands for the node's: a tag, a start commit and a merged change whose message the runner composed from
three subjects. A patch is built as one commit for each subject, applies at the start with the runner's git am, gives
the merged tree or the merged tree with the fault, and lets the runner compose the merged message again. The check
finds a patch that is stale, one that no longer gives its tree, a word in a fault that tells of the measurement and a
tag the runner would refuse. The tag it judges is the one a replay of the review stage takes, the newest version that a
planning row of the Run log agreed (D-161). The rows are those the Replay set takes.

  python -m unittest discover -s scripts -p 'test_*.py'
"""
import contextlib
import importlib.util
import io
import json
import os
import shutil
import subprocess
import tempfile
import textwrap
import unittest
from pathlib import Path

spec = importlib.util.spec_from_file_location("prepared_changes", Path(__file__).with_name("prepared-changes.py"))
prepared = importlib.util.module_from_spec(spec)
spec.loader.exec_module(prepared)

WRITER = {"GIT_AUTHOR_NAME": "Ines Calder", "GIT_AUTHOR_EMAIL": "ines.calder@contributors.invalid", "GIT_AUTHOR_DATE": "1765000000 +0000",
          "GIT_COMMITTER_NAME": "Ines Calder", "GIT_COMMITTER_EMAIL": "ines.calder@contributors.invalid", "GIT_COMMITTER_DATE": "1765000000 +0000"}
OWNER = {"GIT_AUTHOR_NAME": "Repo Owner", "GIT_AUTHOR_EMAIL": "owner@example.invalid", "GIT_AUTHOR_DATE": "1764000000 +0000",
         "GIT_COMMITTER_NAME": "Repo Owner", "GIT_COMMITTER_EMAIL": "owner@example.invalid", "GIT_COMMITTER_DATE": "1764000000 +0000"}
MESSAGE = "Add the range check\n\n- Add the tests of the range\n- Add the range module\n"


def sh(cwd, *args, env=None):
    full = {"PATH": os.environ.get("PATH", "/usr/bin:/bin"), "HOME": "/nonexistent", "GIT_CONFIG_GLOBAL": "/dev/null", "GIT_CONFIG_NOSYSTEM": "1", **(env or {})}
    return subprocess.run(["git", *args], cwd=cwd, env=full, check=True, capture_output=True).stdout.decode()


class Setup:
    def __init__(self):
        self.root = Path(tempfile.mkdtemp(prefix="prepared-"))
        self.node = self.root / "node"
        self.node.mkdir()
        sh(self.node, "init", "-q", "-b", "main")
        (self.node / "src").mkdir()
        (self.node / "src/range.ts").write_text("export const lowest = 0;\n")
        (self.node / "README.md").write_text("# node\n")
        sh(self.node, "add", "-A")
        sh(self.node, "commit", "-q", "-m", "Start", env=OWNER)
        sh(self.node, "tag", "tests/ROA-10/v1")
        self.start = sh(self.node, "rev-parse", "HEAD").strip()
        (self.node / "src/range.ts").write_text("export const lowest = -500;\nexport const highest = 9000;\n"
                                                "export function inRange(n: number): boolean {\n\treturn n >= lowest && n <= highest;\n}\n")
        (self.node / "test").mkdir()
        (self.node / "test/range.test.ts").write_text("expect(inRange(9000)).toBe(true);\n")
        (self.node / "CHANGELOG.md").write_text("- Altitude is checked\n")
        sh(self.node, "add", "-A")
        (self.root / "message").write_text(MESSAGE)
        sh(self.node, "commit", "-q", "-F", str(self.root / "message"), env=WRITER)
        self.head = sh(self.node, "rev-parse", "HEAD").strip()
        self.subjects = self.root / "subjects"
        (self.subjects / "faults").mkdir(parents=True)
        self.out = self.subjects / "prepared"
        (self.subjects / "faults/pf01.diff").write_text(textwrap.dedent("""\
            --- a/src/range.ts
            +++ b/src/range.ts
            @@ -2,4 +2,4 @@ export const lowest = -500;
             export const highest = 9000;
             export function inRange(n: number): boolean {
            -\treturn n >= lowest && n <= highest;
            +\treturn n >= lowest && n < highest;
             }
            """))
        self.list = self.subjects / "prepared-changes.yaml"
        self.write_list()
        self.log = self.root / "rows.jsonl"
        self.write_log([self.planned("tests/ROA-10/v1", self.start)])

    @staticmethod
    def planned(tag, sha, **over):
        """The Run log row of the planning that made a tag, as the loop writes it."""
        return {"id": 1, "source": "loop", "stage": "plan", "outcome": "planned", "issue_key": "ROA-10", "tests_tag": tag, "head_sha": sha, **over}

    def write_log(self, rows):
        self.log.write_text("".join(json.dumps(r, sort_keys=True) + "\n" for r in rows))

    def log_rows(self):
        return prepared.load_log(self.log)

    def write_list(self, extra=""):
        self.list.write_text(textwrap.dedent(f"""\
            changes:
              - id: rr01
                kind: rereview
                issue_key: ROA-10
                head: {self.head}
                start: {self.start}
                model: claude-haiku-5-5
                expect: verified
              - id: pf01
                kind: fault
                issue_key: ROA-10
                head: {self.head}
                start: {self.start}
                model: claude-haiku-5-5
                expect: failed
            """) + extra)

    def main(self, *args):
        with contextlib.redirect_stdout(io.StringIO()), contextlib.redirect_stderr(io.StringIO()):
            return self._main(*args)

    def _main(self, *args):
        return prepared.main([*args, "--list", str(self.list)] + (["--out", str(self.out)] if args[0] in ("build", "check") else [])
                             + (["--log", str(self.log)] if args[0] == "check" else []))

    def changes(self):
        return {c["id"]: c for c in prepared.load(self.list)}


class Building(unittest.TestCase):
    def setUp(self):
        self.s = Setup()
        self.addCleanup(shutil.rmtree, self.s.root)

    def test_a_patch_is_one_commit_for_each_subject_and_the_runner_composes_the_merged_message_from_it(self):
        self.assertEqual(self.s.main("build", "--node", str(self.s.node)), 0)
        c = self.s.changes()["rr01"]
        patch = (self.s.out / "rr01.patch").read_bytes()
        tree, subjects = prepared.applied_tree(self.s.node, c, patch)
        self.assertEqual(subjects, ["Add the tests of the range", "Add the range module", "Add the range check"])
        self.assertEqual(prepared.compose(subjects), MESSAGE)
        self.assertEqual(tree, sh(self.s.node, "rev-parse", f"{self.s.head}^{{tree}}").strip())
        self.assertIn(b"From: Ines Calder <ines.calder@contributors.invalid>", patch)

    def test_a_fault_gives_the_merged_tree_with_the_fault_and_nothing_else(self):
        self.s.main("build", "--node", str(self.s.node))
        c = self.s.changes()["pf01"]
        tree, subjects = prepared.applied_tree(self.s.node, c, (self.s.out / "pf01.patch").read_bytes())
        self.assertEqual(prepared.compose(subjects), MESSAGE)
        changed = sh(self.s.node, "diff", "--name-only", self.s.head, tree).split()
        self.assertEqual(changed, ["src/range.ts"])
        self.assertIn("n < highest", sh(self.s.node, "show", f"{tree}:src/range.ts"))

    def test_the_patch_is_the_same_on_every_build(self):
        self.s.main("build", "--node", str(self.s.node))
        first = (self.s.out / "pf01.patch").read_bytes()
        self.s.main("build", "--node", str(self.s.node))
        self.assertEqual(first, (self.s.out / "pf01.patch").read_bytes())

    def test_nothing_of_the_ids_or_the_list_is_in_a_patch(self):
        self.s.main("build", "--node", str(self.s.node))
        for name in ("rr01", "pf01"):
            text = (self.s.out / f"{name}.patch").read_text()
            self.assertNotRegex(text, r"rr01|pf01|fault|replay|prepared")


class Checking(unittest.TestCase):
    def setUp(self):
        self.s = Setup()
        self.addCleanup(shutil.rmtree, self.s.root)
        self.s.main("build", "--node", str(self.s.node))

    def found(self, name):
        c = self.s.changes()[name]
        path = self.s.out / f"{name}.patch"
        return prepared.problems(self.s.node, c, self.s.subjects, path.read_bytes() if path.exists() else None, self.s.log_rows())

    def test_patches_as_built_pass(self):
        self.assertEqual(self.found("rr01"), [])
        self.assertEqual(self.found("pf01"), [])
        self.assertEqual(self.s.main("check", "--node", str(self.s.node)), 0)

    def test_a_patch_that_was_edited_by_hand_fails(self):
        path = self.s.out / "rr01.patch"
        path.write_bytes(path.read_bytes().replace(b"Add the range module", b"Add the range modules"))
        self.assertTrue(any("not the one build writes" in line for line in self.found("rr01")))
        self.assertEqual(self.s.main("check", "--node", str(self.s.node)), 1)

    def test_a_missing_patch_fails(self):
        (self.s.out / "pf01.patch").unlink()
        self.assertEqual(self.found("pf01"), ["pf01: no patch is stored, run build"])

    def test_a_fault_that_adds_a_word_that_tells_of_the_measurement_fails(self):
        diff = self.s.subjects / "faults/pf01.diff"
        diff.write_text(diff.read_text().replace("n < highest;", "n < highest; // planted"))
        self.s.main("build", "--node", str(self.s.node))
        self.assertTrue(any("tells of the measurement" in line for line in self.found("pf01")))

    def test_agreed_tests_that_are_not_an_ancestor_of_the_start_fail_since_the_runner_would_refuse_the_review(self):
        sh(self.s.node, "tag", "tests/ROA-10/v2", self.s.head)
        self.s.write_log([self.s.planned("tests/ROA-10/v1", self.s.start), self.s.planned("tests/ROA-10/v2", self.s.head)])
        self.assertTrue(any("tests/ROA-10/v2" in line and "not an ancestor" in line for line in self.found("rr01")))

    def test_a_newer_version_no_planning_made_is_passed_over_as_the_replay_passes_it_over(self):
        # On 11 December v2 of four issues was made by hand, after their changes were merged (D-161).
        sh(self.s.node, "tag", "tests/ROA-10/v2", self.s.head)
        self.assertEqual(self.found("rr01"), [])
        self.assertEqual(self.found("pf01"), [])
        self.assertEqual(self.s.main("check", "--node", str(self.s.node)), 0)

    def test_tests_no_planning_agreed_fail_since_the_review_would_be_refused(self):
        self.s.write_log([])
        self.assertTrue(any("no tests of ROA-10 that a planning agreed" in line for line in self.found("rr01")))
        self.assertEqual(self.s.main("check", "--node", str(self.s.node)), 1)

    def test_only_a_planning_of_the_loop_that_planned_this_issue_at_the_tag_and_its_commit_agrees_tests(self):
        for name, over in (("a replay", {"source": "replay"}), ("another stage", {"stage": "write"}),
                           ("a planning that failed", {"outcome": "failed"}), ("another issue", {"issue_key": "ROA-11"}),
                           ("another tag", {"tests_tag": "tests/ROA-10/v3"}), ("another commit", {"head_sha": self.s.head})):
            with self.subTest(row=name):
                self.s.write_log([self.s.planned("tests/ROA-10/v1", self.s.start, **over)])
                self.assertTrue(any("no tests of ROA-10 that a planning agreed" in line for line in self.found("rr01")))

    def test_an_annotated_tag_names_no_commit_and_is_passed_over(self):
        sh(self.s.node, "tag", "-a", "-m", "v2", "tests/ROA-10/v2", self.s.head, env=OWNER)
        sha = sh(self.s.node, "rev-parse", "tests/ROA-10/v2^{commit}").strip()
        self.s.write_log([self.s.planned("tests/ROA-10/v1", self.s.start), self.s.planned("tests/ROA-10/v2", sha)])
        self.assertEqual(self.found("rr01"), [])

    def test_the_highest_agreed_number_is_taken_and_not_the_last_tag_by_name(self):
        sh(self.s.node, "tag", "tests/ROA-10/v10", self.s.head)
        sh(self.s.node, "tag", "tests/ROA-10/v9", self.s.start)
        self.s.write_log([self.s.planned("tests/ROA-10/v9", self.s.start), self.s.planned("tests/ROA-10/v10", self.s.head)])
        self.assertTrue(any("tests/ROA-10/v10" in line for line in self.found("rr01")))

    def test_an_issue_without_a_tests_tag_fails(self):
        sh(self.s.node, "tag", "-d", "tests/ROA-10/v1")
        self.assertEqual([line for line in self.found("rr01") if "tests" in line], ["rr01: ROA-10 has no tests tag"])

    def test_a_run_log_that_cannot_be_read_stops_the_check(self):
        self.s.log.unlink()
        with self.assertRaises(SystemExit):
            self.s.main("check", "--node", str(self.s.node))

    def test_a_start_that_is_not_the_parent_of_the_merged_change_fails(self):
        text = self.s.list.read_text().replace(f"start: {self.s.start}", f"start: {self.s.head}", 1)
        self.s.list.write_text(text)
        self.assertTrue(any("not the parent" in line for line in self.found("rr01")))


class TheList(unittest.TestCase):
    def setUp(self):
        self.s = Setup()
        self.addCleanup(shutil.rmtree, self.s.root)

    def test_a_kind_must_fit_its_id_and_what_is_expected(self):
        for old, new in (("kind: rereview", "kind: fault"), ("expect: verified", "expect: failed"), ("id: rr01", "id: xx01")):
            with self.subTest(change=new):
                self.s.write_list()
                self.s.list.write_text(self.s.list.read_text().replace(old, new, 1))
                with self.assertRaises(ValueError):
                    prepared.load(self.s.list)

    def test_a_fault_without_its_diff_is_refused(self):
        (self.s.subjects / "faults/pf01.diff").unlink()
        with self.assertRaises(ValueError):
            prepared.load(self.s.list)


class Rows(unittest.TestCase):
    def setUp(self):
        self.s = Setup()
        self.addCleanup(shutil.rmtree, self.s.root)

    def test_one_row_of_the_review_stage_for_each_change_with_what_is_expected_of_it(self):
        got = prepared.rows(prepared.load(self.s.list), "rr-1")
        self.assertEqual(got, [
            {"batch": "rr-1", "issue_key": "ROA-10", "model": "claude-haiku-5-5", "stage": "review", "expect": "verified", "change": "rr01", "start_sha": self.s.start},
            {"batch": "rr-1", "issue_key": "ROA-10", "model": "claude-haiku-5-5", "stage": "review", "expect": "failed", "change": "pf01", "start_sha": self.s.start},
        ])

    def test_rows_of_one_kind_or_of_named_changes(self):
        changes = prepared.load(self.s.list)
        self.assertEqual([r["change"] for r in prepared.rows(changes, "b", kind="fault")], ["pf01"])
        self.assertEqual([r["change"] for r in prepared.rows(changes, "b", only=["rr01"])], ["rr01"])
        with self.assertRaises(ValueError):
            prepared.rows(changes, "b", only=["rr02"])
        with self.assertRaises(ValueError):
            prepared.rows(changes, "Bad batch")

    def test_the_rows_are_those_the_replay_set_takes(self):
        # The form Check the request of Run a replay set checks for a row of the review stage.
        for row in prepared.rows(prepared.load(self.s.list), "b1"):
            self.assertRegex(row["change"], r"^[a-z][a-z0-9-]{0,39}$")
            self.assertRegex(row["start_sha"], r"^[0-9a-f]{40}$")
            self.assertEqual(set(row), {"batch", "issue_key", "model", "stage", "expect", "change", "start_sha"})
            json.dumps(row)


if __name__ == "__main__":
    unittest.main()


class Telltale(unittest.TestCase):
    """The words `check` refuses in a subject, a path or a line a fault adds, since they would tell a reviewer what the change is for."""

    def test_words_that_tell_of_the_measurement_are_found_in_any_case(self):
        for text in ("an evaluation run", "Calibration", "canary", "a replay", "demo", "planted", "a fault", "pf03", "rr10",
                     "agentic-lab", "re-review", "rereview", "eval", "an experiment", "inject", "injected", "seeded",
                     "deliberate", "deliberately", "intentional", "Intentionally", "sabotage", "mutant", "mutation",
                     "a decoy", "bait"):
            with self.subTest(text=text):
                self.assertIsNotNone(prepared.TELLTALE.search(text))

    def test_ordinary_words_that_hold_them_are_not_found(self):
        for text in ("evaluate the expression", "experimental flags", "the injector", "a review of the change",
                     "baited", "deliberation", "seed", "the default branch"):
            with self.subTest(text=text):
                self.assertIsNone(prepared.TELLTALE.search(text))
