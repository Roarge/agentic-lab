# Reviewed controls, 7 December 2026

The form is that of [the record for 5 December 2026](2026-12-05-reviewed-controls.md). One control was handed to a reviewer to break twice, once in pull request 94 and once in the follow-up of pull request 97.

## What a review handover carries

| | |
|---|---|
| Guards | That the row `Hand over the review` writes holds what an execution taking the review over reads and no more, with no copy of the writer's task or of the provider from `Prepare run` or `Assess the settling budget` (D-092, D-099, D-103) |
| Code | `Hand over the review`, `Pick one issue` and `Build the record` in `workflows/src/issue-to-pull-request.js`, with `workflows/test/after-the-tests.test.mjs` and `workflows/test/merge-and-update.test.mjs` |
| Built by | `claude-opus-5-5`, effort not recorded |
| Builder's tests at the end | Pull request 94 at `1fdeb87`: `after-the-tests.test.mjs` 29 cases, 12 of which fail on the source before it. Pull request 97 at `8566474`: the workflow tests 18 files, the services 519, 118, 518 and 104 tests, the policy tests 288 and the Python tests 243, all run locally |
| Attacked by | `claude-opus-5-5`, effort not recorded, given the code and the properties to break and not the builder's account of it |
| Passes | Two reviews, one of each pull request. The findings of the first went to GitHub issue 95 and were fixed in pull request 97, which the second review attacked |

### The review of pull request 94

| Defect | Severity | Fix |
|---|---|---|
| The handover kept the output of `Prepare run` whole, with `start_body`, which holds the writer's task, and `provider` | Not recorded | Pull request 97 keeps eight fields of `Prepare run` and three of `Assess the settling budget`, traced to every read on the takeover path, with a test that the handover holds neither the task nor the provider |
| The walk of what nodes read of the item before them caught only dot access to `$json` | Not recorded | The walk also finds bracket access and reads through `$input`, and fails on a read whose name cannot be known |
| The Fireworks case of `Anthropic model?` passed on the source before the fix | Not recorded | The case asserts that the left value is the provider, and fails on that source |

### The review of pull request 97

No blocking finding. Each new case was run against the source before it and failed there. Two errors of wording in D-103, a node named that does not exist and the stamp placed in the wrong node, were corrected at `9e70d34` before the merge. One point stays open: the walk does not look for the older forms `items[0]` and `$items()`, which no node on the walked path uses.

The change is deployed since 08:16 UTC on 7 December 2026, with `Issue to pull request` at version `b466b78e` and the workflow stamp `140f64a032fc61da`. n8n's export equals the committed one.

## The takeover of a handed-over review

| | |
|---|---|
| Guards | That an execution taking a review over marks its issue In Progress through Linear and goes on only on Linear's confirmation, reuses no gate answer from a row that did not ask, never leaves its issue In Progress with nothing at work on it, never tells Linear before the Run log holds the row of its attempt, and, when the Run log refuses that row, says what to put right and gives a row that counts the attempt once (D-092, D-104) |
| Code | `Pick one issue`, `Compose the gate`, `Build the record`, `Row first?`, `Report after the row?` and `Check the row` in `workflows/src/issue-to-pull-request.js`, with `workflows/test/takeover.test.mjs` |
| Built by | `claude-opus-5-5`, effort not recorded |
| Builder's tests at the end | Pull request 99 at `7a29606`: `takeover.test.mjs` 51 cases, of which 18 fail on the source before the pull request, 12 at `64b89e6` and 8 at `f889fba`. The workflow tests 19 files, the policy tests 288, `check-workflows.mjs` with no problem, and the Python tests and the checks CI runs, all run locally |
| Attacked by | `claude-opus-5-5`, effort not recorded, given the code and the properties to break and not the builder's account of it |
| Passes | Three, at `64b89e6`, `f889fba` and `7a29606`. The findings of each were fixed in the same pull request |

### The first pass, at `64b89e6`

| Defect | Severity | Fix |
|---|---|---|
| A takeover of a write that sent its issue back to Todo told Linear before its row was written, so a Run log that did not take the row left the issue in Todo with no row of the attempt and the handover at `reviewing` | Must fix | `Row first?` and `Report after the row?` send every takeover with a report down the path where the row comes first, with cases on the built graph that fail at `64b89e6` |
| The runbook and D-104 described what a failed takeover leaves as for a write alone, and as if a takeover's row kept Linear's answer | Nit | Both say what a write and an update each leave, and that a refused report shows as the error at `Check the report` |
| D-104 did not say that sending the issue round on a refused budget is deliberate, nor what it costs | Nit | D-104 says so, with the change a short ledger outage throws away and what bounds the repeat for an update |
| The change log said the test runs every node a takeover runs | Nit | The change log and D-104 name what the test runs, what it evaluates and what it is given |

### The second pass, at `f889fba`

| Defect | Severity | Fix |
|---|---|---|
| The row to enter that `Check the row` gives had no `review_of`, so a takeover row entered from it left the handover row counted as an attempt of its own, and the next attempt took a number one too high | Must fix | `review_of` is among the fields of every row to enter, with a case that enters the row from the error and finds the next attempt numbered 2 |
| `Check the row` named the handover row only for a takeover of a write that reported nothing else. An update, an attempt sent round and a weakened check took earlier branches, and an update gave no row to enter | Must fix | Every takeover's error names the handover row, says the report was not sent and where it would have put the issue, and gives the row to enter, with a case for each of six ends |
| The runbook's steps for a takeover stopped at `Check the row` did not work: setting the handover back to `review_due` leaves it behind the entered row, Backlog was the wrong place after a mark or budget, and the workspace was said to be removed | Must fix | The runbook separates a takeover that ended from one stopped at `Check the row`, and gives for the stop four steps that hold: enter the row with `review_of`, leave the handover row, remove the workspace, put the issue where the report would have |
| The case that an attempt which is no takeover still reports first used records without a report | Nit | It uses a write whose mark was not confirmed, which has a report |
| This record gave the builder's tests at `64b89e6` and did not name the reviewer | Nit | Both as above |
| D-104 left `Compose the gate` and `Hand over the review` out of the nodes the test runs | Nit | Both are named |

### The third pass, at `7a29606`

No defect in the code. The messages of `Check the row` for an attempt that is no takeover were the same as before apart from `review_of` at null, its read of `Parse configuration` was safe, and the next `Pick one issue` was the same for every end. The findings were in the runbook and this record, and the fixes change no code.

| Defect | Severity | Fix |
|---|---|---|
| The row to enter of a takeover holds no model, pseudonym, effort, figures of the run or columns of the gate, and once it names the handover row the results page and the routing table leave that row out, so entering it as it is would have taken the attempt's run, its cost and its gate out of both | Must fix | The runbook's first step for the stop says to copy those fields from the handover row, and that the review's own cost stays empty, as in any row the Run log refused |
| After a takeover that ended as `review_blocking` or `review_weakened_check`, the entered row had no `review_findings`, so the next writer would not have been told what the review found | Must fix | The same step says to copy `review_findings` from the output of `Build the record` in that execution |
| The steps for a row at `reviewing` with no execution running applied also to a handover row a later row names in `review_of`, where ending it by hand would undo the fourth step | Nit | The paragraph applies only while no later row names the row |
| The fourth step sent an update taken over to the steps for an update that is no takeover, which offer Todo with the label | Nit | The step says where the report of an update taken over puts the issue, and that those steps do not apply |
| This record gave no commit for the builder's tests and left the third pass blank | Nit | Both as above |
