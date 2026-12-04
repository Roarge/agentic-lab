# Harness probe of every configured model, 4 December 2026

One short task per model, run through the runner, the egress proxy and the harness exactly as the loop runs a writer, with the workflow `Probe a writer` and `scripts/probe-writer.py` (D-034). The task is `prompts/probe.task.md`: read two files, write `notes/tool-check.md` with two facts from the repository, run `npm run lint`, commit. The system prompt was the writers' own. Caps were USD 0.30, 20 turns and 7 minutes. Nothing was pushed, and each workspace was removed afterwards.

The runs were made between 04:16 and 04:22 CET with loop configuration `6bcfd6376a83`, harness SDK 0.3.335 and Claude Code 2.1.335, against `n8n-nodes-metno` at commit `9c02938`. The rows are in the Run log with the source `probe`.

## Result

All eleven models finished with exit code 0 and one commit holding the one file. Every model reported that lint passed. The proxy refused no request from any of them, so the request shapes the SDK sends are accepted for all eleven, and no cap was reached.

| Model | Turns | Requests | Seconds | Input tokens | Cache read | Cache write | Output tokens | Cost, USD | File content |
|---|---|---|---|---|---|---|---|---|---|
| `claude-haiku-5-5` | 4 | 4 | 8 | 415 | 25,898 | 10,367 | 616 | 0.0019 | As asked |
| `claude-sonnet-5-5` | 5 | 3 | 9 | 343 | 16,087 | 10,379 | 425 | 0.0325 | As asked |
| `claude-opus-5-5` | 7 | 4 | 12 | 341 | 26,653 | 10,656 | 673 | 0.0734 | As asked |
| `hy4-flash` | 9 | 7 | 14 | 14,663 | 33,774 | 0 | 589 | 0.0013 | As asked |
| `glm-5p3-flash` | 7 | 6 | 12 | 7,396 | 32,128 | 0 | 323 | 0.0022 | Both facts, with labels added |
| `deepseek-v4p1-flash-1017` | 11 | 10 | 25 | 9,999 | 65,650 | 0 | 1,095 | 0.0047 | Both facts, with labels added |
| `minimax-m3` | 10 | 7 | 16 | 7,986 | 41,907 | 0 | 866 | 0.0059 | As asked |
| `glm-5p3` | 7 | 4 | 9 | 7,142 | 18,146 | 0 | 243 | 0.0158 | As asked |
| `qwen4-max` | 7 | 6 | 14 | 21,577 | 20,480 | 0 | 383 | 0.0356 | As asked |
| `kimi-k3p1-pro` | 8 | 6 | 27 | 14,870 | 25,649 | 0 | 953 | 0.0444 | As asked |
| `kimi-k3` | 7 | 6 | 16 | 7,363 | 31,865 | 0 | 566 | 0.0401 | As asked |

Cost is the proxy's figure, from the usage each response reported and the prices in `config/models.yaml`. Seconds are the harness's own duration and exclude the workspace, which took 62 seconds the first time, while the dependency cache was built, and about one second each time after that.

The probes cost USD 0.1078 on Anthropic and USD 0.1501 on Fireworks in all.

## What it shows and what it does not

Tool calls, file writes, shell commands and commits work on every model through the harness. `glm-5p3-flash` and `deepseek-v4p1-flash-1017` wrote the two facts with a label before each, where the task asked for the values alone. On a task with exact expected text that habit would cost them.

The Claude models were billed cache writes of about 10,400 tokens for the system prompt and tools, and read them back on later turns. Fireworks reported no cache writes and counted between 18,000 and 66,000 tokens as cache reads, as the endpoint probe of 3 December found.

A task this small says nothing about how well a model writes code for an issue, and its cost is not the cost of an issue. No routing figure uses these rows.

## Before the probes

The first attempt to use the runner from n8n failed at the clone, because the stored GitHub App token had expired and the runner answered 502 (D-035). After that change the first probe's log shows the runner answering 401, n8n fetching a new token and the repeated request succeeding 62 seconds later.
