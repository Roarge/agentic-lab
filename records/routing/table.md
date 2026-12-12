# The routing table and the runs behind it

Written by `scripts/routing-table.py` from `config/routing.yaml`, `config/seeds.yaml`, `config/loop.yaml`, the Run log and the split of each task in `subjects/met-norway/tasks/grading.yaml`, and checked in CI. It is never edited by hand. The router in the control service answers from the table below (D-082). It is asked in shadow mode, where its answer is recorded beside what ran and chooses nothing, so no figure here chose a writer (D-145). D-030 and D-078 in `docs/decisions.md` give the reasoning.

The Run log holds 933 rows, 2026-12-04 to 2026-12-12. The last is row 992, started at 2026-12-12 18:18 UTC. All costs are in US dollars as the egress proxy and the model's API reported them.

## Which writer runs count

A writer run is a row of the stage `write` with a cost or a run id. It counts in the table when it comes from a live run or a replay, has agreed tests that a change can pass, is on a calibration issue, and ended with a verdict on its change. A run that misses more than one of these is put under the first column that fits it, from the left.

| Source | Writer runs | On held-back issues | Outside the set of thirty | Without agreed tests | Against tests no change can pass | Without a verdict | Counted |
|---|---|---|---|---|---|---|---|
| Live | 132 | 36 | 66 | 1 | 5 | 5 | 19 |
| Replay | 68 | 1 | 0 | 16 | 0 | 1 | 50 |
| Probe | 0 | 0 | 0 | 0 | 0 | 0 | 0 |

Of the 132 live writer runs, 36 are on held-back issues (rows 311, 519 to 521, 526, 534, 536, 538, 553, 590, 600 to 604, 639, 660, 664, 671, 673 to 675, 677 to 679, 681 to 683, 703, 705, 724 to 726, 729, 731 and 733, on ROA-6, ROA-11, ROA-13, ROA-15, ROA-18, ROA-21, ROA-24, ROA-28, ROA-31, ROA-32, ROA-34 and ROA-35) and 66 on tasks outside the set of thirty (rows 530 to 532, 556, 563, 568, 580, 585, 587, 606, 608, 610, 615, 621 to 625, 644, 686, 690, 693, 696, 699, 707, 712, 718, 720, 722, 736, 739, 741, 742, 745, 748, 750, 753, 756, 759, 762, 765, 769, 772, 775, 778, 781, 785, 788, 790, 793, 796, 799, 802, 805, 808, 833, 841, 842, 851, 861, 874, 906, 929, 946, 985 and 990, on ROA-20, ROA-36, ROA-67, ROA-68, ROA-69, ROA-70, ROA-71, ROA-72, ROA-73, ROA-74, ROA-75, ROA-76, ROA-77, ROA-78, ROA-79, ROA-80, ROA-81, ROA-82, ROA-83, ROA-84, ROA-85, ROA-86, ROA-87, ROA-88, ROA-89, ROA-90, ROA-91, ROA-92, ROA-93, ROA-94, ROA-95, ROA-96, ROA-97, ROA-98, ROA-99, ROA-100, ROA-101, ROA-102, ROA-103, ROA-104, ROA-105, ROA-106, ROA-107, ROA-108, ROA-116 and ROA-117). None of them sets the table.

Without agreed tests, on calibration issues: rows 13 to 24, 223 and 275 to 278.

Against agreed tests that `records/agreed-tests/findings.yaml` marks as not passable, whose failures D-076 counts against the planner: rows 547 to 551 on `tests/ROA-30/v1` (GitHub issue 57).

Without a verdict on the change: row 26 (no review was made), row 31 (`review_error`), row 630 (`mark_not_taken`), row 632 (`mark_not_taken`), row 633 (no review was made), row 657 (no review was made).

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

| Difficulty | Variant | Counted runs | Passed | Pass estimate | Lower bound, 95% | Mean cost of an attempt, USD | From | To | Rows |
|---|---|---|---|---|---|---|---|---|---|
| simple | `claude-haiku-5-5` medium | 4 | 4 | 0.950 | 0.473 | 0.0943 | 2026-12-04 | 2026-12-07 | 29, 307, 328 and 636 |
| simple | `claude-opus-5-5` medium | 3 | 3 | 0.966 | 0.368 | 0.4007 | 2026-12-11 | 2026-12-11 | 845 to 847 |
| simple | `glm-5p3-flash` medium | 12 | 11 | 0.906 | 0.661 | 0.1761 | 2026-12-11 | 2026-12-11 | 863 to 865, 867, 880, 882, 883, 885 and 892 to 895 |
| simple | `deepseek-v4p1-flash-1017` medium | 12 | 12 | 0.978 | 0.779 | 0.1648 | 2026-12-11 | 2026-12-11 | 857 to 859, 862, 868, 871, 873, 875, 886 to 888 and 890 |
| simple | `hy4-flash` medium | 17 | 17 | 1.000 | 0.838 | 0.0983 | 2026-12-04 | 2026-12-09 | 27, 30, 32, 815 to 823, 825, 826, 828, 829 and 831 |
| medium | `claude-haiku-5-5` medium | 9 | 9 | 0.945 | 0.717 | 0.1915 | 2026-12-04 | 2026-12-11 | 329, 523, 529, 540, 543, 545, 558, 569 and 853 |
| medium | `claude-sonnet-5-5` medium | 1 | 1 | 0.880 | 0.050 | 0.4368 | 2026-12-11 | 2026-12-11 | 856 |
| medium | `glm-5p3-flash` medium | 1 | 1 | 0.790 | 0.050 | 0.2840 | 2026-12-11 | 2026-12-11 | 854 |
| medium | `deepseek-v4p1-flash-1017` medium | 1 | 1 | 0.795 | 0.050 | 0.2922 | 2026-12-11 | 2026-12-11 | 852 |
| medium | `hy4-flash` medium | 1 | 1 | 1.000 | 0.050 | 0.2642 | 2026-12-11 | 2026-12-11 | 850 |
| hard | `claude-haiku-5-5` medium | 8 | 6 | 0.680 | 0.400 | 0.2590 | 2026-12-04 | 2026-12-07 | 315, 594, 598, 637, 641, 650, 656 and 666 |

The pass estimate counts the seed as 2 runs beside the counted ones, and a model without a seed has its counted runs alone. The lower bound is on the counted runs alone. From and To are the days, in UTC, on which the first and the last counted run of the cell started. 11 of the 36 cells hold counted runs, and every other cell is empty. A cell with fewer than 5 counted runs moves no default. The bound with no failures in n runs is 0.05 to the power 1/n: 0.5493 at 5 runs and 0.8609 at 20, against 1 minus 3/n, 0.4 and 0.85.

## Empty cells and the reference

The reference variant, `claude-opus-5-5` medium, has 3 runs counted. Its writer runs in the Run log are row 23, a replay of ROA-5 on 2026-12-04 for USD 0.6561, left out because it had no agreed tests, row 845, a replay of ROA-10 on 2026-12-11 for USD 0.2956, counted, row 846, a replay of ROA-17 on 2026-12-11 for USD 0.2475, counted and row 847, a replay of ROA-16 on 2026-12-11 for USD 0.3011, counted. So E(reference) has no value at any difficulty that lacks a counted reference run, no cell there without runs of its own can be priced, and the rule makes no choice there: when the router is switched on with these records, such a difficulty keeps the writer of the fixed period, `claude-haiku-5-5` medium. The cells priced from counted runs of their own are simple on `claude-haiku-5-5` medium, simple on `claude-opus-5-5` medium, simple on `glm-5p3-flash` medium, simple on `deepseek-v4p1-flash-1017` medium, simple on `hy4-flash` medium, medium on `claude-haiku-5-5` medium, medium on `claude-sonnet-5-5` medium, medium on `glm-5p3-flash` medium, medium on `deepseek-v4p1-flash-1017` medium, medium on `hy4-flash` medium and hard on `claude-haiku-5-5` medium.

An empty cell has its seed and no cost of its own, or nothing at all for a model without a seed, and is evidence for neither side. It can become the first default at its difficulty only through an estimated cost, which needs a counted reference run there.

## One cell worked through: simple, `claude-haiku-5-5` medium against the reference

Seeds at simple: claude-haiku-5-5 1 - 0.25 x (1 - 0.400) = 0.8500, and the reference 1 - 0.25 x (1 - 0.658) = 0.9145.

The cell holds 4 runs, rows 29, 307, 328 and 636, and 4 passed. Its pass estimate is (2 x 0.8500 + 4) / (2 + 4) = 0.950, and one attempt costs USD 0.0943 on average, the writer's run and its review.

The reference, `claude-opus-5-5` medium, holds 3 runs at simple, rows 845 to 847, and 3 passed. Its pass estimate is (2 x 0.9145 + 3) / (2 + 3) = 0.966, and one attempt costs USD 0.4007 on average, so E(reference) = 0.4007 / 0.966 = 0.415, as the rule works it out for the table.

With it, E(claude-haiku-5-5) = 0.0943 + (1 - 0.950) x 0.415 = 0.115, and claude-haiku-5-5 is the cheaper of the two while its pass rate is above 0.0943 / 0.415 = 0.227. With 4 runs the cell is below rule.minimum_runs, 5. At 5 passes in 5 the lower bound is 0.5493, which gives 0.0943 + (1 - 0.5493) x 0.415 = 0.281 against (1 - 0.1) x 0.415 = 0.373. So 5 clean counted runs would beat the reference at simple.

The same arithmetic on every writer run of `claude-haiku-5-5` medium in the Run log, 135 at a mean of USD 0.0510, and every review gives an attempt cost of 0.2308, E = 0.2308 + (1 - 0.8500) x 0.415 = 0.293 on the seed alone, a pass rate to beat of 0.556, and 0.418 at 5 in 5. Those runs take in held-back issues, tasks outside the set and other difficulties, so the rules do not use them.

## The fixed period

`fixed_period.merged_changes` is 10. By the snapshot of `Roarge/n8n-nodes-metno` at 2026-12-09 06:43 UTC the loop's merged pull requests number 67, written by `claude-haiku-5-5` medium (67). The writer of the period is `claude-haiku-5-5` medium. The condition is met. The router is asked in shadow mode at most, where its answer chooses nothing, so every issue still goes to the writer of the period until a person switches it on (D-082, D-145).

## The planner

`rule.minimum_runs`, 5, is the number of sets of agreed tests each of two planners needs before D-076 compares their cost. The Run log holds 88 sets, all from `claude-opus-5-5` at high effort, and no second planner's. `claude-opus-5-5` high stays the planner.

## The table the router reads

`config/generated/routing-table.json` is written with this record from the same files, as version `992-e7bfd3d5a78e`: the last row it read and the start of the SHA-256 of its inputs. The control service reads it and answers `POST /route` from it (D-082). `router.mode` in `config/loop.yaml` is `shadow`, so each live plan, write and update asks it once, before anything is held, and its answer is written to the Run log row and changes nothing that runs (D-145).

| Difficulty | Default | Rule | E(reference) | A stronger attempt after `claude-haiku-5-5` medium |
|---|---|---|---|---|
| simple | `claude-haiku-5-5` medium | `default` | 0.415 | `claude-opus-5-5` medium |
| medium | `claude-haiku-5-5` medium | `no_choice` | no value | `claude-opus-5-5` medium |
| hard | `claude-haiku-5-5` medium | `no_choice` | no value | `claude-opus-5-5` medium |

A stronger attempt goes to the first admitted variant up the ladder of the cell that is above the one before it and has a higher pass estimate, the seed and the counted runs together, else to the reference, and stays on a variant above the reference. One variant is above another when it is the same model at a higher effort or its model's published figure is higher, and the reference is above every variant without a seed, so a stronger attempt never goes to a variant that the one before it is above. The router never chooses `qwen4-max` medium (held out). The planner is `claude-opus-5-5` high by `planner_reference`, the only planner that has made a set.

What it answers, on this table. The control service gives the same answer to each of these asks, or it does not start.

| Stage | Difficulty | Attempt | Before it | Can hold, USD | Answer |
|---|---|---|---|---|---|
| write | simple | 1 | first | anthropic 100, fireworks 100 | `claude-haiku-5-5` medium by `default`, cap USD 1 |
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

## The router's answers against this script

The Run log holds 37 asks to the router in shadow mode, 2026-12-11 to 2026-12-12. A takeover's row carries the answer of the handover row it took up, and the two count as one ask. 37 answers were put to `route()` here with plenty of headroom, each on the table that gave it, and 37 gave the same rule, variant and cap. The table now is version `992-e7bfd3d5a78e`. Rows 833 to 843, 851, 855, 861, 866, 874, 881, 884, 889, 891, 906, 913, 920, 929, 932, 937, 939 to 941, 944, 946, 979, 980, 983, 985, 988 and 990 came from earlier tables, `808-ad27e7209a61` and `898-7f381cc7dee1`, which were read as they were committed in `config/generated/routing-table.json`.
