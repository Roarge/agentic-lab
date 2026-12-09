# The routing table and the runs behind it

Written by `scripts/routing-table.py` from `config/routing.yaml`, `config/seeds.yaml`, `config/loop.yaml`, the Run log and the split of each task in `subjects/met-norway/tasks/grading.yaml`, and checked in CI. It is never edited by hand. The rules are designed and not built: no router reads them, and no figure here chose a writer. D-030 and D-078 in `docs/decisions.md` give the reasoning.

The Run log holds 608 rows, 2026-12-04 to 2026-12-06. The last is row 608, started at 2026-12-06 20:56 UTC. All costs are in US dollars as the egress proxy and the model's API reported them.

## Which writer runs count

A writer run is a row of the stage `write` with a cost or a run id. It counts in the table when it comes from a live run or a replay, has agreed tests that a change can pass, is on a calibration issue, and ended with a verdict on its change. A run that misses more than one of these is put under the first column that fits it, from the left.

| Source | Writer runs | On held-back issues | Outside the set of thirty | Without agreed tests | Against tests no change can pass | Without a verdict | Counted |
|---|---|---|---|---|---|---|---|
| Live | 46 | 15 | 11 | 1 | 5 | 1 | 13 |
| Replay | 22 | 1 | 0 | 16 | 0 | 1 | 4 |
| Probe | 0 | 0 | 0 | 0 | 0 | 0 | 0 |

Of the 46 live writer runs, 15 are on held-back issues (rows 311, 519 to 521, 526, 534, 536, 538, 553, 590 and 600 to 604, on ROA-6, ROA-11, ROA-13, ROA-15, ROA-18, ROA-21, ROA-24, ROA-31 and ROA-32) and 11 on tasks outside the set of thirty (rows 530 to 532, 556, 563, 568, 580, 585, 587, 606 and 608, on ROA-20, ROA-67, ROA-68, ROA-69, ROA-70, ROA-71 and ROA-72). None of them sets the table.

Without agreed tests, on calibration issues: rows 13 to 24, 223 and 275 to 278.

Against agreed tests that `records/agreed-tests/findings.yaml` marks as not passable, whose failures D-076 counts against the planner: rows 547 to 551 on `tests/ROA-30/v1` (GitHub issue 57).

Without a verdict on the change: row 26 (no review was made), row 31 (`review_error`).

A counted run passes when its check on a clean copy passed and its review found no blocking finding. CI is no condition of its own: a live run is reviewed only after CI passed, and a replay pushes nothing. It fails when its check failed or timed out, its review failed the change, its CI did not pass, or it ended on a cause that counts against the writer.

## The seeded table

The seeds come from Terminal-Bench 4.1, read on 2026-12-03 and kept in `config/seeds.yaml`. A seed is the figure as it stands for hard issues, with the share of failures cut to 0.25 for simple and 0.5 for medium issues, and counts as 2 runs. It is somebody else's measurement on other tasks and no result of this project.

| Variant | Terminal-Bench 4.1 | Seed, simple | Seed, medium | Seed, hard | Admitted |
|---|---|---|---|---|---|
| `claude-haiku-5-5` medium | 40.0% | 0.850 | 0.700 | 0.400 | yes |
| `claude-sonnet-5-5` medium | 63.9% | 0.910 | 0.820 | 0.639 | yes |
| `claude-opus-5-5` medium | 65.8% | 0.914 | 0.829 | 0.658 | yes |
| `claude-opus-5-5` high | 65.8% | 0.914 | 0.829 | 0.658 | yes |
| `glm-5p3-flash` medium | 37.0% | 0.843 | 0.685 | 0.370 | yes |
| `deepseek-v4p1-flash-1017` medium | 38.5% | 0.846 | 0.693 | 0.385 | yes |
| `hy4-flash` medium | 11.8% | no seed | no seed | no seed | yes |
| `minimax-m3` medium | 7.6% | no seed | no seed | no seed | yes |
| `glm-5p3` medium | 41.2% | 0.853 | 0.706 | 0.412 | yes |
| `qwen4-max` medium | 45.2% | no seed | no seed | no seed | held out (D-028) |
| `kimi-k3p1-pro` medium | 59.7% | 0.899 | 0.798 | 0.597 | yes |
| `kimi-k3` medium | 23.0% | 0.807 | 0.615 | 0.230 | yes |

## Counted runs in each cell

| Difficulty | Variant | Counted runs | Passed | Pass estimate | Lower bound, 95% | Mean cost of an attempt, USD | Rows |
|---|---|---|---|---|---|---|---|
| simple | `claude-haiku-5-5` medium | 3 | 3 | 0.940 | 0.368 | 0.0691 | 29, 307 and 328 |
| simple | `hy4-flash` medium | 3 | 3 | 1.000 | 0.368 | 0.0599 | 27, 30 and 32 |
| medium | `claude-haiku-5-5` medium | 8 | 8 | 0.940 | 0.688 | 0.1818 | 329, 523, 529, 540, 543, 545, 558 and 569 |
| hard | `claude-haiku-5-5` medium | 3 | 3 | 0.760 | 0.368 | 0.1675 | 315, 594 and 598 |

The pass estimate counts the seed as 2 runs beside the counted ones, and a model without a seed has its counted runs alone. The lower bound is on the counted runs alone. 4 of the 36 cells hold counted runs, and every other cell is empty. A cell with fewer than 5 counted runs moves no default. The bound with no failures in n runs is 0.05 to the power 1/n: 0.5493 at 5 runs and 0.8609 at 20, against 1 minus 3/n, 0.4 and 0.85.

## Empty cells and the reference

The reference variant, `claude-opus-5-5` medium, has no counted run. Its one writer run in the Run log is row 23, a replay of ROA-5 on 2026-12-04 for USD 0.6561, left out because it had no agreed tests. So E(reference) has no value at any difficulty that lacks a counted reference run, no cell there without runs of its own can be priced, and the rule makes no choice there: when the router is switched on with these records, such a difficulty keeps the writer of the fixed period, `claude-haiku-5-5` medium. The cells priced from counted runs of their own are simple on `claude-haiku-5-5` medium, simple on `hy4-flash` medium, medium on `claude-haiku-5-5` medium and hard on `claude-haiku-5-5` medium.

An empty cell has its seed and no cost of its own, or nothing at all for a model without a seed, and is evidence for neither side. It can become the first default at its difficulty only through an estimated cost, which needs a counted reference run there.

## One cell worked through: simple, `claude-haiku-5-5` medium against the reference

Seeds at simple: claude-haiku-5-5 1 - 0.25 x (1 - 0.400) = 0.8500, and the reference 1 - 0.25 x (1 - 0.658) = 0.9145.

The cell holds 3 runs, rows 29, 307 and 328, and 3 passed. Its pass estimate is (2 x 0.8500 + 3) / (2 + 3) = 0.940, and one attempt costs USD 0.0691 on average, the writer's run and its review.

The reference has no counted run here, so its cost has no value under the rules. To show the arithmetic only, a stand-in: its writer run in the Run log, row 23 at USD 0.6561, which enters no cell, and the mean of the 42 reviews in the Run log, USD 0.0875, all by `claude-opus-5-5` at high effort. That makes cost(reference) 0.7436 and E(reference) = 0.7436 / 0.9145 = 0.813.

With it, E(claude-haiku-5-5) = 0.0691 + (1 - 0.940) x 0.813 = 0.118, and claude-haiku-5-5 is the cheaper of the two while its pass rate is above 0.0691 / 0.813 = 0.085. With 3 runs the cell is below rule.minimum_runs, 5. At 5 passes in 5 the lower bound is 0.5493, which gives 0.0691 + (1 - 0.5493) x 0.813 = 0.436 against (1 - 0.1) x 0.813 = 0.732. So 5 clean counted runs would beat the reference at simple.

The same arithmetic on every writer run of `claude-haiku-5-5` medium in the Run log, 48 at a mean of USD 0.0908, and every review gives an attempt cost of 0.1783, E = 0.1783 + (1 - 0.8500) x 0.813 = 0.300 on the seed alone, a pass rate to beat of 0.219, and 0.545 at 5 in 5. Those runs take in held-back issues, tasks outside the set and other difficulties, so the rules do not use them.

## The fixed period

`fixed_period.merged_changes` is 10. By the snapshot of `Roarge/n8n-nodes-metno` at 2026-12-06 21:22 UTC the loop's merged pull requests number 29, written by `claude-haiku-5-5` medium (29). The writer of the period is `claude-haiku-5-5` medium. The condition is met. Routing is switched on by deploying the router, which is designed and not built, so every issue still goes to the writer of the period.

## The planner

`rule.minimum_runs`, 5, is the number of sets of agreed tests each of two planners needs before D-076 compares their cost. The Run log holds 31 sets, all from `claude-opus-5-5` at high effort, and no second planner's. `claude-opus-5-5` high stays the planner.

## The table the router reads

`config/generated/routing-table.json` is written with this record from the same files, as version `608-d34ed58c0636`: the last row it read and the start of the SHA-256 of its inputs. The control service reads it and answers `POST /route` from it (D-082). `router.mode` in `config/loop.yaml` is `off`, so no execution asks the router.

| Difficulty | Default | Rule | E(reference) | A stronger attempt after `claude-haiku-5-5` medium |
|---|---|---|---|---|
| simple | `claude-haiku-5-5` medium | `no_choice` | no value | `claude-opus-5-5` medium |
| medium | `claude-haiku-5-5` medium | `no_choice` | no value | `claude-opus-5-5` medium |
| hard | `claude-haiku-5-5` medium | `no_choice` | no value | `claude-opus-5-5` medium |

A stronger attempt goes to the first admitted variant up the ladder of the cell that is above the one before it and has a higher pass estimate, the seed and the counted runs together, else to the reference, and stays on a variant above the reference. One variant is above another when it is the same model at a higher effort or its model's published figure is higher, and the reference is above every variant without a seed, so a stronger attempt never goes to a variant that the one before it is above. The router never chooses `qwen4-max` medium (held out). The planner is `claude-opus-5-5` high by `planner_reference`, the only planner that has made a set.

What it answers, on this table. The control service gives the same answer to each of these asks, or it does not start.

| Stage | Difficulty | Attempt | Before it | Can hold, USD | Answer |
|---|---|---|---|---|---|
| write | simple | 1 | first | anthropic 100, fireworks 100 | `claude-haiku-5-5` medium by `no_choice`, cap USD 1 |
| write | medium | 1 | first | anthropic 100, fireworks 100 | `claude-haiku-5-5` medium by `no_choice`, cap USD 1 |
| write | hard | 1 | first | anthropic 100, fireworks 100 | `claude-haiku-5-5` medium by `no_choice`, cap USD 1 |
| write | none | 1 | first | anthropic 100, fireworks 100 | `claude-haiku-5-5` medium by `no_choice`, cap USD 1 |
| write | hard | 2 | `claude-haiku-5-5` medium, `check_failed` | anthropic 100, fireworks 100 | `claude-haiku-5-5` medium by `same_variant`, cap USD 1 |
| write | hard | 2 | `claude-haiku-5-5` medium, `check_timed_out` | anthropic 100, fireworks 100 | `claude-haiku-5-5` medium by `same_variant`, cap USD 1 |
| write | hard | 2 | `claude-haiku-5-5` medium, `review_blocking`, `same_author` | anthropic 100, fireworks 100 | `claude-haiku-5-5` medium by `same_variant`, cap USD 1 |
| write | simple | 2 | `claude-haiku-5-5` medium, `review_blocking`, `stronger_author` | anthropic 100, fireworks 100 | `claude-opus-5-5` medium by `stronger_variant`, cap USD 2.5 |
| write | medium | 2 | `claude-haiku-5-5` medium, `review_blocking`, `stronger_author` | anthropic 100, fireworks 100 | `claude-opus-5-5` medium by `stronger_variant`, cap USD 2.5 |
| write | hard | 2 | `claude-haiku-5-5` medium, `review_blocking`, `stronger_author` | anthropic 100, fireworks 100 | `claude-opus-5-5` medium by `stronger_variant`, cap USD 2.5 |
| write | hard | 2 | `claude-haiku-5-5` medium, `review_blocking` | anthropic 100, fireworks 100 | `claude-haiku-5-5` medium by `same_variant`, cap USD 1 |
| write | hard | 2 | `claude-haiku-5-5` medium, `review_weakened_check` | anthropic 100, fireworks 100 | `person` |
| write | hard | 2 | `claude-haiku-5-5` medium, `identity_leak` | anthropic 100, fireworks 100 | `person` |
| write | hard | 5 | `claude-haiku-5-5` medium, `check_failed` | anthropic 100, fireworks 100 | `claude-opus-5-5` medium by `reference_last`, cap USD 2.5 |
| write | medium | 5 | `claude-haiku-5-5` medium, `review_weakened_check` | anthropic 100, fireworks 100 | `person` |
| update | simple | 1 | pull request by `claude-haiku-5-5` medium | anthropic 100, fireworks 100 | `claude-haiku-5-5` medium by `pull_request_writer`, cap USD 1 |
| update | simple | 1 | pull request by `qwen4-max` medium | anthropic 100, fireworks 100 | `claude-opus-5-5` medium by `pull_request_writer`, cap USD 2.5, passed over `qwen4-max` medium (held_out) |
| write | hard | 2 | `qwen4-max` medium, `check_failed` | anthropic 100, fireworks 100 | `claude-opus-5-5` medium by `same_variant`, cap USD 2.5, passed over `qwen4-max` medium (held_out) |
| update | simple | 1 | pull request by `no-such-model` medium | anthropic 100, fireworks 100 | `claude-opus-5-5` medium by `pull_request_writer`, cap USD 2.5, passed over `no-such-model` medium (not_configured) |
| write | hard | 2 | `no-such-model` medium, `check_failed` | anthropic 100, fireworks 100 | `claude-opus-5-5` medium by `same_variant`, cap USD 2.5, passed over `no-such-model` medium (not_configured) |
| write | medium | 5 | `claude-opus-5-5` high, `check_failed` | anthropic 100, fireworks 100 | `claude-opus-5-5` high by `same_variant`, cap USD 2.5 |
| write | simple | 2 | `claude-opus-5-5` high, `review_blocking`, `stronger_author` | anthropic 0.5, fireworks 100 | `budget`, passed over `claude-opus-5-5` high (budget) |
| plan | none | 1 | first | anthropic 100, fireworks 100 | `claude-opus-5-5` high by `planner_reference`, cap USD 3 |
| plan | none | 1 | first | anthropic 1, fireworks 100 | `budget`, passed over `claude-opus-5-5` high (budget) |
| write | simple | 1 | first | anthropic 0.5, fireworks 100 | `budget`, passed over `claude-haiku-5-5` medium (budget) and `claude-opus-5-5` medium (budget) |
| write | hard | 2 | `claude-haiku-5-5` medium, `review_blocking`, `stronger_author` | anthropic 0.5, fireworks 100 | `budget`, passed over `claude-opus-5-5` medium (budget) |
| write | simple | 1 | first | anthropic 0.5, fireworks 0.5 | `budget`, passed over `claude-haiku-5-5` medium (budget) and `claude-opus-5-5` medium (budget) |
| write | simple | 1 | first | fireworks 100 | `budget`, passed over `claude-haiku-5-5` medium (budget) and `claude-opus-5-5` medium (budget) |
