The branch `{{branch}}` holds work on {{issue_key}}: {{issue_title}}

The default branch `{{default_branch}}` has been merged into it, and these files are in conflict:

{{conflict_list}}

Every mark line in them starts with {{marker_size}} of one of `<`, `|`, `=` and `>`. None may remain. Any line of these files that starts with seven or more of one of those characters counts as a mark, unless the same line is in the file on the branch, on `{{default_branch}}` or in the last commit the two had in common.

Settle these files and change no other. You have at most {{max_turns}} turns and {{wall_clock_minutes}} minutes. Commit before you run short of either.
