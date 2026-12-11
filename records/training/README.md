# Training runs

Replays of merged calibration issues, run to fill cells of the routing table (D-023, D-159). The procedure is in `docs/runbook.md` under "The training grid". Each grid keeps three files here, named by the day the grid was decided, and the Run log export beside them.

`<date>-grid-set.jsonl` holds the rows `scripts/replay-set.py drive` puts to the data table `Replay set`, one JSON object to a line, in the order they are run. Each row has the fields that `Run a replay set` checks: `batch`, `issue_key`, `model`, `stage` (always `write`), `effort` and `expect` (always `verified`), and `cost_cap_usd` only where the decision sets one. A batch is one step of the grid. The file is written before the run and never changed after it. A row to run again goes in under a new batch name.

`<date>-grid-rows.jsonl` holds the rows of the set after the run, as `scripts/replay-set.py rows <batch>` prints them for each batch, in the order of the set's ids. A row holds its `outcome`, `cause`, `cost_usd` (the writer's and the review's together), `seconds`, `run_log_id`, `execution_id` and `finished_at`. A row the run left without an outcome is kept as it stands.

`<date>-grid.md` is the record, written after the run from those rows and the Run log:

1. What was run: the days and times in UTC, the drive's commands with any restart and why, the workflow stamp and configuration hash on the rows, and the ledger before and after, as `scripts/ledger.py show` gave it.
2. One table for each batch, a line for each row of the set: the set's row, the Run log row, the issue, the model and effort, the outcome and cause, `verify_exit`, `review_outcome`, the writer's and the review's cost, `agent_seconds` and `turns`.
3. Rows left without an outcome, with the Run log rows that say why, such as each `no_run_slot` a row met before it ran.
4. What the grid cost, for each model and in total, at Anthropic and at Fireworks, beside the estimate in D-159, with the gap stated and the step at which any stop rule of D-159 was met.
5. The counted runs in each cell of `records/routing/table.md` after the refresh, with the table's version, and what changed in the router's table.
6. What was not run, and why.

A field nobody wrote down at the time is marked as not recorded. The same commit refreshes `records/run-log/rows.jsonl`, `docs/results.md`, `records/routing/table.md` and `config/generated/routing-table.json` with `npm run results`, and changes `docs/models.md`.
