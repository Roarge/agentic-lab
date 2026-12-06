"""The parts of the pull request snapshot that read git's output, and the time a snapshot is stamped with."""
import datetime
import importlib.util
import unittest
from pathlib import Path

spec = importlib.util.spec_from_file_location("snapshot", Path(__file__).with_name("snapshot-pull-requests.py"))
snapshot = importlib.util.module_from_spec(spec)
spec.loader.exec_module(snapshot)

DIFF = """diff --git a/src/a.ts b/src/a.ts
index 1111111..2222222 100644
--- a/src/a.ts
+++ b/src/a.ts
@@ -3 +3 @@ export
-const a = 1;
+const a = 2;
@@ -10,2 +10,0 @@
-gone
-gone too
@@ -20,0 +19,3 @@
+new
+new
+new
diff --git a/new.ts b/new.ts
new file mode 100644
--- /dev/null
+++ b/new.ts
@@ -0,0 +1,2 @@
+x
+y
"""


class Snapshot(unittest.TestCase):
    def test_lines_taken_away_or_altered_are_found_in_the_old_file(self):
        self.assertEqual(snapshot.old_hunks(DIFF), [("src/a.ts", 3, 1), ("src/a.ts", 10, 2)])

    def test_an_added_file_and_added_lines_touch_nothing_old(self):
        self.assertEqual(snapshot.old_hunks("--- /dev/null\n+++ b/n.ts\n@@ -0,0 +1 @@\n+x\n"), [])

    def test_blame_lines_are_counted_by_commit(self):
        first = "a" * 40
        blame = f"{first} 3) const a = 1;\n{'b' * 40} 4) other\n^{first} 5) boundary\n"
        self.assertEqual(snapshot.lines_from(blame, {first}), 2)
        self.assertEqual(snapshot.lines_from(blame, {"c" * 40}), 0)

    def test_a_revert_names_the_commit_it_undoes(self):
        self.assertEqual(snapshot.reverted_ids('Revert "Add x"\n\nThis reverts commit 0123456789abcdef0123456789abcdef01234567.'),
                         ["0123456789abcdef0123456789abcdef01234567"])
        self.assertEqual(snapshot.reverted_ids("Fix the revert of commit abc"), [])


class TakenAt(unittest.TestCase):
    """A snapshot of 6 December 2026 was stamped 20:55:34 but read its list of pull requests before 20:55:28, when one
    was merged, so the merge was missing from a snapshot that claimed a later time. GitHub is made up here, and its clock
    moves on ten seconds with every read."""

    SOURCE = {"repository": "o/r", "app_login": "bot", "required_check": "check", "issue_key_pattern": "ROA-[0-9]+"}

    def setUp(self):
        self.clock = datetime.datetime(2026, 12, 6, 20, 55, 0, tzinfo=datetime.timezone.utc)
        self.reads = []
        self.saved = (snapshot.gh, snapshot.now)
        snapshot.gh = self.fake_gh
        snapshot.now = lambda: self.clock

    def tearDown(self):
        snapshot.gh, snapshot.now = self.saved

    def fake_gh(self, path):
        self.reads.append((self.clock, path))
        self.clock += datetime.timedelta(seconds=10)
        commit = {"sha": "a" * 40, "commit": {"committer": {"date": "2026-12-06T20:40:00Z"}, "message": "x"}}
        if path == "repos/o/r":
            return {"default_branch": "main"}
        if path.startswith("repos/o/r/pulls?"):
            return [{"number": 35, "title": "A change (ROA-71)", "user": {"login": "bot"}, "head": {"ref": "issue/ROA-71-x"},
                     "state": "open", "draft": False, "created_at": "2026-12-06T20:51:40Z", "closed_at": None,
                     "merged_at": None, "merge_commit_sha": None}]
        if path.endswith("/commits") or path.startswith("repos/o/r/commits?"):
            return [commit]
        if path.endswith("/check-runs"):
            return {"check_runs": []}
        return []

    def test_the_stamp_is_taken_before_the_first_read(self):
        taken = snapshot.when(snapshot.snapshot(self.SOURCE, None)["taken_at"])
        self.assertGreater(len(self.reads), 5)
        self.assertLessEqual(taken, self.reads[0][0])
        listed = next(at for at, path in self.reads if path.startswith("repos/o/r/pulls?"))
        self.assertLess(taken, listed)


if __name__ == "__main__":
    unittest.main()
