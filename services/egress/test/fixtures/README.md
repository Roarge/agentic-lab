# Fixtures

Every response file in this folder, outside `recorded/`, was written by hand on 3 December 2026 from the published documentation. None of them is a recording of a real response. No key for either provider existed on the machine where they were written, so nothing could be recorded. Recorded responses go in `recorded/`, written by `scripts/record-streams.py` (D-140), each stream as `<provider>-<model>.sse` beside a `<provider>-<model>.meta.json` that gives the request body, the status, the content type, the SHA-256 of the stream and what the proxy metered. `test/recorded.test.ts` meters every stream there and the ones below, and compares the counts with the usage each stream reports.

The two streams in `recorded/` were recorded through the egress proxy on 9 December 2026: `anthropic-claude-haiku-5-5.sse` from Anthropic and `fireworks-hy4-flash.sse` from Fireworks. The Fireworks stream departs from the compatibility page in one respect. Its `message_start` carries 27 tokens in and 1 out, not zeros, and the final `message_delta` carries 27 and 32. All 32 tokens out went to a thinking block that ends with an empty `signature_delta`, and the text block after it is empty.

Sources used:

- Anthropic Messages API reference, for the fields of `usage` in a response, in `message_start` and in `message_delta`: https://platform.claude.com/docs/en/api/messages/create
- Anthropic streaming guide, for the event order and the statement that `message_delta` usage is cumulative: https://platform.claude.com/docs/en/build-with-claude/streaming
- Fireworks Anthropic compatibility page, for usage on its endpoint: `message_start` carries zeros, the one final `message_delta` carries the real counts, and `cache_creation_input_tokens` is always 0: https://docs.fireworks.ai/tools-sdks/anthropic-compatibility

| File | Shape it stands for |
|---|---|
| `anthropic-stream.sse` | Anthropic stream with input counts in `message_start`, two `message_delta` events with cumulative output counts, a ping, and text with multi-byte characters |
| `anthropic-stream-cache.sse` | Anthropic stream with cache writes split by lifetime in `message_start` and a final `message_delta` that repeats the input counts with larger values, as in the documented server tool example |
| `fireworks-stream.sse` | Fireworks stream with zeros in `message_start` and the counts in the final `message_delta` |
| `anthropic-message.json` | Anthropic non-streaming response with the full `usage` object |
| `fireworks-message.json` | Fireworks non-streaming response |
| `agent-sdk-requests.jsonl` | Three request bodies, with their `anthropic-beta` and `anthropic-version` headers, captured from the Agent SDK 0.3.335 talking to a scripted stand-in on 3 December 2026. Nothing in them comes from a real model. The other headers were left out, and the device and session ids and the operating system version were replaced with placeholders |

The model id `accounts/fireworks/models/example-open-model` is a placeholder and not a real model.
