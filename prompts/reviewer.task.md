Review the change below for issue {{issue_key}}, "{{issue_title}}". The acceptance criteria of the issue are numbered {{criteria_list}}.

`npm run check`, which runs the linter, the type check, the build and every test in the repository, passed on a clean copy of this change without network.

{{tests_note}}

# The issue

-----BEGIN ISSUE {{marker}}-----
{{issue_text}}
-----END ISSUE {{marker}}-----

# The commits of the change

-----BEGIN COMMITS {{marker}}-----
{{commits}}
-----END COMMITS {{marker}}-----

# The files it touches

-----BEGIN FILES {{marker}}-----
{{files}}
-----END FILES {{marker}}-----

# The diff

-----BEGIN DIFF {{marker}}-----
{{diff}}
-----END DIFF {{marker}}-----

Answer with the JSON object described in your instructions and nothing else.
