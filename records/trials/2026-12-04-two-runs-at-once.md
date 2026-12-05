# Two runs at once, 4 December 2026

The loop takes one issue at a time: an execution that finds an issue in progress takes nothing, and the runner is set to one run at a time (`RUNNER_MAX_CONCURRENT_RUNS`, 1 in `compose.yaml`). This trial started two replays in the same second on purpose, first with the runner as it is set and then with room for two, to see what the ledger, the runner and the proxies do (D-061).

Both trials replayed ROA-5 on `hy4-flash` at medium effort, the cheapest writer measured, with the review on `claude-opus-5-5`. A replay pushes nothing and opens no pull request. The rows are 275 to 278 of `records/run-log/rows.jsonl`.

## What was run

| | Runner's limit | Row | Execution | Started (UTC) | Finished | Writer seconds | Outcome | Writer USD | Review USD | Settled USD |
|---|---|---|---|---|---|---|---|---|---|---|
| First | 1 | 275 | 1141 | 10:07:20 | 10:11:10 | 190 | verified, review passed | 0.019865 | 0.097148 | 0.117013 |
| First | 1 | 276 | 1140 | 10:07:20 | 10:14:39 | 172 | review found one blocking defect | 0.015854 | 0.175300 | 0.191154 |
| Second | 2 | 277 | 1143 | 10:15:17 | 10:19:34 | 192 | verified, review passed | 0.012340 | 0.104264 | 0.116604 |
| Second | 2 | 278 | 1142 | 10:15:17 | 10:19:46 | 214 | verified, review passed | 0.015322 | 0.100856 | 0.116178 |

The four cost USD 0.540949 together, USD 0.063381 on Fireworks and USD 0.477568 on Anthropic.

## What held

The reservations. In the first trial both executions held their worst case within a tenth of a second of each other: four reservations, USD 1.848 on Anthropic and USD 1 on Fireworks for each execution, seen with `scripts/ledger.py open` twenty seconds in. Each execution settled its own, nothing was left held after either trial, and the ledger's totals moved by exactly the sum of the four rows' settled amounts at each provider.

The runner's limit. With the limit at one, the runner did not refuse the second run. It put it in a queue. A check every eight seconds saw the containers of one run only (one writer, one proxy) from 10:07 to 10:10, and those of the other from 10:10 to 10:13. The execution that waited ended three and a half minutes after the other and was none the worse for it.

Separate workspaces and proxies. With room for two, four containers ran side by side for about four minutes, a writer and a proxy for each run. Each run's cost was metered by its own proxy. Both changes passed their checks and their reviews.

Time. Two replays took 7 minutes 19 seconds with one run at a time and 4 minutes 29 seconds side by side. The writers were no slower side by side (192 and 214 seconds against 190 and 172), on two runs of each kind, which is too few to say more.

## What the trial showed about the design

A run that waits in the runner's queue holds its reservation while it waits. The reservation is the worst case, USD 2.848 for one execution here, so a handful of executions started together would hold far more than they spend, and the later ones would be refused at a monthly line (D-056) long before the money was gone. The limit on how many runs go at once therefore belongs before the reservation, in the workflow, and not only in the runner.

The time a run waits in the queue also counts against the hour n8n gives an execution.

## What was not tried

Three at once, which D-061 also named. Two showed what the trial was for, and each replay costs about USD 0.12, nearly all of it the review.

Two live executions. No issue was ready, and a live run opens a pull request. Two executions that start in the same second could both find no issue in progress and take the same one. The schedule starts one execution every five minutes, so this needs `Run now` pressed at that moment, and it has not been seen.

More than one check of a change at a time (`RUNNER_MAX_CONCURRENT_VERIFY` stayed at 1), and two runs whose reservations together cross a line of the ledger. The ledger's own tests cover the second.

The runner was put back to one run at a time afterwards.
