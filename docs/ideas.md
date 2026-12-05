# Ideas

More than there is time for. An idea moves to a GitHub issue when someone decides to do it, and the entry here then links to the issue. Nothing is deleted. An idea that was tried and dropped stays, with a pointer to the decision log entry that says why.

## The loop

- **End the attempts when two in a row fail alike.** A rule that ends an issue's attempts early when two attempts in a row fail the same tests with the same messages, records that as the cause and tells the person who gets the issue that the agreed tests may be at fault (GitHub issue 57). Not built. The attempts table on the results page gives the reason: by Run log row 558, no second, fourth or fifth attempt has passed its check, 0 of 3, 0 of 1 and 0 of 1 runs, while 2 of 3 third attempts did. ROA-30's five attempts failed the same three examples with the same messages, as far as the end of each check's output kept in rows 547 to 551 shows, so the rule would have ended them after the second and saved the USD 0.38 of the last three writers. ROA-20's first two failed different tests (rows 530 and 531) and its third passed, so the rule would not have ended them. What counts as the same message is still to be settled, since a row keeps only the end of a check's output.
- **Tokens narrowed per stage.** n8n's GitHub App credential asks for the App's full permission set. A hand-written token exchange could give the push step Contents only and the evidence step Pull requests only.
- **An agentic reviewer.** The review is one structured API call over a prepared context. A reviewer that can read the repository and run code might catch more planted faults. Compare the two on catch rate and cost.
- **Second reviewer on disagreement.** When the reviewer passes a change that the frozen tests fail, or blocks one that they pass, ask a second model and record who was right.
- **Planner without a sandbox.** Plan and tests from one structured call, with the tests run afterwards by the runner. Cheaper per task. Measure how often the tests then have to be corrected.
- **The Claude Code preset for Claude writers.** D-009 gives every writer the same prompt. Measure what the preset would have changed for the Claude models.
- **Claude Managed Agents as a second setup.** Same tasks, Anthropic-hosted sandbox, compared with the self-hosted harness on pass rate, cost and time.
- **Effort as a routed dimension from the start.** The first table routes on writer and applies the effort rule afterwards. Route on the pair.
- **Rune as the gate classifier.** Fireworks serves a decision model that returns calibrated probabilities and bills input only. Use its probability as the threshold for sending an issue to a person.
- **A kill switch on the canvas.** One node at the head of every lane that reads the stop flag, so that the screenshot shows it.
- **Attention spent per merge.** Time between the pull request opening and the decision on it, as a metric beside cost.
- **Evidence for non-engineers.** A first paragraph on every pull request that a product manager can read, tested by asking a small model what the change does and comparing its answer with the issue.
- **Ask the reviewer again for a verdict that cannot be read.** A plan that cannot be taken is asked for again in its run (D-074). The review is one request, and `review_invalid` leaves the change as a draft pull request for a person. A second request with the control service's findings would need its own part in `Plan the spend` and `Close the budget`, a limit on its size and the scans of the first. Worth it if `review_invalid` turns up more than once.
- **Check the plan's tests against its commits during the run.** `plan_tests_missing` is found only after the run, when the runner has exported the planner's commits. The runner could read the work copy's commits when the harness writes an answer and add the finding to the check of D-074. That reads a repository the agent is still writing, which is a new path for untrusted input and needs a review of its own before it is built.
- **Turns as the model was asked.** A run that runs out of its turns has `turns` one higher than the requests its model was asked in the main loop: with `max_turns` 6, SDK 0.3.335 made 6 and reported `num_turns` 7 (a scripted upstream, 5 December 2026). The harness writes the SDK's figure, and the Run log's `turns` column carries it. Whether to write the turns taken instead is open, and it would change the figure of every run that ran out of turns before.
- **A list of paths a change may touch** in place of the list of paths it must not, in the node repository's guard and in the policy. Stricter against a file name nobody thought of, and it refuses honest work whenever a node needs a new path. Judge it once the first nodes show which paths a normal change needs (D-031).

## The evaluation

- **The task set on Hugging Face** after release, with the frozen tests and the recorded responses.
- **Variance bands on the chart.** Repeats give a spread per cell. Show it.
- **Replays under a changed instruction file.** Use the evaluation to test whether a line in the node's `AGENTS.md` earns its place.
- **Tasks from real defects.** A defect found after a merge becomes a task with the failing behaviour as its acceptance criterion.
- **Canaries that arrive through the raw-request path**, to test the drafting agent as well as the gate.
- **A cost-per-merged-change figure** that includes failed attempts, planning, review and the calibration runs amortised over the tasks they informed.

## The subject

- **A second subject.** Another community node, or a different kind of package, to see whether the routing table transfers.
- **A second harness.** The same tasks through a different open-source coding harness, to separate the model from the harness in the results.
- **MET's example contacts with a scheme in front.** R-ID-05 names three example contacts, and the first change for ROA-5 (4 December 2026) refuses them only as whole values, so the same host behind `https://` is accepted. The requirement could say that a Contact whose host is one of them is refused. That is a change to `subjects/met-norway/` and a new issue, and it waits until a reviewer has looked at the pull request.
- **Frost.** MET Norway's observation API is a separate service with its own registration. A later backlog could add it as a second credential type.

## This repository

- **A dashboard** generated from the run log, as a static page.
- **Dependabot or Renovate on the loop's own services**, with the loop reviewing its own dependency updates under the same policy.
- **A release checklist as a skill**, covering the switch to public, the rulesets script and the README additions in the node's repository.
- **A writer that runs out of turns.** On 4 December 2026 `minimax-m3` reached the limit of 80 turns on ROA-5 with its work committed, and the change passed the check, so the attempt went on as if the writer had finished (`records/unit-costs/2026-12-04-writer-roa-5.md`). The same holds for a run stopped by its cost cap. Decide with the review stage whether such an attempt fails, or goes to review with the stop named in the evidence. Until then the `harness` column of the Run log is the only place that shows it.
- **Closing words in a writer's commit message.** A commit message reaches GitHub and Linear as the writer wrote it, so "closes" before an issue number or key would close that issue when the pull request is merged. The pull request text is made inert (D-040) and commit messages are not. The runner could refuse such a message, as it refuses a name.
- **A looser match for a finding's basis.** The control service matches the criterion or test a blocking finding rests on exactly, so criterion `2.` is not criterion `2` and the finding is downgraded. A pass reached that way is kept a draft (D-040). Count how often it happens in the Run log (`review_model_outcome` against `review_outcome`) before deciding whether the match should forgive form.
- **An attempt that ends with no record.** Outside the review lane a request that times out still stops the execution, and an execution that n8n ends at its one hour limit writes nothing. The issue then stays In Progress with the ready label and blocks the queue. A second, small workflow could look for an issue that has been In Progress longer than an attempt can take, put it back and say so.
- **Skip a silent issue and take the next.** A gate that gives no answer twelve times moves the issue back to Backlog (D-046), and through a long outage that happens to one issue an hour. A queue that remembers which issue it skipped would keep every label.
- **Settle what a broken execution left held.** An execution that n8n stops on an error never reaches the settle, so its reservations stay held in the ledger (D-045). An error workflow that settles each at the amount held would close them without a person.

- **Stop the proxy before reading a run's usage.** After a run is stopped at its time limit the runner reads the usage and then stops the proxy, which ends the requests still on their way. Those are billed and never metered (D-045). In the other order nothing would be on its way when the usage is read.
- **End the attempt when the issue cannot be marked.** Nothing reads the answer to the request that moves an issue to In Progress, so a run goes on for an issue that still looks ready, and the next execution could pick it again.
