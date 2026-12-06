# harness

The entry point of the writer container. It runs one coding agent through the Claude Agent SDK for TypeScript (`@anthropic-ai/claude-agent-sdk` 0.3.335, pinned) in `/workspace`, and records what happened in `/out`. The same image runs every model. It is pointed at the egress proxy with `ANTHROPIC_BASE_URL` and holds a placeholder key, and it does not know which provider is behind the proxy. `docs/sandbox.md` describes where it sits.

## Task

`/task/task.json`, mounted read-only:

| Field | Type | |
|---|---|---|
| `model` | string | The one model of the run |
| `system_prompt` | string | The whole system prompt. The harness adds nothing to it |
| `prompt` | string | The task |
| `max_turns` | integer, 1 to 1000 | |
| `git_author` | `{ name, email }` | Used as author and committer |
| `effort` | `low`, `medium`, `high`, `xhigh` or `max` | Passed as the SDK's `effort` option for every model |
| `max_output_tokens` | integer, 1 to 128000 | Set as `CLAUDE_CODE_MAX_OUTPUT_TOKENS` for every model. Claude Code lowers a value above a known model's cap to that cap |
| `disable_experimental_betas` | boolean | `true` sets `CLAUDE_CODE_DISABLE_EXPERIMENTAL_BETAS=1` |
| `answer_tries` | integer, 0 to 3 | Optional, 0 when left out. How many of the agent's answers are checked during the run, and so how often the session may be asked again (see below) |

Every field but `answer_tries` is required. Effort and the output limit are given for every model, because the SDK's defaults differ by model id: with neither set, a Claude id was sent effort `medium` and `max_tokens` 128000 and another id effort `high` and 32000.
Any other field, and any value of the wrong type, stops the run before the agent starts. The message names the field and never repeats its value.

## What the agent gets

- Working directory `/workspace`, the given model and the given system prompt as a custom prompt, not the Claude Code preset.
- The tools `Read`, `Edit`, `Write`, `Glob`, `Grep`, `Bash` and `Skill`, in permission mode `dontAsk` with the same list allowed. Web tools, subagents, notebooks and workflows are not offered and are denied by rule as well.
- `settingSources: []`, `strictMcpConfig: true`, no MCP servers and no hooks. Nothing is read from `CLAUDE.md`, `.mcp.json` or `.claude/` in the workspace or in a home directory, apart from the skills below.
- The skills of the workspace's `.claude/skills/`, and nothing else from it (D-087). Before the agent starts, the harness reads each skill into memory. A skill is taken when its folder is no link, is named with lower-case letters, digits and hyphens, holds a `SKILL.md` whose `name` matches, and holds regular files and folders only: at most 32 skills, 32 files and two levels of folders to a skill, 256 KiB to a file and 2 MiB in all, and a description of at most 1 KiB on one line. Each `SKILL.md` is written again with `name` and `description` alone, because the SDK acts on other keys: `context: fork` starts a subagent although the Agent tool is refused, and `model` sends requests under another model id. Before every step of the session the harness writes the copy as a plugin named `project` into a new folder under `/tmp`, reads it back, removes the previous step's folder and passes the new one as the only plugin, with `skipMcpDiscovery`. The agent sees the skills as `project:<name>`. The `skills` option names them, but the SDK loads every skill in a plugin's folder whatever it names, and the agent runs as the same user and can change the folder. So the run stops when the folder read back differs from the copy, before the step or once the SDK has read it, or when the SDK reports other skills of the plugin at start, by name or description. Before every step the harness also ends every process the agent left running, which could otherwise change the new copy. As PID 1 of its container it receives every orphan, and every other process there is the agent's. It refuses the step when one survives. The runner starts the container with Docker's init as PID 1 and the harness as its one child, so every orphan goes to the init, every process but the two is the agent's, and the init reaps the processes the harness ends, which Node as PID 1 would leave as zombies. The harness loads no skills unless it stands so, or is PID 1 itself. The SDK finds a project's skills only together with its settings, `CLAUDE.md`, commands and agents (`settingSources: ['project']`), which is why the skills go through a plugin.
- A few settings passed inline by the harness, not read from any file: `attribution: false`, because otherwise the SDK tells the agent before the task to end each commit message with a `Co-Authored-By` line naming a Claude model, `disableBundledSkills`, `disableAllHooks` and four built-in plugins switched off, because the init message reports them as loaded otherwise, and `disableSkillShellExecution`, because a skill's `` !`command` `` would otherwise run as the skill loads. The built-in `doctor` skill is still listed in the init message. The model never sees it, because the `skills` option enables only the plugin's skills.
- The prompt is passed as written (`verbatimPrompts`), so text that looks like a slash command or an `@path` mention is not expanded.
- No session is stored on disk, unless `answer_tries` is above 0. Then the session is kept in the agent's temporary home, `~/.claude/projects/`, so that it can be resumed.

The agent process gets an environment built from scratch and not the harness's own: the proxy URL, the placeholder key, `HOME`, `PATH`, author and committer from `git_author`, switches that stop non-essential traffic (`CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC`, `DISABLE_TELEMETRY`, `DISABLE_ERROR_REPORTING`, `DISABLE_AUTOUPDATER`), `CLAUDE_CODE_ATTRIBUTION_HEADER=0`, which leaves out the block that would open the system prompt with the client version and a fingerprint, `CLAUDE_CODE_MAX_OUTPUT_TOKENS` from the task, `CLAUDE_CODE_DISABLE_EXPERIMENTAL_BETAS=1` when the task asks for it, and every model variable set to the run's model (`ANTHROPIC_MODEL`, `ANTHROPIC_DEFAULT_OPUS_MODEL`, `ANTHROPIC_DEFAULT_SONNET_MODEL`, `ANTHROPIC_DEFAULT_HAIKU_MODEL`, `ANTHROPIC_SMALL_FAST_MODEL`, `CLAUDE_CODE_SUBAGENT_MODEL`), because the proxy refuses any model it was not armed with.

## Output

`/out/transcript.jsonl` holds every SDK message as it arrives, one JSON object per line.

`/out/result.json` is written at the end of every run, failed runs included. It holds the outcome (`completed`, `max_turns` or `error`) and any error, the SDK version, the Claude Code version from the init message, the model asked for and the model the init message reports, turns, the SDK's own cost estimate and usage as reported, timings, the SHA-256 of the system prompt, the tool list from the init message, and the MCP servers, slash commands, skills, plugins and agents that the init message reports as loaded. The init message does not say which settings sources were read, so `setting_sources_requested` records what the harness asked for. `applied` records what the harness used to shape the requests: model, effort, output limit, turns, the betas switch, permission mode, the tool lists, settings sources, the inline settings, the skills (`plugin`, the `names` copied, the `refused` ones with a fixed reason each, and a `sha256` over the copied files as written, or null when none was copied) and the agent's environment with the key and the proxy URL left out. The runner keeps its own record of the skill set, read from the commit and not from this file.

`final_message` holds the text of the agent's last assistant message that had any text, its text blocks joined by blank lines, cut to 20,000 bytes of UTF-8 at a character boundary. `final_message_truncated` says whether it was cut. It is null when the agent wrote no text. The runner hands it on as the writer's summary and scans it for model names.

The cost figure is the SDK's estimate. The proxy's meter is the one that counts.

The agent runs in the same container and can write to `/out`, so `result.json` is the agent's word, and the runner marks what it keeps of it `result_trusted: false`. The harness writes it through `.result.json.tmp`. Whatever stands at that name is removed first, a directory included, and the file is then created only if the name is free, without following a link. A directory at `result.json` is removed so that the rename can land.

Stdout carries one line of JSON per event (`start`, which also names the skills copied and counts those refused, `init`, `assistant`, `result`, `asked_again`, `signal`, `done`) with tool names and counts, never the task text or file content.

The SDK itself writes `~/.claude.json`, `~/.claude/` and `/tmp/claude-10001`, and creates `/tmp/cc-socks`, all on the temporary file systems. It needs nothing executable in `/tmp`.

## Asking again

With `answer_tries` above 0 (D-074), the harness does not end the run when the session ends in success. It writes the answer it would hand over, the final message exactly as `result.json` will carry it, to `/out/answer-<n>.txt`, and waits up to 60 seconds for `/task/answer-<n>.json`, which the runner writes after it has asked the control service about the answer (`services/runner/README.md`). The answer file is written whole through `.answer-<n>.tmp`, and whatever stands at either name is removed first and the file created only while the name is free, as for `result.json`. When the check file names this answer, by `n` and by the SHA-256 of its bytes, and says `valid: false` with a `message`, the harness resumes the same session with that message as the next prompt and the turns the task has left as its `maxTurns`, and logs `asked_again` with `n`. In any other case, the answer taken, no check, a check of another text or none in time, the run ends with the answer as it is. The session is asked again at most `answer_tries` times, never after a step that did not end in success, and never once the turns are used. The SDK counts `maxTurns` for each prompt of a session and not for the session, which a run against a scripted upstream showed on 5 December 2026 with SDK 0.3.335, so the harness holds every step to what the earlier steps left. A run of one step writes the SDK's result as it is, as before, so a run without `answer_tries` writes the same `result.json` as on `e7e5e26`. For more steps, `result.json` gives the last step's result with the turns, the durations, the permission denials and `usage` of every step added up. The SDK's `usage` counts the tokens of one step, so each count in it is summed and its other entries, such as the service tier, are the last step's. The SDK keeps the cost and the use of each model across a resume, which a run of SDK 0.3.335 against a scripted upstream showed on 5 December 2026 (USD 0.0075, 0.015 and 0.0225 after three steps of the same size), so the last step's cost estimate and model use are already those of the whole session. A stop, from the runner's wall clock or its disk limit, ends a wait for a check at once, so `result.json` is written before the runner's grace runs out.

## What the SDK adds to the prompt

Seen in the requests of the integration test with Claude Code 2.1.335. The task's `system_prompt` arrives as the second system block. Before it comes the line `You are a Claude agent, built on Anthropic's Claude Agent SDK.`, for which no switch was found. The proxy is to remove it. The billing header block that would come first is left out by `CLAUDE_CODE_ATTRIBUTION_HEADER=0`. After the task text the SDK sends a `role: "system"` message with an environment block: working directory, whether it is a git repository, platform, shell, the host's kernel version, two lines of advice on untrusted downloads and `curl`, the model (for a Claude id, "You are powered by the model named Opus 5.5"), and the date. The tool definitions include a `DeferredToolPlaceholder` entry with `defer_loading`.

With effort `high` and `max_output_tokens` 64000, both a Claude id and another id were sent `max_tokens` 64000 and `output_config.effort` `high` in every request. The `anthropic-beta` flags differ:

| | Betas |
|---|---|
| Claude id | `claude-code-20250219`, `context-management-2025-06-27`, `effort-2025-11-24`, `interleaved-thinking-2025-05-14`, `mid-conversation-tool-changes-2026-07-01`, `per-turn-control-2026-07-01`, `thinking-display-updates-2026-08-18`, `thinking-token-count-2026-05-13` |
| Other id | The same without `per-turn-control-2026-07-01` |
| Either, with `disable_experimental_betas` | `claude-code-20250219`, `effort-2025-11-24`, `interleaved-thinking-2025-05-14` |

For a Claude id the `role: "system"` message also carries `output_config.effort`, which the other id does not get. With `disable_experimental_betas` the body loses `context_management`, `thinking.display` and the `DeferredToolPlaceholder` tool, and the per-message effort goes. The `role: "system"` message is still sent, although the gateway guide lists it among what the variable removes.

Exit codes: 0 completed, 2 out of turns, 1 anything else.

## Image

Built from the repository root:

```
docker build -f harness/Dockerfile --target test .
docker build -f harness/Dockerfile -t agentic-lab/harness .
```

Node 24 slim pinned by digest, git, the pinned SDK with the native Claude Code binary for the platform, and the user `agent` with uid and gid 10001. The shell, npm, npx and the ordinary command-line tools of the base image stay, because the agent uses them: it runs the repository's own scripts, such as `npm run check`, against the dependency cache. It cannot install anything, because its only peer is the egress proxy, which forwards model calls and nothing else. corepack and yarn are removed.

It runs under the flags of `docs/sandbox.md`:

```
docker run --rm --network <internal net> --read-only --cap-drop ALL --security-opt no-new-privileges \
  --user 10001:10001 --pids-limit 512 --memory 2g \
  --tmpfs /tmp:rw,noexec,nosuid,size=256m --tmpfs /home/agent:rw,nosuid,size=256m,uid=10001,gid=10001 \
  -v <workspace volume>:/workspace -v <task volume>:/task:ro -v <out volume>:/out \
  -e ANTHROPIC_BASE_URL=http://<proxy>:8080 -e ANTHROPIC_API_KEY=placeholder agentic-lab/harness
```

`/workspace` and `/out` belong to `agent` in the image, so a fresh named volume mounted there takes that ownership.

## Tests

`npm test` runs the unit tests for task validation, the agent environment, result writing, the copy of the skills, the ending of left processes and the fake upstream. `test/processes.test.ts` runs `test/linger.ts` as PID 1 of a new PID namespace with `unshare`, starts a process that leaves its shell and keeps rewriting the copy, and checks that the harness ends it before the next copy, once as PID 1, where the ended processes stay as zombies, and once under a stand-in for the init, where none is left. It skips where no such namespace can be made. `test/skills-sdk.test.ts` also resumes a session after the harness has ended the processes of its first step and written a new copy, and checks that the history and the skill come through. `test/skills-sdk.test.ts` among them runs the pinned SDK and its binary with the harness's options against the fake upstream on the loopback address, with no container and no real model: a workspace with text planted in `CLAUDE.md`, `.claude/CLAUDE.md`, `AGENTS.md`, both settings files with hooks, a command, an agent and `.mcp.json`, and a skill whose front matter asks for a fork, another model, a tool and a hook and whose text holds a command. The script calls the Skill tool. The test checks that the skill is listed and its text loaded, that no planted text reaches a request, that no hook, MCP server or command ran, and that every request names the run's model under one system prompt. A second set of runs changes the plugin as an agent could, with a script in the workspace that gives `SKILL.md` a fork and another model and adds a skill. The next step's new copy brings in neither, the SDK started on the changed folder reports the added skill, which is the harness's reason to stop, and within one step the Skill tool gives the body copied and knows no added skill.

`npm run test:integration --workspace harness` needs Docker and calls no real model. It builds the images, creates an internal network, starts `test/fake-upstream.ts` (a scripted Messages API that streams SSE and records every request) and runs the harness container with the flags above. It checks that the scripted file and commit appear with the right author and committer, that planted `CLAUDE.md`, `AGENTS.md`, `.claude/settings.json` hooks, command, agent and `.mcp.json` reach no request and run nothing, that the planted skill is listed through the harness's plugin and no other skill or plugin is, and that its front matter brings in no other model, that every request names only the run's model, that a run with `max_turns: 1` ends as `max_turns` with `result.json` written, that the billing header block is gone, that a Claude id and another id get the same `max_tokens` and effort, with and without `disable_experimental_betas`, and that runs through the real egress proxy image complete and are metered in `/usage`. The proxy is armed with exactly the beta flags the direct runs sent, and each of the four combinations of model id and betas switch goes through it. For that run the fake also listens over TLS with a certificate from a throwaway CA, and the proxy trusts that CA through `NODE_EXTRA_CA_CERTS`. A packet capture in the harness's network namespace records every address it tried. Everything it creates is named `lab-harness-test-*` and removed at the end, and the findings and the first request body are written to the artefact directory it prints.
