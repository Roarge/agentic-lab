# Reviewed controls, 6 December 2026

The form is that of [the record for 5 December 2026](2026-12-05-reviewed-controls.md). One control was handed to a reviewer to break.

## The skills a planner or writer may load

| | |
|---|---|
| Guards | That a planner or writer loads the skills of the node's `.claude/skills/` as the harness copied them at the run's commit and nothing else of `.claude/`, with no front-matter key that starts a subagent, changes the model or runs a command, and that the skill set the Run log records is the set the agent had (D-087) |
| Code | `harness/src/skills.ts`, the skills part of `harness/src/main.ts`, `services/runner/src/skills.ts`, `Assess run` and `Build the record` in the workflows, and the node repository's guard samples for `.claude/` in its pull request 29 |
| Built by | `claude-opus-5-5`, effort not recorded |
| Builder's tests at the end | Harness 82 tests, runner 394, workflows 12, and the node repository's `pr-guard-test.sh` 158 of 158. CI green on pull request 70 at `4c92023` |
| Attacked by | `claude-opus-5-5`, effort not recorded, given the code and the properties to break and not the builder's account of it |
| Passes | One review. Its findings were fixed in the next commit of pull request 70, which was not reviewed again before this record was written |

### The review

| Defect | Severity | Fix |
|---|---|---|
| The agent runs as the harness's user and could change the plugin's folder. Each step of a session starts the SDK again, which read the changed folder: a `SKILL.md` given `context: fork` and `model` sent a request under the planted model id and started a subagent in the next step | Blocking | The harness keeps the copy in memory, writes it to a new folder before every step, reads it back, and stops the run when the folder differs before the step or once the SDK has read it. A test runs the change against the pinned SDK |
| A skill added to the folder loaded although the `skills` option did not name it, so the option does not limit a plugin's skills, and the recorded skill set could differ from the loaded one | Blocking | The same fresh copy, and the run stops when the init message reports another set of the plugin's skills. A test shows the SDK reporting the added skill |
| D-087 and the pull request's text said the `skills` option enabled exactly the skills copied, and that changing the copy changed only what the agent's own run reads | Not recorded | Both corrected to what the code does |
| A skill folder that is a link was skipped without a word | Minor | Listed under refused with the reason `it is a link` |

### A second finding, closed

A process the agent left running could change a step's new folder after the harness's check and before the SDK read it, and restore it before the check that follows the SDK's read. The builder recorded it as open, and an automated security review flagged it in `harness/src/main.ts`. It is closed in the commit after `34ac522` on pull request 70. Before every step the harness, as PID 1 of its container, stops and kills every other process and refuses the step when any survives 20 rounds, and it loads no skills when it is not PID 1. It also compares the names and descriptions of the skills the SDK reports at start with the copy. `harness/test/processes.test.ts` runs a process that left its shell through `setsid` and kept rewriting every copy, in a new PID namespace with the test as PID 1. The test skips where no such namespace can be made. A copy the agent cannot write, in the read-only task folder, would be stronger and is not built.
