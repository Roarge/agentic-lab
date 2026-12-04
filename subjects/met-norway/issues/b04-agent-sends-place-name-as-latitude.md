---
id: b04
title: An AI agent passing a place name as latitude gets a vague error
kind: Bug
requester: User
depends_on: []
requirements: []
fixtures: []
---

## What is wanted

I use the node as a tool for an AI Agent in n8n. Every so often the agent ignores the instructions in the tool description and fills Latitude with a place name, such as `Bergen`, instead of a number. My system prompt also tells it to use decimal degrees, and it still happens about one time in twenty with a small model.

When this happens the run fails with `Cannot read properties of undefined (reading 'toFixed')`. The agent cannot make sense of that, so it gives up or invents a forecast. If the error said what was wrong, the agent would usually correct itself on the next call, which is what happens with other tools that give a clear message.

Latitude or Longitude that is not a number should be refused before any request, with an input error that names the field and says it needs a number in decimal degrees. The same should apply to Altitude.

## Acceptance criteria

- Latitude `Bergen` gives an input error that names Latitude and says a number in decimal degrees is needed, and no request is sent.
- Longitude `5,3221` with a decimal comma is refused in the same way, naming Longitude.
- Altitude `twelve` is refused in the same way, naming Altitude.
- Latitude `60.3913` and Longitude `5.3221` given as text, as an agent often does, are read as numbers and work as before.
