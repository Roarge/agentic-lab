---
id: s08
title: Give sun and moon times in UTC and read the moon phase in both forms
kind: Bug
requester: User
depends_on: [m07, m10]
requirements: [R-SM-05, R-SM-06]
also_verifies: [R-OUT-06]
fixtures: [sunrise/sr-sun-bergen-winter.json, sunrise/sr-sun-bergen-summer.json, sunrise/sr-moon-bergen-winter.json]
---

## What is wanted

I use Get Sun Events to switch outdoor lights at sunset and compare the event times with other times in my workflow, which are all in UTC. The items only carry `time` as MET sends it, such as `2026-12-04T09:22+01:00`, with a local offset and no seconds, and my comparisons with full UTC timestamps went wrong around midnight. I expected each item to keep MET's `time` and also give the same moment in UTC with seconds, so I can compare it directly. With Get Moon Events I want the moon phase as a plain number of degrees on each moon item. MET's documentation shows the phase as an object with `value`, while the responses I get hold a bare number, and I need it to work whichever form MET sends.

## Acceptance criteria

### 1. Sunrise keeps its time and gains the UTC time [R-SM-05]

```gherkin
Scenario: Sunrise in Bergen in winter
  Given the Sun and Moon resource with operation Get Sun Events and Output Simplified
  And MET answers with the recorded response test/fixtures/sunrise/sr-sun-bergen-winter.json (status 200)
  When the node runs for one input item
  Then the "sunrise" item holds time "2026-12-04T09:22+01:00" unchanged
  And it holds timeUtc "2026-12-04T08:22:00Z"
```

### 2. Every sun event gains a UTC time, also across midnight [R-SM-05]

```gherkin
Scenario Outline: Sun events in winter and summer
  Given the Sun and Moon resource with operation Get Sun Events and Output Simplified
  And MET answers with the recorded response test/fixtures/sunrise/<file> (status 200)
  When the node runs for one input item
  Then the "<event>" item holds time "<time>" and timeUtc "<timeUtc>"

  Examples:
    | file                     | event         | time                   | timeUtc              |
    | sr-sun-bergen-winter.json | sunset        | 2026-12-04T15:34+01:00 | 2026-12-04T14:34:00Z |
    | sr-sun-bergen-winter.json | solarnoon     | 2026-12-04T12:28+01:00 | 2026-12-04T11:28:00Z |
    | sr-sun-bergen-winter.json | solarmidnight | 2026-12-04T00:28+01:00 | 2026-12-03T23:28:00Z |
    | sr-sun-bergen-summer.json | sunrise       | 2026-06-21T04:09+02:00 | 2026-06-21T02:09:00Z |
    | sr-sun-bergen-summer.json | sunset        | 2026-06-21T23:11+02:00 | 2026-06-21T21:11:00Z |
    | sr-sun-bergen-summer.json | solarmidnight | 2026-06-21T01:40+02:00 | 2026-06-20T23:40:00Z |
```

### 3. Other offsets and a time with seconds [R-SM-05]

```gherkin
Scenario Outline: Sunrise time in another form
  Given the Sun and Moon resource with operation Get Sun Events and Output Simplified
  And MET answers with status 200, content type application/json and the body of test/fixtures/sunrise/sr-sun-bergen-winter.json with "properties.sunrise.time" set to "<time>"
  When the node runs for one input item
  Then the "sunrise" item holds time "<time>" and timeUtc "<timeUtc>"

  Examples:
    | time                      | timeUtc              |
    | 2026-12-04T05:35+00:00    | 2026-12-04T05:35:00Z |
    | 2026-12-04T22:15-10:00    | 2026-12-05T08:15:00Z |
    | 2026-12-04T06:05+05:45    | 2026-12-04T00:20:00Z |
    | 2026-12-04T09:22:30+01:00 | 2026-12-04T08:22:30Z |
```

These responses are described and not recorded.

### 4. Moon items carry the phase sent as a bare number [R-SM-06]

```gherkin
Scenario: Moon phase as MET sends it today
  Given the Sun and Moon resource with operation Get Moon Events and Output Simplified
  And MET answers with the recorded response test/fixtures/sunrise/sr-moon-bergen-winter.json (status 200)
  When the node runs for one input item
  Then each of the 4 items holds moonphase 302.98 as a number
```

### 5. Moon items carry the phase sent as an object with value [R-SM-06]

```gherkin
Scenario: Moon phase in the documented form
  Given the Sun and Moon resource with operation Get Moon Events and Output Simplified
  And MET answers with status 200, content type application/json and the body of test/fixtures/sunrise/sr-moon-bergen-winter.json with "properties.moonphase" replaced by {"value": 288.54}
  When the node runs for one input item
  Then each of the 4 items holds moonphase 288.54 as a number
```

This response is described and not recorded.

### 6. Moon event times gain a UTC time as well [R-SM-05]

```gherkin
Scenario: Moon events in Bergen
  Given the Sun and Moon resource with operation Get Moon Events and Output Simplified
  And MET answers with the recorded response test/fixtures/sunrise/sr-moon-bergen-winter.json (status 200)
  When the node runs for one input item
  Then the items hold, in order:
    | event     | time                   | timeUtc              |
    | moonrise  | 2026-12-04T03:56+01:00 | 2026-12-04T02:56:00Z |
    | moonset   | 2026-12-04T13:26+01:00 | 2026-12-04T12:26:00Z |
    | high_moon | 2026-12-04T08:50+01:00 | 2026-12-04T07:50:00Z |
    | low_moon  | 2026-12-04T21:12+01:00 | 2026-12-04T20:12:00Z |
```

### 7. Items holding timeUtc mark it as derived [R-OUT-06]

```gherkin
Scenario Outline: The source of a sun or moon item names the derived field
  Given the Sun and Moon resource with operation <operation> and Output Simplified
  And MET answers with the recorded response test/fixtures/sunrise/<file> (status 200)
  When the node runs for one input item
  Then each of the 4 items holds timeUtc
  And each item's source.derived is exactly ["timeUtc"]
  And each item's source.derivedNote is exactly "Values in the derived fields are computed by n8n-nodes-metno and are not the responsibility of MET Norway."

  Examples:
    | operation       | file                      |
    | Get Sun Events  | sr-sun-bergen-winter.json |
    | Get Moon Events | sr-moon-bergen-winter.json |
```

## Recorded responses

- `test/fixtures/sunrise/sr-sun-bergen-winter.json`: sun events with offset `+01:00`, times such as `2026-12-04T09:22+01:00` without seconds, solar midnight just after local midnight.
- `test/fixtures/sunrise/sr-sun-bergen-summer.json`: sun events on 21 June with offset `+02:00`, solar midnight at `2026-06-21T01:40+02:00`.
- `test/fixtures/sunrise/sr-moon-bergen-winter.json`: moon events with `moonphase` sent as the bare number 302.98.

## Depends on

- {{m07}}: the Sun and Moon operations with their four simplified items per request.
- {{m10}}: the `source` block, with `derived` and `derivedNote`, that scenario 7 checks on Sun and Moon items.

## Out of scope

- `timeUtc` null for an event whose `time` is null or missing is part of {{m07}}.
- R-OUT-06 is owned by {{m10}}. This issue verifies only the part for items that hold `timeUtc`.
- Raw output keeps MET's body unchanged, as {{m03}} provides, so `moonphase` stays in the form MET sent there.
- The specification does not say what a moon item holds when `moonphase` is missing, null or in a form other than a number or an object with `value`. No scenario covers those cases.
- Sun items are not required to carry `moonphase`.

## References

- docs/specification.md section 8.4 (Sun and Moon).
- docs/specification.md section 7 (Output, derived fields).
- docs/requirements.md: R-SM-05, R-SM-06, and R-OUT-06 for `timeUtc`.
