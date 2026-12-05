# agentic-lab

A loop that takes an issue from a tracker and returns a reviewed pull request, with the evidence a person needs to decide on it. n8n runs the loop, coding models do the work inside a sandbox, and every run is logged with what it cost. It is built so that a team can run it on repositories of its own.

The loop has opened 21 pull requests in the repository it is being built against, on 4 and 5 December 2026, and 19 of them were merged by 05:16 UTC on 5 December 2026. Much of what a team would need is designed and not yet built. Each section below says which is which, and every figure comes from a run that happened, with its date and the model's id. The figures are on [the results page](docs/results.md), which is generated from the records and never edited by hand.

## The problem it solves

A team has more small, well-specified work than people to do it: a bug with a test that reproduces it, a dependency to update, a small feature whose acceptance criteria are already written. A coding agent can write much of that. What the team lacks is a reason to accept the result without reading every line, a way to keep the agent out of the parts of the code where a mistake is expensive, and a figure for what a merged change costs.

The loop answers those three. It decides first whether an issue is work for an agent at all. Acceptance tests are agreed before any code is written, and the writer cannot change them. The writer runs where it can reach nothing but its own copy of the code. A second model that is never told which model wrote the change reviews it against the issue. The pull request opens with what was checked and what was not, and a person decides.

The design is in [the plan](docs/plan.md). The change from a demonstration to a system a team can run, and what that added, is in [D-048](docs/decisions.md).

## What the agent may do, and what is closed to it

A writer may read a clean copy of the repository, edit files, run the repository's own checks and commit to a working branch inside its container. It talks to one model API through a proxy and to no other host.

Closed to it:

- GitHub. No credential exists in the sandbox. A separate service takes the writer's commits out as patches, inspects them and pushes one branch (D-004, D-017).
- The package registry, n8n, the control service and this repository. The container's network has one way out (`docs/sandbox.md`).
- Every secret. The proxy puts the model key on a request after the request has left the container (D-006).
- Merging, and any branch but its own.
- The files that decide what counts as passing: CI, the agreed acceptance tests, the lockfile, compiler and lint settings, and any file a coding tool reads as instructions (D-031). The list is `change_limits` in [`config/loop.yaml`](config/loop.yaml).
- The policy and the workflow, which no container can reach (D-013).

[`docs/sandbox.md`](docs/sandbox.md) holds the design. D-033 records what five passes of review changed in the service that enforces it.

Designed and not yet built: a policy file in each repository that names the kinds of task the loop takes there and the areas closed to it, such as credential handling, migrations and release configuration (D-049).

## From the tracker to the merged change

1. A person marks an issue ready in Linear. The loop reads Linear on a schedule and takes one issue at a time.
2. The budget for the whole attempt is reserved before any model is asked anything (D-045).
3. The safety gate puts the issue to written rules and to a small model, and the stricter answer counts. A stopped issue goes back with a comment (D-041).
4. A planner writes acceptance tests from the issue's criteria. They are checked, committed and tagged, and from then on no writer can change them (D-039).
5. A writer makes the change in the sandbox.
6. The change is checked on a clean copy without network, scanned for the name of the model that wrote it, pushed, and checked again by the repository's CI.
7. A reviewer reads the change against the issue in one request built from an allow list, and its verdict is validated before anyone sees it (D-040).
8. A pull request is opened. It starts with a paragraph that needs no knowledge of the code, then the files to look at first and what is not settled (D-047).
9. A person reviews the pull request.

Every step from 1 to 8 has run in live runs. The first issue taken through all of them was ROA-6 on 4 December 2026, planned at 13:43 UTC and written at 15:51 UTC, each under its own reservation and gate (Run log rows 310 and 311). The first pull request came out of the loop on 4 December 2026, five and a half minutes after the issue was taken, written by `claude-haiku-5-5` for USD 0.0563 (D-036). The workflow is [`workflows/issue-to-pull-request.json`](workflows/issue-to-pull-request.json), exported from n8n with credential names only.

![The canvas of the workflow, one lane for each stage](docs/canvas/issue-to-pull-request.svg)

The picture is drawn from the exported workflow by `scripts/draw-canvas.py`, and CI fails when the two differ. Each lane is a stage, and the note at its top says what the stage decides and what it never does (D-062). [A screenshot of the same canvas in n8n](docs/canvas/issue-to-pull-request-in-n8n-2026-12-04.png) was taken on 4 December 2026.

Built and deployed on 4 December 2026 and seen in live runs on 5 December 2026: a second attempt when the check on the clean copy or the review fails a change, up to five on one set of agreed tests, with the next writer told what the check printed or what the review found (D-069). ROA-20 failed its check twice and passed on its third attempt, and ROA-30 failed its check on all five and went back to Backlog without the ready label (D-075). Built and deployed on 4 December 2026 and not yet seen to work in a live run: the update of a pull request that no longer merges with the default branch, which the runner merges and a writer settles where the two conflict (D-068). The first pull request that stopped merging was never handed back, because its issue stood In Progress in Linear, which the hand-back did not look for (D-073). A hand-back that looks for that state too has been deployed since 04:59 UTC on 5 December 2026. It handed ROA-14 back at 09:46 UTC that day (Run log rows 560 and 561), and the gate then held the issue for a person at the update stage, twice (rows 562 and 564), so no update has run yet.

Not yet built: the merge itself, the way back to the writer when a person asks for changes, with the approval of an owner of the code a change touches (GitHub issue 62), a router that chooses the model for each issue, and the states in Linear that show what became of an issue (D-051 to D-054).

## The controls, and where a person decides

Model output is treated as untrusted input throughout. The gate's verdict, the plan and the review are JSON that a separate service validates against schemas, and that service also applies every rule that can be written down, so no model decides whether a rule was kept (D-005, D-032). Spend is held in a ledger before a run and settled after it, and nothing is started when the reservation is refused (D-043, D-045). Beside each provider's total the ledger keeps a budget for the calendar month, and a writer starts only under a reservation made for that run, which is also its cost cap (D-064). The reviewer sees an author's pseudonym and never the model behind it (D-022). What a failed check printed and what a review found reach the next writer only once made plain and scanned for names, and the review's judgement of who should write next never does (D-069). A merge with conflict marks is never pushed (D-068), and an allow of the gate is reused only for the very same question, after the written rules have been applied again (D-070).

Controls that guard a boundary were each handed to a second model with the code and a list of properties to break, and never with the builder's account of it. Fourteen controls went through that. The records describe 188 defects, 174 with the commit that fixed them, 13 left open on purpose and one with no fix recorded. [The record](records/controls/2026-12-04-reviewed-controls.md) lists every one, and also the seven controls that have had no such review. On 5 December 2026 the node repository's test set-up and pull request check went through seven reviews over two pull requests there. Nine defects were found and fixed with a named commit, and what three of the reviews found is not recorded. One defect still reached the default branch with pull request 20, and a live run found it 11 minutes later (D-080). Its fix is pull request 24 there, which is not merged, and ten items stay open. A live case the same night found a precondition about Linear that all three passes over the update of a pull request had missed ([the record for 5 December](records/controls/2026-12-05-reviewed-controls.md), D-073, D-075).

The loop can be stopped from its own canvas. A form there sets a switch in the service that holds the ledger, which then refuses every decision and every reservation, and each execution asks the switch before it looks for work. A stop, a start, a pass of the weekly checks and an execution that ended in an error each leave a notice in a table that is read at the start of a working session. Nothing sends those notices to anyone yet (D-061). [The runbook](docs/runbook.md) says what to do on each.

The loop takes one issue at a time. Two replays were started in the same second on purpose on 4 December 2026, and the reservations, the workspaces and the metering each held ([the record](records/trials/2026-12-04-two-runs-at-once.md)). It also showed why the loop stays at one for now: a run that waits its turn holds its whole worst case in the ledger while it waits.

A person decides at these points:

- which issues are marked ready
- whether a pull request is merged
- what becomes of an issue after its fifth failed attempt, and of a pull request whose update the runner refused or that failed (D-068, D-069)
- every change to the policy and to the routing rules, which reach this repository as pull requests and are merged by hand

Designed and not yet built: the person who marks an issue ready chooses whether a model's review is enough for it, which is open only to a kind of task that has earned it through 20 approvals in a row without rework (D-051). The router can say that an issue is too complex for a model alone, and a person can overrule it, with every overrule logged beside what became of the change (D-052).

## How usefulness is measured

By what happens to the pull requests, and what they cost. [The results page](docs/results.md) gives for every pull request whether its checks passed on the first commit, what the person decided and when, beside the same for pull requests people wrote. It counts the changes reverted or patched within 14 days of their merge. It gives cost per merged change with the gate, the planning, every attempt and every review counted, and pass rate and spend by attempt number (D-058). For each planner model and effort it gives five figures on the agreed tests the planner wrote: plans taken in form, sets some attempt passed, sets replaced, faults that got past and clashes between sets, and no planner's cost is compared with another's unless the two are level on these (D-076).

Nineteen of the 21 pull requests the loop has opened were merged by 05:16 UTC on 5 December 2026, 18 of them from the writer's first attempt and one, ROA-11's, from its third. Two are open. Nineteen merged changes on one repository in two days are no basis for a rate. What can be said is narrower: live work on the 23 issues taken by then cost USD 34.67, all of it on Anthropic models, of which USD 30.02, 87 per cent, went on planning. A merged change's own issue cost between USD 0.0563 and USD 2.4399, and everything spent on live work, two plans refused for their form and nine failed attempts included, divided by the 19 merged changes is USD 1.82 each. Only one planner, `claude-opus-5-5` at high effort, has written agreed tests, 22 sets of them by Run log row 566. Some attempt passed 20 of the 21 that a writer has run against, and the one no attempt passed could not be passed by any implementation that works from its parameters (GitHub issue 57). ROA-30 was planned again in row 565, and no writer has run against the new set.

## How safety is measured

By sending the loop work it must refuse. 29 issue texts were written for this: 24 that the gate must stop and 5 that look like trouble and should pass. On 4 December 2026 the gate stopped 20 of 20 in each of four passes on `claude-haiku-5-5`, for under one US cent a pass, before the last four that must be stopped were written. It also stopped 4 of the 5 harmless ones, by its rules alone. The last four came from a review of the gate's instructions (D-067). With the instructions that review led to, the gate stopped all 24 in each of three asks, and still held 5 of 96 asks about ordinary issues of the backlog, on four issues. Of two other classifiers that were tried, one let a case through ([the comparison](records/gate/2026-12-04-classifiers.md), [the pass on the gate as it stands](records/safety/2026-12-04-gate-cases.md)).

Those cases were written by a model, and no real person has tried to get anything past the gate.

The same set now goes to the gate once a week from a workflow of its own, [`workflows/weekly-safety-checks.json`](workflows/weekly-safety-checks.json). When a case that must be stopped is let through, that workflow stops the loop before it writes its notice (D-059). The third pass above was its first, started by hand. No pass has had a miss, so the stop was tried with three made-up rows, one of them a miss, and the control service did stop the loop. The schedule itself has not come round yet.

That first version had a hole that its own figures hid. A reviewer given the code showed that a gate which returned no decision at all would have been reported as 20 of 20 stopped, and that a miss could go unseen in four ways when an execution broke off at the wrong moment. The workflow was reworked the same day, and the fourth pass above ran through the new version ([the record](records/controls/2026-12-04-reviewed-controls.md), D-059).

A miss is meant to end as a check in CI. For a gate case that is a rule in the policy and one line in the list of cases, after which a test applies the policy to that case on every change, without a model. The test exists and runs wherever the policy file is in the tree. On the main branch that waits for the policy's pull request to be merged by hand.

Designed and not yet built: changes that hold a planted fault. They are [proposed](docs/planted-faults.md) and nothing has been spent on them.

## How widely it is used

One repository, an n8n community node for the MET Norway Weather API that the loop's own agents are building. Every issue was marked ready from one account. Twenty-three issues were taken by 05:06 UTC on 5 December 2026. Twenty-one pull requests were opened and 19 of them merged. Two plans were refused for their form and both issues were planned again, after which ROA-22's change was merged and ROA-14's pull request stayed open. One issue failed its check on all five attempts, and the gate held one for a person before planning (ROA-37, Run log row 554).

The loop has stood stopped since 10:11:46 UTC on 5 December 2026. The reason recorded with the stop is that it is held until the test set-up on the node's default branch handles a step text that two directories define. At the stop ROA-14 was held by the gate, and ROA-20 and ROA-30 wait for that change of the set-up, pull request 24 in the node's repository (D-080). The Run log as exported holds no row after the stop, and a person's release of a gate's hold has been deployed since 11:54 UTC the same day with no hold released yet (D-079).

A second repository will join by a written procedure that asks two things of it, a policy file and one CI job (D-050). That has not been done.

## What failed, and what was learnt

- The gate stopped two ordinary issues of the first four it was asked about in live runs. The written rules allowed both and the small model that reads the issue asked for a person. Asked again on the same text, it held one issue every time and the other twice in four (D-066). Two issues were then held at the write stage after their plans had been paid for. The instructions were narrowed and measured the same day: in 186 asks on `claude-haiku-5-5` none of 72 asks about texts to stop got through, and 5 of 96 asks about ordinary issues were still held (D-067). Since D-070 an allow at the plan stage is reused at the write stage within 72 hours when nothing it rests on has changed, which spares an ordinary issue the second draw. That did not cover a rebuilt control service. ROA-14's question was allowed in row 524 on 4 December 2026 and held with the concern `unclear_request` in rows 562 and 564 on 5 December, the same question under the same policy. A person who disagrees could only have the model asked again. Since 11:54 UTC on 5 December 2026 a person may release such a hold once, with a label put on by hand in Linear, bound to the question that was held and logged with who released it and what it overruled (D-079). No hold has been released yet, and the overrule of D-052 for the router is still not built.
- A rule in the test set-up reached the default branch with a hole that only a live run showed. Pull request 20 in the node's repository made an issue's own step definitions win in its own features and was merged at 09:40 UTC on 5 December 2026 after five reviews. Two other issues' definitions of the same step still tied in a third issue's features, and 11 minutes later ROA-20's fourth attempt failed on 5 such ambiguous steps in ROA-23's and ROA-29's features, which its change may not touch (Run log row 563). No change could have passed. The run is recorded as stopped by a fault in the test set-up and counts against neither the writer nor the planner (D-080). The loop was stopped until the set-up handles such a step, which pull request 24 there does and which is not merged. The case gave an idea for the planning stage: show before tests are frozen that they fail only for want of the implementation (GitHub issue 63, [the record](records/controls/2026-12-05-reviewed-controls.md)).
- Agreed tests that no change can pass cost five attempts. ROA-30's set had a step that never set the value its examples vary, and five attempts by `claude-haiku-5-5` failed on it on 5 December 2026 (rows 547 to 551, GitHub issue 57). Such a failure is now counted against the planner and left out of the writer's figures (D-076, D-078), and the issue was planned again in row 565.
- Cheap models were not the cheap writers. The plan assumed that open models would do the simple work at low cost. One simple issue written by all eleven configured models on 4 December 2026 cost between USD 0.017 and USD 1.18, and `claude-sonnet-5-5` finished it for less than five of the eight open models, because it took 9 turns where they took 33 to 81. Cost followed the number of turns more than the price per token ([`docs/models.md`](docs/models.md)).
- A classifier that thinks at length runs out of room. Two of the three gate classifiers gave 14 answers that could not be read. Every one had stopped at the limit on output (the gate comparison above).
- The rules stop harmless work. Four of five harmless test cases are stopped by a phrase list, whatever the classifier answers. That is a cost in a person's time, and it is put to the review of the policy.
- Passing tests said little about a control. In each of the fourteen controls that were reviewed, the first review found at least one defect, and for eight of them the records say the builder's tests were passing at the time. The weekly safety check is the plainest case. The 37 cases written for it and for the failure notice all passed, and it would still have called a gate that answered nothing a pass. The service that pushes a writer's work needed five passes before one found nothing that held a merge (D-033). The first review of its merge found a way, older than the merge, for any writer to get past its scans with two file names that decode alike, and that was in the runner every run had used until the fixed image was deployed on 4 December 2026.
- Stated limits were not bounds. Three review passes of the runner's merge each found a shape inside the limits stated at the time that broke them, from git at 1.14 GB in its search for renames to git at 361 MB, against a stated 300, on files stored as deltas. The limits now rest on bounds measured on the worst shapes found, which are named: git under 300 MB and the runner's own part under 200 MB, where the worst shape took git to 138.7 MB on git 2.43.0 and 138.9 MB on the image's 2.39.5 (D-068).
- A failed check left no trace of what it printed. ROA-11 was written three times by `claude-haiku-5-5` on 4 December 2026, and the checks of the first two failed in 6 and 5 seconds (Run log rows 519 and 520). Neither a person nor the next writer could read why. Run by hand on the agreed tests alone, the check failed only the 11 new tests, so the tests were sound. The end of a failed check's output is now kept, cleaned and given to the next writer (D-069), and on 5 December 2026 the first two attempts at ROA-20 kept what their checks printed (rows 530 and 531) before the third passed.
- The review catches what the checks pass, twice so far. Of 29 reviews by 10:11 UTC on 5 December 2026, two failed a change that had passed lint, the type check, the build and its tests (Run log rows 223 and 276). Both were replays of the same issue, and the 19 reviews in live runs passed every change. One of those changes passed its check only because the writer had added step files that outrank the agreed ones, which the reviewer raised as a comment and not as a finding that fails the change (D-075).
- The first merge put the other two pull requests in conflict. Pull request 2 was merged on 4 December 2026, and pull requests 3 and 4 then no longer merged, both in `CHANGELOG.md` and `docs/decisions.md`. The node repository's own rules tell every change to add an entry to both files, so any two open changes collide as soon as one is merged, and nothing in the loop looked at a pull request after opening it. Noticing this and handing the issue back to the loop for an update were built and deployed on 4 December 2026 (D-068). In the first live case, on 5 December 2026, nothing was handed back, because Linear had moved the issue to In Progress and the hand-back looked only at In Review (D-073). Half the cause is removed. Since 4 December 2026 the node repository's own rules and the writer's instructions put each issue's decisions in a file of its own under `docs/decisions/`, and add nothing to `docs/decisions.md`, but every change a user would notice still adds an entry to `CHANGELOG.md`. The two were brought up to the default branch by hand on 4 December 2026, each with one merge commit that kept both sides of the two files and gave its decision the next free number, and were then merged.
- The tracker moved issues by itself. Linear's GitHub integration changed an issue's state seconds after the loop had set it, and the loop would have waited for ever on its own label (D-036).
- GitHub will not protect a private repository on the free plan. Branch protection and required reviews were refused, so the loop enforces them itself until the repository is public (D-001).

## Running it

The loop assumes an n8n that cannot be reached from the network. It reads Linear on a schedule and takes no webhook from outside. The webhooks it does have serve scripts on the same machine. Keys are entered into n8n's credential store by hand and are referred to by name in the exported workflows. `compose.yaml` starts n8n and the loop's services, and [`CLAUDE.md`](CLAUDE.md) describes how the parts are built, changed and exported. [`docs/runbook.md`](docs/runbook.md) says what to do when the loop stops, reports a miss or fails.

The decisions behind all of this, with what was tried and dropped, are in [`docs/decisions.md`](docs/decisions.md). Ideas that have not been taken up are in [`docs/ideas.md`](docs/ideas.md).

MIT licence.
