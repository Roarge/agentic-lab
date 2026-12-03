# The first workflow run against simulated responses, 3 December 2026

Three executions of the n8n workflow `Issue to pull request` before the runner existed. They test the workflow's own logic and nothing else. No writer ran, nothing was sent to GitHub, and no figure below is a result of the loop.

## What ran

| Execution | Started (UTC) | Responses | Outcome |
|---|---|---|---|
| 265 | 22:56:07 | Real. Linear answered the query for ready issues | No issue carried the ready label, so the execution ended after `Pick one issue` in 3 seconds |
| 267 | 23:03:31 | Simulated for every HTTP Request node and for `Write run log` | `pull_request` in 58 seconds, of which 50 are the two waits |
| 268 | 23:05:03 | The same, except that the check reported another commit than the one inspected | `failed` with the cause `head_moved` in 26 seconds |

In 267 and 268 n8n's test mode replaced the answer of each HTTP Request node with a fixed one. The Code nodes, the branches, the waits and the read of the `Loop configuration` table ran as they do in a real execution. The configuration read was the stored one with the hash `2e6c9b911be8`.

## What this showed

Execution 265 showed that Linear accepts the query as written: the filter on the label id, the filter on state type, and `inverseRelations` with the blocking issue's state.

Execution 267 was given two ready issues, of which the one with the lower number was blocked by an unfinished issue. The workflow took the other one. It built the branch name `issue/ROA-9-pinned-test-title-with-punctuation` from a title with a colon, a comma and an exclamation mark. `$runIndex` counted one poll of CI. The node that builds the record read the output of every stage through `$(name).isExecuted`, composed the comment and the move to In Review, and produced a run log row with every column filled.

Execution 268 showed the failure path from `Checks passed?` to the same record node. The comment says in plain words what happened, the mutation takes the ready label off and moves the issue to Backlog, and the row keeps the cost of the attempt.

## What it did not show

Whether the mutations on Linear are accepted (`issueRemoveLabel` in particular), whether the Data Table node maps the row onto its columns, whether the GitHub App credential and the model credentials are sent to the runner as intended, and everything the runner does. Those wait for the first real run. The `Run log` table was empty after all three executions.
