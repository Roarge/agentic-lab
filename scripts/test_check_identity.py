"""Tests of scripts/check-identity.sh on small repositories made for each case.

The identity of the root commit here is made up. The script takes the expected
address from the root commit, as it does in the real repository.
"""
import os
import subprocess
import tempfile
import unittest
from pathlib import Path

SCRIPT = Path(__file__).resolve().parent / "check-identity.sh"
NAME = "Roarge"
MAIL = "root@example.invalid"
GITHUB = ("GitHub", "noreply@github.com")


class Repo:
    def __init__(self, path):
        self.path = path
        self.git("init", "-q", "-b", "main")
        self.commit("root", (NAME, MAIL), (NAME, MAIL))

    def git(self, *args, author=(NAME, MAIL), committer=(NAME, MAIL)):
        env = {
            **os.environ,
            "GIT_AUTHOR_NAME": author[0], "GIT_AUTHOR_EMAIL": author[1],
            "GIT_COMMITTER_NAME": committer[0], "GIT_COMMITTER_EMAIL": committer[1],
            "GIT_CONFIG_GLOBAL": os.devnull, "GIT_CONFIG_NOSYSTEM": "1",
        }
        return subprocess.run(["git", *args], cwd=self.path, env=env, check=True, capture_output=True, text=True).stdout.strip()

    def commit(self, message, author, committer):
        return self.git("commit", "-q", "--allow-empty", "-m", message, author=author, committer=committer)

    def merge(self, author, committer, message="Merge pull request #1 from x/branch"):
        """A merge of a side branch with one commit of the identity, made by the given author and committer."""
        base = self.git("rev-parse", "HEAD")
        self.git("checkout", "-q", "-b", "side")
        self.commit("side", (NAME, MAIL), (NAME, MAIL))
        self.git("checkout", "-q", "main")
        self.commit("main moves on", (NAME, MAIL), (NAME, MAIL))
        tree = self.git("rev-parse", "HEAD^{tree}")
        sha = self.git("commit-tree", tree, "-p", "HEAD", "-p", "side", "-m", message, author=author, committer=committer)
        self.git("update-ref", "refs/heads/main", sha)
        self.git("branch", "-q", "-D", "side")
        return base

    def check(self):
        return subprocess.run(["bash", str(SCRIPT)], cwd=self.path, capture_output=True, text=True)


class CheckIdentity(unittest.TestCase):
    def repo(self):
        directory = tempfile.TemporaryDirectory()
        self.addCleanup(directory.cleanup)
        return Repo(directory.name)

    def test_commits_of_the_identity_pass(self):
        r = self.repo()
        r.commit("a change", (NAME, MAIL), (NAME, MAIL))
        self.assertEqual(r.check().returncode, 0)

    def test_a_merge_on_github_by_the_same_account_passes_whatever_its_display_name(self):
        r = self.repo()
        r.merge(("A Display Name", MAIL), GITHUB)
        result = r.check()
        self.assertEqual(result.returncode, 0, result.stdout)

    def test_a_commit_made_in_githubs_web_editor_by_the_same_account_passes(self):
        r = self.repo()
        r.commit("edited on GitHub", ("A Display Name", MAIL), GITHUB)
        result = r.check()
        self.assertEqual(result.returncode, 0, result.stdout)

    def test_a_commit_made_in_githubs_web_editor_by_another_address_fails(self):
        r = self.repo()
        r.commit("edited on GitHub", ("A Display Name", "someone.else@example.invalid"), GITHUB)
        self.assertEqual(r.check().returncode, 1)

    def test_a_commit_made_in_githubs_web_editor_still_may_not_carry_a_co_author(self):
        r = self.repo()
        r.commit("edited on GitHub\n\nCo-authored-by: x <x@example.invalid>", ("A Display Name", MAIL), GITHUB)
        self.assertEqual(r.check().returncode, 1)

    def test_a_merge_on_github_by_another_address_fails(self):
        r = self.repo()
        r.merge((NAME, "someone.else@example.invalid"), GITHUB)
        self.assertEqual(r.check().returncode, 1)

    def test_a_merge_with_another_committer_fails(self):
        for committer in [("GitHub", "other@example.invalid"), ("Not GitHub", "noreply@github.com"), ("Someone", MAIL)]:
            with self.subTest(committer=committer):
                r = self.repo()
                r.merge(("A Display Name", MAIL), committer)
                self.assertEqual(r.check().returncode, 1)

    def test_a_merge_on_github_still_may_not_carry_a_co_author(self):
        r = self.repo()
        r.merge(("A Display Name", MAIL), GITHUB, message="Merge pull request #1\n\nCo-authored-by: x <x@example.invalid>")
        self.assertEqual(r.check().returncode, 1)

    def test_a_name_with_tabs_cannot_pass_for_a_merge_on_github(self):
        # Split on tabs, this author name would have read as the root commit's address and GitHub as committer.
        r = self.repo()
        r.merge(("x\t" + MAIL + "\t" + GITHUB[0] + "\t" + GITHUB[1], "someone.else@example.invalid"), (NAME, MAIL))
        self.assertEqual(r.check().returncode, 1)

    def test_a_name_holding_the_separator_fails(self):
        r = self.repo()
        r.commit("a change", (NAME + "\x1f" + MAIL, MAIL), (NAME, MAIL))
        result = r.check()
        self.assertEqual(result.returncode, 1)
        self.assertIn("holds a separator", result.stdout)

    def test_an_indented_co_author_line_fails(self):
        r = self.repo()
        r.git("commit", "-q", "--allow-empty", "-m", "a change\n\n   Co-authored-by: x <x@example.invalid>")
        self.assertEqual(r.check().returncode, 1)

    def test_a_commit_by_another_identity_fails(self):
        r = self.repo()
        r.commit("a change", ("Someone", MAIL), (NAME, MAIL))
        self.assertEqual(r.check().returncode, 1)


if __name__ == "__main__":
    unittest.main()
