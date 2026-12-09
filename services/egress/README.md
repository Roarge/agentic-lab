# egress

A reverse proxy that runs once per writer run. The writer's harness is pointed at it with `ANTHROPIC_BASE_URL` and holds a placeholder key. The proxy forwards a fixed set of model API calls to one upstream over TLS, puts the real key on them, meters tokens and cost from every response, and stops forwarding when the run's budget is used up. `docs/sandbox.md` describes where it sits. It uses Node built-ins only.

## Listeners

**Writer listener**, port `WRITER_PORT` (default 8080) on one address: `WRITER_BIND` when it is set, and otherwise the container's one IPv4 address that is neither loopback nor `ADMIN_BIND`, which in a run is its address on the run network. With no such address, or more than one, the proxy does not start, so the model port never listens on `out` or on every interface. It accepts `POST` to the armed paths, by default `/v1/messages` and `/v1/messages/count_tokens`, with `?beta=true` as the only query allowed. Anything else gets an Anthropic-shaped error: other methods and paths, `CONNECT`, upgrades, absolute-form targets, bodies over the size limit, bodies that are not a JSON object, bodies nested more than 128 brackets deep, bodies with more structural characters (brackets, commas and colons outside strings) than `max_structural_tokens`, and a model that was not armed. Both of those limits are checked in one pass before the body is parsed, because a body of millions of tiny values costs the parser seconds and hundreds of MiB. Before arming, every request gets 503.

The request body is checked against an allow list of top-level fields: `model`, `messages`, `system`, `max_tokens`, `stream`, `stop_sequences`, `temperature`, `top_p`, `top_k`, `metadata`, `tools`, `tool_choice`, `thinking`, `output_config`, `output_format` and `context_management`. Any other field is refused, `mcp_servers` and `container` among them, and the refusal is counted under the field's name in `/usage` so that a field the harness really needs can be found and added. `service_tier` may only be `standard_only`, `speed` only `standard` and `inference_geo` only `global`, because the armed prices do not cover priority capacity, fast mode or US-only inference. A tool must have no `type` or the type `custom`. Server tools such as web search, web fetch and code execution are refused rather than priced, since they charge per use and make the provider contact other hosts for the writer. A response that still reports server tool use is flagged.

Content blocks in `system` and in every message are checked against an allow list too, including the blocks inside a `tool_result` and inside a document with a `content` source. A message may hold `text`, `image`, `document`, `tool_use`, `tool_result`, `thinking` and `redacted_thinking` blocks, and `system` only `text`. Images must be sent as `base64`, and documents as `base64`, `text` or `content`. A source by URL would have the provider fetch an address the writer chose, which is a way to send data out through the one allowed host. A `file` source and `container_upload` refer to what is held on the provider's side. Both are refused, as are search results, MCP blocks, server tool blocks and any type not on the list. Each block and each source may carry only the keys the API reference lists for it, so an `image` with a `base64` source and an extra `url` key is refused. `cache_control` and `citations` stay where the reference allows them, as do `transformations` on an image, `context` and `title` on a document and `toolset_name` on tool blocks. A `tool_use` may name a `caller` only of type `direct`, since any other caller is a server tool. The keys of a message itself are not checked, because the Agent SDK sends `output_config` on messages with the `system` role, which the reference does not list. The refusal is counted by block type, source type and key name, such as `image:url` or `image:base64.url`, and never by content. At most 100,000 blocks are checked in one request.

The `anthropic-beta` header is read as a comma-separated list, with repeated headers read as one. A value missing from the armed `allowed_betas` is refused and counted under its name, because a beta flag can switch on a feature or a price by header alone.

An accepted body goes upstream as the checked object written out again with `JSON.stringify`, so a key repeated at any depth reaches upstream once, with the value that was checked. Whitespace and key escapes can change on the way. A number beyond double precision, such as an integer above 2^53, would reach upstream rounded. Before that, when the run armed `drop_system_blocks`, every `system` text block whose text equals one of the listed texts, after trimming whitespace on both sides, is removed. A plain-string `system` that matches is removed, and so is a `system` list left empty. Nothing else in the body changes, and the model and cap checks read the same object that is sent. The number of blocks removed is recorded per request as `system_blocks_dropped`, without the text. The Agent SDK puts `You are a Claude agent, built on Anthropic's Claude Agent SDK.` in front of every system prompt whatever model is behind the proxy, and this is the way to take it out.

Request headers come from a short allow list (`content-type`, `accept`, `anthropic-version`, `user-agent`, `x-app`, `x-claude-code-session-id`, `x-stainless-*`), and the proxy sets `host`, `content-length`, `accept-encoding: identity`, the credential and `anthropic-beta` rebuilt from the values it checked. Response headers go back from an allow list too: `content-type`, `content-length`, `request-id`, `x-request-id`, `retry-after`, `x-should-retry` and the `anthropic-ratelimit-*` and `x-ratelimit-*` headers. Responses stream back unbuffered.

Caps are checked before each request is forwarded:

| Limit | Answer |
|---|---|
| Cost cap reached | 402 `billing_error`, `x-should-retry: false` |
| Request cap reached | 402 `billing_error`, `x-should-retry: false` |
| `max_in_flight` requests already in progress | 429 `rate_limit_error`, `retry-after: 1` |

The Anthropic SDKs do not retry the first two and do retry the third.

**Admin listener**, port `ADMIN_PORT` (default 8081) on the address in `ADMIN_BIND`, which has no default and may not be an unspecified address such as `0.0.0.0` or `::`. Every route needs `Authorization: Bearer <ADMIN_TOKEN>`.

| Route | Effect |
|---|---|
| `POST /arm` | One shot. A second call gets 409. A body that fails validation gets 400 and leaves the proxy unarmed |
| `GET /usage` | Token totals per price set and in all, exact cost, refusals by reason and by field name, unmetered, incomplete and client-closed responses, whether a cap was reached and by how much it was overshot, and one entry per forwarded request |
| `POST /disarm` | Forgets the key, cuts requests in flight and refuses everything from then on |
| `GET /healthz` | `{"status":"ok","state":...}` |
| `POST /recording` | `{"responses": N, "seconds": S}`, N from 1 to 8 and S from 1 to 600, 300 when left out. The responses to the next N requests forwarded within S seconds are kept, see below. Refused with 409 once disarmed |
| `GET /recording` | `{responses: [{path, model, status, content_type, bytes, truncated, complete, body_base64}], left}`. Each kept response is given once and then cleared |
| `POST /models` | One shot, on a proxy that was never armed, and the proxy cannot be armed after it. Reads the provider's list of models (D-144). See below |

Environment: `ADMIN_TOKEN` (per run, at least 32 characters), `ADMIN_BIND` (one IP address), `ALLOWED_UPSTREAM_HOSTS` (comma list, matched against the host and port of the upstream URL), `WRITER_BIND` (optional, one IP address), `WRITER_PORT`, `ADMIN_PORT`.

## Arm body

```json
{
  "upstream": "https://api.anthropic.com",
  "auth_header": "x-api-key",
  "key": "...",
  "allowed_paths": ["/v1/messages"],
  "allowed_betas": ["interleaved-thinking-2025-05-14"],
  "models": {
    "claude-haiku-5-5": {
      "input": 0.1, "output": 0.5, "cache_read": 0.01, "cache_write_5m": 0.125, "cache_write_1h": 0.2,
      "long_prompt": {
        "threshold_tokens": 100000,
        "input": 0.5, "output": 2.5, "cache_read": 0.05, "cache_write_5m": 0.625, "cache_write_1h": 1
      }
    }
  },
  "caps": { "cost_usd": 2.5, "requests": 400, "max_in_flight": 4 },
  "upstream_timeout_ms": 600000,
  "max_request_bytes": 16777216,
  "max_structural_tokens": 250000,
  "drop_system_blocks": ["You are a Claude agent, built on Anthropic's Claude Agent SDK."]
}
```

`auth_header` is `x-api-key` (Anthropic) or `bearer` (Fireworks, with `https://api.fireworks.ai/inference` as the upstream). Prices are USD per million tokens with at most six decimals. `long_prompt` is optional. When a request's prompt (uncached input, cache reads and cache writes together) is over `threshold_tokens`, the whole request, output included, is priced from it. That is the rule the Anthropic pricing page gives for Claude Haiku 5.5. `caps.cost_usd`, `caps.requests` and `caps.max_in_flight` (1 to 16) are required. So is `allowed_betas`, a list of up to 64 lower-case beta names, which may be empty. `allowed_paths`, `upstream_timeout_ms` (idle time on the upstream socket, default 600000) `max_request_bytes` (default 16 MiB), `max_structural_tokens` (1000 to 20000000, default 250000) and `drop_system_blocks` (up to 16 texts of 1 to 500 characters) are optional. Unknown fields are refused.

## List of models

`POST /models` takes `{"format": "anthropic" | "fireworks", "upstream": "https://api.anthropic.com", "key": "..."}`. The upstream is an origin from `ALLOWED_UPSTREAM_HOSTS` with no path, and the auth header follows from the format: `x-api-key` for Anthropic and `bearer` for Fireworks. The path and query of each page are fixed in `src/list.ts`: `GET /v1/models?limit=1000`, then `after_id`, for Anthropic, and `GET /v1/accounts/fireworks/models?pageSize=200&filter=supports_serverless%3Dtrue`, then `pageToken`, for Fireworks. At most 20 pages of 8 MiB each, 20 seconds each, and 5,000 ids. The answer is 200 `{format, ids, pages, dropped}`, the ids sorted and without repeats, with any value dropped and counted that is not in the strict form of the provider's ids (`[a-z0-9][a-z0-9._-]{0,99}` for Anthropic, `accounts/<account>/models/` before that for Fireworks) or that holds the key. A Fireworks model is listed only when its `supportsServerless` is `true`, whatever the query's filter did. A failure is 502 `{format, error, status?}`, where `error` is `provider_status`, `unreachable`, `timeout`, `too_large`, `unreadable`, `too_many_pages`, `too_many_models` or `stopped`, and `status` is the provider's for `provider_status`. Nothing the provider wrote is passed on. The key is forgotten when the list is read, and disarm stops a list being read. The writer listener stays unarmed throughout and answers 503.

## Metering

Usage is read from the JSON body or, for streams, from `message_start` and every `message_delta` as the bytes pass. Each field keeps the highest valid value seen, because `message_delta` counts are cumulative. That reads Anthropic, where input counts come in `message_start`, and Fireworks, where `message_start` holds zeros and the final `message_delta` holds the counts. A value that is not a whole, non-negative count is ignored and never lowers anything. A count that goes down, or a value that is not a count, is flagged.

A client that hangs up does not stop the charge, so the proxy keeps reading the upstream response to its end and meters it. The request counts as in flight until then. Only disarm and the upstream idle timeout cut an upstream response short.

Cost is computed in integer pico-USD from token totals kept per price set. Cache writes whose lifetime the response does not state are priced at the one-hour rate and flagged. A response from a model that was not armed is priced at the highest armed price in each category and flagged.

## Recording

Off until `POST /recording` asks for it (D-140). The body of each kept response is stored as its bytes came from the upstream, up to 1 MiB, and 4 MiB across the responses not yet read, with `truncated` set when it was longer. Of the response's headers only the content type is kept, and nothing of the request but its path and model. `complete` says whether the response reached its end. Disarm stops recording and forgets what was kept, and the writer listener answers 404 on both routes. The runner uses it to record streams for the tests, through `POST /stream-recordings`.

## What it guarantees

- The writer side never sees the key, and the key is never logged, written to disk or returned. The arm body's raw bytes are zeroed after parsing. Strings made from them, the key among them, cannot be wiped and may stay in memory until garbage collection.
- Only the armed upstream is contacted, over https. Plain http is possible only through a factory option used by the tests.
- No request is forwarded after a cap is reached or after disarm.
- The overshoot past the cost cap is at most `max_in_flight` times the cost of one response, since the cap is checked before forwarding and no more than that many responses can be under way when it is crossed. The overshoot is reported.

## What it does not

- A stream that the upstream itself cuts early is recorded with what was seen and flagged. On Fireworks that can be zero, because the counts only come at the end.
- Batch prices and server tools are not priced. Server tools are refused instead.
- It does not inspect what the model is asked or answers.

## Commands

From the repository root: `npm run typecheck`, `npm run lint`, `npm test`. The authoritative run is on Node 24: `docker build -f services/egress/Dockerfile --target test .`
