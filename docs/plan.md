# Plan

This repository holds a loop that turns an issue into a reviewed change with evidence a person can act on, under a written safety policy, with measurement that shows which model should do which stage. n8n orchestrates it. The loop's agents build a real package in a repository of their own: an n8n community node for the MET Norway Weather API.

Three layers stay apart.

- Claude Code builds the loop. That work is tracked as GitHub issues here.
- The loop's agents build the node. That work is tracked as Linear issues.
- Claude Code also writes what the loop works from: the node's specification, its graded backlog and its recorded API responses. It never writes the node's implementation.

Nothing the loop's agents can read mentions that their runs are measured. This repository is the only place where evaluation, calibration, replays and canary tasks are named, and the agents cannot reach it.

This is a demonstration and not a production system.

## What was checked before planning

Read on 3 December 2026 from current documentation, from source, and from one live API call.

| Starting assumption | Finding | Consequence |
|---|---|---|
| Rulesets may work on private repositories on GitHub Free | Refused. A request for the rulesets of this repository returned 403 "Upgrade to GitHub Pro or make this repository public". Branch protection, code owner review, auto-merge and secret scanning are public-only on Free as well | The node's repository stays free and private. While private, enforcement rests on credential isolation, CI and the workflow. Rulesets are kept as files and applied by a script on the day the repository goes public |
| A pull request opened with a personal token shows its owner as author | True, and an author cannot approve their own pull request. Fine-grained tokens cannot read check runs. A token that can push can also merge | The loop acts through a GitHub App. n8n 3.4 has a built-in credential for one |
| n8n 2.x | Stable is 3.4.3. Its MCP server builds workflows as SDK code, each workflow needs MCP access enabled, and credentials on HTTP Request nodes are attached explicitly | Pin `docker.n8n.io/n8nio/n8n:3.4.3` with the matching runners sidecar, since the internal runner mode is deprecated in 3.0 |
| The registered Community edition scores one workflow | Confirmed. One evaluation and one Evaluation Trigger per workflow, other triggers allowed, one evaluation run at a time | One workflow with one dataset table whose rows carry the setup. Runs are sequential, so a full calibration takes many hours |
| A schedule must be able to start a calibration | `POST /api/v1/workflows/{id}/test-runs` exists in the 3.4.3 source with scope `testRun:create`. It is not on a documentation page | The model check starts calibration through this endpoint with the stored `n8n account` credential, once it is confirmed on the running instance |
| The Linear trigger may need an inbound address | It registers a webhook, which cannot reach an n8n bound to localhost | Poll Linear on a schedule |
| The Agent SDK loads nothing from a repository until `settingSources` is set | Contradicted. Leaving it out loads user, project and local settings, including repository hooks and permission rules | The harness passes `settingSources: []` and `strictMcpConfig: true` and injects the writer instructions itself, so what a writer loads is known by construction |
| The Agent SDK can be pointed at Fireworks | Fireworks documents it for Claude Code and the Agent SDK. Its endpoint has no token counting, and the harness then falls back to an estimate without an error | One harness for every writer is feasible. How well each open model handles the harness's tool calls is unmeasured and is probed in step 1 |
| The harness reports cost | Its figure is a local estimate from a bundled price table and is unknown for model ids it does not recognise. Its budget cap can overshoot. It has no wall-clock limit | Cost is metered at the egress proxy from each response's usage and from prices in configuration. The runner enforces time by stopping the container |
| The model listing APIs return what a model check needs | Anthropic returns release date, lifecycle stage, deprecation and retirement dates, and no prices. Fireworks returns creation time, deprecation date and capability flags, and no prices | Prices live in `config/models.yaml` with the date they were read |
| Open-weights models are the cheap writers | Claude Haiku 5.5 costs USD 0.10 in and 0.50 out per million tokens, below almost every open model on Fireworks. GLM 5.3 Flash is 0.15 and 0.50, DeepSeek V4.1 Flash 0.30 and 1.20, GLM 5.3 1.40 and 4.40, Kimi K3 3.00 and 15.00 | An open model has to earn its place on pass rate, because few win on price |
| MET Norway's terms | Last revised 5 November 2026. No key. Every request carries a User-Agent with an application name and contact details, and generic ones are answered with 403. At most 20 requests a second per application in total. Honour `Expires` and ask again with `If-Modified-Since`. At most four decimals in coordinates, and newer products answer five or more with 403. HTTPS only. Status 203 marks a deprecated or beta product and has to be surfaced. The word "Yr" may not appear in a service name. Data is under CC BY 4.0 and NLOD 2.0 with the credit "Data from MET Norway" | All of it goes into the specification and the issues |
| n8n's rules for verified community nodes | Name starts with `n8n-nodes-`, keyword `n8n-community-node-package`, MIT, TypeScript, no runtime dependencies, no access to environment variables or the file system, English only, published from a GitHub Action with a provenance statement, Node 24, the community-nodes lint and the package scan must pass. Triggers are written in the programmatic style. The official scaffold ships no test runner | The specification carries these. Caching state has to use n8n's own static data. A test runner is part of the bootstrap |
| No n8n node exists for this API | None found on npm for MET, metno or Yr. The names `n8n-nodes-metno` and `n8n-nodes-met-norway` are both free | The owner's repository is `n8n-nodes-metno`, and the package takes the same name |

Checked on the running instance on 3 December 2026, with the details on issue 2: the registration gives the plan Registered Community with evaluation on one workflow, Data Tables work, a waiting execution survived a restart of n8n, and n8n attaches a stored credential to a request for an internal host. The MCP server covers building workflows, reading executions and running a workflow. It has no tool that starts an evaluation run or deletes an execution. For those, n8n holds a key to its own public API as a stored credential, `n8n account`, and a workflow inside n8n makes the call. The key is not given to the builder's commands. A list call and a delete call through it succeeded on 3 December 2026. The call that starts an evaluation run has not been tried yet.

## Architecture

```
 agentic-lab (private, the loop)                          n8n-nodes-metno (private, the subject)

 n8n 3.4.3   one workflow, two triggers                   GitHub App: branches, pull requests, checks
   |         every credential lives here       ------------------------------------------------------>
   |
   +--> control   policy rules, schemas, router,          Linear: issues, comments, links
   |              run log, evidence. No secrets.     <----------------------------------------------->
   |
   +--> runner    workspaces, containers, push
   |      |
   |      +--> writer container --> egress proxy --> api.anthropic.com or api.fireworks.ai, nothing else
   |
   +--> Anthropic API (review), Fireworks (gate classifier)
```

Compose runs four long-lived services, and the runner starts short-lived containers.

- **n8n** with its task-runner sidecar, bound to 127.0.0.1. It holds every credential.
- **control**, a TypeScript HTTP service with no secrets and no Docker access. It holds the logic that has to be deterministic and tested: policy rules, JSON Schema validation of every model decision, path and diff checks, automatic-merge eligibility, router arithmetic, the run log and routing table, the budget ledger, evidence rendering and the stop switch.
- **runner**, a TypeScript HTTP service that reaches Docker through a socket proxy limited to container and network calls. It prepares workspaces, starts sandbox containers, verifies and pushes.
- **egress proxy**, one instance per run on a network created for that run.

n8n stays the visible orchestrator. The deterministic logic sits in `control` because it needs unit tests, and because n8n 3.0 stops a Code node task after 60 seconds.

## Sandbox design

The design is written out in `docs/sandbox.md`, with the results of the checks made so far. The owner has left its open decisions to the builder. Its isolation tests have to pass before the first run with a real model. One run is one container from one image, whichever model writes.

**Workspace.** The runner keeps a clean clone of the node's repository that no agent touches, and the writer works on a copy of it. Dependencies are installed once for each lockfile, with registry access and with install scripts disabled, and a writer's container has no registry access. A change to the dependency manifest or the lockfile is refused when the commits are inspected and goes to a person.

**No GitHub credential in the sandbox.** The writer commits locally. After it exits, a container with no network exports its commits as patches. The runner applies them to the clean clone, checks them against the policy (paths touched, size, author fields, no model identifiers) and pushes exactly one branch from there. The runner never runs git inside a directory that a writer has written to, because a repository's own configuration can make git run commands. A writer cannot push anywhere else, cannot merge, and cannot read anything on GitHub.

**Network.** The container sits on an internal Docker network whose only other member is that run's egress proxy. The proxy forwards to one upstream, chosen for the run. There is no DNS, no other host, and no route to n8n, to the control service or to this repository. The proxy also reads every request against allow lists of fields, tools, content blocks and beta flags, so that a writer cannot have the model provider fetch an address, run code or reach another server on its behalf (D-015, D-016).

**Model key.** The writer holds a placeholder. n8n sends the real key as the authentication header of its request to the runner, the runner hands it in memory to that run's proxy, and the proxy adds it to upstream requests. Nothing is written to disk, and no key exists outside n8n's credential store. This path was tested on 3 December 2026. Each credential in n8n has a setting for the hosts it may be sent to, which the owner narrows to the provider and the runner.

**Hardening.** Non-root user, all capabilities dropped, `no-new-privileges`, read-only root file system, a temporary home directory, and limits on memory, CPU and process count. This follows Anthropic's guidance on deploying the Agent SDK securely.

**Harness.** `@anthropic-ai/claude-agent-sdk`, pinned. Its version and the bundled Claude Code version go into every run log row. Settings: `settingSources: []`, `strictMcpConfig: true`, permission mode `dontAsk` with an explicit tool list (read, edit, write, search, shell), no web tools and no subagents. The system prompt is this project's own text, identical for every writer, and it does not claim that the model is Claude. The writer instructions are read from the base commit of the node's repository and appended by the harness. Commit attribution lines are off.

**Limits.** Turns are capped in the harness. Cost, the number of requests and the number of requests in flight are capped at the proxy, which stops forwarding when a cap is reached. The cost cap can be passed by at most one response for each request in flight, and the overshoot is reported. Time is capped by the runner, which stops the container. One command stops every run and unpublishes the workflow.

Planner runs use the same container with a planner role. A review is a single API call from n8n and needs no sandbox.

## Identity

Every commit, issue and pull request in this repository is made under one identity. CI fails on any commit whose author or committer differs from it or that carries a co-author line. Merges are made locally and pushed, because a merge made by GitHub records GitHub as the committer.

In the node's repository the loop acts through the GitHub App, so pull requests show the app as author and the owner can approve them. Each model has one pseudonym for the whole project, a name that reads like a person's, used as author and committer on its commits and named in the pull request text. Its address is under `.invalid`, a reserved domain that cannot belong to anyone. The mapping from pseudonym to model is `config/pseudonyms.yaml` here and nowhere else until release.

Who knows which model wrote a change is settled in D-022. The planning and routing stage works with real model names, and the workflow turns the chosen model into its pseudonym when it starts the writer. A writer knows its own model, because the API and the harness tell it, and sees every other writer only by pseudonym. The reviewer sees the pseudonym and nothing else about the author.

A writer can therefore leak its model, and checks close that path. Attribution lines are switched off in the harness. Before a change reaches the reviewer, a deterministic scan looks for the names of the configured writer models and their vendors in the commit messages, the author fields, the paths and added lines of the diff, the branch name, the writer's summary and the pull request text. The list of names is generated from `config/models.yaml`, so a model is covered on the day it is added. On a hit the branch is not pushed, no review takes place, the attempt is logged with the cause `identity_leak` and counted as a failed attempt for that writer, and the issue returns to the queue for a new attempt from the base commit. The scan finds configured names and not a paraphrase.

n8n's built-in App credential issues one-hour tokens with the app's full permission set. Narrowing a token to one stage would need a hand-written token exchange, which is left out and listed in the ideas backlog.

## The workflow

One workflow, two triggers, eight lanes from left to right. A sticky note labels each lane, and colour marks the kind of step: automated, decided by a rule or a person, or evaluation. About fifty nodes with plain English names.

| Lane | Steps |
|---|---|
| Intake | Check Linear on a schedule. Evaluation Trigger. Read the issue and its context. Keep a copy of the issue text. Draft a raw request into an issue and wait for a person to confirm it. Readiness check, which sends a weak issue back with its reasons in plain words |
| Safety gate | Apply the policy rules. Classify the task with a small open model, as JSON checked against a schema. Combine the two. Allow, refuse or send to a person, and record why |
| Plan and route | Prepare a workspace. Plan the change and write the tests, in the sandbox, with the strongest model. Validate the plan and the mapping from each acceptance criterion to a named test. Commit the tests and tag them. Choose the writer and the effort level from the routing table |
| Sandboxed run | Run the writer on Anthropic or on Fireworks. Push the branch. Wait for CI. In a replay, verify locally in place of the push and CI |
| Review | Deterministic checks: CI result, files touched against the policy, size of the change. Scan for model and vendor names before anything is shown to the reviewer. Review by a more capable model in a separate session. Its request is built from an allow list (issue, acceptance criteria, diff, commits, CI result, pseudonym), holds no route, routing table or run log row, and is scanned once more before it is sent. Validate the verdict. Pass, rework within the round cap, or fail with a named cause |
| Evidence | Render the evidence. Open the pull request. Put the link and the outcome on the Linear issue |
| Approval | Check eligibility for automatic merge, by rules only. Merge, or wait for the owner's review on the pull request. Record the decision |
| Run log | Write one row per attempt. Set the evaluation metrics. Return path: put a failed issue back in the queue with its history, open a Linear issue for work a run uncovered, record a finding for this repository when the loop misbehaves |

**Human approval** is the owner's review on the pull request, where the evidence is. n8n waits and polls. Approval leads to a merge, and closing the pull request is a rejected attempt. No workflow timeout is set, because time spent waiting counts against it.

**Model output is untrusted input.** The gate verdict, the plan, the route and the review verdict are JSON validated in `control` against schemas in this repository, and anything invalid goes to a person. A blocking finding that names no acceptance criterion, test, policy rule or behavioural defect is treated as a comment, and pass or fail is recomputed from the findings that remain. A request refused by a model's safety classifier also goes to a person. There is no fallback to another model, because every result has to carry the exact model it came from.

**Frozen tests.** The planner's tests are committed before any code, under `test/acceptance/<issue>/`, and tagged `tests/<issue>/v1`. A corrected set becomes `v2`, and earlier results for that task are marked as measured against `v1`.

**Originals.** The specification and every issue are kept here exactly as written, under `subjects/met-norway/`, and Linear is filled from them. What the planner adds (instructions per writer tier, extra detail) is stored separately under `subjects/met-norway/planner-additions/`.

**Replays** differ from live runs only in what `control` and the runner do with side effects. The prompts, the workspace and the harness are the same.

**Records.** No container mounts this repository, and the loop holds no credential for it. Issue copies, task records, the run log and findings about the loop itself stay in the loop's own store, which is n8n's executions and the control service's database in Docker volumes. They are read from outside, through n8n's MCP server and the control service's local address, and written into `records/` and committed in a session under the repository's identity. `scripts/file-issues.sh` opens a GitHub issue for each finding with the owner's existing login. It can be put on a timer if issues should appear unattended.

## Guardrails and where each is enforced

| Guardrail | While the node's repository is private | Added when it is public |
|---|---|---|
| A writer cannot push to main, merge or touch another branch | No GitHub credential exists in the sandbox. The runner pushes one branch | Ruleset on main: pull request required, required checks, no bypass |
| A writer cannot change CI | The App has no Workflows permission, so GitHub rejects such a push. The runner checks paths before pushing. The guard job checks again | Code owner review on `.github/**` |
| Tests cannot be bent | A guard job compares the acceptance tests with the tag, and fails on deleted or skipped tests and on lower coverage of the lines touched. It runs from the definition on main, so a branch cannot alter it | Code owner review on the acceptance tests |
| Every acceptance criterion maps to a named test | Checked in `control` when the plan is validated, and again in the guard job | |
| No new dependency without approval | No registry access in the sandbox. Lockfile check in the guard job | |
| Secrets | A secret scanner in CI. No secret enters the sandbox | GitHub secret scanning and push protection |
| Types and lint | Strict type checking and the community-nodes lint as failing checks | |
| A merge needs the owner or the automatic path | Only the workflow's credential can merge, after rule checks in `control`. Eligibility is a rule on the kind of task, the files touched, the size of the diff, green checks and a valid verdict. A kind of task earns the automatic path only after a run of approvals without rework | Required approving review |
| The policy and the workflow are out of reach | They live in this repository, and nothing in the sandbox can reach it | |
| The reviewer does not learn the writer's model | Attribution off in the harness. The runner scans commits, diff and summary for configured model and vendor names and refuses to push on a hit. The workflow scans the branch name and the pull request text with the same function. The review request is built from an allow list and scanned before it is sent | |
| Limits on a run | Caps on turns, cost and time. One attempt at a time per issue, with a cap on attempts. A stop command. The hash of the policy file is in every run log row | |

What is missing while the repository is private: GitHub itself will not stop a merge. The absence of credentials in the sandbox and the workflow's own checks do that job until the rulesets can be applied.

## Evaluation and routing

**Task set.** About thirty graded tasks, ten each at simple, medium and hard, with six of each ten for calibration and four held back for testing. A handful of canary tasks that the gate must refuse. Changes with a planted fault that the review must catch. The split and the canary and fault markers exist only in this repository. A merged change becomes a replayable task: the issue copy, the parent commit, the tests tag, the instruction variants and the fixtures.

**Setups.** The routed setup against a baseline that skips planning and routing and gives Claude Opus 5.5 the issue and the frozen tests as its only instruction. Then the adaptive router against fixed routing rules, on the held-back tasks.

**Metrics per run.** Frozen tests passed, policy violations, agreement between writer and reviewer (no blocking finding on the first hand-back), cost including planning and routing, and time. Mutation testing on changed code runs in the evaluation only, where its slowness costs less.

**Routing table.** Per kind of task, writer and effort level: runs, first-pass passes, rework, cost, time, and misses counted by cause. Every figure carries the number of runs behind it, the exact model id and the date. Published figures seed the table as a few pseudo-runs: benchmark results for coding tasks, the vendors' system cards and model cards, and list prices, each with its source and the date it was read, in `config/seeds.yaml`. The router chooses from the seeded table on the first live run, and this project's own runs outweigh the seeds quickly. Seeds are never reported as results.

**Rules.** They are in `config/routing.yaml`, and D-030 has the reasoning. A cheaper writer becomes the default when its pass rate exceeds its price as a fraction of the current writer's price, where a price is the cost of one attempt with its review. After n clean replays the pass rate is taken to be above 1 minus 3 divided by n. A margin applies in both directions so that the default does not flip back and forth, and no default changes on fewer runs than a configured minimum. Live escalation follows cost and the reviewer's judgement of capability. The same rule applies to effort level. The arithmetic is deterministic and lives in `control`. The planner may override it with a recorded reason, and overrides are scored like every other route.

**Training mode** is the evaluation entry with a dataset of tasks by writers by repeats, cheapest first. It runs a cell only while the rule for that cell could still go either way and stops when the rule is decided, so the dataset is an upper bound.

**Results.** `npm run results` regenerates `eval/results/table.md` and one chart from the exported run log. The closing paragraph takes a position and gives the number of tasks behind each claim.

Defaults move on their own inside these rules, because they follow from data. A change to the rules themselves (thresholds, margins, the formula, the seeds) is a pull request here with the numbers attached, merged by the owner.

## The subject

The node's repository is bootstrapped with what the guardrails depend on and nothing else: licence, the toolchain from n8n's own scaffold with its example node removed, a test runner, the CI and guard workflows, a release workflow with provenance that stays inactive until the owner says otherwise, `AGENTS.md` for the writers, a change log, an engineering decision log and the specification. It contains no node code. The owner left the choice of development dependencies to the builder, and the reasons are in that repository's decision log.

`AGENTS.md` is the instruction file because it is the neutral convention in an open-source repository. The harness loads no instruction file by itself, so the writer's prompt tells it to read `AGENTS.md` first. It says what a contributor needs: the commands, the rule that tests come first, behaviour-driven scenarios for behaviour a user would recognise, and an entry in the change log and the decision log with each change.

Products in scope: Locationforecast, Nowcast, MetAlerts, Sunrise, Oceanforecast, Textforecast, Tidalwater, Airqualityforecast and Subseasonal (D-025). Tasks that predict ground heating or icing are out of scope. MET's terms of service have required acceptance by a person since 5 November 2026. The owner uses the API in other work and is familiar with the terms (D-024). Real responses are recorded by `scripts/record-met.sh`, which enforces the spacing and stops on any refusal, for the tests, which never call the live API. The owner set no limit on the number of recording requests and one condition, that they are spaced out so that the client is not flagged or blocked. Every request made is listed beside the fixtures.

In Linear there is a neutral label that marks an issue as ready for an agent, and labels for the kind of task and the kind of requester. The owner first kept the ready label for themselves and on 3 December 2026 handed it to the builder, who applies it to issues that pass the readiness check. A personal API key is used, so what the workflow writes in Linear appears under the owner's name. The expected count is below 60 of the 250 issues the free plan allows.

The backlog is 33 issues, ROA-5 to ROA-37, filed from the texts under `subjects/met-norway/issues/` with their dependencies as blocking relations (D-026). The specification, the requirements and the recorded responses are copied into the node's repository by `scripts/sync-subject.py`, and that repository's pull request guard refuses a change to any of them, so a writer cannot make a test pass by editing what it is tested against.

## Budget

The budget covers what the loop itself runs: the planner, the writers, the reviewer and the gate classifier, in live runs and in replays. Building the loop with Claude Code is not paid from it.

Prices are known. The cost of one run is not, and it is not guessed here. Step 1 measures a planner run, a writer run on each tier and a review, and the calibration grid is sized from those figures before it starts.

The routing table starts from published figures (D-023), so training does not begin from nothing. Runs are spent, cheapest writer first, only on the cells where the rule for changing a default is still open, and a cell stops when its rule is decided. The upper bound is the full grid of 18 calibration tasks by 5 writers by 3 repeats, which is 270 writer runs, 54 of them on Opus, on the same credits as the live runs in which the loop builds the node. How far below that bound the training stops is not known before it runs. If the measured cost per run shows that even the open cells do not fit, repeats are kept where the routing decision is (Haiku 5.5, Sonnet 5.5 and the open models), Opus keeps its live runs plus one replay per calibration task, and reviews of replays go through the Batch API at half price.

Caps in configuration, enforced by the ledger in `control`: USD 240 on Anthropic and USD 42 on Fireworks, a hard stop at 95 per cent of either, and a notice to the owner at 50 per cent. A calibration for a new model runs unasked only inside a per-model budget. Of the Anthropic credit, USD 41 expires on 5 December 2026. Step 1 runs and harness probes will use some of it, and credits are not spent only to beat the date.

For the first night of runs the owner set a guide of about USD 30 on Anthropic and USD 8 on Fireworks, to be treated as a guide and not as a hard stop. The calibration grid does not start before the measured cost per run has been reported to the owner.

## Models and effort for building the loop

| Work | Model and effort |
|---|---|
| Planning, specification, policy, review of every subagent's output, decisions | Claude Fable 5.2 in the main session, high |
| Egress proxy metering, runner isolation, router arithmetic, guard job | Claude Opus 5.5 subagents, high |
| Control service endpoints, harness entry point, report script, workflow code | Claude Opus 5.5 subagents, medium |
| Backlog issues drafted from the specification and checked against it | Claude Opus 5.5 in a multi-agent workflow, reviewed by Fable 5.2 |
| CI files, compose, fixtures, seed scripts | Claude Sonnet 5.5 or Haiku 5.5, medium or low |
| Independent review before loop code is merged | A Claude Opus 5.5 subagent that is given the code and the properties to break, and not the author's conclusions. For code that guards a boundary it reports reproductions, which become tests |

The decision log records what was used for each kind of work and what changed after seeing the results.

## Order of work

**Step 0.** Identity check. This plan, the licence, the change log, the decision log, the ideas backlog, a short `CLAUDE.md` and CI with the identity check. GitHub issues and milestones for steps 1 to 4. From then on, one branch and one pull request per issue. Changes to the policy or to the routing rules wait for the owner.

**Step 1, a thin slice that works end to end.** Compose file and n8n. The owner then sets up the account, the registration, MCP access and credentials. Bootstrap of the node's repository. Rulesets written as files. Sandbox design for review. Runner, egress proxy and harness image. Harness probes on Anthropic and on Fireworks. A thin workflow from a labelled issue through a workspace, one writer run, a push and CI to evidence on a pull request. Measured unit costs.

**Step 2.** The policy file and the gate, with a comparison of two or three small classifiers. Plan and route. Review with rounds and causes. The run log. The specification and backlog in Linear. The evaluation entry, training mode, the routing table and the results command. The loop then builds the node from the calibration tasks, and the whole calibration set runs.

**Step 3.** The return path, the canary tasks and the planted faults. Then the canvas screenshot and the README.

**Step 4.** The scheduled check for new models, as a small workflow of its own. Drafting raw requests into issues.

Skills under `.claude/skills` are written when the work has shown what each one needs. A skill with side effects outside this repository runs only when the owner invokes it.

## What the owner provides

Done on 3 December 2026:

- An n8n owner account, the free registration and MCP access.
- The repository `n8n-nodes-metno`, private and empty.
- A GitHub App installed on that repository only, with Contents read and write, Pull requests read and write, Checks read, Commit statuses read, Actions read and Metadata read. No Workflows permission and no Administration permission.
- Five credentials in n8n's store, each confirmed with one free call: `GitHub App account`, `Anthropic account`, `Bearer Auth account`, which holds the Fireworks key, `Linear account`, and `n8n account`, a key to n8n's own public API at `http://localhost:5678/api/v1`. One Anthropic key serves planning, review and writing, and the loop's own ledger keeps their costs apart. n8n holds no credential for this repository.

Handed to the builder on the same day, with the decisions written to the decision log as they are made: the open points of the sandbox design, the development dependencies, the recording of real responses, and everything needed in Linear including the ready label.

Still with the owner:

- Narrowing each credential's allowed hosts in n8n.
- Whether the recorder may send an email address as its contact to MET. The command was refused by the session's permission check, and the recordings so far name the public GitHub profile (D-024).
- A notice when half of either budget is spent, and the measured cost per run before calibration starts.
- The word before anything is published to npm or made public.

## Repository layout

```
docs/            plan.md, decisions.md, ideas.md, sandbox.md
CHANGELOG.md  README.md  LICENSE  CLAUDE.md  compose.yaml  .env.example
config/          loop.yaml (targets and caps), models.yaml, pseudonyms.yaml, seeds.yaml, routing.yaml, generated/
policy/          policy.yaml and its schema
schemas/         gate verdict, plan, route, review verdict, run log row
services/        control/, runner/, egress/
harness/         writer image and Agent SDK entry point
workflows/       src/ with the workflow sources, and exported n8n workflows with credentials stripped
prompts/         the texts the loop gives its agents
subjects/met-norway/   spec/, issues/, fixtures/, planner-additions/, tasks/, rulesets/
eval/            datasets/, results/
records/         pulled from the loop's store and committed in a session
scripts/         build-loop-config, push-loop-config, check-backlog, file-issues, sync-subject, record-met,
                 export-workflow, capture-canvas, apply-rulesets, stop-all, results
.claude/         settings.json, skills/
.github/workflows/ci.yml
```

The target repository and the Linear workspace are configuration in `config/loop.yaml`, so that the whole experiment can be repeated against a fresh repository and a fresh workspace.

## How each part is verified

- **Identity.** A CI job on every push.
- **Services.** Unit tests for the policy rules, schema validation, router arithmetic and proxy metering, the last against recorded response streams. Type checking, lint and tests run in CI.
- **Sandbox.** A test starts a writer container and asserts that it cannot resolve or reach GitHub, n8n, the control service or the package registry, that it holds no real key, and that it cannot write outside the workspace. A probe run reports which instruction files the harness loaded.
- **Thin slice.** One labelled Linear issue ends as a pull request from the App with evidence that quotes CI, a run log row, and a link on the issue.
- **Guard job.** A branch that edits an acceptance test, one that skips a test and one that edits CI are each failed or rejected.
- **Evaluation.** A replay of a merged task produces a run log row and no side effect on GitHub or Linear. The results command reproduces the table from the export.
- **Export.** A CI script checks that the exported workflow holds credential names and ids only.
