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

Forecast, Nowcast and Subseasonal Forecast take an optional Altitude, which MET wants in whole metres. When a user gives one, the node rounds it to the nearest metre and refuses, before any request, a value below -500 or above 9000. As for coordinates, a half metre rounds away from zero, the range is checked on the rounded value, and a value that is not a finite number written with a dot as the decimal separator is refused as an input error. MET states no range itself. The bounds sit just outside the lowest and highest ground on Earth, so a typing slip such as 12000 is caught before it reaches MET. An Altitude left empty is simply not sent.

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

### 2. Fractions round to the nearest metre, halves away from zero [R-CO-04]

```gherkin
Scenario Outline: An altitude with a fraction is rounded to the nearest whole metre, a half away from zero
  Given Altitude is <input>
  When the node prepares the altitude for a request
  Then Altitude is accepted
  And the altitude sent is "<sent>"

  Examples:
    | input    | sent  |
    | 12.4     | 12    |
    | 12.6     | 13    |
    | 12.5     | 13    |
    | -3.7     | -4    |
    | -3.5     | -4    |
    | 8999.6   | 9000  |
    | -499.6   | -500  |
    | 9000.4   | 9000  |
    | -500.4   | -500  |
```

The last two rows lie outside -500 to 9000 as given and inside it once rounded, so they are accepted.

### 3. Values outside -500 to 9000 once rounded are refused [R-CO-04]

```gherkin
Scenario Outline: An altitude outside the range once rounded is refused before any request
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
    | 9000.5 |
    | -500.5 |
```

Once rounded, 9000.5 becomes 9001 and -500.5 becomes -501, so both are refused.

### 4. An empty Altitude is left out [R-CO-04]

```gherkin
Scenario: No Altitude means nothing to round and nothing to refuse
  Given Altitude is not set
  When the node prepares the altitude for a request
  Then nothing is refused
  And no altitude is produced for the request
```

### 5. Text that is not a dot-decimal number is refused [R-CO-04]

```gherkin
Scenario: An altitude written with a decimal comma is refused before any request
  Given Altitude is the text "12,5"
  When the node prepares the altitude for a request
  Then Altitude is refused with an input error
  And no altitude text is produced for a request
```

## Recorded responses

- `test/fixtures/locationforecast/lf-compact-bergen.meta.json`: a request MET accepted with `altitude=12`.

## Depends on

- {{s01}}: the shortest decimal form and the input error style that coordinates already use.

## Out of scope

- Which operations offer Altitude and where `altitude` goes in their query: {{m03}} for Forecast, {{s09}} for Nowcast and {{s10}} for Subseasonal Forecast.
- The Altitude parameter description: {{h10}}.
- The specification names no message text for a refused Altitude, so the scenarios check only that it is refused with an input error.

## References

- `docs/specification.md` section 5, Coordinates and other inputs.
- `docs/requirements.md`: R-CO-04.
