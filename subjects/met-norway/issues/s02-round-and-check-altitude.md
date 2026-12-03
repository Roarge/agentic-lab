---
id: s02
title: Round altitude to whole metres and refuse values out of range
kind: Feature
requester: Maintainer
depends_on: [s01]
requirements: [R-CO-04]
fixtures: [locationforecast/lf-compact-bergen.meta.json]
---

## What is wanted

Forecast, Nowcast and Subseasonal Forecast take an optional Altitude, which MET wants in whole metres. When a user gives one, the node rounds it to the nearest metre and refuses, before any request, a value below -500 or above 9000. MET states no range itself. The bounds sit just outside the lowest and highest ground on Earth, so a typing slip such as 12000 is caught before it reaches MET. An Altitude left empty is simply not sent.

## Acceptance criteria

### 1. Whole metres go out as they are [R-CO-04]

```gherkin
Scenario Outline: An altitude in whole metres inside the range is accepted unchanged
  Given Altitude is <input>
  When the node prepares the altitude for a request
  Then Altitude is accepted
  And the altitude sent is "<sent>"

  Examples:
    | input | sent  |
    | 12    | 12    |
    | 0     | 0     |
    | -500  | -500  |
    | 9000  | 9000  |
```

The first row matches the query `altitude=12` in `test/fixtures/locationforecast/lf-compact-bergen.meta.json`.

### 2. Fractions round to the nearest metre [R-CO-04]

```gherkin
Scenario Outline: An altitude with a fraction is rounded to the nearest whole metre
  Given Altitude is <input>
  When the node prepares the altitude for a request
  Then Altitude is accepted
  And the altitude sent is "<sent>"

  Examples:
    | input    | sent  |
    | 12.4     | 12    |
    | 12.6     | 13    |
    | -3.7     | -4    |
    | 8999.6   | 9000  |
    | -499.6   | -500  |
```

### 3. Values outside -500 to 9000 are refused [R-CO-04]

```gherkin
Scenario Outline: An altitude outside the range is refused before any request
  Given Altitude is <input>
  When the node prepares the altitude for a request
  Then Altitude is refused with an input error
  And no altitude text is produced for a request

  Examples:
    | input  |
    | -501   |
    | 9001   |
    | 12000  |
    | -1000  |
```

### 4. An empty Altitude is left out [R-CO-04]

```gherkin
Scenario: No Altitude means nothing to round and nothing to refuse
  Given Altitude is not set
  When the node prepares the altitude for a request
  Then nothing is refused
  And no altitude is produced for the request
```

## Recorded responses

- `test/fixtures/locationforecast/lf-compact-bergen.meta.json`: a request MET accepted with `altitude=12`.

## Depends on

- {{s01}}: the shortest decimal form and the input error style that coordinates already use.

## Out of scope

- Which operations offer Altitude and where `altitude` goes in their query: {{m03}} for Forecast, {{s09}} for Nowcast and {{s10}} for Subseasonal Forecast.
- The Altitude parameter description: {{h10}}.
- The specification leaves three things open, and no scenario decides them. It does not say which way a value exactly half way between two metres, such as 12.5, rounds. It does not say whether the range check applies to the value as given or after rounding, which matters only for values such as 9000.4 or -500.4. It names no message text for the refusal, and does not say whether a value that is not a number, such as the text `12,5`, is refused.

## References

- `docs/specification.md` section 5, Coordinates and other inputs.
- `docs/requirements.md`: R-CO-04.
