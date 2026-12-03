---
id: s01
title: Round latitude and longitude to four decimals and refuse bad values
kind: Feature
requester: Maintainer
depends_on: []
requirements: [R-CO-01, R-CO-02, R-CO-03]
fixtures: [locationforecast/lf-compact-lat91.txt, locationforecast/lf-compact-lat91.meta.json, oceanforecast/of-complete-sea.meta.json]
---

## What is wanted

MET's terms allow at most four decimals in a coordinate, and MET's caches only help when the same point is always spelled the same way. Latitude and longitude must therefore be rounded to four decimals, halves away from zero, working on the shortest decimal form of the value, so that a value such as 59.91395 rounds up even though its binary form sits just below the half. The rounded value goes out in its shortest decimal form, with no trailing zeros, no exponent and no minus sign on zero. A latitude or longitude that is out of range after rounding, or is not a finite dot-decimal number, is refused as an input error naming the parameter, so the node never spends a request on an answer MET would reject with 400.

## Acceptance criteria

### 1. Halves round away from zero on the decimal form [R-CO-01]

```gherkin
Scenario Outline: A coordinate with a half in the fifth decimal rounds away from zero
  Given Latitude is <input>
  When the node prepares the coordinates for a request
  Then Latitude is accepted
  And the latitude sent is "<sent>"

  Examples:
    | input     | sent     |
    | 59.91395  | 59.914   |
    | -0.12785  | -0.1279  |
    | 1.00005   | 1.0001   |
    | 0.00005   | 0.0001   |
    | -0.00005  | -0.0001  |
```

### 2. Rounding never truncates [R-CO-01]

```gherkin
Scenario Outline: A coordinate is rounded to the nearest fourth decimal, not cut
  Given Longitude is <input>
  When the node prepares the coordinates for a request
  Then Longitude is accepted
  And the longitude sent is "<sent>"

  Examples:
    | input      | sent      |
    | 10.75229   | 10.7523   |
    | -10.75229  | -10.7523  |
    | 59.913949  | 59.9139   |
    | 5.3221     | 5.3221    |
```

### 3. The sent form is the shortest decimal form [R-CO-02]

```gherkin
Scenario Outline: Trailing zeros, exponent notation and minus zero never reach MET
  Given Latitude is the number <input>
  When the node prepares the coordinates for a request
  Then the latitude sent is "<sent>"

  Examples:
    | input       | sent  |
    | 60.10004    | 60.1  |
    | 60          | 60    |
    | -0.00004    | 0     |
    | -0          | 0     |
    | 0.0000004   | 0     |
```

```gherkin
Scenario: The recorded sea point keeps its short form
  Given Latitude is 60.4 and Longitude is 4.5
  When the node prepares the coordinates for a request
  Then the latitude sent is "60.4" and the longitude sent is "4.5"
  And these match the query "lat=60.4&lon=4.5" of test/fixtures/oceanforecast/of-complete-sea.meta.json
```

### 4. Latitude is checked after rounding [R-CO-03]

```gherkin
Scenario Outline: Latitude must lie from -90 to 90 once rounded
  Given Latitude is <input> and Longitude is 5.3221
  When the node prepares the coordinates for a request
  Then the outcome is <outcome>

  Examples:
    | input      | outcome                                                     |
    | 90.00004   | accepted, latitude sent "90"                                |
    | -90.00004  | accepted, latitude sent "-90"                               |
    | 90.00005   | refused with an input error whose message contains "Latitude" |
    | -90.00005  | refused with an input error whose message contains "Latitude" |
    | 91         | refused with an input error whose message contains "Latitude" |
```

For a refused value, no coordinate text is produced for a request. MET's own answer to `lat=91`, which the node must never cause, is in `test/fixtures/locationforecast/lf-compact-lat91.txt`: status 400 with the line `Invalid parameter 'lat': Illegal latitude value`.

### 5. Longitude is checked after rounding [R-CO-03]

```gherkin
Scenario Outline: Longitude must lie from -180 to 180 once rounded
  Given Latitude is 60.3913 and Longitude is <input>
  When the node prepares the coordinates for a request
  Then the outcome is <outcome>

  Examples:
    | input       | outcome                                                       |
    | 180.00004   | accepted, longitude sent "180"                                |
    | -180        | accepted, longitude sent "-180"                               |
    | 180.00005   | refused with an input error whose message contains "Longitude" |
    | -181        | refused with an input error whose message contains "Longitude" |
```

### 6. Values that are not dot-decimal finite numbers are refused [R-CO-03]

```gherkin
Scenario Outline: Latitude given as text must be a finite number with a dot
  Given Latitude is the text "<text>" and Longitude is 5.3221
  When the node prepares the coordinates for a request
  Then Latitude is refused with an input error whose message contains "Latitude"
  And no coordinate text is produced for a request

  Examples:
    | text      |
    | 59,9139   |
    | sixty     |
    | Infinity  |
    | NaN       |
```

```gherkin
Scenario: Latitude given as dot-decimal text is accepted
  Given Latitude is the text "59.9139" and Longitude is 10.7522
  When the node prepares the coordinates for a request
  Then the latitude sent is "59.9139" and the longitude sent is "10.7522"
```

## Recorded responses

- `test/fixtures/locationforecast/lf-compact-lat91.txt` and `.meta.json`: MET's 400 answer to `lat=91`, showing what the refusal in scenario 4 saves.
- `test/fixtures/oceanforecast/of-complete-sea.meta.json`: a request sent as `lat=60.4&lon=4.5`, the short form scenario 3 expects.

## Out of scope

- Altitude, which has its own rounding and range: {{s02}}.
- Which operation sends `lat` and `lon` and in what order in the query: {{m03}} for Forecast and the issue of each other operation.
- Latitude without Longitude in Weather Alert Get Many: {{s06}}.
- Using the rounded point in the store key and for the Forecast minimum interval: {{h01}}.
- Parameter descriptions saying the node takes decimal degrees: {{h10}}.
- The specification fixes only that the message names the parameter, so the scenarios check for `Latitude` or `Longitude` in the message and nothing more. Whether a value written in exponent notation, such as the text `6e1`, counts as a dot-decimal number is not stated, and no scenario covers it.

## References

- `docs/specification.md` section 5, Coordinates and other inputs.
- `docs/requirements.md`: R-CO-01, R-CO-02, R-CO-03.
