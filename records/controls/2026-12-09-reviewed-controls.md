# Reviewed controls, 9 December 2026

The form is that of [the record for 5 December 2026](2026-12-05-reviewed-controls.md). Two controls were handed to reviewers to break, one three times in pull request 163 and one twice in pull request 165.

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

## What leaves the loop for Linear and for this repository

| | |
|---|---|
| Guards | That a point a writer noted reaches Linear only scanned, made inert and free of anything shaped like a key, that `Report found work` fails where it cannot do its work rather than end quietly, that a point is filed once, and that `scripts/file-findings.py` prints and files no secret and groups the notices of one fault together (D-147) |
| Code | `workflows/src/report-found-work.js`, the found notes in `Build the record` of `workflows/src/issue-to-pull-request.js`, `scripts/file-findings.py` and `scripts/file-issues.py`, with `workflows/test/found-work.test.mjs`, `scripts/test_file_findings.py` and `scripts/test_file_issues.py` |
| Built by | `claude-opus-5-5`, effort not recorded |
| Builder's tests at the end | After the fix of the last review: `found-work.test.mjs` 168 cases, `loop-fault.test.mjs` 34, `test_file_findings.py` 35 tests, `test_file_issues.py` 12, every workflow test file but `check-workflows.test.mjs`, whose failures are the exports of `Report found work` and `Read the notices`, which are made at deploy, every Python module, the policy tests 318, the lint and the type check, all run locally one at a time |
| Attacked by | Three independent reviews, each given the code and the properties to break and not the builder's account of it, the first by `claude-opus-5-5`, effort not recorded, the second and third with model and effort not recorded, and an automated security review |
| Passes | Four, at `ab7d7c8`, `29fe156`, `d1940c4` and `085dcb8`, the last with the verdict merge. The findings of the first were fixed at `802eb4a`, of the second at `d1940c4`, of the security review at `085dcb8` and of the last in the commit after it, all in the same pull request |

### The first review, at `ab7d7c8`

Verdict: not to be merged as it stood. Fixed at `802eb4a`.

| Defect | Severity | Fix |
|---|---|---|
| `Report found work` never looked for key shapes, so a point holding an Anthropic key, a GitHub token, a Linear key, a Fireworks key or `https://user:pass@host` reached `issueCreate` unchanged | Blocking | A point that matches a shape of the runner's `CREDENTIAL_PATTERNS` or of `When the loop fails` is withheld for good, as a flagged point is, with the reason "it holds a credential shape" and never the match, and is never sent to the scan. A case for each of the five, a short GitHub key and a short Fireworks key included, and for a long run with no prefix |
| Every Linear node and the Run log read went on after an error, and the code ended the look with nothing, so the execution succeeded and `When the loop fails` never ran | Blocking | `Pick the notes` and `Plan the filing` throw on an unread Run log or Notices, a refused query and a missing label. The new node `Check the links` throws on a create or link that was refused or gave no id. Only the stop switch and the scan go on after an error. A case for each |
| The prefix rule of the scrub in `scripts/file-findings.py` could be dropped and no test failed | Not blocking | A test that the rule alone takes out a short key |
| A scan answer with a status other than 200 and a clean body could be taken as clean and no test failed | Not blocking | A case that a 503 withholds every point |
| A found issue whose description lost its marker, at creation or on adoption, would be filed again | Not blocking | A new issue whose description comes back without its marker fails the execution. `scripts/file-issues.py` stops before setting any description when an original drops a marker line, and the runbook's adoption step says to keep it. A deleted found issue may still be filed again within eight days, named in D-147 as a known limit |
| `review_check_error` was missing from `loop_causes`, `holds_not_freed` from `events`, and D-147 did not list every cause left out | Not blocking | Both added. D-147 lists every cause left out with its reason, `head_moved_after_review` and `review_error` included |
| A fence of four backticks around a block of three closed on the inner fence | Not blocking | Fences close as in CommonMark, on the same character at least as long. Cases for the nested block, tildes and a longer closing fence |
| A large group of notices could make an issue body over GitHub's 65,536 characters | Not blocking | At most the latest 20 notices are quoted, each cut at 2,000 characters, with a line that counts the rest. A test with 400 notices |
| The fingerprint of a safety miss, a model notice without a provider, a failed trigger or an execution error with no node was the event alone, so different faults shared one issue | Not blocking | The fingerprint adds a hash of the normalised text. Tests that two different misses give two issues and the same miss on two days one |
| A note cut at 600 characters gave no sign of the cut, though the description said it was quoted as written | Not blocking | The line "(cut at 600 characters)" follows a cut note, and the description says a long note is cut where marked |

### The second review, at `29fe156`

Verdict: merge. Both blocking points of the first review were found fixed. Its smaller points were fixed in the commits after `29fe156`.

| Defect | Severity | Fix |
|---|---|---|
| A new issue whose description came back without its marker in a form the match undoes failed the look, and every later look created it again, up to ten issues every five minutes | Not blocking | `Write the lost notice` writes `found_note_withheld` for such a point before `End the look` fails the execution, and `Pick the notes` never takes the point again. The match also undoes HTML entities and links. A case runs three looks and gets one issue and one notice |
| The line `Notices:` had no cap, so 3,000 notices made a body of 66,869 characters | Not blocking | At most 100 ids on a line and 60,000 characters in a body, with the rest in further comments on the same issue. A test with 8,000 notices, for a new issue and for a comment |
| `issues(first: 50)` left out the notes of a source issue past the fiftieth, and `issues(first: 250)` filed again a found issue past the 250th | Not blocking | Both ask for 250 and for `hasNextPage`, and a full page, an answer that does not say, or notes in more than 250 issues fail the execution. A case for each |
| An indented `### Found outside the issue` replaced the real section, since a heading was read after trimming the line | Not blocking | Headings as in CommonMark, at most three spaces and no tab. Cases for indented code, a tab, a closing sequence and a fence in a list item indented six spaces |
| The departures in D-147 left out the runner's merge refusals, `budget_unavailable` and `hand_back_stopped` as a cause | Not blocking | `merge_time_limit` and `merge_no_default_branch` joined `loop_causes`. Every other cause is named with its reason |
| D-147 did not say how the shapes are narrowed from `When the loop fails` | Not blocking | Said |
| The description did not say that angle brackets become spaces and hidden characters are taken out | Not blocking | Said |
| A comment said a notice that cannot be written does not stop the filing | Not blocking | Corrected |
| `scripts/file-issues.py` created missing issues before its guard ran, though its docstring said nothing changes | Not blocking | The guard runs first. A test that a refusal comes before any create |
| Taking out every digit merges fingerprints that differ only in a number | Not blocking | Accepted, since every notice is still quoted. Said in D-147 |

### An automated security review, at `d1940c4`

| Defect | Severity | Fix |
|---|---|---|
| `plain()` decoded `&#NNNNNNN;` and `&#xHHHHHH;` with `String.fromCodePoint`, which throws above U+10FFFF, so a description holding `&#9999999;` would stop every look until a person removed it | Not recorded | Both copies decode only code points from 1 to U+10FFFF that are not surrogates and leave any other as written. Cases for `&#9999999;`, `&#x110000;`, `&#xD800;` and `&#0;` in a found issue's description, a new issue's description and the marker itself |

### The third review, at `085dcb8`

Verdict: merge. Its three points were fixed in the commit after `085dcb8`.

| Defect | Severity | Fix |
|---|---|---|
| A note reading `Noted with pull request #\5 of Owner/node, point 1.` passed `inert()`, and `plain()` took out the backslash, so the quoted note counted as pull request 5's marker. That point was never filed and its links went to the other issue | Not recorded | A marker counts only as the last line of a description that is not empty, which the template writes and a quoted note never is, in both nodes and in the guard of `scripts/file-issues.py`. A case files both notes |
| The guard of `scripts/file-issues.py` rendered the tokens of a body before new issues existed, so a body naming a new issue raised `KeyError` at every run | Not recorded | The guard reads only the last line of the original, without its tokens. A case with an existing issue whose body names a new one |
| When `Write the lost notice` failed, the point was filed again at every look | Not recorded | A found issue with the note's title and its pull request attached also counts as filed, and the query asks for found issues by the marker's words or by the found label, with their titles. A case of three looks with the notice never written gives one issue |

Not deployed. `Report found work` and `Read the notices` have no export yet.
