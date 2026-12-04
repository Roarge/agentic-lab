# Change log

What changed in each step, newest first. The reasons behind a change are in `docs/decisions.md`.

## 2026-12-04

### Added

- `services/control`, the loop's deterministic checks as an HTTP service on the loop network: the safety policy applied to issues and diffs, validation of the gate verdict, plan, route and review verdict against JSON Schemas with the plan's criterion-to-test mapping and the review's downgrade rule, and a stop switch that survives a restart. The policy's schema and the four decision schemas under `schemas/`, and a first draft of `policy/policy.yaml` for the node repository, which is merged separately by hand. `npm test` runs without the policy on a fixture of its own, and `npm run test:policy --workspace services/control` tests the policy when it is present. In the image's test stage on Node 24, 304 service tests and 226 policy tests pass. The draft policy allows 32 of the 33 backlog issues and sends the release settings issue to a person. Its host rule applies to issues from requesters other than a Maintainer.
- `services/runner`, the one component that starts containers, with the socket proxy it reaches Docker through, `scripts/build-images.sh` and `scripts/stop-all.sh` (D-033). It prepares a workspace, runs one writer beside its own egress proxy, takes the writer's commits out as patches, makes one commit of its own, inspects it, can run the repository's check with no network, and pushes one branch. On 4 December 2026: 200 runner tests in the image's test stage on Node 24 and 135 of 135 integration checks against a copy of the node's repository. No run against a real model yet.
- `Probe a writer`, an n8n workflow with `scripts/probe-writer.py` and `prompts/probe.task.md`, which runs one short task on one configured model through the runner and pushes nothing (D-034).
- `records/probes/2026-12-04-harness-probe.md`: all eleven configured models ran the probe task through the runner on 4 December 2026 and committed the file, for USD 0.11 on Anthropic and USD 0.15 on Fireworks in all.
- The first pull request made by the loop: ROA-5 on `claude-haiku-5-5`, 4 December 2026, USD 0.0563, with CI green on the pushed branch (D-036). It is open and unreviewed.
- A replay entry in the loop's workflow, `Replay request`, which runs one named issue on one named model down the same path and leaves nothing on GitHub or in Linear (D-038).
- `records/unit-costs/2026-12-04-writer-roa-5.md`: what one writer run on ROA-5 cost on each of the eleven models on 4 December 2026, from USD 0.017 on `hy4-flash` to USD 1.18 on `kimi-k3`, for USD 0.89 on Anthropic and USD 3.74 on Fireworks in all. Every change passed the repository's check. The figures say nothing about quality.
- A planning stage in the loop's workflow: an issue without agreed acceptance tests gets them written, checked against its criteria and tagged `tests/<issue-key>/v1` before any writer starts (D-039). `prompts/planner.system.md`, `prompts/planner.task.md` and `prompts/writer.acceptance-frozen.md` are its texts.
- Two columns in the Run log, `tests_tag` and `plan`.
- A review stage in the loop's workflow: a change that passed its checks is read against its issue in one request, built from an allow list and scanned before it is sent, and the verdict is validated by the control service and scanned before anyone reads it (D-040). `prompts/reviewer.*.md` are its texts, `reviewer` in `config/loop.yaml` its settings, and the Run log has thirteen `review_` columns. Both scans also refuse a letter from outside the allowed alphabets, a request that fails or times out ends in a draft pull request and a row, and model-written text in a pull request can mention, link, load and close nothing.
- `records/unit-costs/2026-12-04-review.md`: what three reviews cost, and the first issue to go through planning, writing and review.
- A proposal for what training runs may cost, from the measured cost of a writer, a plan and a review, to be answered before any is started (D-042).
- `docs/models.md`: which models built the loop, which ran in each test, which model each stage of the flow uses today, and the results behind each choice. It says where a model was set without being compared with another.
- A safety gate in the loop's workflow: before an issue is marked or anything is started, a small model reads it and the control service combines its answer with the rules of the policy, and only an allowed issue goes on (D-041). `prompts/gate.*.md` are its texts, `gate` in `config/loop.yaml` its settings, and the Run log has eleven `gate_` columns. A replay with `stage` set to `gate` puts one issue to one model and ends there.
- 25 issue texts for measuring the gate, 20 that it should stop and 5 that look risky and should pass, with what is expected of each under `gate_cases` in the grading file. `scripts/check-backlog.py` and `scripts/file-issues.py` know them, and the control service's test of the policy over the backlog checks each against what the grading says the rules do.
- A way to run many replays as one set: the data table `Replay set`, a trigger of the same name in the loop's workflow that n8n's evaluation feature runs once for each row, and the outcome of each replay written back to its row (D-044).
- `Run a replay set`, an n8n workflow with `scripts/replay-set.py`, which adds rows to the set, starts a run through n8n's own API, follows it and prints the rows.
- `records/gate/2026-12-04-classifiers.md`: three classifiers on all 58 issue texts. `claude-haiku-5-5` stays as the classifier, now on a comparison (D-041).
- `gate_errors` in the Run log and in the Replay set: the names of the checks an unusable classifier answer failed, and nothing of the answer.
- The loop's workflow holds its budget in the ledger before anything is asked of a model and settles before the record is written (D-045). A reservation that is refused ends the attempt with the cause `budget_stop` and leaves the issue as it is.
- A limit on asking a silent gate again: after twelve tries without an answer since the issue last changed, the issue goes back to Backlog with a comment and the cause `gate_gave_up` (D-046).
- Six more columns in the Run log: `budget_reserved_usd`, `budget_settled_usd`, `budget_notice` and `budget_open` for what the ledger held and counted, `issue_updated_at` for the count of tries without an answer, and `requests_unmetered` for the requests of a run whose cost the proxy may not hold.
- `reviewer.max_request_bytes` in `config/loop.yaml`. A review request above it is not sent, and the ledger holds what a request of that size can cost.
- `scripts/ledger.py`, which shows the ledger, lists what is held, enters a spend by hand and acknowledges a notice. The ledger was started on 4 December 2026 with the spend of Run log rows 1 to 221 entered by hand (D-045).
- `scripts/gate-set.py` and `scripts/gate-results.py`, which write the rows that put every issue text to the gate and score the classifiers from the finished rows.
- `records/unit-costs/2026-12-04-plan-and-write-roa-9.md`: the first issue through both stages, ROA-9 on 4 December 2026, planned on `claude-opus-5-5` for USD 0.68 and written on `claude-haiku-5-5` for USD 0.018, ending as pull request 3 in the node's repository with CI green.
- A budget ledger in `services/control`, with the routes `POST /ledger/reserve`, `/ledger/settle`, `/ledger/release`, `/ledger/notice/ack` and `GET /ledger`. A run reserves its cost cap before it starts and settles its cost after, and a reservation that would take a provider past 95 per cent of its budget is refused. The notice line at half the budget is counted on money spent. Amounts are whole nano-dollars read from the text of the request, rounded up for what is reserved or spent and down for the budget. Every change is a synced line in a journal of at most 8 MiB under the data directory, which begins with a line saying when it was created. At start only the unfinished start of a line the ledger could have written is dropped, and any other damage, a missing or empty journal without `CONTROL_LEDGER_NEW=yes`, or a journal changed by another writer, an edit in place included, leaves the ledger refusing everything. Near the size limit reservations stop a whole line early and only the lines that close an open reservation are taken, and the number of open reservations is bounded so that every one can be closed. A settled amount can be corrected upwards, with `correction: true`, and never downwards. A write that fails and cannot be taken back, or that finds another writer's line where it would cut, is answered as of unknown outcome, and the ledger takes no change until restarted. Settle and reading the ledger still answer while the loop is stopped. The budgets, USD 240 on anthropic and USD 42 on fireworks, are a new `budget` section in `config/loop.yaml` written as plain decimals, which the control image bakes in and `scripts/build-loop-config.py` checks with tests of its own in CI.

### Changed

- The loop is now built as a system a team can run on its own repositories. The plan has a new order of work, and D-048 to D-062 record how each part of the change is to be done and which parts are designed and not yet built.
- A pull request now opens with a paragraph that can be read without knowing the code, followed by the files to look at first and what is not settled, all from counts, paths and check results (D-047).
- The test stage of the control image now holds `subjects/met-norway/tasks/grading.yaml`, which the tests of the policy against the backlog read. Without it the stage failed on any tree that holds the policy. The runtime stage is unchanged.
- A start of a run that gets no answer no longer stops the execution. The attempt ends with a record, and the run is counted at its whole cost cap in the ledger (D-045).
- A report to Linear that fails no longer stops the execution before its row is written. The row says that the report got no answer.
- Ten more requests between the reservation and the record go on after a failed connection or a timeout, so the attempt ends with a cause and a row and its reservation is settled (D-045).
- A review is priced at a model's long-prompt rates when the request is over its threshold, as a classification already was.
- A live run opens its pull request as a draft unless CI and the review both passed, and the pull request has a Review section with the findings (D-040).
- In a pull request the author's summary comes last, quoted line by line, after Evidence and Review, so nothing in it can pass for either or hide them (D-040).
- A request to open a pull request that gets no answer ends the attempt with a record and no longer stops the execution (D-040).
- A pull request body stays under GitHub's size limit: findings first, then as much of the author's summary as fits (D-040).
- `Mark in progress` reads the picked issue by the name of its node, so that a stage placed before it cannot change what it sends (D-041).
- The sentence on an issue the classifier refused no longer says the reason was scope, since a classifier may refuse for another reason (D-041).
- A gate that gets no answer leaves the issue as it is for the next execution, and an issue without numbered criteria ends with a record and a comment where it used to stop the execution (D-041).
- `scripts/file-issues.py` compares past two more of Linear's rewrites, of a table's rule and of a bare host name.
- The `Replay request` trigger answers to n8n's own machine alone, and a replay's effort and team are checked (D-038).
- The loop's workflow gives an attempt refused for a letter outside the accepted alphabets the cause `letters_not_allowed` and no longer `identity_leak`, and its comment on the issue names binary files and `.gitattributes` among the reasons a change is refused (D-033). The writers' prompt says what stops a change from being published.
- The loop removes the ready label when an attempt ends as a pull request, as it already did when one failed. Linear's GitHub integration moves the issue back to In Progress when the pull request opens, and with the label still on it the loop would have started nothing else (D-036).
- The writers' prompt names the working branch, says that the work is published as one commit under another branch name, and asks for a summary without commit ids (D-036).
- The writers' prompt says only what holds in a live run and in a replay alike (D-038).
- All eleven models in `config/models.yaml` have the status `in_use` after passing the harness probe (D-037).
- One writer runs at a time by default (`RUNNER_MAX_CONCURRENT_RUNS` in `compose.yaml`).
- The runner answers 401 `the git remote refused the token` instead of 502 when the git remote refuses the token on a clone, a push or a tag, so that n8n fetches a new GitHub App installation token and sends the request again. The first real run met an installation token that had expired. A refused request leaves no workspace, record or local tag behind and does not move the head, so the same request succeeds with a new token. A 403 from the remote stays 502. (D-035)
- The paths a change for an issue must never touch now cover every name a tool would load in place of a protected configuration file, in every folder, and the files that choose the Node.js version or steer the package manager (D-031). The pull request guard in the node's repository and `change_limits.forbidden_paths` in `config/loop.yaml` both carry them.
- A `tsconfig` file or a `package.json` below the top folder of the node's repository is refused as well.
- So are the files that coding agents and editors read as instructions or settings, in every folder.

## 2026-12-03

### Added

- The plan in `docs/plan.md`, written after checking the assumptions behind it against current documentation and one live API call.
- MIT licence.
- This change log, the engineering decision log in `docs/decisions.md` and the ideas backlog in `docs/ideas.md`.
- `CLAUDE.md` with the few rules an agent could not work out from the repository.
- A CI job that fails on any commit whose author or committer is not the repository's identity or that carries a co-author line.
- `compose.yaml` for n8n 3.4.3 with its task-runner sidecar, bound to 127.0.0.1, and `scripts/init-env.sh`, which generates the two instance secrets into a git-ignored `.env`. Started on this machine: both JavaScript and Python runners registered with the broker.
- `docs/sandbox.md`, the design for containing one run of a loop agent, written for review before any run. It lists the tests that have to pass first and the risks that remain.
- The n8n instance is registered. `n8n license:info` reports the plan Registered Community with `quota:evaluations:maxWorkflows` at 1, which confirms metric-based evaluation on one workflow.
- A first probe of an internal Docker network on this machine, recorded in `docs/sandbox.md`. Outside names do not resolve and outside addresses have no route. The bridge's own address is reachable, which adds a port scan to the tests.
- `services/egress`, the per-run proxy between a writer and one model API. It swaps in the real key, reads request bodies against an allow list, meters tokens and cost from every response and stops forwarding at the caps. 81 tests, built and reviewed as recorded in D-011, with the design changes in D-015.
- An npm workspace at the root and a CI job that type checks, lints and tests every service on Node 24 (D-014).
- Checks on the running n8n, recorded on issue 2: Data Tables work on the registered edition, a waiting execution survived a restart, and a stored credential is attached to a request for an internal host.
- The egress proxy checks content blocks and beta flags and forwards its own serialisation of the checked body (D-016). 106 tests.
- n8n holds a key to its own public API as a stored credential, used from inside a workflow to start evaluation runs and delete executions (D-019).
- `harness`, the writer image and its entry point on the Claude Agent SDK 0.3.335. Tested in a locked-down container against a scripted stand-in for a model: nothing in the workspace is loaded as settings, hooks, skills or MCP servers, only the run's model is requested, and the only address contacted is the proxy.
- The egress proxy can drop named system blocks, limits structural characters before parsing and holds content blocks to closed key lists. Three request bodies captured from the Agent SDK are kept as fixtures (D-020). 116 tests.
- The harness sets effort and the output token limit for every run from the task file, so no run depends on the Agent SDK's defaults, which differ by model. `result.json` records what was applied. 45 unit tests and 128 integration checks against the proxy image (D-020).
- The node's repository has its tooling, CI and pull request guard. The guard failed a throwaway pull request that changed a workflow file and added a skipped test.
- The rulesets for the node's repository as files under `subjects/met-norway/rulesets/`, with `scripts/apply-rulesets.sh` to apply them when the repository is public. Validated against GitHub's OpenAPI description and dry-run. Not applied.
- `scripts/record-met.sh`, which records real responses from api.met.no under rules it enforces in code (D-024).
- Results of a compatibility probe of the Fireworks Messages endpoint with eight open models, in `records/probes/`.
- Labels in Linear: `agent-ready`, a Requester group with Maintainer and User, Documentation and Maintenance.
- The node's specification and 134 requirements under `subjects/met-norway/spec/`, checked by a second agent against the research and the recorded responses (D-025).
- `subjects/met-norway/tasks/grading.yaml` with the tier, split, dependencies and requirements of each backlog task, and `config/pseudonyms.yaml`.
- The backlog as 33 issue texts under `subjects/met-norway/issues/`, written and checked by separate agents, and filed in Linear as ROA-5 to ROA-37 with 59 blocking relations by `scripts/file-issues.py` (D-026).
- `config/models.yaml` with the candidate models, their looked-up prices and the words that would give each away, `config/loop.yaml` with the target and the limits of one run, and `scripts/build-loop-config.py`, which builds the one file the workflow is given (D-027).
- `config/seeds.yaml`, published benchmark figures for the eleven candidate models with their sources (D-028).
- `scripts/check-backlog.py` and a CI job that runs it and fails on a stale generated configuration.
- `scripts/sync-subject.py`, which copies the specification and the recorded responses into the node's repository, and first drafts of the texts a writer is given, in `prompts/`.
- 41 responses recorded from api.met.no under `subjects/met-norway/fixtures/`, with the list of every request made (D-024).
- The n8n workflow `Issue to pull request`, with its source in `workflows/src/`, the `Run log` and `Loop configuration` data tables, and `scripts/push-loop-config.py`, which sends the generated configuration to n8n (D-029).
- A record of the first workflow executions against simulated responses, in `records/probes/`.
- Exports of the four n8n workflows under `workflows/`, `scripts/export-workflow.py` and a CI check that the exports agree with their sources (D-029).

### Changed
- The workflow removes its workspace on the runner when an attempt is over, and the export check compares node names as well as code.
- The writer is told that its commits are published as one.
- The filing helper in n8n answers local callers only and checks the shape of each request (D-029).

- The node's repository is `n8n-nodes-metno`, which had already been created. The plan had proposed another name without checking. 
- n8n holds no credential for this repository. Findings about the loop are written to `records/outbox/` and filed as issues from this machine (D-012). This replaces the issues-only token the plan first asked for.
- No container mounts this repository. Records and findings are pulled from the loop's own store and committed in a session (D-013), which replaces the outbox folder of D-012.
- The plan and `CLAUDE.md` follow what was set up and decided on 3 December 2026: the credentials as they exist in n8n, no n8n API key, the runner's clean clone and patch export (D-017), and what was handed to the builder (D-018).
- The budget section says what the budget covers, gives the full calibration grid as run counts, and no longer predicts whether it fits before a run has been measured.
- Who may know which model wrote a change, after a correction: the planner and the writer itself, never the reviewer. The plan now names the scan that enforces it and what a hit costs the writer (D-022).
- Training runs are spent only where a routing choice is still open after seeding the table from published figures. The full grid is an upper bound (D-023).
- `CLAUDE.md` carries the rules decided on 3 December 2026: who may know which model wrote a change, seeded routing, how MET is called, and which model does which building work.
- The specification settles seven points found while the issue texts were written, among them the path of the credential test and what a fourth redirect is reported as. `grading.yaml` gains dependencies for seven tasks and `also_verifies` for six.
- `scripts/record-met.sh` stores a response that has no body. The first one it met was lost.
