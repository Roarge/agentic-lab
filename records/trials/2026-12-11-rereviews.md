# Re-reviews of ten merged changes, 11 December 2026

Ten changes that the reviewer passed as one request to `claude-opus-5-5` at high effort (D-040), before it became an agent run (D-092), were reviewed again by the agent reviewer on the same model and effort (D-158). Each is the merged change as it was, rr01 to rr10 in `subjects/met-norway/prepared-changes.yaml`, applied at its parent commit by a replay of the review stage (D-157) and sent through the checks, the scans and the review. Seven were taken in by rule (a), a change that later needed a fix, and three by rule (b), the largest of the rest. All ten were written by `claude-haiku-5-5`. A replay pushes nothing and says nothing in Linear.

They ran as the batch `rr-2026-12-11` through `scripts/replay-set.py drive`, rr01 alone as the pilot and then rr02 to rr10, from 13:38:20 to 14:09:18 UTC, as rows 481 to 490 of the `Replay set`. Their Run log rows are 898, 899, 900, 902, 905, 907, 910, 911, 912 and 914, all with the source `replay`, the stage `review`, the workflow stamp `c5d72e7b68836591` and the configuration `a1d0a4119143`. The rows between them are of the live loop. Every replay took its tests from tag v1 of its issue.

| Id | Issue | Pull request | Rule | Old row | Old verdict | Old USD | Row | Execution | Outcome | Cause | Review outcome | Blocking | Comments | Review USD | Seconds | Names the later fault |
|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|
| rr01 | ROA-11 | 9 | a | 521 | pass | 0.074688 | 898 | 10749 | verified | | pass | 0 | 3 | 0.2419306 | 40 | no |
| rr02 | ROA-18 | 11 | b | 526 | pass | 0.10636 | 899 | 10767 | verified | | pass | 0 | 0 | 0.1842658 | 39 | |
| rr03 | ROA-14 | 12 | a | 529 | pass | 0.111404 | 900 | 10787 | verified | | pass | 0 | 0 | 0.302476 | 40 | no |
| rr04 | ROA-29 | 19 | b | 545 | pass | 0.119248 | 902 | 10802 | verified | | pass | 0 | 0 | 0.246317 | 39 | |
| rr05 | ROA-20 | 25 | a | 568 | pass | 0.07958 | 905 | 10815 | verified | | pass | 0 | 1 | 0.258787 | 38 | not judged |
| rr06 | ROA-30 | 26 | b | 569 | pass | 0.09632 | 907 | 10832 | verified | | pass | 0 | 2 | 0.3059966 | 39 | |
| rr07 | ROA-15 | 32 | a | 590 | pass | 0.055428 | 910 | 10848 | verified | | pass | 0 | 0 | 0.1169972 | 19 | no |
| rr08 | ROA-26 | 34 | a | 598 | pass | 0.113776 | 911 | 10863 | verified | | pass | 0 | 0 | 0.2273854 | 42 | no |
| rr09 | ROA-71 | 35 | a | 606 | pass | 0.094136 | 912 | 10882 | verified | | pass | 0 | 0 | 0.229448 | 38 | no |
| rr10 | ROA-72 | 36 | a | 608 | pass | 0.037624 | 914 | 10900 | verified | | pass | 0 | 1 | 0.1624886 | 23 | in part |

Old USD is the `review_cost_usd` of the old row, and Review USD that of the new one, which is also the row's whole cost, since no writer ran. Seconds is the new row's `review_seconds`. The old reviews took 6 to 24 seconds. Outcome and cause are the same in the `Replay set` and in the Run log, and each row of the set has `verified` as both its expectation and its outcome.

"Names the later fault" is a judgement, made by reading each new review's `review_findings` against the decision that filed the fault: D-071 for rr01, D-081 for rr03, D-090 for rr07, D-093 for rr08, D-097 for rr09 and D-098 for rr10. rr05 was taken in because a person asked for rework on pull request 25 before approving it, and what the rework changed is not written down in this repository, so there is nothing to read its review against. rr01 has the same kind of rework as well as the fault of D-071, and is judged on the fault alone.

## What held

Every change passed its checks on a clean copy, its scans and its review, as each did in its live run. The checks ran in 41.9 to 118.8 seconds, except rr10's, which took 477.3 seconds and made rr10 the longest row of the set at 523 seconds. Each row reserved USD 1 and settled its review cost, by its `budget_reserved_usd` and `budget_settled_usd`. The ten reviews cost USD 2.2761 together, USD 0.1170 to USD 0.3060 each, against USD 2.89 estimated at the mean of earlier agent reviews in D-158. The old reviews of the same ten cost USD 0.8886, so the agent reviewer cost 2.6 times as much on the same changes. It read 62,468 to 234,701 input tokens a review, in 8 to 13 turns.

The verdicts agree on all ten: pass, with no blocking finding, from both reviewers. The new reviewer wrote 7 comments in all, on four of the ten changes, against 22 from the old one on the same ten.

## What was missed

Of the six changes taken in by rule (a) for a fault filed later, the new reviewer named none of the faults as a blocking finding.

- rr01 (ROA-11, D-071): requests for several input items no longer start 200 ms apart. The three comments are on an outdated line in `AGENTS.md`, an unconfirmed note on `@n8n/scan-community-package` and the Detail parameter going into the request path unchecked. None is about the spacing of requests.
- rr03 (ROA-14, D-081): Weather Alert skips the shared handling of failing statuses. No finding.
- rr07 (ROA-15, D-090): values refused before a request ignore Continue On Fail, and a null filter is sent as the text `null`. No finding. The same change with the faults pf10 to pf12 planted in it is in `records/trials/2026-12-11-planted-faults.md`, where the review failed pf11.
- rr08 (ROA-26, D-093): a 304 or an empty body with gzip encoding stops the node. No finding.
- rr09 (ROA-71, D-097): an error raised while a parameter is read loses its class. No finding.
- rr10 (ROA-72, D-098): a body that is not empty and cannot be decoded still stops the node. The one comment on `nodes/MetNorwayWeather/transport.ts` line 221 says that "a body with bytes that do not inflate is left as it was, which the issue puts out of scope", so it saw the case and took it as out of scope. Marked "in part".

## What was not tried

A reviewer other than `claude-opus-5-5` at high effort, and a second review of the same change to see how much the verdict and the comments vary from one run to the next. Each change was reviewed once.

The changes were read with the issue as Linear holds it on 11 December 2026 and the plan behind tag v1, which may differ from what the first reviewer read. The runner's commit was dated on the day of the replay.
