# agentic-lab

A loop that turns a Linear issue into a reviewed pull request in another repository, and an evaluation of which model should do which stage. Since 4 December 2026 it is built as a system a team can run on its own repositories, and no longer as a demonstration (D-048 to D-062). `docs/plan.md` has the design and the order of work.

## Three layers

You build the loop. The loop's agents build the node, in `n8n-nodes-metno`. You also write what the loop works from, under `subjects/`. Do not write the node's implementation, even where that would be quicker, because the project measures what the loop's agents can do.

Loop work is a GitHub issue here. Node work is a Linear issue.

## What the loop's agents may read

The node's repository, its Linear issues, branch names, labels, commit messages and every prompt the workflow sends are read by the loop's agents. Keep the words evaluation, calibration, canary, replay and demo, and any link to this repository, out of all of them. The agents are told nothing false. The measurement is simply left out.

## Who knows which model wrote a change

Each writer commits in the node's repository under a pseudonym from `config/pseudonyms.yaml`. The planning and routing stage works with real model names. A writer knows its own model and sees other writers only by pseudonym. The reviewer must never learn it (D-022).

This is enforced by checks and not by instructions. The names to scan for are generated from `config/models.yaml`. The runner scans commits, diff and the writer's summary before pushing, the workflow scans the branch name and the pull request text through the runner's `identity-scan` route, and the review request is built from an allow list and scanned before it is sent. Nothing from planning that names the writer's model may reach the review step: no route, no routing table, no run log row. A hit ends the attempt with the cause `identity_leak` and counts against the writer.

## The subject and the backlog

The specification, the recorded responses and the issue texts have their originals under `subjects/met-norway/`. Change them there, never in Linear or in the node's repository. Then run `scripts/check-backlog.py`, file the change with `scripts/file-issues.py` and copy documents and recordings with `scripts/sync-subject.py`. The filing script needs the n8n workflow `File backlog issues in Linear` published for as long as it runs. Unpublish it afterwards.

Any text an issue or the specification makes the node show has to pass the node's own `npm run lint`, because the frozen tests assert it exactly and a writer cannot meet both. An action label is in sentence case with no capital after the first word other than a word in capitals such as ID, and ASCII letters and digits only, with no comma, hyphen, apostrophe or letter such as ø. A word in capitals is left out before the comparison, so when it leads the label the capital moves to the next word, and "ID of an alert" fails. `scripts/check-backlog.py` checks every label in section 2, in a column `action` of an issue's table and in a quoted text after "action" or "action label" in a step or in prose (D-102). Display names and option names are in title case, and descriptions follow the description rules of `eslint-plugin-n8n-nodes-base`. Try a new display name, option name or description in a throwaway copy of the node with the lint before filing it.

`subjects/met-norway/tasks/grading.yaml` and the backlog ids in it (s01, m03 and so on) never leave this repository. Linear and the node's repository know an issue only by its key.

`config/models.yaml` and `config/pseudonyms.yaml` are the source of prices, pseudonyms and identity terms. After changing either, run `scripts/build-loop-config.py`. CI fails on a stale `config/generated/loop-config.json`.

The texts the loop gives its agents are in `prompts/`. Every statement in them about the agent's environment has to be true of the container the runner starts. It also has to hold in a live run and in a replay alike, so a prompt says what happens to a change that is published and never that this one will be (D-038).

The generated file reaches n8n through `scripts/push-loop-config.py`, which needs the n8n workflow `Store loop configuration` published while it runs. A run log row carries the hash of the configuration that produced it.

## Commits

One identity makes every commit, issue and pull request here, with no co-author line and no generated-by footer. CI enforces this.

Merge locally and push. A commit made on GitHub by the repository's own account, with the merge button or the web editor, is accepted too (D-088, D-134): it has GitHub as committer and the root commit's address as author, and `scripts/check-identity.sh` lets exactly that shape through. Any other commit with GitHub as committer fails CI.

Changes to `policy/` and to the routing rules in `config/routing.yaml` are opened as pull requests and merged by hand, never by an agent. The same holds for a repository's own policy file, `.github/agent-policy.yaml` (D-049). Everything else you may merge once CI is green.

## Public text

The README, issues, commit messages, pull requests and documents, here and in the node's repository, are in plain UK English with no em dashes and no semicolons. The two subsections "Why not Claude Code?" and "A recreation" under the README's "The problem it solves" are in the first person, by choice, and stay so. Everywhere else the text is impersonal. The README is written to be read once the work is finished, so it carries no remark about what is not yet done. That belongs in the plan, the results page and the decision records. They do not quote the private brief. Every number comes from a run that happened, with the model id and the date. A part that is designed and not yet run is described as that.

The descriptive text here answers, in this order, what a reader asks of a loop of this kind: the problem it solves for an engineering team, what the agent may do and what is closed to it, how the loop meets the engineering workflow from the tracker to the merged change, the controls and where a person reviews or decides, how usefulness is measured, how safety is measured, how widely it is used, and what failed and what was learnt. The README gives each a short answer with a link to its evidence. Keep that order in new and revised text under `docs/`, on the results page and in the closing paragraph of a record. Do not say where the order comes from. It does not apply to the node's repository or to anything the loop's agents read.

## Records

The repository's decision record is `docs/decisions.md`. There is no `docs/adr/`.

Write to `CHANGELOG.md` and `docs/decisions.md` as part of the change they describe. Put ideas that will not be done now in `docs/ideas.md`.

`docs/models.md` is the record of which models were used, in the tests and in the flow, and of the results that decided each choice. Change it in the same commit as any change of a stage's model, any new comparison between models and any new record under `records/` that bears on a choice. A model that was set without a comparison is described as that.

`docs/results.md` is generated by `npm run results` from files under `records/` and is never edited by hand (D-058). `records/controls/` records every control an independent reviewer was set to break. Change it in the same commit as a fix that follows such a review, and mark a field nobody wrote down at the time as not recorded (D-060).

## The running n8n

Build and read through n8n's MCP server. The stored credentials are `GitHub App account`, `Anthropic account`, `Bearer Auth account` (the Fireworks key), `Linear account` and `n8n account` (a key to n8n's own public API). The MCP server leaves HTTP Request nodes without credentials when it creates a workflow. Set them with a separate `setNodeCredential` operation. A source names each node's credential with `newCredential('<name>')` and the workflow's settings as the third argument of `workflow()`, and `scripts/check-workflows.mjs` compares both with the export (D-094).

The MCP server cannot start an evaluation run or delete an execution. A small workflow that calls `http://localhost:5678/api/v1` with the `n8n account` credential does it, and the key stays inside n8n. `Run a replay set` is that workflow for evaluation runs.

Do not read execution data of a workflow that calls GitHub. n8n returns the stored response of every HTTP Request node with an execution, whichever nodes were asked for, and GitHub's repository object carries a short-lived token. Read an execution's status only, and read what the loop did from the `Run log` data table. The exception is a test run in which every HTTP Request node had a simulated answer, because nothing real is stored.

`scripts/probe-writer.py <model id>` runs one short task on one model through the workflow `Probe a writer` and pushes nothing (D-034). Its rows in the Run log have the source `probe`.

An issue is planned in one execution and written in a later one, and the tag `tests/<issue-key>/v<n>` in the node's repository is what tells the two apart (D-039). A tag counts as agreed tests only with the Run log's row of the planning that made the commit it points at, and an attempt from any other tag ends with `tests_not_agreed` before the gate. A live attempt takes the newest tag, and a replay of a write or a review the newest version a planning agreed (D-161). The planner's commits carry the name in `planner.author` in `config/loop.yaml`, never a model's pseudonym.

A pull request of the loop that stops merging with the default branch is brought up to date by a stage of its own, `update` (D-063). Before it takes an issue, each execution of a live run lists the loop's open pull requests: those the account in `target.app_login` opened and the Run log has the opening row for. It hands at most one issue whose pull request no longer merges back to Todo with the ready label, and never twice for the same pair of heads, which the update rows of the Run log hold. After a failed update it hands nothing back until the pull request's head has changed. A hand-back's row is written before Linear is asked, and an update's row before its report, and a Run log that does not take either stops the execution. A hand-back asks for the label and the move to Todo first, and comments only once Linear has confirmed both. One that stops after three tries writes the notice `hand_back_stopped`, or the next look does when the third try ended before the notice. Such an issue is taken first and passes the gate like any other. The runner then merges the default branch into the pull request's branch. A clean merge is checked and pushed with no model asked beyond the gate. A conflict is settled by the writer's model with `prompts/writer.settle.*.md`, then checked, reviewed and pushed. CI is awaited after the push, which only ever moves the branch forward. Nothing of the pull request's own text reaches a model. A writer from a tests tag starts from the default branch merged into the tag, and a replay from the tag as it was. The merge commits' author, the files the append-only rule may settle and the limit on open pull requests are `merge` in `config/loop.yaml`.

A writer's attempt whose check fails on a clean copy, or whose change a review fails, sends the issue back to Todo with its ready label while its `attempt` is below `attempts.max` in `config/loop.yaml`, and the next writer is told what the check printed or what the review found, quoted from the Run log. It is never given `review_next_attempt`, which is a judgement about who should write and not a request. Every attempt starts again from the agreed tests and never builds on a branch an earlier one left, so the runner judges each change whole. A branch that a failed review left stays on GitHub without a pull request, and a writer never takes a name an earlier attempt at the issue may have pushed, under any tests: it takes the issue's branch name when free, and otherwise the name with the first free number. The check's output comes from code a writer wrote: it is made plain, scanned for names and kept in `verify_output`, and it goes nowhere but the next writer's task. At the cap the issue goes back to Backlog without the label, and an issue that is ready again after that ends as `attempts_used` before anything is held, whatever its label says. The row of an attempt that sends the issue round is written before Linear is told, since it is what counts the attempt. No workspace is made and no planner or writer started unless Linear's answer to the mark shows the issue In Progress, and otherwise the attempt ends as `mark_not_taken`. A writer starts only from a workspace at the commit of its agreed tests (`workspace_not_at_tests`). A note of an earlier attempt reaches a writer only as the text the runner's scan read and found clean in `Scan the earlier notes`, and otherwise in its unshown form.

A change that passed its checks is reviewed in one request to the model's API, in a live run and in a replay alike (D-040). The node `Compose the review` is the allow list of what a reviewer sees. Add nothing to it that comes from routing or from a row of an attempt, and keep both scans, of the request and of the verdict.

Text a model wrote reaches a pull request only through `inert` in `Compose pull request`, with one exception: the writer's sketch, which goes in as a code block in a fence it cannot close, refused with a hidden character or another issue's key (D-091). The rest of the author's summary stays the last section, quoted, so it cannot pass for Evidence or Review.

An issue passes the safety gate before it is marked or anything is started, in each execution (D-041). The classifier's own sentence never leaves the control service, and no model output goes into the comment on a stopped issue. The issue files with ids c01 to c24 and b01 to b05 are cases for measuring the gate. They are filed in Linear like the rest and must never get the ready label. A replay with `stage` set to `gate` puts one issue to the model it names and ends with the gate's answer. A gate that gives no answer leaves the issue ready, and after `gate.tries_without_answer` such tries since the issue last changed it goes back to Backlog (D-046). A later execution of the loop that would put the very same question to the classifier, under the same policy, to a control service with the same `service_sha256` and within `gate.reuse_hours`, reuses its earlier allow once `/gate/rules` has allowed the issue again, and its row names the row that asked in `gate_reused_from`. A hold, a refusal and a reused answer are never reused, and replays and the weekly checks always ask.

When the gate's classifier holds an issue for a person, a person can release that hold by putting the Linear label `Release the hold` on the issue with the ready label and moving it to Todo (D-079). That label is put on only by a person, by hand in Linear's app, after reading the issue. No session and no script puts it on, through a connector or with any key, since Linear records such a change under the person's account and the loop would take it as that person's release.

The loop is stopped and started from the form `Stop or start the loop` on its canvas, or with `scripts/loop-switch.py` when n8n does not answer, and an execution that finds it stopped ends without a row (D-061). The data table `Notices` holds one row for each stop, start, pass of the weekly checks, failed execution and fault of the loop. Read it at the start of a session, beside the ledger, and file what it holds with `scripts/file-findings.py` (D-147). Nothing can be deleted from it, so a drill is entered by hand with the event `drill` and a sentence that says it was one. `docs/runbook.md` says what to do on each event. Change it with any change to what the loop does when it stops or fails.

`Weekly safety checks` stays published and asks every hour whether a pass of the gate cases is due (D-059). A pass starts a run of the whole `Replay set`, and it holds off while the set has rows without an outcome. So add rows and start their run in one go, and do not start a set by hand in the two minutes a pass takes. `When the loop fails` stays published too, because n8n refuses an unpublished workflow as the one to start on a failure. That setting is not in the exports. Set it again after an import.

A replay runs one issue on one model down the loop's own path and leaves nothing on GitHub or in Linear (D-038). Start it through MCP with the trigger `Replay request` and a body that holds `issue_key` and `model`, and optionally `effort` and `cost_cap_usd`. Its row in the Run log has the source `replay`.

Every execution reserves the most it can spend in the control service's ledger before the gate and settles after its record is built, before anything is said in Linear (D-043, D-045). `Plan the spend` works out what is held and `Close the budget` what each part is settled with: a part that may have been billed counts with all that was held for it. A new stage that spends needs a part in both, and a new request to a model's API needs a limit on its size, since the hold is worked out from that. Read `budget_notice` and `budget_open` in the Run log and `scripts/ledger.py show` at the start of a session and after every set of replays. Report a crossed notice line in the session before acknowledging it in the ledger, and settle by hand what a stopped execution left held. Never press Retry on a stopped execution in n8n, because it would spend under a reservation that is already used.

A run is held under a reservation of its own, marked in the ledger as a run's, and the runner takes the run's cost cap from it (D-064). The body that starts a run names the reservation and carries no cost cap. The runner asks the ledger at the start and again before it arms the proxy, so a reservation that is released by hand ends its run. `Probe a writer` holds and settles its own cap the same way. Each provider also has a budget for the calendar month, and a refusal by that line has the cause `budget_month` and writes one notice for each provider and month.

Many replays are run as a set (D-044). The data table `Replay set` holds one request to a row, and n8n's evaluation feature runs the loop's workflow once for each row without an outcome, one after another, through the trigger `Replay set`. `scripts/replay-set.py` adds rows from a file, starts a run, waits for it and prints the rows of the set or of the Run log, and needs the n8n workflow `Run a replay set` published while it runs. `scripts/gate-set.py` writes the rows that put every issue text to the gate, and `scripts/gate-results.py` scores them. Rows and what was expected of them stay in n8n and under `records/`.

The loop is the workflow `Issue to pull request`. Its source is `workflows/src/issue-to-pull-request.js`. Change the file and the workflow together, then export it with `scripts/export-workflow.py`, which needs the n8n workflow `Export a workflow` published while it runs. The helper workflows are exported the same way. The helpers that Code nodes share (`cut`, `ran`, `inert`, `plainInert`, `shown`, `clean`, `keysInert`, `plainName` and the words for a weakened check) are in `workflows/src/lib/text.js`, once each. A node names one with a line `// text.js: <name>` or `// text.js: <name> as <local name>`, never a copy, and the build writes it out in its place (D-089). A new helper needs a row in `NEEDS` at the end of the module, which says what names the node has to declare and which helpers it has to name, and the build refuses a node that lacks them. What goes to n8n through MCP is the source with its helpers written out, which `node workflows/build/inline.mjs <source>` prints. `workflows/build/graph.mjs` builds a source into its graph, every node with its type, version, parameters and settings and every connection, and `node scripts/check-workflows.mjs` compares each export with that graph in full, in CI and after every export. It ignores only the fields it names with their reasons, such as the ids n8n gives nodes. Run it after every export: a `\u2028` escape sent through MCP was stored as the character itself, and only the comparison showed it. Write such characters as numbers with `String.fromCharCode`. The check also fails on a four-digit `\u` escape at U+00A0 or above in the code of a Code node, and on U+2028 or U+2029 as a character there, because such an escape reaches n8n as the character and U+2028 or U+2029 inside a regular expression literal ends the line, so a regular expression with the `u` flag names such a character in the brace form `\u{2028}`.

Every node of `Issue to pull request` and of `Weekly safety checks` has a place in a lane, set in the table `BANDS` at the top of its source (D-062). A new node needs a row there, or the source does not load and the tests fail. After an export run `scripts/draw-canvas.py`, which draws `docs/canvas/` from the exports. CI checks both. n8n's node groups are not used: a group may have one way in and one way out, and most stages leave for the record from several nodes.

The code inside the Code nodes has tests under `workflows/test/`, run with `node --test "workflows/test/*.test.mjs"` (a glob, since Node does not take the directory). `lib.mjs` there takes a node's code from the built graph by name and runs it with made-up inputs, and a test of the wiring asks the built graph for an edge from a node's given output, a parameter or an expression, never the source's text. A change to the logic of a Code node comes with a case, and a defect found by a review comes with the case that reproduces it. These tests do not run the wiring between nodes, which is tried in n8n with `test_workflow` and simulated answers.

`Report found work` stays published too, and files in Linear what a writer noted outside its issue, with the label `Found in other work` alone (D-147). A found issue never gets the ready label before its original is written under `subjects/` and it is adopted under its key, as the runbook says.

`Weekly safety checks` and `When the loop fails` stay published. After a change to either, publish it again, since n8n goes on running the last published version. A dataTable or HTTP node runs once for each item it is given, so a read placed after a node that gives many items needs `executeOnce`. A pass of the checks is counted from the set and the run log together, and the stop comes before any write (D-059). Do not put a table write between the score and the stop.

## The loop's services

`scripts/build-images.sh` builds the harness, egress, runner and verify images, and `docker compose up -d socket-proxy runner` starts the runner. The runner's image holds `config/generated/loop-config.json` as its table of models, prices and providers, so build it again after `scripts/build-loop-config.py` has changed that file. A run on a model the table lacks is refused. n8n reaches it as `http://runner-api:8090` and the control service as `http://control-api:8091`. The control image bakes in `policy/policy.yaml`, so it builds only from a tree that holds the policy.

Runs go at most two at a time, which is the default in `compose.yaml` (`CONTROL_RUNS_AT_ONCE`, the most executions of the loop that hold a run slot at once, D-152, D-155). The runner's `RUNNER_MAX_CONCURRENT_RUNS` is one above it, and that place is for a probe or a recording. `scripts/stop-all.sh` stops every run.

A writer's prompt has to say what stops a change from being published. When the runner gains or loses such a rule, change `prompts/writer.system.md` with it.

## What has been delegated

Decisions are delegated. Decide, and write the decision to `docs/decisions.md`. That covers design choices, the node repository's development dependencies, recording MET responses (no fixed count, spaced out so the client is not flagged) and everything in Linear, the ready label included.

A subagent that reports a refused permission does not get the action done for it by the main session. Report it in the session instead.

Not delegated: publishing to npm, making either repository public, going past the budgets in `docs/plan.md`, starting the calibration grid before the measured cost per run has been seen, and spending on planted faults before the proposal in `docs/planted-faults.md` has an answer.

## Routing and training

The routing table starts from published figures in `config/seeds.yaml`, each with its source and the date it was read. Training runs go only to cells where the rule for changing a default is still open, cheapest writer first, and stop when it is decided (D-023). Seeds are never reported as results.

In shadow mode the loop asks the router once, in `Ask the router`, before `Plan the spend`, and `Build the record` is the only node that reads the answer (D-145). The route columns of the Run log name models, so they never reach a prompt, the review, a pull request or Linear. A takeover copies them from the handover row and asks nothing.

## MET Norway

api.met.no is already used in other work and its terms are familiar, and recording goes ahead on that basis. Requests to it go through `scripts/record-met.sh` and nothing else, because the script enforces the spacing, the four decimals, no redirects and a stop on 403, 429 or a server fault. The contact in the User-Agent comes from `MET_CONTACT` at run time and is never written to a file. Getting this client blocked would hurt that other work.

## Models for building

Planning and review in the main session. Design work and anything guarding a boundary goes to Claude Opus 5.5 subagents with the model set explicitly. Mechanical work from a clear brief (configuration, scripts, fixtures) goes to Claude Sonnet 5.5 or Haiku 5.5. `docs/decisions.md` D-011 records what was used and how it went.

## Secrets

No key or token is typed, pasted or printed in a session. Credentials live in n8n's credential store and are referred to by name.

## Done

A change is done when CI is green, the change log has its line, and any decision it embodies is in the decision log.

From the root: `npm run typecheck`, `npm run lint`, `npm test`. The machine has Node 22 and the services run on Node 24, so the run that counts for a service is its image's test stage, for example `docker build -f services/egress/Dockerfile --target test .`

Code that guards a boundary is reviewed before merging by a subagent that gets the code and the properties to break, and not the builder's report.
