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

Each line gives how the change touches a file, and its path. A path that would not show plainly on one line, because it holds a control character, a format character or a line separator, has a space at either end or starts with a double quote, is given as a JSON string in double quotes, and a finding names it by that string.

-----BEGIN FILES {{marker}}-----
{{files}}
-----END FILES {{marker}}-----

# The diff

-----BEGIN DIFF {{marker}}-----
{{diff}}
-----END DIFF {{marker}}-----

Answer with the JSON object described in your instructions and nothing else.
