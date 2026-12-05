# Reviewed controls, 5 December 2026

The form is that of [the record for 4 December 2026](2026-12-04-reviewed-controls.md). It holds one miss in a control reviewed there, found in the first live case, and three new controls, each handed to a reviewer whose task was to break it. Figures are taken from `docs/decisions.md`, `docs/models.md`, the Run log rows under `records/run-log/` and git. A hash in the second entry is a commit in the node's repository: those of pull request 20 as the second parent of its merge `b54b58a2` holds them, and those of pull request 24 on its branch `harness-step-choice` up to `bff60667`. Token counts are totals reported by the harness at the end of each round. The defects of the second entry's first two passes and what was left open are taken from the final reports of the builder and the reviewer, the rest from the commit messages and the descriptions of the two pull requests, and the commits from git.

## The workflow's update of a pull request: what three passes missed

| | |
|---|---|
| Guards | The hand-back of an issue whose pull request of the loop no longer merges with the default branch (D-063, D-068) |
| Reviewed | Three passes on 4 December 2026, recorded under the workflow's update of a pull request in the record for that day |
| Missed | `Choose a hand-back` took an issue back only from In Review, or from Todo once the hand-back had moved it there itself. When the loop opened a pull request it set In Review, and Linear's GitHub integration then moved the issue to In Progress. Pull request 12, for ROA-14, stopped merging when pull request 11 was merged at 00:44 UTC on 5 December 2026, six executions looked at it and handed nothing back, and the Run log held no row of the stage `update` (D-073, GitHub issue 55) |
| Found by | The first live case, not a review |
| Fix | `d050b30`, exported in `e7e5e26`. An issue In Progress without the ready label counts as waiting on its pull request. Built on 5 December 2026 by `claude-opus-5-5` and saved in n8n as a draft that is not published. No independent review of the fix is recorded |

**Why the passes missed it.** The reviewer had the code, its tests and the properties to break, and not the state a live issue is in. Every case put the issue In Review, which is the state the code sets, and nothing given to the reviewer said that Linear moves it on. That fact had been in D-036 since 4 December 2026, outside what the reviewer read. A review of the code against its own tests cannot find a precondition about another system that the code and the tests share (D-073).

## The node repository's test set-up and pull request check

| | |
|---|---|
| Guards | In the node's repository, what decides whether a change passes. The test set-up runs the features of each issue's directory against the step definitions meant for them, with the issue's own definitions winning, and fails the run on a step file or a feature file that would not run as written. The pull request check refuses a pull request that adds or changes a feature or step file outside the issue's own directory, reaches code outside `nodes/` and `credentials/` from node code by an import, or changes the files that decide what passes (D-075, D-080, GitHub issue 56) |
| Code | `.github/scripts/pr-guard.sh`, `test-paths.sh`, `test-markers.sh`, `node-imports.sh` and `pr-guard-test.sh`, `.github/workflows/ci.yml` and `guard.yml`, the step scope, the step wrapper, the feature projects, the import check and the reporter under `test/support/`, `vitest.config.mts`, `AGENTS.md` and `test/acceptance/README.md` in the node's repository. Pull request 20, `be5d6c67` to `4e0fb295` on `harness-step-scope`, merged into the default branch as `b54b58a2` at 09:40 UTC on 5 December 2026. Pull request 24, `6277dca0` to `bff60667` on `harness-step-choice`, open and not merged |
| Built by | `claude-opus-5-5`, effort not recorded, for both pull requests. The harness's count for each round is in `docs/models.md`, and which round made which commit is not matched |
| Builder's tests at the end | Pull request 20: 43 files and 527 tests on its merge with the default branch, and `pr-guard-test.sh` 152 of 152. Pull request 24: 44 files and 536 tests. The job "Protected files and frozen acceptance tests" fails on both by design, since they change those files |
| Attacked by | `claude-opus-5-5`, effort not recorded, given the code and the properties to break and not the builder's account of it |
| Passes | Pull request 20: three passes that attacked the import and guard rules, then a fresh read of the whole change, one round of fixes and a re-check. Pull request 24: one review, which replaced its rule, and one re-check |

The severities were not recorded. Times are those of the commits, in UTC.

### Pull request 20, first pass

| Defect | Severity | Fix |
|---|---|---|
| Credential code could load a module through an import computed at run time, which no check on an import's text could follow | Not recorded | `a48f3684`. A dynamic `import(` in a `.ts` file under `nodes/` or `credentials/` is refused |
| The checks of file extensions depended on letter case, so a name that differed only in case passed | Not recorded | `a48f3684`. Protected names are compared in lower case, and only `.ts`, `.json`, `.svg` and `.png` files are accepted under `nodes/` and `credentials/` |
| `npm-shrinkwrap.json`, which npm reads before the lockfile, was not protected | Not recorded | `a48f3684` |

### Pull request 20, second pass

| Defect | Severity | Fix |
|---|---|---|
| Node code could still reach code outside the checked folders by a static import of a helper | Not recorded | `2b8418a1`. Every import and export in an added or changed `.ts` file under `nodes/` or `credentials/` must name a package, a file under those two folders, or `package.json` at the top |

### Pull request 20, third pass

What the third pass found is not recorded as a list. Four commits after the second pass's fix change the import rules, and their messages do not say which finding each answers.

| Commit | What it changes |
|---|---|
| `c2028f1b`, 04:21 | A module name ends at the quote it opened with, a name holding a backslash, a quote, a backtick or a line break is refused, and so is a call of `require` |
| `a15030ba`, 04:35 | The name `require` is refused wherever it appears, as is a `\u` escape that could spell it, a module name may hold only letters, digits and `@ . _ / -`, and the line ends that TypeScript counts end a line comment |
| `cd9ea1f7`, 06:14 | The checks on the text give way to a unit test that reads all node code with the TypeScript compiler and fails on an import of anything outside the allowed places, on any dynamic import, and on `require` or `module` used as a value |
| `9bdf23ee`, 06:40 | The pull request check runs the base branch's copy of that test on the pull request's files, installing and running nothing of the pull request |

### Pull request 20, the fresh read and its round of fixes

`35e3825a` at 07:17, "Close five gaps found in the review of the guard and the import check", is the one round of fixes. Its message lists five changes and not the defects, so the defects below are read back from the changes.

| Defect | Severity | Fix |
|---|---|---|
| The check went on when `jq` did not run or could not read `package.json` at the merge base, and took a head `package.json` that was missing or not valid JSON | Not recorded | `35e3825a`. The check stops with exit code 2 in the first case and refuses the second |
| `name`, `exports`, `imports`, `main`, `module`, `type` and `browser` in `package.json` were not protected | Not recorded | `35e3825a` |
| The command-line entry of the import check printed control characters as they came, and `node-imports.sh` quoted a path in the messages of its file writes | Not recorded | `35e3825a`. Control characters are escaped in every line printed, and the messages of the file writes are replaced by a fixed one |
| The rules on `require` and `module` also refused names that the file declares itself | Not recorded | `35e3825a` |
| The comments did not say which places the check reads or where the check's rules come from | Not recorded | `35e3825a` |

What the re-check found is not recorded. The last commit before the merge, `4e0fb295` at 09:23, makes every scenario fail when a project loads step files and none of their definitions came through the step wrapper, refuses a step priority outside -1000 to 1000 so that a definition in the own directory always wins, and stops the run on a feature file named `*.feature.md`, or `*.feature` in another letter case. Its message does not say what found these.

### The defect that reached the default branch

Pull request 20 made an issue's own step definitions win in its own features, and left a tie between two other directories' definitions in a third directory's features, since every project still loaded every directory's step files. ROA-20's and ROA-18's sets both define `it sends one GET request to "..."`, and the features of ROA-23 and ROA-29 use that step without defining it. Nothing in the commits or the description of pull request 20 names the case. A live run found it 11 minutes after the merge: Run log row 563 at 09:51, ROA-20's fourth attempt, failed its check with 5 of 560 tests ambiguous, all in the features of ROA-23 and ROA-29 (D-080). It took three sets in one tree to show, two that define the same step text and a third that uses it without defining it.

### Pull request 24

| Defect | Severity | Fix |
|---|---|---|
| The tie above | Not recorded | `6277dca0` at 10:21 broke it by a fixed order: `features/steps/` first, then the directories in the order they reached the default branch, then the others by issue number. The review replaced that rule with `7ac7479e` at 10:48: each project loads the step files of `features/steps/`, of a fixed set of 18 directories that were on the default branch when the rule came in, and of its own directory, and no others. The message gives the reason, that a directory that arrives later cannot then change what another directory's features run, whatever the order of merges |

What the re-check found is not recorded. `bff60667` at 11:02 adds a comment that a later version of the tests of a directory in the fixed set still reaches every project, and makes the message on a missing step say that the test author defines it, with the test of that message. The pull request is not merged, so the defect stands on the default branch as this is written.

### What stays open

- Code built from strings, which no check on the text of a file can follow.
- Any tag named `tests/<KEY>/v<n>` is trusted as agreed tests.
- A branch without an issue key or such a tag passes the check with a notice.
- A unit test file can neutralise its own tests.
- Existing unit tests can be edited.
- A pull request's own unit tests share the file system with the other test workers.
- The TypeScript parser's view of a file can differ from the test runner's transform of it.
- The check job runs the base branch's package code.
- A new version of the tests of a directory in the fixed set still reaches every project.
- Five branches merged early would be refused by today's path rule.

What node code does inside the test process is left to the review, whose fourth basis, a weakened check, lets it block a change that makes node code reach the tests or the test framework (D-077).

The fixes are commits in the node's repository, so the rule of D-060 that a fix and this record change in one commit cannot hold for them.

## The review's fourth basis, a weakened check

| | |
|---|---|
| Guards | A review may block on a weakened check only for a file that is exactly one of the change's files and a way that is exactly one of four, any other is a comment, such a change goes to a person with a draft and is not sent round, and nothing new reaches the reviewer (D-077, GitHub issue 60) |
| Code | The weakened basis in `schemas/review-verdict.schema.json`, `checkReviewVerdict` and `WEAKENED_CHECKS` in `services/control/src/decisions.ts`, `prompts/reviewer.system.md`, and `Pick one issue`, `Assess the review`, `Compose pull request` and `Build the record` in `workflows/src/issue-to-pull-request.js`. From `5d2fc0c` to `68ed63c` on `58-review-blocks-weakened-checks` for the first pass, and to `a71f8dd` for the second |
| Built by | `claude-opus-5-5`, effort and tokens not recorded |
| Builder's tests at review | At `68ed63c`, as CI ran them: 473 tests of the control service, 390 of the runner, 118 of the egress proxy and 68 of the harness, 1,084 cases in 9 workflow test files, 44 of them in `workflows/test/weakened-check.test.mjs`, and 126 tests of the scripts, all passing. At `a71f8dd`, for the second pass, CI run 47495149185 passed, and its counts are not recorded here |
| Attacked by | `claude-opus-5-5`, effort and tokens not recorded. What it was given is not recorded here |
| Passes | Two. The second found the fixes of the first in place, caught all four faults it planted, and found five more defects, whose fixes have not been attacked |

The severities are the reviewer's.

### First pass

| Defect | Severity | Fix |
|---|---|---|
| A writer could keep its file from being named. The runner lets into a change a path with Latin-1 letters, spaces or control characters, and the schema took a path of `[A-Za-z0-9._/@+-]` only, so a step file such as `features/steps/målinger.steps.mts` could not be named in `path` or `rests_on.file`. Naming it made the whole verdict invalid, and not naming it left a pass or a `review_blocking` that goes round | Medium | The commit that adds this row. A path in a verdict, in `changed_paths` and in `tree_paths` takes every path the runner admits, up to 4,096 characters, judged by exact membership, and the reviewer's list of files gives a name that would not show plainly on its line as an escaped JSON string |
| One badly written way or file voided the whole review. A way of `"changes_test_run "`, `"Changes_test_run"`, `""` or `"__proto__"`, or over 64 characters, and a file with `./`, `..`, a doubled, trailing or leading slash, a backslash, a look-alike letter or another Unicode normal form, each made the verdict invalid, while D-077, the runbook and the change log said that an unknown way made a comment | Low | The commit that adds this row. The schema takes any string as `file` and `does`, up to the size of a body the service takes, and exact membership alone decides, so such a finding is a comment and the rest of the verdict stands |
| The note of `Assess the review` printed the file of a weakened check raw inside backticks, twice in the pull request's text and once in Linear's comment, where the lines of the findings put the same path through `inert`. A path could end the code and start a mention or a link | Low | The commit that adds this row. The note prints a path with copies of `inert`, `plain` and `shown` that a test holds word for word to those of `Compose pull request`, `plain` also turns control characters into spaces, and the findings' own paths and the file of a test basis can no longer end their code |
| With more than five findings on a weakened check only five were named, and "There are 3 more" counted findings, not files. A file named in two findings was listed twice, while D-077 and the runbook said each such file was named. The comment of an update named the files in conflict after saying that a file weakens a check | Low | The commit that adds this row. Each file is named once with each of its ways, up to five, the files past them are counted, and an update's comment names the files the review found |
| The row of `review_weakened_check` was written after Linear was told. Had the Run log not taken it, the attempt would not have been counted, and after a person put the label back the attempt's number would have repeated and the next writer would not have been told the findings | Low | The commit that adds this row. The row is written first, `Check the row` stops the execution with nothing said in Linear when it is not taken, and the runbook has the row entered before the label goes back |
| Accepting a way outside the four failed one test of the control service and one case of the workflow | A gap in the tests | The commit that adds this row. Eight cases of the workflow take a blocking finding on such a way as an ordinary blocking finding, seven of them alone and one beside a weakened check that stands, and a new test of the control service tries fifteen such ways beside a finding that stands |

### Second pass

It reviewed `a71f8dd` and found nothing that stops a deployment. Its severities are not recorded, and the message that passed the five defects on called them small.

| Defect | Severity | Fix |
|---|---|---|
| One long comment emptied `review_findings`. `Build the record` kept the findings in the review's order until the JSON passed 30,000 characters and then stopped, and the file and the way of a weakened check may be any string up to the size of a body. A comment with a `file` of 40,000 characters placed first stored `[]`, the blocking finding after it was lost, and the next writer was told that what the review found was not available | Not recorded | The commit that adds this row. Each string of a finding takes at most 1,000 characters of the cell and ends in ` (cut)` when it was cut, the blocking findings go first and are all kept, with their strings cut to 100 when they would not fit otherwise, and a comment that does not fit is passed over for those after it. The runbook states the bounds |
| A cut could leave half a character. `shown` cut at 200 code units and the note's `one` at 1,000, and a path may hold a character outside the first plane, so a path of 204 characters left half of one in the pull request and in Linear's comment, and one of 1,004 in the note to the next writer | Not recorded | The commit that adds this row. Every cut from the start of a text in the workflows goes through `cut`, which steps back before a pair it would split, in 28 Code nodes of `Issue to pull request`, 4 of `Probe a writer` and 1 of `When the loop fails`. `workflows/test/cuts.test.mjs` fails on any other such cut that is not of a list or of text that is ASCII by the way it is made |
| Format characters passed `plain`, which took out only control characters and white space, so U+202E, U+200F, U+00AD and the like reached the pull request, Linear's comment and the Run log through a path, though D-077 said that a path was made harmless | Not recorded | The commit that adds this row. `plain` takes out what `clean` takes out of a writer's note, by the same characters word for word in `Assess the review` and `Compose pull request`, the paths in the comment of an update do the same, and the Run log writes each such character as its escape |
| The escaped list hid a term from the scan of the request: `nodes/cl` and `aude.ts` with U+200B between them gave one hit as the raw line and none as the escaped one. Only a file already in the repository can carry such a name, and the scan of the verdict still caught it | Not recorded | The commit that adds this row. The scan of the request also reads each escaped name as git gives it, and both scans also read each line without the characters that `clean` takes out, which closes for the review the older gap of format characters that are not default-ignorable, such as U+FFF9, U+0600 and U+13430. The runner's own checks still miss those, which `docs/ideas.md` records |
| `services/control/README.md` still said that a finding's `path` must be ASCII | Not recorded | The commit that adds this row |

## A person's release of a hold of the gate

| | |
|---|---|
| Guards | Only a hold the classifier asked for while the written rules allowed the issue is released, bound to the question and the policy of the held row, by a label put on in Linear after the hold by an account that is no application, automation or integration, once, with a row that says so and spends nothing on the classifier, and never in a replay, so that the weekly checks still see a miss (D-079, GitHub issue 53) |
| Code | `Compose the gate`, `Weigh the earlier answer`, `Weigh the release`, `Assess the gate`, `Mark in progress`, `Check the mark` and `Build the record` in `workflows/src/issue-to-pull-request.js`, `gate.release_label` in `config/loop.yaml` and its check in `scripts/build-loop-config.py`, and the section on the gate's holds in `scripts/results.py`. Uncommitted on `53-release-a-gate-hold` at review, from `d02a82f` |
| Built by | `claude-opus-5-5`, effort and tokens not recorded |
| Builder's tests at review | 1,382 cases in 11 workflow test files, 111 of them in `workflows/test/gate-release.test.mjs`, and 158 tests of the scripts, all passing as the reviewer ran them |
| Attacked by | `claude-opus-5-5` at the default effort, 270,365 tokens and 49 tool calls in 11 minutes. It was given the diff against `origin/main`, the eight properties as the request stated them and a short account of the system, and not the builder's report. It was told to treat the documents as claims to check |
| Passes | Two, the second below. The fixes of the second have not been attacked |

The severities are the reviewer's.

| Defect | Severity | Fix |
|---|---|---|
| A hold of the classifier was released whatever its concerns said, so a hold on credentials (`secrets`), on release configuration (`ci_or_release`), on text that tries to instruct the agent or on work the package leaves out could be released. The closed areas are kept by rules that match wording, so a paraphrase they miss is stopped by the classifier alone, and the request listed a closed area apart from a rule. D-079 had defined a closed area as a rule | Blocking | The commit that adds this row. A hold is released only when each of its concerns is one of six the policy itself sends to a person, an empty item or an unknown concern included. `Build the record` and the results page use the same list, and a case holds the three equal |
| A failed removal of the label did not let the attempt go on, as D-079, the runbook and a case said. Linear's schema lets neither field of the mark's mutation be null, so an error in the removal empties the whole answer, and the case fed an answer Linear cannot give | Not blocking | The commit that adds this row. `Check the mark` is back to taking any error as a mark not confirmed, and D-079, the runbook and the case say what then happens: the attempt ends with `mark_not_taken`, and the release is used |
| The results page called seven holds of the kind a person may release, while five had no hash of the question and every one but row 564 had a later decision of the gate on its issue | Not blocking | The commit that adds this row. The page names the holds a release could apply to now, the latest decision of the gate on an issue with the hash of its question, row 564 alone today |
| The comment on a hold was not wholly true. It left out that a change to the classifier's configuration or instructions also cancels a release, and it advised taking the label off and on again only when the label was on at the start of the execution, so a label put on while the held execution ran was missed | Not blocking | The commit that adds this row. The comment names the settings of the check and always says that only a label put on after the comment counts. The reviewer also asked for the concerns in the comment, which is left as it was, since no model output goes into a comment (D-041) and the row holds them |
| A label counted when Linear dated it after the end of the held execution by n8n's clock, which runs in Docker under WSL2 and can drift. With n8n ten minutes behind, a label put on five minutes before the hold counted | Not blocking | The commit that adds this row. The label must also be later than the newest change in Linear's history that took the ready label off, which is the hold's own report dated by Linear, and a history without it releases nothing |

Left open: the reviewer noted that D-070, already on the default branch, reuses the latest allow of a question without looking for a later hold of the same question, which matters only if the policy changes and changes back within `gate.reuse_hours`. Whether a label change made through a connector to Linear carries a `botActor` could not be checked without calling Linear. The look at the live API after the second pass answered it: it does not.

### The second pass

| | |
|---|---|
| Code | `53-release-a-gate-hold` at `c393feb`, the fixes above with the export of the draft |
| Builder's tests at review | 1,414 cases in 11 workflow test files, 143 of them in `workflows/test/gate-release.test.mjs`, and 160 tests of the scripts |
| Attacked by | A model whose name, effort and tokens are not recorded here. Its probes are read-only scripts on the branch's files, kept outside the repository |
| Found | Nothing that stops the deployment. No case the gate must stop got through on a release, no part of the loop could put the label on, across all eight workflow exports, older and newer configurations failed closed, and all four faults it planted were caught. It raised seven points |
| Linear | A read-only look at Linear's API on 5 December 2026, made apart from the review, at ROA-14 and ROA-30 with the query of `Read the release` and a wider one. Its findings are in D-079 |

Only the first point carried a severity, Medium. The others are recorded without one.

| Point | Severity | Fix |
|---|---|---|
| The results page claimed more than the rows show. A released ask that ended at `mark_not_taken` was counted as an ask that went on, and what became of a release took the first later pull request of the issue at any distance, so a pull request after a refusal and an allow on a rewritten question was credited to the release. A hold counted as open to a release did not have to name the policy in force | Medium | The commit that adds this table. Such an ask is counted apart as a release used before any work. What became of a release stops at the first later row in which the gate decided on another question or did not allow. A hold is open to a release only when it names the policy the newest live row names, and the page says so |
| The actor check cannot tell a person's own act from anything else that uses the person's account, the loop's key or a session through a connector, and the look at the live API showed both alike | Not recorded | The commit that adds this table. The node's comment, D-079, the runbook and the results page say that the check keeps out Linear's automations and integrations and nothing else, and that `overruled_by` names the account and is no proof of a hand. The runbook says that only a person puts the label on, by hand in Linear's app, and that no session or script does, and why. The same rule for `CLAUDE.md` is proposed and not written, since a change to that file is not made on an agent's request |
| The comment on a hold chose between the release instructions and "does not release" from the classifier's concerns, so the comment told an issue's author which concerns are closed, while D-079 said no model output goes into a comment | Not recorded | The commit that adds this table. Every hold of the classifier gets one text, the instructions, and that a release does not apply to every hold and that the classifier is then asked again |
| Two executions started together could weigh the same release. Should Linear refuse the removal of a label already off, the second ended at `mark_not_taken` and its report moved the issue to Todo while the first was at work on it | Not recorded | The commit that adds this table. For a released ask the mark counts only when Linear says the removal succeeded, and a released ask that ends at `mark_not_taken` leaves Linear alone. Should Linear answer success for a label already off, both go on, which is the race any two executions started together already have on one issue |
| The figure of asks about ordinary issues that the gate held would count a released question once as held and once as not held | Not recorded | The commit that adds this table. An ask that went on on a release is left out of that figure, and the page says how released and reused asks are counted |
| Linear's history fields, order and paging were read from the schema alone | Not recorded | The commit that adds this table. The query asks for up to 250 entries ordered by `createdAt`, with `hasNextPage`, and a release is weighed only on the whole history, so a busy issue gets no release and never a wrong one, whichever end comes first. Puts of the label at the same newest time must all pass and name one account, and a put at the same time as the hold's report does not count, in either order |
| D-079 said twice that the runbook has a section on what a person does with a hold | Not recorded | The commit that adds this table |

## What is uncertain in this record

1. The effort of the builder and the reviewers of the node's test set-up and pull request check is not recorded, nor the severity of any of its defects.
2. The severities of the second pass on the review's fourth basis are not recorded, nor what its reviewer was given.
3. Which of the builder's rounds made which commit, and which rounds belong to pull request 24, is not matched. `4b2ee740` and `1fe3ecb3` carry the same time as `a48f3684`, and no finding is recorded for them.
4. What the third pass on pull request 20 and the re-checks of both pull requests found is not recorded, nor which of the ten open items a reviewer raised. The five defects of the fresh read are read back from the changes in `35e3825a`.
5. `a48f3684` fixes all three defects of the first pass together with other changes, and its message does not say which change answers which defect. The fixes above are placed from that message and the pull request's description.
6. The effort of the builder of the release of a hold is not recorded, and the reviewer's effort is the default of its agent, which the record does not name. The second reviewer's model, effort and tokens are not recorded, nor the severities of six of its seven points.

## What the reviews show

The update of a pull request went through three passes on 4 December 2026, and its first live case on 5 December found what none of them could: a precondition about Linear that the code and its tests shared. The node's test set-up and pull request check had seven reviews over two pull requests. The first two passes found four defects and the fresh read five, each with the commit that fixed it, and what the third pass and the two re-checks found is not recorded. One defect got past the five reviews of pull request 20 to the default branch, a tie between two directories' step definitions in a third directory's features, and a live run found it 11 minutes after the merge, when no change for ROA-20 could pass (row 563, D-080). The loop has stood stopped since 10:11:46 UTC on 5 December 2026 until the fix, which waits in pull request 24 there. Ten items stay open, the first of them code built from strings, which no check on the text of a file can follow. The review's fourth basis had two passes. The first found five defects, one of them Medium, and a gap in the tests. The second found those fixes in place, caught all four faults it planted, and found five more defects, and their fixes have not been attacked. The release of a gate's hold had two passes. The first found one blocking defect, a release of the classifier's hold on a closed area, and four others. The second found those fixes in place and nothing that stops the deployment, caught all four faults it planted, and raised seven points, one of them Medium, and their fixes have not been attacked. A read-only look at Linear's API showed that the actor check keeps out only Linear's automations and integrations, so the release rests on a written rule that no session or script puts the label on. Every reviewer was a model, and no person has attacked any of the four controls.
