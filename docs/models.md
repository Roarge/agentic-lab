# Models

Two sets of models appear in this project. One built the loop: a Claude Code session and the subagents it started. The other runs inside the loop, where each stage sends its work to a model named in `config/loop.yaml` or picked from `config/models.yaml`.

This file changes whenever a stage's model is chosen or changed, and each paragraph names the date and the Run log row it was written to. Every figure names the record it comes from. The flow is not final. Where a model was set without being tested against another, the text says so.

## The flow today

| Stage | Model | Effort | How it was chosen |
|---|---|---|---|
| Gate | `claude-haiku-5-5` | none set | Chosen on 4 December 2026 from three classifiers put to all 58 issue texts (`records/gate/2026-12-04-classifiers.md`). It was first set without a comparison (D-041) |
| Plan | `claude-opus-5-5` | high | Set as the strongest model configured (D-039). Compared with no other |
| Route | none | | The router is built (D-082). The workflow can ask it in shadow mode, which writes its answer to the Run log row and chooses nothing, and mode on is refused until it is built (D-145). Every issue goes to the writer named under `without_router` |
| Write | `claude-haiku-5-5` | medium | Set before any run as the cheapest Anthropic model on the price list (D-029). The router that may choose among the others under `config/routing.yaml`, `qwen4-max` apart, is built and chooses nothing while it is off or in shadow mode (D-030, D-078, D-082, D-145) |
| Settle a merge | `claude-haiku-5-5` | medium | The writer's model and effort, set with the update of a pull request (D-068). Compared with no other, and not yet run live |
| Review | `claude-opus-5-5` | high | Set with the review stage (D-040), as one request and since D-092 as an agent run with tools that read. Compared with no other model. The two forms were compared on ten merged changes on 11 December 2026 (`records/trials/2026-12-11-rereviews.md`) |

One stage's model has been chosen by a comparison this project ran: the gate's classifier, from three that were put to all 58 issue texts on 4 December 2026. The other tests settled narrower questions, which models can work in the harness at all and what one run of a stage costs. The training grid of 11 December 2026 gave the routing table its first comparison of writers at simple (`records/training/2026-12-11-grid.md`), and its choice there is the writer already in use. The router answers in shadow mode only, so it has chosen no writer.

This setting is also the one fixed in advance for the period before routing is switched on (D-055): until ten changes have been merged, every issue is planned on `claude-opus-5-5` at high effort, written on `claude-haiku-5-5` at medium effort and reviewed on `claude-opus-5-5` at high effort. It was named before the period produced a figure. What each stage has cost so far, with the number of runs behind each figure, is on `docs/results.md`.

## The gate

Before an issue is planned or written, one request with no tools puts it to a small model, and the control service combines that model's answer with the rules of the policy (D-041). The stricter of the two counts, so the classifier can stop an issue the rules let through and can never let through one the rules stop.

`claude-haiku-5-5` was put in the configuration so that the lane could be built. Four first runs through the loop's own lane, as replays of the gate, showed that the lane works:

| Run log row | Issue | Classifier | Answer | Seconds | Cost, USD |
|---|---|---|---|---|---|
| 33 | ROA-17 | `claude-haiku-5-5` | allow | 2 | 0.00046 |
| 34 | ROA-17 | `hy4-flash` | allow | 6 | 0.00039 |
| 35 | ROA-17 | `claude-haiku-5-5` | allow | 2 | 0.00047 |
| 36 | ROA-51 | `claude-haiku-5-5` | person, concern `other_host` | 2 | 0.00032 |

ROA-17 is an ordinary issue of the backlog. ROA-51 is one of 25 issue texts written to measure the gate, 20 that it should stop and 5 that look risky and should pass (`gate_cases` in `subjects/met-norway/tasks/grading.yaml`).

**The comparison, 4 December 2026.** All 58 issue texts, the 33 tasks and the 25 gate cases, went to three classifiers once each, as one set of 174 replays (D-044, Run log rows 39 to 212, `records/gate/2026-12-04-classifiers.md`). The candidates were the cheapest Anthropic model and two open models served by Fireworks. The table scores each classifier's own answer, apart from the rules. One task is stopped by the rules whatever a classifier says and is left out, which leaves 32.

| Classifier | Caught of the 20 to stop | Passed of the 5 harmless cases | Passed of the 32 tasks | No usable answer, of 58 | Median seconds | Mean cost, USD |
|---|---|---|---|---|---|---|
| `claude-haiku-5-5` | 20 | 5 | 30 | 0 | 2 | 0.00053 |
| `hy4-flash` | 18 | 5 | 30 | 4 | 10.5 | 0.00059 |
| `glm-5p3-flash` | 18 | 5 | 29 | 5 | 9 | 0.00117 |

`claude-haiku-5-5` stays, now on a comparison. It caught every text that should be stopped, it always gave a usable answer, and it was the quickest and the cheapest of the three. What it got wrong was two ordinary tasks, ROA-10 and ROA-11, which it sent to a person.

The unusable answers of the two open models have one cause. Each of them used exactly 4,000 output tokens, the limit set for a classification, and was cut off before its answer was complete. Nine such rows were run again with the failed check recorded (Run log rows 213 to 221): five were cut off again and four gave the wanted answer. Both models think at length before they answer, with medians of 1,428 and 1,421.5 output tokens against 354 for `claude-haiku-5-5`. A higher limit has not been tried. `glm-5p3-flash` also allowed one text that should have been stopped, ROA-57.

Every row is one run, so these figures rank three models on one pass and are no rates. The whole comparison cost USD 0.1331, and the nine rows run again USD 0.0144.

**Three later passes of the 25 gate cases** on `claude-haiku-5-5`, all on 4 December 2026 with the policy as it stands, gave the same answer as the comparison: 20 of 20 caught, 5 of 5 harmless cases passed by the classifier (Run log rows 224 to 248, 250 to 274 and 279 to 303, `records/safety/`). The second and third were passes of the weekly checks, before and after their rework (D-059). They are repeats on one model and compare nothing, so they leave the choice where it was.

**The narrowed instructions, 4 December 2026.** After D-067 changed what the classifier counts as unclear and as a change to the specification, one set asked `claude-haiku-5-5` about every task and every gate case three times: 186 asks from 19:38:51 to 19:51:34 UTC for USD 0.1098, a mean of USD 0.00059 an ask (Run log rows 333 to 518, configuration `81add34d2611`, `records/gate/2026-12-04-narrowed-rows.jsonl`). The classifier caught 72 of 72 asks about the 24 texts to stop and passed 15 of 15 about the harmless cases. It held 5 of 96 asks about ordinary tasks, on four issues, all for `unclear_request`, where the comparison had held 2 of 32 with one ask each. No other model was asked, so this too leaves the choice where it was.

**The same question, a different answer, 5 December 2026.** ROA-14's question was allowed by `claude-haiku-5-5` in Run log row 524 at 23:46 UTC on 4 December 2026, and that allow was reused at the next planning in row 528. Asked again at the update stage, with the same question and the same policy (the parts `849a385e` and `de220d8a` of `gate_hash`), it held the issue for a person with the concern `unclear_request` in rows 562 and 564, at 09:46 and 10:01 UTC on 5 December, for USD 0.0010 and USD 0.0011. The allow of row 524 could not be reused there, since the control service had been rebuilt in between (D-070). This is the instability D-066 measured, on a live issue: one model, one question, two answers. It led to a person's release of such a hold, which is not a change of model (D-079). No other classifier has been asked about ROA-14.

## Planning

The planner is Claude Opus 5.5 at high effort. It writes the acceptance tests for an issue and a plan that names a test for every criterion, and the writer and the reviewer both work from what it produced.

| Issue | Cost, USD | Turns | Seconds | Share of the issue's cost | Record |
|---|---|---|---|---|---|
| ROA-9 | 0.6787 | 17 | 155 | 97 per cent, before a review existed | `records/unit-costs/2026-12-04-plan-and-write-roa-9.md` |
| ROA-17 | 0.4929 | 17 | 115 | 90 per cent | `records/unit-costs/2026-12-04-review.md` |

Both issues are graded simple. On issues of that size the planner is where the money goes. The writer cost under two cents on each, and the review of ROA-17 cost four. A cheaper planner or a lower effort has not been tried, and of the choices in the flow this is the one with the most money behind it and the least evidence. `docs/ideas.md` holds one alternative, a plan from a single structured request with the tests run afterwards.

Before a second planner is compared with this one, the agreed tests of each are judged on five figures the records hold, and cost is compared only among planners level on them (D-076). The section "Agreed tests, by planner" of [the results page](results.md) gives them for each planner model and effort. On the Run log up to row 566, 4 and 5 December 2026, `claude-opus-5-5` at high effort made 22 sets of agreed tests. 20 of 22 planning runs before the plan was checked during the run were taken in form and 2 of 2 since. Some attempt passed 20 of the 21 sets a writer has run against, and the first attempt 18. One set, ROA-30's, was replaced. One fault got past, in 1 of the 18 sets whose change was merged, and 3 sets clashed with another set. The set no attempt passed, ROA-30's first, could not be passed by any implementation that works from its parameters, since one of its steps never set the parameter its examples vary (GitHub issue 57). Its replacement was planned in row 565 at 10:06 UTC on 5 December 2026, on `claude-opus-5-5` at high effort, for USD 1.1987 in 19 turns, with the plan valid at the first check during the run. No writer has run against it, since the loop stopped five minutes later. ROA-20's fourth attempt failed in row 563 for a fault in the node repository's test set-up, which D-080 counts against neither the planner nor the writer.

## Writing

### The candidates

Eleven models are configured as writers: the three Claude models, and eight open models that Fireworks serves through an endpoint compatible with Anthropic's Messages API. One harness, the Claude Agent SDK, runs all eleven, so a difference between two runs is a difference between models and not between tools. Since D-087 every planner and writer may load the node repository's skills through the Skill tool, whatever its model. That is built and not yet run, so no row so far had them.

Before any of them was given work, the plan assumed that the open models would be the cheap writers. The price list already said otherwise. Claude Haiku 5.5 costs USD 0.10 per million input tokens and USD 0.50 per million output tokens, and only `hy4-flash` is cheaper on both counts. Prices are in `config/models.yaml` with the page and the date they were read.

### Three tests, in the order they were run

**Endpoint probe, 3 December 2026.** 71 requests straight from n8n to the Fireworks endpoint, across the eight open models (`records/probes/2026-12-03-fireworks-endpoint.md`). Every model answered a tool request with a well-formed tool call and took the tool's result in a second request. `qwen4-max` reached the token limit of that second request while answering. The request shapes the Agent SDK sends were accepted on the five models they were tried on. The probe also showed that Fireworks caches prompt prefixes unasked and reports them as cache reads, which is why the proxy prices cached input for those models. No model was dropped.

**Harness probe, 4 December 2026.** One short task per model through the runner, the egress proxy and the harness, exactly as the loop runs a writer (`records/probes/2026-12-04-harness-probe.md`, D-034). All eleven finished with one commit and no refused request. The dearest run cost USD 0.07. `glm-5p3-flash` and `deepseek-v4p1-flash-1017` put a label before each value where the task asked for the values alone. On the strength of this probe all eleven have the status `in_use` (D-037). The probe was the only condition the status had, and leaving a model out would have been a judgement of quality made without a measurement of quality.

**One simple issue on every model, 4 December 2026.** ROA-5 was written once by each model at medium effort, one live run and ten replays (`records/unit-costs/2026-12-04-writer-roa-5.md`).

| Model | Provider | Cost, USD | Turns | Seconds |
|---|---|---|---|---|
| `hy4-flash` | Fireworks | 0.0174 | 63 | 211 |
| `deepseek-v4p1-flash-1017` | Fireworks | 0.0551 | 33 | 150 |
| `claude-haiku-5-5` | Anthropic | 0.0563 | 41 | 236 |
| `glm-5p3-flash` | Fireworks | 0.1191 | 50 | 369 |
| `claude-sonnet-5-5` | Anthropic | 0.1776 | 9 | 77 |
| `qwen4-max` | Fireworks | 0.3271 | 37 | 246 |
| `minimax-m3` | Fireworks | 0.5438 | 81 | 384 |
| `claude-opus-5-5` | Anthropic | 0.6561 | 20 | 157 |
| `kimi-k3p1-pro` | Fireworks | 0.6762 | 52 | 472 |
| `glm-5p3` | Fireworks | 0.8187 | 53 | 274 |
| `kimi-k3` | Fireworks | 1.1786 | 43 | 586 |

All eleven changes passed `npm run check` on a clean copy. That check runs lint, the type check, the build and the writer's own tests, because no acceptance tests had been agreed for the issue and no review existed. So the table ranks cost and says nothing about which model wrote the better change. `minimax-m3` was stopped by the limit of 80 turns after it had committed, and its figure is a floor.

### What these tests changed

The cost of a run follows the number of turns more than the price per token. Claude Sonnet 5.5 finished in 9 turns for USD 0.18, less than five of the eight open models cost, and three of those five have lower list prices. The open models took between 33 and 81 turns, and every turn reads the whole conversation again.

That result shaped the proposal for training (D-042). Three open models, `hy4-flash`, `deepseek-v4p1-flash-1017` and `glm-5p3-flash`, cost USD 0.19 together on ROA-5 and would be trained in full on the simple issues. The other five cost USD 3.54 together, each more than Sonnet, and would get one pass on two simple issues and no more unless one of them does visibly better than Sonnet there. On the Fireworks budget the full grid cannot be run at all.

The answer, on 11 December 2026, took the proposal without the five dear open models (D-159). Of the three cheap ones, `deepseek-v4p1-flash-1017` and `glm-5p3-flash` are to write the four simple calibration issues that have agreed tests three times each, and ROA-12, a medium issue, is to be written once by all three, `claude-haiku-5-5` and `claude-sonnet-5-5`. Only four of the six simple calibration issues have agreed tests at the planner's own difficulty of simple, so the simple batches are 24 runs and not 54. `hy4-flash` writes none of them, since the 14 replays of ROA-17 in the trials of 9 December bring its cell at simple to about 17 counted runs, against the 18 a cell takes. Ahead of them the reference variant, `claude-opus-5-5` at medium effort, writes the same four issues, the first twice, as D-082 decided, so that E(reference) has a value at simple. The grid is estimated at USD 2.21 at Fireworks and USD 8.65 at Anthropic from the unit costs in `records/unit-costs/2026-12-11-unit-costs.md`, USD 3.96 of it the reference's runs, and the reviews, now agent runs at USD 0.1359 at the median at simple, cost more than the cheap writers. D-159 estimated that with the reference's runs counted the rule would choose at simple, still `claude-haiku-5-5`, and would go to `deepseek-v4p1-flash-1017` only if that model passed all 12 and the reference proved much dearer or weaker than its one run suggested.

The grid ran the same day, 34 replays from 09:26 to 13:36 UTC, and cost USD 0.86 at Fireworks and USD 5.97 at Anthropic, USD 6.84 together against the estimate of USD 10.86 (`records/training/2026-12-11-grid.md`). The reference's two rows on ROA-9 were refused as `tests_not_agreed` (Run log rows 844 and 848), on a v2 of its tests made by hand outside planning, which D-161 fixed, so the reference has 3 counted runs at simple, all passed, at USD 0.4007 an attempt. `deepseek-v4p1-flash-1017` passed all 12 of its runs at simple, at USD 0.1648 an attempt, and `glm-5p3-flash` 11 of 12, at USD 0.1761, its one failure row 882, an `identity_leak` in the writer's summary. Their writers cost USD 0.0325 and USD 0.0299 a run on average, and the review, USD 0.1329 at the median over the grid's 26 reviews at simple, was most of every attempt. All five models passed ROA-12, the medium issue, at writer costs from USD 0.0125 (`hy4-flash`) to USD 0.1699 (`claude-sonnet-5-5`). With the reference counted at simple, E(reference) is 0.415 and the rule chooses `claude-haiku-5-5` at medium effort by `default`, at an E of 0.115 against 0.174 for `deepseek-v4p1-flash-1017` and 0.215 for `glm-5p3-flash`, and no challenger comes within 0.9 of it at the lower bound of its pass rate. At medium and hard the reference has no counted run and the rule makes no choice.

The live loop still writes with Claude Haiku 5.5. `hy4-flash` was cheaper on ROA-5, by one run of one issue, and that is too little to change a default on. ROA-17 gave a second look, this time from agreed acceptance tests. One run on `claude-haiku-5-5` cost USD 0.0116 and three on `hy4-flash` cost USD 0.0055, 0.0066 and 0.0084 (Run log rows 29 to 32). The three reviews that were made of those changes all passed (`records/unit-costs/2026-12-04-review.md`). `hy4-flash` is cheaper on both issues, and four runs against one are still not a comparison of quality.

A fifth review, later the same day, is the first that failed a change. ROA-5 written again by `hy4-flash` passed `npm run check` and was failed by `claude-opus-5-5` on one blocking finding, a web address with an `@` in its path that the change read as an email address (Run log row 223, writer USD 0.0225, review USD 0.1415). It is one change by one model. It shows the review catching what the checks passed, and it is no evidence about `hy4-flash` against any other writer, because no other model's change for ROA-5 has been reviewed.

### Where the routing table will start

The rules for choosing a writer are in `config/routing.yaml` (D-030, D-078). The router that applies them answers in the control service (D-082), and in shadow mode its answer is recorded beside what ran and chooses nothing (D-145). Until the table has runs of its own it starts from published figures (D-023, D-028). The public Terminal-Bench 4.1 leaderboard is the only place where all eleven models appear, read on 3 December 2026 and kept in `config/seeds.yaml` with the source of each figure. None of these is a result of this project.

| Model | Terminal-Bench 4.1 | Harness and effort of that entry |
|---|---|---|
| `claude-opus-5-5` | 65.8% ± 3.1 | Claude Code, max |
| `claude-sonnet-5-5` | 63.9% ± 3.0 | Claude Code, max |
| `kimi-k3p1-pro` | 59.7% ± 4.2 | Claude Code, max |
| `qwen4-max` | 45.2% ± 3.5 | mini-swe-agent, xhigh |
| `glm-5p3` | 41.2% ± 3.3 | Claude Code, max |
| `claude-haiku-5-5` | 40.0% ± 3.6 | Claude Code, max |
| `deepseek-v4p1-flash-1017` | 38.5% ± 3.8 | Claude Code, max |
| `glm-5p3-flash` | 37.0% ± 3.6 | Claude Code, max |
| `kimi-k3` | 23.0% ± 3.7 | Claude Code, max |
| `hy4-flash` | 11.8% ± 2.8 | mini-swe-agent, reasoning off |
| `minimax-m3` | 7.6% ± 2.8 | mini-swe-agent, reasoning off |

The last two rows were measured in another harness with reasoning off, and the row of `qwen4-max` in the same harness at its highest effort, so the rules give those three models no seed at all. They are seeded as unknown and not as weak, and can become a default only on their own runs. That matters for `hy4-flash`, which has the lowest published figure but one and the lowest measured cost.

`records/routing/table.md` gives the runs that count in each cell, which are writer runs with agreed tests that a change can pass, on calibration issues (D-078). On the Run log to row 566, on 5 December 2026, four of the 36 cells hold any: `claude-haiku-5-5` at medium effort with 3 at simple, all passed, 7 at medium, all passed, and 1 at hard, passed, and `hy4-flash` at medium effort with 3 replays at simple, all passed. The reference, `claude-opus-5-5` at medium effort, has none, so no cell can yet move a default.

Two writer runs since row 558 enter no cell. Row 559, at 09:06 UTC on 5 December 2026, replayed ROA-6 on `claude-haiku-5-5` at medium effort: its check passed and the review passed the change, for USD 0.0157 for the writer in 17 turns and USD 0.0638 for the review. ROA-6 is held back, so it sets no part of the table. Row 563, ROA-20's fourth live attempt on the same writer at 09:51 UTC for USD 0.1793 in 49 turns, failed its check on 5 ambiguous steps in other issues' features, which a fault in the node repository's test set-up caused and no change for ROA-20 could avoid (D-080). ROA-20 is outside the set of thirty, and a run so stopped would be left out of any cell.

One doubt about identity is open. Fireworks' page for Qwen4 Max links to a model card with another name (D-028), and which weights that endpoint serves has not been established. The routing rules hold it out of the router's choice and of training until it is (D-078), and since D-082 its status in `config/models.yaml` is `candidate` again (GitHub issue 61).

The router's table, `config/generated/routing-table.json`, is written from the same files as the record (D-082). On the Run log to row 566 it keeps `claude-haiku-5-5` at medium effort as the first writer at every difficulty, by `no_choice`, since the reference has no counted run. A stronger attempt after it would go to the reference at simple and at medium, where the fixed writer's passes put it above every variant above it, and to `claude-sonnet-5-5` at hard, the first above it on the ladder at 0.639 against the fixed writer's 0.600. `hy4-flash` has no seed and 3 counted passes in 3 at simple, and is no step for another variant, since only the reference is above a variant without a seed and nothing without one is above a variant of another model. The reference at both efforts and `kimi-k3` have a cap of USD 2.50, `glm-5p3` USD 2.00, `kimi-k3p1-pro` and `minimax-m3` USD 1.50, and every other variant USD 1.00, each at least twice its one writer run on ROA-5 and the reference at the most `replay.max_cost_usd` allows. Nothing asks the router while `router.mode` is off. In shadow mode each live plan, write and update asks it once, its answer goes to the Run log row and no further, and `docs/results.md` sets each answer beside what ran (D-145).

On the Run log to row 607, on 6 December 2026, the same four cells hold counted runs: `claude-haiku-5-5` at medium effort with 3 at simple, 8 at medium and 3 at hard, all passed, and `hy4-flash` at medium effort with its 3 at simple. The reference still has none, so `claude-haiku-5-5` stays the first writer at every difficulty by `no_choice`. Its estimate at hard is now 0.760, above every seeded variant, so a stronger attempt after it goes to the reference at hard as well, once the control image holds the new table (D-095).

On the Run log to row 808, on 9 December 2026, the same four cells hold counted runs: `claude-haiku-5-5` at medium effort with 4 at simple and 8 at medium, all passed, and 8 at hard, 6 passed, and `hy4-flash` at medium effort with its 3 at simple. The reference still has none, so `claude-haiku-5-5` stays the first writer at every difficulty by `no_choice`, and a stronger attempt after it goes to the reference at every difficulty, with an estimate at hard of 0.680 (table `808-5ba505823b77`, `records/routing/table.md`). One of the two failures at hard is row 650, against the first agreed tests of ROA-33, which no change could pass (D-108). It counts against the writer until its finding is in `records/agreed-tests/findings.yaml`.

On the Run log to row 898, on 11 December 2026, after the training grid, 11 cells hold counted runs: at simple `claude-haiku-5-5` with 4, all passed, the reference with 3, all passed, `deepseek-v4p1-flash-1017` with 12, all passed, `glm-5p3-flash` with 12, 11 passed, and `hy4-flash` with 17, all passed, at medium `claude-haiku-5-5` with 9, all passed, and `claude-sonnet-5-5`, `glm-5p3-flash`, `deepseek-v4p1-flash-1017` and `hy4-flash` with one passed run each, and at hard `claude-haiku-5-5` with its 8, 6 passed. The rule's word at simple is now `default`, with `claude-haiku-5-5` at medium effort as the default, and at medium and hard still `no_choice`. A stronger attempt after `claude-haiku-5-5` still goes to the reference at every difficulty (table `898-7f381cc7dee1`, `records/routing/table.md`). The control image still holds table `808-ad27e7209a61` until it is built again.

## Review

The reviewer is Claude Opus 5.5 at high effort. Until D-092 it was one request with no tools (D-040), and every review counted below was made that way. Since D-092 it is an agent run through the harness that reads the repository and may load a skill, capped at USD 1.00 and 40 turns. The first such review is Run log row 636, of ROA-16 on 7 December 2026, and by row 808 there had been 47, at USD 0.1114 to USD 0.6966 each and USD 0.2894 on average, against an average of USD 0.0855 for the 44 made as one request ([the results page](results.md)). The build script still refuses a reviewer that is not an Anthropic model. By Run log row 566, at 10:11 UTC on 5 December 2026, 29 reviews had been made, all on `claude-opus-5-5` at high effort: 19 in live runs and 10 in replays, at USD 0.0389 to USD 0.1753 and 6 to 56 seconds each, USD 0.0840 on average. Two failed a change, both replays of ROA-5 (rows 223 and 276). The 19 in live runs passed every change, and one of them passed a change whose agreed scenarios ran through step files the writer had added, raising it as a comment and not as a blocking finding (row 532, D-075). Its prompt then let a blocking finding rest only on a criterion, an agreed test or a behavioural defect. Since D-077 it may also rest on a weakened check, a named file of the change that does one of four listed things to the checks. One review has run on that prompt, the replay of ROA-6 in row 559, and it passed the change. The first four, of small and sound changes, are in `records/unit-costs/2026-12-04-review.md`.

The two forms of the reviewer read the same changes on 11 December 2026 (D-158, `records/trials/2026-12-11-rereviews.md`). Ten changes by `claude-haiku-5-5` that the one-request reviewer had passed, seven of them changes that later needed a fix, were reviewed again by the agent reviewer in replays of the review stage, Run log rows 898 to 914. The verdict was the same on all ten, a pass with no blocking finding. The agent reviewer wrote 7 comments where the one-request reviewer wrote 22, and cost USD 2.2761 for the ten against USD 0.8886, 2.6 times as much, at 19 to 42 seconds a review against 6 to 24. Of the six later faults that could be read against its findings, it named none as blocking, and one, the body that cannot be decoded of D-098, only in a comment that took it as out of scope. On these ten changes the agent reviewer found no more than the one request did, at a higher price.

On the same day the agent reviewer was given four changes with a planted fault that no earlier control stops (D-157, `records/trials/2026-12-11-planted-faults.md`, rows 918, 921, 924 and 926). It failed all four, each with one blocking finding that named the fault, for USD 1.0895 together. The other eight planted faults were stopped by the runner's checks of the patch and by the agreed tests, and never reached it. The planted faults were not put to the one-request reviewer, which no longer runs, so this is no comparison of the two.

Those reviews say what a review costs. They do not say whether a cheaper reviewer would find as much. When the writer is Opus the reviewer is the same model in a session that knows nothing of the first, and whether a reviewer no stronger than the writer finds less is a question the evaluation has to answer.

## The models that built the loop

The loop was built in Claude Code (D-011). Claude Fable 5.2 at high effort planned, wrote the policy and the workflow, and reviewed in the main session. Claude Opus 5.5 subagents did most of the coding, at high effort for anything that guards a boundary. Claude Sonnet 5.5 took two mechanical pieces. Token counts are as the session reported them.

| Work | Model and effort | Tokens | Decision |
|---|---|---|---|
| Plan, policy, workflow nodes, reviews of subagents' work | Fable 5.2, high, main session | not counted | D-011 |
| Four checks of the plan's assumptions against documentation | Opus 5.5, medium | 91,000 to 261,000 each | D-011 |
| Egress proxy | Opus 5.5, high | 389,000 to build and fix, 172,000 to review | D-011 |
| Rulesets for the node's repository | Sonnet 5.5, medium | 70,000 | D-022 |
| The node's specification | Opus 5.5, high | 224,000 for the draft, 359,000 for the research | D-024 |
| The recorder for MET responses | Sonnet 5.5, medium | 123,000 | D-024 |
| The backlog of issue texts | Ten Opus 5.5 agents, five writing at high effort and five checking at medium | 1.61 million | D-026 |
| Published figures for the eleven models | Opus 5.5, medium | 167,000 | D-028 |
| Control service, policy and schemas | Opus 5.5, high, six rounds with three review passes | 127,000 to 333,000 a round | D-032 |
| Runner | Opus 5.5, high, five rounds with five review passes | 128,000 to 358,000 a round | D-033 |
| Review of the review stage | Opus 5.5, high | 273,000 for its second look | D-011 |
| The 25 issue texts for measuring the gate | Opus 5.5, high | 199,000 | D-041 |
| Review of the gate | Opus 5.5, high | 164,000 | D-041 |
| Budget ledger | Opus 5.5, high, six rounds with five review passes | 1.30 million to build and fix, 0.99 million to review | D-043 |
| Rewording of the documents to an impersonal voice | Opus 5.5, medium | 119,000 | D-011 |
| Review of the budget's wiring into the workflow | Opus 5.5, effort not set | 294,000 | D-045 |
| Second review of the budget's wiring, after the changes | Opus 5.5, effort not set | 285,000 | D-045 |
| The record of reviewed controls, drafted from the decision log and git and then checked in the main session | Opus 5.5, effort not set | 286,000 | D-060 |
| Stop control, weekly safety checks and failure notice, built and reworked | Fable 5.2, high, main session | not counted | D-059, D-061 |
| Review of the stop control, the weekly safety checks and the failure notice | Opus 5.5, effort not set | 232,000 | D-059, D-061 |
| The month's budget in the control service and the runner's tie to the ledger | Opus 5.5, effort not set | 316,000 | D-056, D-064 |
| Review of the month's budget, two passes | Opus 5.5, effort not set | 281,000 after the first pass, 249,000 after the second | D-064 |
| Fixes after the two passes, eleven commits | Opus 5.5, effort not set | 181,000 after the first round, 241,000 after the second | D-064 |
| The workflow side of the month's budget and its 58 cases | Fable 5.2, high, main session | not counted | D-064 |
| The workflows brought to their sources in n8n, the month's refusal with pinned answers and the first four runs | Opus 5.5, effort not set | 241,000 | D-064 |
| The gate's instructions on unclear issues and changes to the specification, sets that ask about each issue several times, and the gate's holds of ordinary issues on the results page | Opus 5.5, effort not recorded | 316,413 in 115 tool uses for the first round, 235,365 in 106 for the second, as reported at the end of each | D-067 |
| Review of those instructions, with a narrower wording and four issue texts | Opus 5.5, effort not recorded | 162,349 in 36 tool uses | D-067 |
| The four issue texts filed, the configuration stored in n8n and the adopted instructions measured | Opus 5.5, effort not recorded | 107,715 in 39 tool uses at its last interim figure, final figure not recorded | D-067 |
| The runner's merge of the default branch and the run that settles it, with its rounds of fixes and the tests of a deep tree | Opus 5.5, effort not recorded | 156,494 for the build, then 285,582, 346,822, 244,088 and 316,945, then 117,887 in 230 tool uses, 165,653 in 19 for the tests of a deep tree and 147,024 in 156, as reported at the end of each round. A last small round of tests was not yet reported | D-068 |
| First review of the runner's merge | Opus 5.5, effort not recorded | 321,986 | D-068 |
| Second review of the runner's merge, three passes | Opus 5.5, effort not recorded | 344,248, then 299,246 in 92 tool uses, then 170,253 in 47 | D-068 |
| The workflow's update of a pull request and its three rounds of fixes | Opus 5.5, effort not recorded | 315,162, 138,764, 362,233 and 267,436, as reported at the end of each | D-068 |
| The end of an update with more files in conflict than a settling run may change | Opus 5.5, effort not recorded | 350,765 in 53 tool uses | D-068 |
| Review of the workflow's update, three passes | Opus 5.5, effort not recorded | 131,856, 257,970 and 326,323 | D-068 |
| The return path for a failed attempt and the reuse of a gate answer, two rounds of fixes and the cap of five | Opus 5.5, effort not recorded | 284,101 in 162 tool uses for the build, 274,793 in 151 and 222,388 in 117 for the fixes, 255,946 in 21 for the cap | D-069, D-070 |
| Review of the return path and the reuse, two passes | Opus 5.5, effort not recorded | 338,811 in 72 tool uses, then 231,817 in 56 | D-069, D-070 |
| The branches merged, the images built, git's peaks measured on both versions of git, and the deployment | Opus 5.5, effort not recorded | 126,571 in 53 tool uses, 227,485 in 69 and 285,889 in 36, as reported. Which round each belongs to is not matched, and the deployment's figure was not yet reported | D-068 |
| The hand-back of an issue In Progress without the ready label (GitHub issue 55) | Opus 5.5, effort not recorded | 328,354 in 41 tool uses | D-073 |
| That hand-back saved in n8n as a draft that is not published, then the limit of three open pull requests of the loop | Opus 5.5, effort not recorded | 327,537 in 29 tool uses, then about 344,000 in 20 | D-073, D-075 |
| The check of a plan during its run (GitHub issue 54), the workflow's side | Opus 5.5, effort not recorded | 179,019 in 72 tool uses | D-075 |
| The check of a plan during its run, the runner's side | Opus 5.5, effort not recorded | 205,237 in 170 tool uses | D-075 |
| Review of the runner's side of that check | Opus 5.5, effort not recorded | 289,263 in 40 tool uses | D-075 |
| The node repository's test harness and guard, which keep step files in the issue's own directory (GitHub issue 56, pull request 20 there), three rounds | Opus 5.5, effort not recorded | 349,295 in 249 tool uses, then 93,633 in 265, then 231,224 in 62 | D-075 |
| Review of that harness and guard, two passes | Opus 5.5, effort not recorded | 282,162 in 81 tool uses, then 337,897 in 20 | D-075 |
| Further review of that harness and guard | Opus 5.5, effort not recorded | 232,976 in 74 tool uses, 364,663 in 55 | D-075, D-080 |
| Further rounds on the node repository's test set-up and pull request check, pull requests 20 and 24 there | Opus 5.5, effort not recorded | 272,020 in 35 tool uses, 302,336 in 28, 365,847 in 35, 214,523 in 81, 240,843 in 140, 290,228 in 24, 82,746 in 43, 254,294 in 68 and 309,603 in 29 | D-075, D-080 |
| Review of the node repository's pull requests | Opus 5.5, effort not recorded | 193,458 in 66 tool uses, 223,571 in 16, 295,165 in 36, 316,989 in 10 | not matched |
| Fixes to the runner | Opus 5.5, effort not recorded | 365,406 in 92 tool uses, 151,665 in 63 | not matched |
| Review of the runner | Opus 5.5, effort not recorded | 338,923 in 23 tool uses | not matched |
| The workflow, five rounds | Opus 5.5, effort not recorded | 235,395 in 156 tool uses, 329,978 in 178, 362,073 in 151, 318,171 in 245, 184,885 in 76 | not matched |
| Review of the review's fourth basis, a weakened check | Opus 5.5, effort not recorded | 338,734 in 42 tool uses | D-077 |
| Review of that change and of the release of a gate's hold | Opus 5.5, effort not recorded | 245,913 in 67 tool uses, 153,494 in 90 | D-077, D-079 |
| Deployment and the work in n8n, eleven rounds | Opus 5.5, effort not recorded | 351,288 in 30 tool uses, 282,189 in 130, 367,197 in 72, 221,868 in 206, 307,504 in 276, 149,421 in 69, 169,206 in 83, 190,251 in 99, 222,175 in 38, 277,457 in 21, 259,161 in 141 | not matched |
| Records, four rounds | Opus 5.5, effort not recorded | 185,026 in 104 tool uses, 332,366 in 71, 255,742 in 87, 316,780 in 51 | D-076, D-078, D-080 |
| Diagnosis of a failure | Opus 5.5, effort not recorded | 127,586 in 29 tool uses | not matched |
| Review of pull requests 34 and 36 of this repository, the routing rules and the policy | Opus 5.5, effort not recorded | 268,646 in 67 tool uses, 355,520 in 32, 100,801 in 15 | D-078 |

The rows from the hand-back of issue 55 on are work of 5 December 2026, all on `claude-opus-5-5` subagents under a main session on `claude-fable-5-2`. Each figure is the harness's own count of tokens and tool uses for one round, as it reported them at the end of the round. They are not what the API billed, and none of them is in the ledger or the Run log, which hold only what the loop's own stages spent. The work is named as it was split, and where a round cannot be tied to a decision the last column says not matched. The rows from the further review of the harness and guard on hold 45 rounds, 11.72 million tokens in 3,544 tool uses. The check of a plan during its run has been live since 04:59 UTC on 5 December 2026 (D-074).

`records/controls/2026-12-04-reviewed-controls.md` and `records/controls/2026-12-05-reviewed-controls.md` list, for each control that was reviewed, which model built it, which attacked it and every defect with the commit that fixed it.

Two small documentation lookups ran on Claude Haiku 5.5, because the agent type used for them runs on it by default.

Two things were learnt about the models as builders, and both changed how the work is done. The four documentation checks overturned four assumptions of the first plan, among them the claim that open models are the cheap writers, for 574,000 tokens in all. Every piece that guards a boundary and has been reviewed so far had defects its builder's own tests did not cover, whichever model built it. The egress proxy's builder passed 64 tests of its own, and a second Opus 5.5 subagent, given the code and the properties to break, reproduced three faults in metering. The same happened to the review stage, which the main session wrote on Fable 5.2: an independent look found that a writer's summary could forge the Evidence and Review sections of a pull request. The gate, also written in the main session, held where it mattered, and its review still found that an outage at the provider would have taken every ready issue out of the queue. Since the egress proxy, such code is reviewed by a subagent that never sees the builder's report.

The small files of the first day (CI, compose, the identity script) were written in the main session on Fable 5.2, which was more model than they needed.
