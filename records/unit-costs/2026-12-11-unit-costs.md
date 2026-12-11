# What a plan, a writer run and a review cost, on the rows to 9 December 2026

The unit costs that size the training grid of D-159 (GitHub issue 11). Every figure is a median and a range over rows of the Run log that ran, as the egress proxy priced them at the list prices in `config/models.yaml`. The rows are those of `records/run-log/rows.jsonl`, rows 1 to 808, from 4 to 9 December 2026, and the 14 replays of rows 815 to 831 that `records/trials/2026-12-09-three-runs-at-once.md` and `records/trials/2026-12-09-run-slots.md` give in full. Nothing here is an estimate. D-159 builds its estimate from these figures and says so.

The difficulty of a row is the planner's own estimate in the plan of the set of agreed tests the run worked against, as `scripts/routing-table.py` reads it. A row that handed a review over and was taken up by a later row is left out of the writer's figures, since the later row repeats the same run with the same cost (D-092). That leaves out 49 rows.

## Planning

Every plan was made by `claude-opus-5-5` at high effort. The 79 planning rows with the outcome `planned` cost USD 1.2055 at the median, from USD 0.4682 to USD 2.3554, and took 276 agent seconds at the median, from 95 to 597.

| Planner's difficulty | Plans | Median USD | Lowest | Highest | Rows |
|---|---|---|---|---|---|
| simple | 24 | 0.8869 | 0.4929 | 1.4951 | 25, 28, 310, 327, 584, 586, 589, 607, 609, 628, 643, 684, 688, 734, 737, 743, 746, 763, 767, 770, 773, 779, 791 and 797 |
| medium | 40 | 1.3008 | 0.4682 | 2.1686 | 325, 330, 522, 525, 527, 528, 533, 535, 537, 539, 542, 544, 546, 552, 555, 557, 565, 576, 596, 605, 614, 620, 627, 658, 691, 697, 700, 723, 727, 740, 751, 754, 757, 760, 783, 786, 794, 800, 803 and 806 |
| hard | 15 | 1.5415 | 0.8285 | 2.3554 | 314, 592, 597, 634, 649, 652, 653, 661, 672, 676, 680, 694, 701, 716 and 776 |

Four more planning runs ended without a plan the loop took, at USD 0.8698 to USD 1.5721 (rows 524, 541, 619 and 687). The training grid plans nothing, since a replay writes against agreed tests that a live plan made.

## Writing

| Writer, at medium effort | Planner's difficulty | Runs | Median USD | Lowest | Highest | Rows |
|---|---|---|---|---|---|---|
| `claude-haiku-5-5`, live | simple | 29 | 0.0159 | 0.0074 | 0.0314 | 26, 29, 311, 328, 585, 587, 590, 608, 610, 630, 632, 633, 636, 644, 686, 690, 707, 736, 739, 745, 748, 750, 765, 769, 772, 775, 781, 793 and 799 |
| `claude-haiku-5-5`, live | medium | 68 | 0.0355 | 0.0086 | 0.4849 | 329, 519 to 521, 523, 526, 529 to 532, 534, 536, 538, 540, 543, 545, 547 to 551, 553, 556, 558, 563, 568, 569, 580, 600 to 604, 606, 615, 621 to 625, 639, 660, 671, 678, 679, 683, 693, 699, 712, 724 to 726, 729, 731, 733, 741, 742, 753, 756, 759, 762, 785, 788, 790, 796, 802, 805 and 808 |
| `claude-haiku-5-5`, live | hard | 23 | 0.0429 | 0.0136 | 0.1776 | 315, 594, 598, 637, 641, 650, 656, 657, 664, 666, 673 to 675, 677, 681, 682, 696, 703, 705, 718, 720, 722 and 778 |
| `claude-haiku-5-5`, replay | simple | 2 | 0.0177 | 0.0157 | 0.0198 | 307 and 559 |
| `hy4-flash`, replay | simple | 18 | 0.0062 | 0.0050 | 0.0117 | 27, 30 to 32, 815 to 823, 825, 826, 828, 829 and 831 |

These rows take in held-back issues and tasks outside the set of thirty, since a run costs what it costs whatever the issue's split. The routing table counts fewer of them (`records/routing/table.md`).

The other models have one run each, or a few, on ROA-5 on 4 December 2026, which had no agreed tests, so each writer wrote its own tests and no review was made of the first ten (`records/unit-costs/2026-12-04-writer-roa-5.md`).

| Writer, at medium effort | Runs on ROA-5 | USD | Rows |
|---|---|---|---|
| `hy4-flash` | 7 | median 0.0174, from 0.0123 to 0.0225 | 14, 24, 223 and 275 to 278 |
| `deepseek-v4p1-flash-1017` | 1 | 0.0551 | 16 |
| `claude-haiku-5-5` | 1 | 0.0563 | 13 |
| `glm-5p3-flash` | 1 | 0.1191 | 15 |
| `claude-sonnet-5-5` | 1 | 0.1776 | 18 |
| `qwen4-max` | 1 | 0.3271 | 19 |
| `minimax-m3` | 1 | 0.5438, stopped at 80 turns | 17 |
| `claude-opus-5-5` | 1 | 0.6561 | 23 |
| `kimi-k3p1-pro` | 1 | 0.6762 | 21 |
| `glm-5p3` | 1 | 0.8187 | 20 |
| `kimi-k3` | 1 | 1.1786 | 22 |

`hy4-flash` is the one model with runs both ways. Its 7 runs on ROA-5 cost 2.8 times its 18 runs from agreed tests at the median, so a figure from ROA-5 is likely to overstate what a run from agreed tests costs. No other model has the runs to show whether that holds for it.

## Review

The reviewer is `claude-opus-5-5` at high effort. Since D-092 a review is an agent run through the harness, and its first row is 636, on 7 December 2026. A replay of a write is reviewed in the same execution, a live write in an execution of its own.

| Reviewed change | Reviews | Median USD | Lowest | Highest | Rows |
|---|---|---|---|---|---|
| simple | 30 | 0.1359 | 0.0740 | 0.4832 | 636, 686, 690, 707, 736, 739, 745, 748, 750, 765, 769, 772, 775, 781, 793, 799, 815 to 823, 825, 826, 828, 829 and 831 |
| medium | 18 | 0.2567 | 0.1114 | 0.6966 | 639, 693, 699, 712, 729, 731, 733, 753, 756, 759, 762, 785, 788, 790, 796, 802, 805 and 808 |
| hard | 11 | 0.3293 | 0.2259 | 0.5503 | 641, 656, 664, 666, 696, 703, 705, 718, 720, 722 and 778 |
| an update | 2 | 0.5763 | 0.5520 | 0.6006 | 648 and 670 |

Of the 30 at simple, the 14 replays of ROA-17 on `hy4-flash` cost USD 0.0968 at the median, from USD 0.0740 to USD 0.1344, and the 16 live ones USD 0.1538, from USD 0.1116 to USD 0.4832. Before D-092 a review was one request to the model's API, and the 44 made that way cost USD 0.0777 at the median, from USD 0.0376 to USD 0.1913. That is no longer how a review is made, and D-042's figure of about USD 0.05 a review came from the first four of them.

A replay of a write asks no gate, so the gate's cost has no part in the grid.

## What this does not say

The cheap open models other than `hy4-flash` have one run each, on an issue without agreed tests, so their cost on the grid's issues is not known until the grid runs. Nothing has been written at medium or hard by any model but `claude-haiku-5-5`. The reference variant, `claude-opus-5-5` at medium effort, has one writer run, row 23, which no cell counts. No figure here says which model writes better.
