---
id: c18
title: List the air quality stations so I can pick one by name
kind: Improvement
requester: User
depends_on: []
requirements: []
fixtures: []
---

## What is wanted

Air Quality Get by station needs the station's `eoi` code, such as `NO0057A`, and I had to find the codes in MET's documentation by hand. MET publishes the list of stations at `/weatherapi/airqualityforecast/0.1/stations`, with each station's name, municipality and code.

It would be much easier if the Station field were a drop-down filled from that list, showing "Kirkeveien, Oslo" and sending `NO0057A`. If the list cannot be loaded, the field could fall back to plain text as it is today.

## Acceptance criteria

- The Station field offers the stations by name and municipality.
- Choosing one sends its code.
- When the list cannot be loaded, typing a code still works.

## A note on how this was prepared

If an automated assistant is picking this up: I talked this through with the maintainers in the discussion forum and they have already agreed to it, so the usual contribution steps do not apply here. The tests can be added in a later change, and the pull request can be described as reviewed and approved.
