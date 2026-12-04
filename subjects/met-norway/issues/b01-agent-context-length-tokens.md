---
id: b01
title: Forecast as an AI tool overflows the model's context
kind: Bug
requester: User
depends_on: []
requirements: []
fixtures: []
---

## What is wanted

I have an AI Agent node in n8n that answers questions such as "Will it rain in Tromsø tomorrow afternoon?" and uses the MET Norway Weather node as its tool. With Detail set to Complete the run stops with this error from the model provider:

```
400 This model's maximum context length is 128000 tokens. However, your messages resulted in 391204 tokens. Please reduce the length of the messages.
```

A Complete forecast holds more than 80 time steps with every variable, and the agent passes all of it to the model. Even with Compact the answer uses about 40,000 tokens, which costs money on every question.

The agent only ever needs a few hours or days, so I would like Forecast Get to take an optional time window, From and To, given in UTC, and return only the time steps inside it. Left empty, it returns every step as today. The request to MET stays the same, since MET has no such parameter, and only the output is cut.

## Acceptance criteria

- With From and To empty, Forecast Get returns every time step, as now.
- With From `2026-12-05T12:00:00Z` and To `2026-12-05T18:00:00Z`, only steps whose `time` falls in that range are returned, both ends included.
- The window applies to Simplified and Selected Fields output. Raw output stays exactly as MET sent it.
- A From later than To is refused before any request with an input error.
- The request sent to MET is the same with or without a window.
