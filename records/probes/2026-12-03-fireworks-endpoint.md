# Fireworks Messages endpoint probe, 3 December 2026

A compatibility probe of `POST https://api.fireworks.ai/inference/v1/messages`, the endpoint Fireworks documents as compatible with Anthropic's Messages API. It was run from a throwaway n8n workflow with the stored Fireworks credential, so the key stayed in n8n. The workflow is archived (`5r8c94hAzexsZfKs`). One row per request is in the n8n Data Table `Endpoint probe` (`CdXn9cRsIfiLmFzJ`), 71 rows.

The requests went straight from n8n and not through the egress proxy or the harness. This probe narrows the list of candidates. It does not replace the harness probe of issue 7.

## Totals

71 requests, 66 with status 200 and 5 with status 400. 5,141 uncached input tokens, 2,061 cache-read input tokens and 2,118 output tokens across eight models. At the highest of the eight list prices that is below USD 0.05. The exact figure per model was not computed.

## Models

All ids are under `accounts/fireworks/models/`. Prices are USD per million tokens as input, cached input and output, read on 3 December 2026 from fireworks.ai/pricing, and from the model's own page for Hy4 Flash and Qwen4 Max.

| Model id | Basic request, 64 tokens | Tool call | Tool result round trip | Price |
|---|---|---|---|---|
| `kimi-k3` | Thinking block only, stopped at the token limit | Yes | Yes | 3.00 / 0.30 / 15.00 |
| `kimi-k3p1-pro` | Thinking, then text | Yes | Yes | 2.00 / 0.20 / 10.00 |
| `glm-5p3` | Text | Yes | Yes | 1.40 / 0.26 / 4.40 |
| `glm-5p3-flash` | Thinking block only, stopped at the token limit | Yes | Yes | 0.15 / 0.03 / 0.50 |
| `deepseek-v4p1-flash-1017` | Thinking, then text | Yes | Yes | 0.30 / 0.006 / 1.20 |
| `minimax-m3` | Thinking, then text. 134 input tokens for a seven-word prompt | Yes | Yes | 0.30 / 0.06 / 1.20 |
| `hy4-flash` | Thinking, then text | Yes, with text before the tool call | Yes | 0.07 / 0.003 / 0.281 |
| `qwen4-max` | Text | Yes | Stopped at 128 tokens, thinking then text | 1.50 / 0.075 / 4.50 |

Every model answered the tool request with a `tool_use` block whose input was the object `{"path":"README.md"}`.

## Usage accounting

Every model returns `input_tokens`, `output_tokens`, `cache_creation_input_tokens` and `cache_read_input_tokens`. Fireworks caches prompt prefixes without being asked: `cache_read_input_tokens` was above zero on repeated prefixes, up to 361, and `input_tokens` then excludes the cached part. `cache_creation_input_tokens` was always 0. The proxy's price table for a Fireworks model therefore needs the cached-input price.

In a stream, `message_start` carries the full set of usage fields with `output_tokens` at 1, and the last `message_delta` carries the four token fields with the totals. Seen on `glm-5p3` and `deepseek-v4p1-flash-1017`.

## Request shapes the Claude Agent SDK sends

Tried on five models: `kimi-k3p1-pro`, `glm-5p3`, `deepseek-v4p1-flash-1017`, `minimax-m3` and `qwen4-max`. Each shape was added alone to the basic request.

| Shape | Result |
|---|---|
| `system` as an array of text blocks, one with `cache_control` | 200 on all five |
| A message with role `system` after the user message | 200 on all five |
| `thinking: {type: "adaptive"}` | 200 on all five |
| `output_config: {effort: "medium"}` | 200 on all five |
| `context_management: {edits: []}` | 200 on all five |
| `metadata.user_id` | 200 on all five |
| A tool with `defer_loading: true` | 200 on all five |
| Header `anthropic-beta` with three of the SDK's flags | 200 on all five |
| `thinking: {type: "enabled", budget_tokens: 1024}` with `max_tokens: 256` | 400 on all five. The request itself was invalid, because the budget must be below `max_tokens`, so this says nothing about support |

## Not determined

- Whether a 200 means the field was used or ignored. This holds for every accepted shape, and for effort in particular.
- The request shapes on `kimi-k3`, `glm-5p3-flash` and `hy4-flash`, which were left out to stay under the request limit.
- Whether `thinking: enabled` works with a valid budget.
- One call to `deepseek-v4p1-flash-1017` took 38 seconds. One observation, no conclusion.
