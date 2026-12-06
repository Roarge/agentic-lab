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

### What stays open

A process the agent leaves running could change a step's new folder after the harness's check and before the SDK reads it, and restore it before the check that follows the SDK's read. Within one step the SDK keeps the skills it read when it started, so such a change would last one step. Only a different user for the agent, or a folder the agent cannot write, would close it, and neither is built.
