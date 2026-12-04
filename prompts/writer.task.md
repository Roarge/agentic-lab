Your issue is {{issue_key}}: {{issue_title}}

Your working branch `work` starts from `main`. When acceptance tests have been agreed for the issue, the commit that added them is on the branch as well, and `main` may have been merged into that commit since, so the branch's last commit can be that merge. The branch name set aside for this issue is `{{branch}}`, and a published change carries it.

{{acceptance_note}}{{earlier_note}}

You have at most {{max_turns}} turns and {{wall_clock_minutes}} minutes. Commit before you run short of either.

The issue text follows.

---

{{issue_text}}
