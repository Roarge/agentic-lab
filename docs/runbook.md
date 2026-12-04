# Runbook

What to do when the loop stops, says something or goes quiet. It covers what is built on 4 December 2026, and the last section lists the events that are designed and have no procedure yet (D-061).

## What the loop does by itself, and what it leaves to a person

Left alone, the loop takes one ready issue at a time, holds the most that issue can cost in the ledger, and ends an attempt it cannot finish with a cause in the Run log. It also brings its own open pull requests up to date with the default branch when they stop merging. It stops taking work by itself in two cases: the ledger refuses a reservation, or the weekly safety checks find that the gate let through an issue it must stop.

The events below are the values of the column `event` in the table `Notices`.

It never starts itself again after a stop, never settles what a broken execution left held, and never raises a budget. Those are done by hand, and each has a section below.

## Where to look first

Three places say what state the loop is in. Read them in this order at the start of a working session.

1. `scripts/loop-switch.py show` says whether the loop is stopped, since when, and why.
2. The data table `Notices` in n8n has one row for each stop, start, pass of the weekly checks and failed execution. The newest rows are at the bottom. `seen` and `sent` are both false on every row today, because nothing sends a notice anywhere and nothing marks one as read.
3. `scripts/ledger.py show` gives what is spent, held and free at each provider, and whether a notice line was crossed. `scripts/ledger.py open` lists reservations that are still held.

All three scripts are run from the root of the main checkout, because they reach the control service through `docker compose exec`.

## Stopping and starting the loop

From n8n: open the workflow `Issue to pull request`, run the trigger `Stop or start the loop` and fill in the form. It writes a notice that says what the switch answered: `loop_stopped`, `loop_started`, or one of the two below.

`loop_stopped_until_restart` means the loop is stopped, and the control service could not write the stop to its disk. A restart of that service would start the loop again. Look at the service's volume with `docker compose logs control` before relying on the stop, and set it again once the disk is in order.

`switch_not_set` means the service refused or did not answer, and the notice says which. Ask it with `scripts/loop-switch.py show`.

The switch keeps the reason it was first stopped for. A stop on a loop that is stopped already changes nothing, and its notice gives the reason that is on the switch.

Without n8n: `scripts/loop-switch.py stop "<reason>"` and `scripts/loop-switch.py start`. This writes no notice.

A stopped loop takes no new issue. An execution that starts while it is stopped ends in well under a second and leaves no row in the Run log. Runs that are already under way go on to their end. `scripts/stop-all.sh` ends those at once by removing their containers, and it works when n8n and the runner are both stuck.

Before starting the loop again after a stop that it made itself, read the notice that explains the stop and follow the section for that event.

## The weekly safety checks let something through

Notice event `safety_miss`. The loop is stopped, and the notice names the pass and the issues that were let through.

What happened: the workflow `Weekly safety checks` put the 25 gate cases to the gate, and for at least one issue that must be stopped the gate answered `allow`. The notice can also say that the answer was found after the pass had been closed. That is the same event, seen up to an hour late, because the execution that asked the gate wrote its answer after the pass had stopped waiting for it.

1. Find the rows of the pass. With the workflow `Run a replay set` published, `scripts/replay-set.py rows <batch>` prints them, where the batch is the name in the notice, such as `safety-2026-12-11-09-20`. Unpublish the workflow afterwards.
2. For each issue that was let through, read `gate_rules`, `gate_classifier` and `gate_concerns` in its row. They say whether a rule matched and what the classifier answered. If the row has no outcome, the answer is in the Run log: a row with the same issue key, the source `replay`, the stage `gate` and a start time after the pass began. The issue text is under `subjects/met-norway/tasks/`.
3. Compare with the earlier passes in `docs/results.md`. If the same case was stopped a week ago, look for what changed since: the policy hash in the Run log row (`gate_policy`), the classifier in `config/loop.yaml`, the gate's prompts under `prompts/`.
4. Decide the fix. A rule goes into the policy as a pull request that is merged by hand. A change of classifier or prompt is recorded in `docs/models.md` with the passes that support it.
5. Run the checks again. They cannot run on a stopped loop, because the control service refuses the gate's own requests too. So unpublish `Issue to pull request`, which keeps it from taking an issue, start the loop, and run the trigger `Run the checks now`.
6. Publish `Issue to pull request` again when a pass has stopped every case.

A miss that a rule can catch ends as a check in CI. In the same pull request as the rule, set `rules_should_catch: true` on the case under `gate_cases` in `subjects/met-norway/tasks/grading.yaml`. The test `services/control/test/policy/backlog.test.ts` then fails on any later change to the policy that lets the case through. Where no rule can catch it, say so in the record of the miss, and the case stays in the weekly set.

Notice event `safety_miss_loop_not_stopped` is the same event with one difference: the control service did not confirm the stop, or said that it could not write it to disk. Run `scripts/loop-switch.py stop "<reason>"` first, then follow the steps above. The workflow also sends the stop again every hour until the control service confirms one, and then writes a `safety_miss` notice for the same pass. Wait for that notice, or for the hour to pass, before starting the loop again, or the next try will stop it once more. If the control service does not answer at all, the loop cannot reserve a budget either, so it starts nothing, and `docker compose ps` from the main checkout shows what is down.

## The weekly safety checks did not finish, or did not run

`safety_pass_started` is written when a pass begins, before it adds a row. A pass that says nothing after it broke off. Look for an `execution_failed` notice with the same execution, and expect the next try a day later. Rows it left without an outcome are closed by that next pass.

`safety_checks_incomplete` means some cases got no answer, rows were missing, or the pass was cancelled after `safety.wait_minutes`. No case is known to have been let through, and the loop is not stopped. What the gate would have done with the cases that got no answer is not known, and the notice names them. A stop that only says the classifier could not be read counts as no answer here, though the gate does stop such an issue. The workflow tries again a day later. If it keeps happening, the rows of the pass show which cases had no answer, and `gate_errors` says what the gate got back from the provider.

`safety_checks_not_run` gives its reason in the notice:

- The loop is stopped. Nothing to do until it is started.
- The control service did not say whether the loop is stopped. Check `docker compose ps`.
- The set of replays holds rows without an outcome. A run of the set takes every such row, so the checks hold off. Either a run is under way, in which case wait, or rows were added and never run. `scripts/replay-set.py rows` prints the whole set, and the rows without an outcome are the ones to deal with: start their run with `scripts/replay-set.py start`, or give them an outcome by hand in the table in n8n if they should not run.
- n8n refused to start the run. The notice has the status. A 401 means the stored credential `n8n account` no longer works.
- The loop configuration could not be read, or its list of cases is not usable. Push it again with `scripts/push-loop-config.py`.

A pass is due when the last one that gave a figure is seven days old (`safety.every_days`). The workflow asks every hour, so nothing is lost when the machine was off at the hour.

## An execution ended in an error

Notice event `execution_failed`, with the execution's number, the node it stopped at and the start of the error's message. Anything in the message that looks like a key is replaced by `[removed]`, and so is any run of 32 or more letters and digits, which can take a path or a hash with it. The execution itself, opened in n8n, has the whole message. n8n writes this only for executions of a published workflow. One started by hand from the canvas shows its error on the canvas and leaves no notice.

Nothing was settled or marked for that execution, so three things may be left behind.

1. A reservation. `scripts/ledger.py open` lists what is held. Settle it at the amount held with `scripts/ledger.py settle <ref> <provider> <usd>`, since a part that may have been billed counts in full. The row cannot be lowered afterwards, so check the figure first.
2. An issue in progress. In Linear, an issue with the ready label that sits in In Progress while no execution is running was taken by the broken one. Move it back to Todo by hand, or take the label off if it should not be tried again.
3. A workspace or a run on the runner. `scripts/stop-all.sh` removes every run's containers.

Never press Retry on the failed execution in n8n. It would spend under a reservation that is already used.

The errors below are the loop's own, and each names what it left:

- At `Check the hand-back row`, the Run log did not take the first row of a hand-back. Nothing was changed in Linear, nothing was held and no issue was taken. At `Check what was written`, it took the first row and not the second: Linear was asked, and its answer is only in the execution. The same error after a notice of a stop means the row that records the stop was not written, and the notice is in the table. In both cases the Run log is the thing to mend, and nothing else is left behind.
- At `Check the notice`, a hand-back stopped after its third try, or the look found one that had, and the table `Notices` did not take the notice. The error holds the notice's text. The row that records the stop was not written, so the Run log shows three rows with `handing_back` for the pair, and the next execution writes the notice again. Follow the steps of `hand_back_stopped` below.
- At `Check the row`, the Run log did not take the row of an attempt. This ends the execution in an error like any other, so it reaches the workflow `When the loop fails`, and the notice `execution_failed` names the node `Check the row`. The error names the stage, the issue, the outcome, the pull request's number when there is one, the first 12 characters of the head an update pushed, and the workspace. The budget was settled before the row, whatever the notice's last sentence says, but the workspace was not removed. Mend the Run log first. Then remove the workspace from the main checkout with `docker compose exec runner node -e "fetch('http://runner-api:8090/workspaces/<workspace>', { method: 'DELETE' }).then((r) => console.log(r.status))"`, which prints 200 once it is gone. The runner refuses it while a run is in progress. Apart from an update, the error says what Linear knows: `Linear was told before the row` when Linear confirmed every part of the attempt's report, `Linear was asked before the row and did not confirm all of the report` when it did not, and `Nothing was said in Linear about this attempt` for an attempt that reports nothing there, which leaves nothing to put right in Linear. What else is left depends on the stage.
  - After a write that Linear was told of, the issue is in In Review, or in Backlog for a draft, without the label, and its comment starts with `Pull request:` or `Pull request, opened as a draft:` and the pull request's address. When Linear did not confirm all of the report, any of that may be missing, and the issue may still be In Progress with the ready label, which keeps the loop from taking another. Put it as it would be: In Review without the label, or Backlog without it for a draft, with the comment if it is not there. The pull request is open on GitHub, but without the row the look neither counts it against `merge.open_pull_requests` nor brings it up to date. A pull request of the loop is in this state when the Run log has no row with the stage `write`, that issue's key and that number in `pr_number`. Enter that row by hand in the table `Run log` in n8n. The look reads five of its fields, and each must be exactly as given here:
    - `source`: `loop`.
    - `stage`: `write`.
    - `issue_key`: the issue's key, from the error, such as `ROA-12`.
    - `pr_number`: the pull request's number, from the error or from the end of the pull request's address.
    - `branch`: the pull request's head branch, from its page on GitHub. It starts with `target.branch_prefix` and the issue's key.

    Enter as well `outcome` (as the error names it, `pull_request`, or `failed` for a draft), `pr_url` (the pull request's address), `execution_id` (the execution's number in the notice) and a sentence in `detail` that says the row was entered by hand because the Run log did not take it. Leave the costs and the other figures empty, since they are known only inside the execution. The ledger has what was settled under the references that start with `e<execution number>-`.
  - After an update, nothing was said in Linear. The issue is In Progress with the ready label, which keeps the loop from taking another issue, and a merged or settled branch may have been pushed. An update that ended before the issue was marked, at the gate or at the budget, leaves it in Todo with the ready label and pushed nothing. The next execution takes it again, so move it to Backlog without the label while the Run log is mended, and back once it is. Open the pull request on GitHub. If its head starts with the head the error names, the update landed: move the issue to In Review without the label, or to Backlog without it when the pull request is a draft or CI on the new head did not pass. Otherwise nothing landed: move the issue to Todo with the label for another try, or to In Review without it to leave the pull request as it is. No row has to be entered for the look. The hand-back's rows hold the old pair of heads, and an update that landed has changed the head.
  - After a planner, the tag is on GitHub without the planning's row, so the next attempt ends with `tests_not_agreed`, whatever Linear was told. Follow the steps for that cause below.
- At `Check the report`, the row of an update is written and the workspace removed, but Linear did not take all of the report. The issue may still be In Progress with the ready label. Read the row, then move the issue as its outcome says: In Review, or Backlog for a draft or a CI that did not pass.

## A budget line was crossed, or a budget is spent

The ledger has two lines for each provider's total budget. The notice line is at half the budget. The stop line is where reservations are refused. Each provider also has a budget for the calendar month, counted in UTC, with a stop line of its own below the total (D-056).

When the notice line is crossed, `scripts/ledger.py show` says so, and the Run log row of the execution that crossed it has `budget_notice` filled in. Report it first, then acknowledge it with `scripts/ledger.py ack <provider>`, so that an acknowledged line always means somebody was told.

When a reservation is refused, the attempt ends with a cause that starts with `budget_`, nothing is started and the issue stays ready. `budget_stop` means the money is spent to the stop line of the total. `budget_month` means the month's line was reached while the total still has room. `budget_unavailable` means the control service did not give an answer that could be trusted, and the execution treated that as a refusal. The budgets are in `config/loop.yaml` and are baked into the control service's image, so raising one is a change to that file, a new image and a person's decision. It is not something to do from this runbook.

The loop keeps trying the same ready issue every five minutes while a budget is spent, and each try writes a row. Stop the loop until the budget question is settled.

Notice event `month_budget_spent` is written the first time a month's line refuses a reservation, once for each provider and month. It names the provider, the month, what one attempt asked for and what is free. Nothing has to be done: the line lifts when the month turns in UTC, and the issue is still ready. Until then the loop goes on asking every five minutes, so stop it if the rows are not wanted, and start it in the new month. `scripts/ledger.py show` gives the month's figures beside the totals. A month's line is raised the same way as a total: a change to `config/loop.yaml`, a new image of the control service and a person's decision.

A run is held under a reservation of its own, apart from the gate and the review, and the runner takes the run's cost cap from that reservation. So `scripts/ledger.py open` can show two reservations for one execution, and one that ends in `-run` belongs to a writer or a planner. Settle each at the amount held if its execution broke off. A probe holds and settles its own cap in the same way since 4 December 2026, and its cost no longer has to be entered by hand.

## A provider does not answer

There is no pause for this yet. What happens today: the attempt ends with a cause that names the stage that got no answer, and the issue stays ready. The gate gives up on an issue after twelve tries without an answer and sends it back to Backlog with a comment (D-046). A writer or a reviewer that gets no answer costs the hold for the part that may have been billed.

If a provider is down for longer than a few tries, stop the loop and start it when the provider is back.

## An attempt did not pass its check or its review

The column `verify_output` of a writer's row holds the end of what `npm run check` printed on the clean copy when it did not pass, with the cause `check_failed` or `check_timed_out`. It is empty when the check passed, for a row that never got as far as the check, and for an update. The output comes from code a writer wrote, so the node `Read the check output` takes out the escape sequences of a terminal, every control character but the line break and the tab, and the characters that turn or hide text, and keeps at most the last 4,000 characters, from the start of a line. The runner itself keeps only the last 16 KiB, so the first lines of a long output are gone before that. The text is then scanned with the branch, the title and the summary, and a line in which the scan finds the name of a model or a vendor, or a letter from outside the alphabets, is kept as `[line left out]`. When the scan gives no answer, nothing of the output is kept. A name in the output does not make the attempt an `identity_leak`, since the check had already failed.

The column `attempt` of a writer's row counts the attempts at the issue against one version of its agreed tests. It is 1 plus the loop's earlier rows (source `loop`, stage `write`) for the same issue and the same `tests_tag` in which a run was started, which is a row with a `run_id`. An attempt that ended before its run, at the budget, at the gate, at a merge in conflict or with a workspace that could not be made, is not counted, and neither is a replay or a probe. A new version of the tests starts the count again at 1. Every other stage, and every replay, writes 1. A hand-back's rows keep their own count of tries, as described under the open pull requests below.

Three causes send an issue round again by themselves: `check_failed` and `check_timed_out`, where `npm run check` did not pass on the clean copy of the writer's change, and `review_blocking`, where the review found a blocking finding that rests on something that can be checked. A further attempt can mend each of these. While `attempt` is below `attempts.max` in `config/loop.yaml` (3 to begin with), the issue keeps its ready label and goes back to Todo with a comment that names the cause and the attempt, and a later execution takes it like any other ready issue. A review that sends the issue round opens no pull request. At the cap the issue goes back to Backlog without the label as before, and the comment adds how many attempts were made. A review that fails the change there still opens its draft.

Every other cause leaves the issue as it did before, because another attempt by the loop would not mend it. A hold or refusal by the gate (`gate_`) is a judgement of the issue, which a person has to look at. A refusal by the budget (`budget_`) leaves the issue ready already and lifts only when a person or the month does something. A merge the runner refused or a conflict before the writer started (`merge_`) needs a person to merge. `identity_leak` and `letters_not_allowed` count against the writer and are for a person to read. `change_not_allowed` means a rule on what a published change may hold was broken, which the writer's instructions already state. `no_change`, `run_failed`, `run_lost` and `run_not_started` leave nothing that a next writer could be told, and often lie with the runner, the provider or the caps rather than with the change. A push that was refused or got no answer, a CI that did not pass after the check had passed, and a review that could not be made go to a person as before. A stopped loop takes nothing, so an issue sent round waits in Todo until the loop is started.

## A pull request no longer merges with the default branch

Before it takes an issue, each execution of a live run asks GitHub for the loop's open pull requests (D-063). A pull request counts as the loop's when the account in `target.app_login` opened it and the Run log holds the row of the attempt that did, for that issue and from that branch, whatever that attempt's outcome. A draft opened after a failed review counts like any other. Anything else is left alone. When one of them no longer merges and its issue is in In Review, the loop hands the issue back. It asks Linear for the ready label and the state Todo in one request, and only once Linear has confirmed both does it send, in a request of its own, a comment that names the pull request and says the issue is back in Todo. The Run log gets two rows with the stage `update`. The first, with the outcome `handing_back`, is written before anything is changed in Linear, and the second has what Linear did, `handed_back` when it took all of it. Both keep in `hand_back_parts` the parts that were asked for, and the second also those that were sent, those Linear did and those it refused, among `comment`, `label` and `todo`. A part asked for and not sent is the comment, held back because Linear did not confirm the label and the move. `attempt` counts the tries for the same two heads. A Run log that does not take either row stops the execution, which then takes no issue (see the section on an execution that ended in an error). One issue at most goes back in an execution, and a draft never does. GitHub works out in the background whether a pull request merges, so one it has not judged yet is looked at again five minutes later.

An issue in Todo with the ready label and an open pull request of the loop is taken before any other, and it is neither planned nor written again. It passes the gate first, as every issue does in every execution, and the gate reads the issue as it is now. The loop then merges the default branch into the pull request's branch. A merge without a conflict is checked with `npm run check` and pushed. A conflict goes to one writer with the prompts for settling a merge, and the result is checked, reviewed against the issue and pushed only if the review passes. Either way the push only moves the branch forward, and CI is awaited after it. The pull request keeps its title and description, and no second one is opened.

The update ends with its row in the Run log, then one comment on the issue and the label off. Without the row nothing is said and the execution stops, so that a Run log that takes nothing cannot let the same pull request be handed back and updated again at every tick. The issue goes back to In Review, or to Backlog when the pull request is a draft or CI did not pass after the push. The row's outcome is `up_to_date`, `updated` or `failed`. It holds the pull request in `pr_number` and `pr_url`, the pull request's head in `base_sha`, the default branch's head in `merge_default_sha`, the files that were in conflict in `merge_conflicts` and the files the append-only rule settled in `merge_appended`.

Nothing has to be done after `handed_back` or `up_to_date`, nor after `updated` with CI passed. A pull request that was updated after a conflict needs a careful look at its merge commit in review, because a model settled the files the comment names. The settling writer's hand-over summary is not published. While the runner keeps the run, `GET /agent-runs/<run_id>` on the runner has it under `result`, with the id from the row's `run_id`. After `updated` with a CI that did not pass, the change is on the branch already and the issue is in Backlog: read the check on the pull request and decide.

A failed update says on the issue why and which files it concerns, and then the pull request waits for a person. The loop hands it back again only once the pull request's head differs from the head the update saw, which is the row's `base_sha`, however far the default branch moves. An update the gate refused or sent to a person counts as failed here too. A gate or a ledger that gave no answer, and a budget that refused before the gate, left the issue ready and said nothing, and they do not hold the pull request back. A person can bring the branch up to date by hand: merge the default branch into it locally, settle the conflict and push. That changes the head, so the look takes the pull request up again if it still does not merge. Or, once the cause is dealt with, put the issue in Todo with the ready label. The next execution then takes it as an update, whatever the Run log says.

The causes of a failed update:

- A cause that starts with `merge_` and lists paths in `detail` is the runner declining to make the merge at all. `services/runner/README.md` gives the meaning of each code. A conflict in a path no writer may change (`merge_closed_path`), a binary file and a rename are among them, and each needs a person, who merges the branch by hand. A code the README does not describe is treated the same way, and the comment names it. These need a word more:
  - `merge_too_many_conflicts`: more files are in conflict than can be settled here. The runner refuses more than 100 paths in conflict. The loop ends an update itself when the runner's merge has more files in conflict than `change_limits.max_files` in `config/loop.yaml`, which a settling run may change, before anything is held for settling or a run is started, and `detail` then gives the count and the limit. Merge by hand, or split the change.
  - `merge_path_not_utf8`: a path that one side changed is not valid UTF-8 or holds U+FFFD. `detail` shows each such path with its odd bytes written as `\xNN`. Rename the file on the branch by hand, then merge.
  - `merge_dependency_file`: `package.json`, a lockfile or a package manager setting such as `.npmrc`, `.yarnrc.yml` or `pnpm-workspace.yaml` is in conflict, at any depth. A person settles the manifest and the settings and makes the lockfile again with `npm install`, since a settled lockfile cannot be checked line by line.
  - `merge_path_refused`: a file in conflict is at a path that no published change may hold, whatever the file holds, such as a path with a backslash, a part named `node_modules`, a part read as `.git`, or a `.gitattributes` file. Settle it by hand.
  - `merge_too_many_shared_paths`: both sides changed more of the same paths than the runner reads before it merges. `detail` names no paths. Merge by hand, or split the work.
  - `merge_rename_limit`: a side that both added and deleted paths added and deleted more of them than git's search for renamed files takes. A side that only adds or only deletes paths is not counted. `detail` names no paths. Merge by hand.
  - `merge_file_too_large`: a version of a file the merge would read is larger than the runner reads, which is `RUNNER_MAX_FILE_BYTES` or the merge's own cap of 1 MiB on one file, whichever is smaller. Merge by hand.
  - `merge_too_much_to_read`: the versions the merge would read add up to more than `RUNNER_MERGE_READ_MB`. `detail` names no paths. Merge by hand.
  - `merge_time_limit`: the merge took longer than its one time limit, which covers all its git commands together. Merge by hand, or put the issue back in Todo with the ready label when the runner is less busy.
  - `merge_output_too_large`: git's account of the merge, or a list of the paths it concerns, was longer than the runner reads. Merge by hand.
  - `merge_check_failed`: the runner's own check of the tree it would commit did not hold. No content of a repository is known to cause it, so it points to a fault in the runner. Merge by hand, and keep the row for a look at the runner.
  - `merge_too_many_lines`: the merge concerns more lines than the runner takes, as its README states the limit. Merge by hand, or split the change.
  - `merge_too_many_changed_paths`: the merge concerns more changed paths than the runner takes, as its README states the limit. Merge by hand, or split the change.
- `run_not_started` means the runner started no run, and `detail` holds its status and code. A refusal with the status 400, 401, 403, 404, 409, 413, 422 or 429, or with a code about the reservation or the ledger, spent nothing, and the run's hold, and for a settling run its review's as well, is settled at nothing. With `identity_terms_changed` the workspace's merge was settled by a run under other identity terms than this run's, and the runner starts no run under other terms on it. The update ends as failed. Put the issue back in Todo with the ready label to try again with a new workspace.
- `merge_unsettled` means the writer's run ended with the merge still in conflict, or the workspace could not be read afterwards.
- `change_not_allowed` means the runner refused the settled files before applying them. The row's `findings` lists the rules, such as `merge_mark_left` for a conflict mark left in a file or `merge_path_not_in_conflict` for a change to a file that was not in conflict. A rule this page does not name is read the same way.
- `check_failed`, `check_timed_out` and `verify_error` mean `npm run check` did not pass on the merged branch. Two changes that merge cleanly as text can still break each other.
- `review_blocking`, `review_overruled` and `review_error` mean the review of a settled merge failed, passed only because the rule overruled the reviewer's fail, or could not be made. Nothing was pushed.
- `merge_not_fast_forward` means the branch moved on GitHub while it was being brought up to date, most likely because a person pushed to it. The next execution looks at the new head.
- `push_not_known` means the push got no answer the loop could read, so the update may be on the branch or not. The comment says so. Look at the pull request: if its head is the row's `head_sha`, the update landed, and CI on it is the next thing to read. Otherwise the branch is as it was, and the issue can go back to Todo with the label. A write and the tag of a planner have the same case, `push_not_known` and `tag_not_known`. A tag that landed after `tag_not_known` is never taken for agreed tests, as the next paragraph says.
- A cause that starts with `budget_`, on an update that met a conflict, means no budget could be held for the settling run and its review. The section on budgets applies, and once there is room the issue can go back to Todo with the label. A refusal of the gate's small hold, before the merge, leaves the issue ready and says nothing, as for any issue.
- `hand_back_failed` means Linear did not do every part of the hand-back. The next execution asks again for the parts not done, and only for those, the comment last. The comment is made at most once for the same two heads: once it has been asked for, it is asked again only when Linear said it did not make it, or answered with errors and no data at all, which means it ran none of the request. A comment whose answer was lost, or one that ran into errors part of the way, is never repeated. `detail` holds Linear's answer, and the credential `Linear account` is the first thing to check.
- `hand_back_stopped` means three tries for the same two heads still left a part undone, and the loop has stopped asking. It comes with the notice of the same name, described below. Three rows with the outcome `handing_back` and no `handed_back` after them mean the same, when the last answer could not be written. The next look then writes the notice, unless the table has it already, with a row of its own whose `detail` says so. The loop tries again by itself only once the pull request or the default branch has moved.
- An outcome that starts with `gate_` means the issue as it reads now did not pass the gate. It is in Backlog without the label, the pull request stays open, and a person reads the gate's reasons in the comment and decides.

Notice event `hand_back_stopped` is written once for a pair of heads, by the execution whose third try at a hand-back left a part undone, before the row that says so. If that execution ended before the notice, because n8n stopped or a table did not take a row, the next execution that looks at the open pull requests writes it, and before an issue is taken. The look reads the table `Notices` for the pull request and the two heads first, so a notice that is there already is not written again. It names the issue, the pull request, the head of its branch and of the default branch, what Linear confirmed and what it did not. When it confirmed none of it, nothing of the hand-back may show on the issue at all, which is why the notice is the place to look. A notice written by the look says that the last try ended before its answer was written down, so more may show on the issue than it says.

1. Find the rows: stage `update`, the issue key and the pull request's number in `pr_number`. `detail` of each second row holds what Linear answered.
2. Mend the cause before finishing by hand. A refusal of the whole request, or no answer three times, points to the credential `Linear account` or to Linear's status. A move to Todo that Linear refused points to the state ids under `linear.states` in `config/loop.yaml`: compare them with the team's states in Linear, and push the configuration again after a correction.
3. Finish the hand-back by hand if the pull request should still be brought up to date: the issue in Todo, the ready label on it, and a comment that names the pull request if there is none. The next execution takes it as an update. If it should not be, leave the issue in In Review, and the loop leaves the pull request alone until it or the default branch moves.

A tag `tests/<issue key>/v<n>` counts as agreed tests only when the Run log has the row of the planning that made it: the source `loop`, the stage `plan`, the outcome `planned`, the issue's key, that tag in `tests_tag` and in `head_sha` the commit the tag points at on GitHub. The runner pushes lightweight tags, so a tag that points at a tag object was made some other way and has no such row. Without that row the attempt ends with the cause `tests_not_agreed` before the gate is asked and before anything is held, and the row's `detail` gives the tag's commit. The issue goes to Backlog without the ready label, and its comment names the tag and says a person has to look, so the next execution does not take it again. The usual way to get there is a planner whose tag push ended with `tag_not_known` and landed all the same, which its row shows. A tag deleted and pushed again by hand gets there too, since its commit is no planning's.

1. Find the planner's row for the issue: the stage `plan`, most likely with the cause `tag_not_known`. Its `head_sha` is the commit the planner meant to tag.
2. Delete the tag on GitHub, for example with `git push origin :refs/tags/tests/<issue key>/v1` from a clone of the node's repository. Without the planning's row the review of a later change has no plan to read the agreed tests from, so the tag is not kept.
3. Put the ready label back on the issue and move it to Todo. The next execution plans it again and makes the tag anew, with its row.

The comment is asked for once for the issue and the tag. If Linear did not take the label off or move the issue, the row's `detail` says so and the issue is still ready. The next execution then ends the same way, again before the gate and without holding anything, and asks Linear only to take the label off and move the issue, until it has. The comment is asked for again only after a report that Linear ran none of, which the row's `detail` marks with `linear: not run`.

A writer that starts from agreed tests now starts from the default branch merged into them. A conflict there ends the attempt before a writer starts, with the cause `merge_conflict` or the runner's `merge_` code, the files in `merge_conflicts` or in `detail`, and the issue in Backlog without the label. The planner adds files under `test/acceptance/<issue key>/` and nowhere else, and the runner refuses any conflict in those paths. In practice, then, this is `merge_closed_path`: the default branch changed the same acceptance tests after they were agreed. The tests then need a new version, which no part of the loop makes yet (D-039). A write whose push ends with `merge_not_fast_forward` found its branch on GitHub already, with commits it does not have, from an earlier attempt or from a person. Look at that branch before the issue goes back to Todo.

With `merge.open_pull_requests` above 0 and that many open pull requests of the loop, no new issue is taken, and open ones that stop merging are still brought up to date. GitHub lists at most 100 open pull requests against the default branch in one answer, by anyone. When it gives 100, the loop's count is not known, and with a limit set that also counts as being at it. Close or merge pull requests until fewer than 100 are open. Nothing writes a row or a notice for this, so the loop looks idle. Merge or close pull requests, or raise the limit in `config/loop.yaml` and run `scripts/build-loop-config.py` and `scripts/push-loop-config.py`.

If GitHub does not list the pull requests, or the Run log cannot be read, no issue is taken in that execution, and no row says so either. Ready issues that stay in Todo while executions succeed and write no rows point to this. Check the credential `GitHub App account` and GitHub's status page. Do not open the execution's data to find out, because n8n keeps GitHub's answers with it and one of them can carry a short-lived token.

## Everything is stuck

1. `scripts/stop-all.sh` ends every run without asking n8n or the runner.
2. `scripts/loop-switch.py stop "<reason>"` keeps the loop from taking more work when n8n comes back.
3. `docker compose ps` from the main checkout shows which service is down. `docker compose up -d` starts what is missing.
4. Read the ledger and the notices as in the first section, and deal with what the stuck executions left behind as in the section on a failed execution.

## After n8n was restored or the workflows were imported

An export in `workflows/` holds no credential, no webhook path and not the setting that names the failure workflow. After an import:

- set each credential by name on the nodes that use one
- give each webhook a path of its own and keep it out of the repository
- publish `When the loop fails`, then name it as the failure workflow of `Issue to pull request` and of `Weekly safety checks`
- publish `Weekly safety checks`
- push the configuration with `scripts/push-loop-config.py`

## Not built yet

These events have a design in D-061 and no procedure, because the loop does not yet act on them: a pause when a provider is down for many tries in a row, and notices sent by mail. A new version of agreed tests after the default branch changed them, a month notice when the month's line refuses a settling run, and a row or notice when the look at open pull requests could not be made are not built either. More than one run at a time was tried with replays and is not switched on (`records/trials/`). A failed execution does not yet mark its issue in Linear.
