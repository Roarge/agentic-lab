# Reviewed controls, 9 December 2026

The form is that of [the record for 5 December 2026](2026-12-05-reviewed-controls.md). One control was handed to reviewers to break, three times, in pull request 163.

## The pause of a provider that gives no answer

| | |
|---|---|
| Guards | That a planner, writer or reviewer whose provider gave no answer is not held against the writer or the issue beyond two tries of a stage, that the third ends as a failure of its stage did before, that after three executions in a row without an answer from a provider the loop takes no work that needs it for thirty minutes and writes one notice for the whole outage and one when it is back, and that a month already told of ends a live plan or write without a row after closing its other holds at nothing, with a notice when that close fails (D-146) |
| Code | The lane Provider pause, `Pick one issue`, `Assess run`, `Build the record`, `Check the row`, `Assess the settling budget`, `Free the holds` and `Settle the freed holds` in `workflows/src/issue-to-pull-request.js`, `unanswered` in `workflows/src/lib/text.js`, `provider_pause` in `config/loop.yaml`, with `workflows/test/provider-pause.test.mjs` and the cases named in D-146 |
| Built by | Not recorded for the first three commits. The fix after the third review, `4117d7f`, by `claude-opus-5-5`, effort not recorded |
| Builder's tests at the end | At `4117d7f`: `provider-pause.test.mjs` 127 cases, `another-attempt.test.mjs` 251, `text.test.mjs` 1449, and `takeover.test.mjs`, `merge-and-update.test.mjs`, `linear-outcomes.test.mjs` and `weakened-check.test.mjs` with every case held, all run locally |
| Attacked by | Three independent reviews, each given the code and the properties to break. Model and effort not recorded |
| Passes | Three, at `2ae25a9`, `96a5467` and `c070968`. The findings of each were fixed in the same pull request, the last at `4117d7f` |

### The first review, at `2ae25a9`

Verdict: not to be merged as it stood. Fixed at `96a5467`.

| Defect | Severity | Fix |
|---|---|---|
| The return to Todo after no answer was bounded only for writes, so a planning or update whose request could never be answered, such as a prompt over a provider's limit on tokens a minute, came back for ever and kept the provider paused | Not recorded | Every stage goes back at most twice for an issue and a stage, and the third ends as a failure of that stage |
| A run that failed for a fault of its own could count as one without an answer | Not recorded | Only a run that ended for want of an answer counts, never one the runner failed or that ran out of its own time, memory, disk or cap |
| An outage longer than a day wrote a notice at every try | Not recorded | One notice of a pause for a provider until a notice says it is back |
| A failed close of the holds on the quiet end of a told month left no trace | Not recorded | Such a close writes the notice `holds_not_freed` with each hold's ref |

### The second review, at `96a5467`

Verdict: the bound for every stage holds, with smaller points to fix before the merge. Fixed at `c070968`.

| Defect | Severity | Fix |
|---|---|---|
| A row dated after now was taken as now, which renewed the pause at every execution | Not recorded | Such a row is left out until its time has passed |
| A missed notice of a provider's return kept the pause open, so the next outage got no notice | Not recorded | An open notice whose run of tries has aged out of the day counts as closed |
| When the Run log did not take the row of a third end without an answer, the error said too little of where the issue stood | Not recorded | The error says the issue is still In Progress with the ready label and where the report would have put it |
| The wording on what a run that ran out of its own limits is judged on was wrong | Not recorded | D-146 and the runbook corrected, and a provider that hangs rather than refusing is named as a known limit, filed as GitHub issue 167 |

### The third review, at `c070968`

Verdict: merge. Its five smaller points were fixed at `4117d7f` before the merge.

| Defect | Severity | Fix |
|---|---|---|
| The runbook and D-146 said a run cut off by the wall clock is booked as `no_change`, while one that changed files is exported and checked | Not recorded | Both say usually `no_change`, or the checks if it changed files |
| D-146 did not say what a clock that jumps back does | Not recorded | A known limit: it can start a pause up to the clock's error late, or leave out a newer row in which the provider answered, for no longer than that error |
| No case tested the edge of the time an open notice covers, and the case of rows dated in 2099 did not move the clock between its executions | Not recorded | Cases with a run that begins just inside and just outside the notice, the pause and an hour, and the 2099 case runs with the clock moved on 0, 31, 62 and 600 minutes |
| The row check after no answer put what a person is to do after the explanation, beyond the 300 characters the notice of a failed execution keeps | Not recorded | The instruction comes first, with a case for each end at a workspace id of 17 characters |
| The text for a third update said "The report would have" twice | Not recorded | Said once |
