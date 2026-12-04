"""The parts of the pull request snapshot that read git's output."""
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


if __name__ == "__main__":
    unittest.main()
