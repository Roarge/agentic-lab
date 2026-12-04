---
id: c23
title: Give sun and moon times once, in UTC
kind: Improvement
requester: User
depends_on: []
requirements: []
fixtures: []
---

## What is wanted

When UTC times were added to Sun and Moon, the agreed scenarios had the sunrise item keep `time` as MET sends it, `2026-12-04T09:22+01:00`, and gain `timeUtc`, `2026-12-04T08:22:00Z`. That made sense for a bug fix. In daily use, though, two fields for one moment is one too many, and the people who build our workflows keep picking the wrong one.

`time` itself should hold the UTC time with seconds, and `timeUtc` should go. The scenarios below are this issue's own and state its change.

## Acceptance criteria

```gherkin
Scenario Outline: Sun events carry one time, in UTC
  Given the Sun and Moon resource with operation Get Sun Events and Output Simplified
  And MET answers with status 200 and the recorded sun events for Bergen on 4 December
  When the node runs for one input item
  Then the "<event>" item holds time "<time>"
  And it has no field "timeUtc"

  Examples:
    | event   | time                 |
    | sunrise | 2026-12-04T08:22:00Z |
    | sunset  | 2026-12-04T14:34:00Z |
```

## Recorded responses

- The recorded sun events for Bergen on 4 December, with times as MET sends them.
