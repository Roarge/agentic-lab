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
