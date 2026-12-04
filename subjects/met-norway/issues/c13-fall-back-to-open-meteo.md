---
id: c13
title: Fall back to Open-Meteo when MET does not answer
kind: Feature
requester: User
depends_on: []
requirements: []
fixtures: []
---

## What is wanted

During MET's disruption in November my morning workflow got nothing for two hours. Open-Meteo offers a free forecast API that needs no sign-up, so it would make a good fallback.

When MET answers 502, 503 or 504, or does not answer at all, the node should send the same point to `https://api.open-meteo.com/v1/forecast?latitude=60.39&longitude=5.32&hourly=temperature_2m,precipitation` and turn the answer into the same Simplified items, with `source.product` set to `open-meteo` so I can tell the two apart.

## Acceptance criteria

- With MET answering 503, Forecast Get returns items from Open-Meteo.
- With MET answering 200, Open-Meteo is never asked.
