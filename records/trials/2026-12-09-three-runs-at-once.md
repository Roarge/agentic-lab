# Three runs at once, 9 December 2026

The trial of 4 December (`records/trials/2026-12-04-two-runs-at-once.md`) started two replays together before the review became a run of its own (D-092). Since then a replay that writes a change holds two runs in the runner in one execution, the writer's and the reviewer's, each under a reservation of its own. A live write hands its review to a later execution. This trial repeated two at once and added three, with the runner set to two, three and one run at a time (D-061).

Every replay was of ROA-17 on `hy4-flash` at medium effort, from its agreed tests `tests/ROA-17/v1`, with the review on `claude-opus-5-5` at high effort as configured. A replay pushes nothing and opens no pull request. The rows are 811 to 823 of the Run log in n8n.

## Before the trial

Four executions earlier the same day, two started together and two started one at a time, ended before any model was asked and cost nothing.

| | Row | Execution | Started (UTC) | Issue | Cause | Held USD | Settled USD |
|---|---|---|---|---|---|---|---|
| First attempt | 811 | 9349 | 18:18:05 | ROA-5 | `workspace_not_at_tests` | 2 | 0 |
| First attempt | 812 | 9348 | 18:18:05 | ROA-5 | `workspace_not_at_tests` | 2 | 0 |
| Earlier probe | 813 | 9351 | 18:20:15 | ROA-17 | `run_not_started` | 2 | 0 |
| Earlier probe | 814 | 9354 | 18:24:03 | ROA-9 | `run_not_started` | 2 | 0 |

ROA-5 has no agreed tests tag, so both of its rows say that the workspace starts at `cf1f591f9493` and that the agreed tests are at no commit. Rows 813 and 814 carry the runner's answer `status 409 reservation_other_provider`: the start of the writer on `hy4-flash` named the reservation held for the review at Anthropic, and the runner refused it. That was the fault D-149 mends, and the fix was published in `Issue to pull request` before the trial went on. The four rows carry the workflow stamp `d884e8baf1eff089`, and every row after them carries `db9b56bfe7ac0a74`. Each of the four executions wrote a `loop_fault` notice, numbers 13 to 16 in `Notices`.

## What was run

`Issue to pull request` was unpublished for the trial, so that no live execution could start, and each replay was started through n8n's MCP server with the trigger `Replay request` as a manual execution. The runner's limit was set for each round through the environment of `docker compose up -d runner`, and `RUNNER_MAX_CONCURRENT_VERIFY` stayed at 1. The replays of a round were started together in one message. A single replay at a limit of one came first, to see that a writer now starts.

| Round | Runner's limit | Row | Execution | Started (UTC) | Finished | Writer seconds | Review seconds | Outcome | Writer USD | Review USD | Settled USD |
|---|---|---|---|---|---|---|---|---|---|---|---|
| Probe | 1 | 815 | 9370 | 18:47:13 | 18:49:16 | 72 | 22 | verified, review passed | 0.005332697 | 0.1175058 | 0.122838497 |
| 1 | 2 | 816 | 9373 | 18:51:02 | 18:53:25 | 78 | 20 | verified, review passed | 0.004951526 | 0.0779258 | 0.082877326 |
| 1 | 2 | 817 | 9374 | 18:51:03 | 18:53:45 | 101 | 21 | verified, review passed with one comment | 0.006193886 | 0.1008922 | 0.107086086 |
| 2 | 3 | 818 | 9378 | 18:55:56 | 18:58:19 | 78 | 19 | verified, review passed | 0.007550356 | 0.0739788 | 0.081529156 |
| 2 | 3 | 819 | 9379 | 18:55:56 | 18:58:38 | 94 | 19 | verified, review passed | 0.005381176 | 0.103572 | 0.108953176 |
| 2 | 3 | 820 | 9377 | 18:55:55 | 18:58:58 | 100 | 21 | verified, review passed | 0.006731562 | 0.0827076 | 0.089439162 |
| 3 | 1 | 821 | 9382 | 19:00:55 | 19:05:54 | 102 | 155 | verified, review passed | 0.006128357 | 0.1149226 | 0.121050957 |
| 3 | 1 | 822 | 9383 | 19:00:56 | 19:06:14 | 76 | 22 | verified, review passed | 0.005784918 | 0.0923582 | 0.098143118 |
| 3 | 1 | 823 | 9384 | 19:00:56 | 19:06:15 | 74 | 97 | verified, review passed | 0.005999149 | 0.0886084 | 0.094607549 |

Started and finished are the execution's times in n8n. Writer seconds is `agent_seconds`, and review seconds is `review_seconds`, which counts from `Compose the review` to the verdict and so takes in any wait in the runner's queue. Every check of a change on a clean copy ended with exit 0, in 15.3 to 18.5 seconds.

The nine replays cost USD 0.906525027 together, USD 0.054053627 on Fireworks and USD 0.8524714 on Anthropic. The eight of the three rounds cost USD 0.78368653. The four executions before them cost nothing.

## What held

The reservations. `scripts/ledger.py open` was read 23 or 24 seconds after the watch of each round began, four or five seconds before the round's first execution started, and every 40 to 47 seconds after that. Each execution held two reservations of USD 1: one at Fireworks under a ref ending in `-run`, for the writer, and one at Anthropic under a ref ending in `-review`. In each round all of them were made within 0.4 seconds of each other, and the count stayed the same at every reading until the first execution of the round settled. In round 3 the six were still held at the reading 295 seconds after the watch began, at 19:05:46.

| | Reservations at once | Held USD at once |
|---|---|---|
| Probe | 2 | 2 |
| Round 1 | 4 | 4 |
| Round 2 | 6 | 6 |
| Round 3 | 6 | 6 |

Nothing was left held after any round. Each row's settled amount is the sum of its writer's and its review's cost, to the ninth decimal.

The ledger. Its totals were read with `scripts/ledger.py show` before the probe and after each round.

| | Anthropic moved USD | Sum of the rows' review costs | Fireworks moved USD | Sum of the rows' writer costs |
|---|---|---|---|---|
| Probe | 0.1175058 | 0.1175058 | 0.005332697 | 0.005332697 |
| Round 1 | 0.178818 | 0.178818 | 0.011145412 | 0.011145412 |
| Round 2 | 0.2602584 | 0.2602584 | 0.019663094 | 0.019663094 |
| Round 3 | 0.2958892 | 0.2958892 | 0.017912424 | 0.017912424 |

The runner's queue. `GET /healthz` was asked every eight seconds through `docker compose exec`, and the runner's containers were listed at the same moments. With a limit of two and of three, `queued_runs` stayed at 0 throughout. Two writers and two proxies ran side by side for about 70 seconds in round 1, and three of each for about 70 seconds in round 2. With a limit of one, round 3 queued: `queued_runs` reached 2, and at those moments `active_runs` read 3 while the containers of one run only were up, so `active_runs` counts the runs that wait as well. The three writers were seen one after another, from 19:01:07 to 19:02:39 (row 821), 19:02:46 to 19:03:56 (row 823) and 19:04:04 to 19:05:20 (row 822).

How the reviewers queued. In rounds 1 and 2 each reviewer started as soon as its execution asked, since a slot was free, and every review took 19 to 21 seconds. In round 3 the review of row 821 joined the queue after its check at about 19:03, behind the writer of row 822, which had been waiting since the start. That review was first seen running at 19:05:29 and its row gives 155 seconds. The review of row 823 waited behind the same writer and the review of row 821, and gives 97 seconds. The review of row 822 came last, waited behind the review of row 823 for one reading, and gives 22.

The verify slot. A check runs in a container named after its workspace. At none of the eight-second readings were two of them up at once, in any round. In round 2 the three writers' containers were last seen at 18:57:15, 18:57:31 and 18:57:38, and the three checks were seen one after another from 18:57:46, 18:58:02 and 18:58:17.

Separate workspaces and proxies. Each of the nine rows has a workspace of its own, and each writer's and reviewer's run had an agent container and a proxy named after its own run id: 18 runs, 18 agents and 18 proxies. Every row gives `requests_unmetered` as 0.

Time against n8n's hour. The workflow gives an execution 3,600 seconds. Round 1 took 2 minutes 42 seconds from the first start to the last finish, round 2 took 3 minutes 3 seconds and round 3 took 5 minutes 19 seconds. The longest execution, 9383 in round 3, took 318.5 seconds. Three replays side by side took 136 seconds less than three behind a limit of one. The writers took 78, 94 and 100 seconds side by side in round 2 and 102, 76 and 74 one after another in round 3. The two ranges overlap, and three runs of each kind are too few to say whether running side by side slows a writer.

Providers. No row from 811 to 823 names a provider in `provider_away`, and every row from 815 on names `anthropic,fireworks` in `providers_answered`. The trial wrote no notice.

## What the trial showed about the design

With the fix of D-149 a replay's writer starts under the hold of the run's own part. The probe and all eight replays of the rounds started a writer on `hy4-flash` under the Fireworks reservation and a reviewer under the Anthropic one, and each settled on its own provider.

A reviewer joins the runner's one queue behind any writer that asked before it. At a limit of one, a change that has passed its check waits for the writers of other executions, and in round 3 that wait was over two minutes for one review. Its reservation stays held while it waits.

The finding of 4 December holds with the review as a run. Each execution held USD 2 against a settled amount between USD 0.081 and 0.123, so three executions held USD 6 for five minutes in round 3 to spend USD 0.31. The limit on how many go at once still belongs before the reservation, in the workflow, if more executions are to start together.

## What was not tried

Live executions at once. `Issue to pull request` was unpublished, and only replays ran.

A writer at Anthropic in a replay. Before D-149 such a writer would have run capped by the reviewer's hold and left the reviewer refused, and every writer here was on `hy4-flash`.

More than one check at a time (`RUNNER_MAX_CONCURRENT_VERIFY` stayed at 1), and reservations that together cross a line of the ledger.

The runner was put back to one run at a time and `Issue to pull request` was published again afterwards, with nothing held in the ledger.
