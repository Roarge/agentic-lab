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
| `effort` | `low`, `medium`, `high`, `xhigh` or `max` | Optional |

Any other field, and any value of the wrong type, stops the run before the agent starts. The message names the field and never repeats its value.

## What the agent gets

- Working directory `/workspace`, the given model and the given system prompt as a custom prompt, not the Claude Code preset.
- The tools `Read`, `Edit`, `Write`, `Glob`, `Grep` and `Bash`, in permission mode `dontAsk` with the same list allowed. Web tools, subagents, notebooks and skills are not offered and are denied by rule as well.
- `settingSources: []`, `strictMcpConfig: true`, no MCP servers, no plugins, no skills and no hooks. Nothing is read from `.claude/`, `CLAUDE.md` or `.mcp.json` in the workspace or in a home directory.
- A few settings passed inline by the harness, not read from any file: `attribution: false`, because otherwise the SDK tells the agent before the task to end each commit message with a `Co-Authored-By` line naming a Claude model, and `disableBundledSkills`, `disableAllHooks` and four built-in plugins switched off, because the init message reports them as loaded otherwise. The built-in `doctor` skill is still listed. The model never sees it, because the Skill tool is not offered.
- The prompt is passed as written (`verbatimPrompts`), so text that looks like a slash command or an `@path` mention is not expanded.
- No session is stored on disk.

The agent process gets an environment built from scratch and not the harness's own: the proxy URL, the placeholder key, `HOME`, `PATH`, author and committer from `git_author`, switches that stop non-essential traffic (`CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC`, `DISABLE_TELEMETRY`, `DISABLE_ERROR_REPORTING`, `DISABLE_AUTOUPDATER`), and every model variable set to the run's model (`ANTHROPIC_MODEL`, `ANTHROPIC_DEFAULT_OPUS_MODEL`, `ANTHROPIC_DEFAULT_SONNET_MODEL`, `ANTHROPIC_DEFAULT_HAIKU_MODEL`, `ANTHROPIC_SMALL_FAST_MODEL`, `CLAUDE_CODE_SUBAGENT_MODEL`), because the proxy refuses any model it was not armed with.

## Output

`/out/transcript.jsonl` holds every SDK message as it arrives, one JSON object per line.

`/out/result.json` is written at the end of every run, failed runs included. It holds the outcome (`completed`, `max_turns` or `error`) and any error, the SDK version, the Claude Code version from the init message, the model asked for and the model the init message reports, turns, the SDK's own cost estimate and usage as reported, timings, the SHA-256 of the system prompt, the tool list from the init message, and the MCP servers, slash commands, skills, plugins and agents that the init message reports as loaded. The init message does not say which settings sources were read, so `setting_sources_requested` records what the harness asked for.

The cost figure is the SDK's estimate. The proxy's meter is the one that counts.

Stdout carries one line of JSON per event (`start`, `init`, `assistant`, `result`, `signal`, `done`) with tool names and counts, never the task text or file content.

The SDK itself writes `~/.claude.json`, `~/.claude/` and `/tmp/claude-10001`, and creates `/tmp/cc-socks`, all on the temporary file systems. It needs nothing executable in `/tmp`.

## What the SDK adds to the prompt

Seen in the requests of the integration test with Claude Code 2.1.335. The task's `system_prompt` arrives as the third system block. Before it come a block `x-anthropic-billing-header: cc_version=...; cc_entrypoint=sdk-ts;` (`CLAUDE_CODE_ATTRIBUTION_HEADER=0` removes it) and the line `You are a Claude agent, built on Anthropic's Claude Agent SDK.`, for which no switch was found. After the task text the SDK sends a `role: "system"` message with an environment block: working directory, whether it is a git repository, platform, shell, the host's kernel version, two lines of advice on untrusted downloads and `curl`, the model (for a Claude id, "You are powered by the model named Opus 5.5"), and the date. The tool definitions include a `DeferredToolPlaceholder` entry with `defer_loading`. Default effort and `max_tokens` differ by model id.

Exit codes: 0 completed, 2 out of turns, 1 anything else.

## Image

Built from the repository root:

```
docker build -f harness/Dockerfile --target test .
docker build -f harness/Dockerfile -t agentic-lab/harness .
```

Node 24 slim pinned by digest, git, the pinned SDK with the native Claude Code binary for the platform, and the user `agent` with uid and gid 10001. The shell and the ordinary command-line tools of the base image stay, because the agent uses them. npm, npx, corepack and yarn are removed.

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

`npm test` runs the unit tests for task validation, the agent environment, result writing and the fake upstream.

`npm run test:integration --workspace harness` needs Docker and calls no real model. It builds the images, creates an internal network, starts `test/fake-upstream.ts` (a scripted Messages API that streams SSE and records every request) and runs the harness container with the flags above. It checks that the scripted file and commit appear with the right author and committer, that planted `CLAUDE.md`, `AGENTS.md`, `.claude/settings.json` hooks, skill, command, agent and `.mcp.json` reach no request and run nothing, that every request names only the run's model, that a run with `max_turns: 1` ends as `max_turns` with `result.json` written, and that a run through the real egress proxy image completes and is metered in `/usage`. For that run the fake also listens over TLS with a certificate from a throwaway CA, and the proxy trusts that CA through `NODE_EXTRA_CA_CERTS`. A packet capture in the harness's network namespace records every address it tried. Everything it creates is named `lab-harness-test-*` and removed at the end, and the findings and the first request body are written to the artefact directory it prints.
