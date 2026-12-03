---
id: s05
title: Validate the sun and moon time zone offset and encode its sign
kind: Feature
requester: Maintainer
depends_on: []
requirements: [R-SM-02]
fixtures: [sunrise/sr-sun-bergen-winter.meta.json, sunrise/sr-sun-bergen-summer.meta.json]
---

## What is wanted

Get Sun Events and Get Moon Events take an Offset, the time zone in which MET gives event times. MET does not check it: on 3 December 2026 `offset=%2B25:00` came back with status 200, so a wrong value gives plausible but wrong times with no warning. The node must therefore accept only `+HH:MM` or `-HH:MM`, with minutes 00 to 59 and a value from `-12:00` to `+15:00`, refuse `-00:00` because MET uses only `+00:00` for GMT, and refuse anything else before any request. The sign `+` goes out as `%2B`, as in the requests MET answered when the recorded responses were taken.

## Acceptance criteria

### 1. Positive offsets go out with the plus sign encoded [R-SM-02]

```gherkin
Scenario Outline: An offset at or east of GMT is accepted and its sign encoded
  Given Offset is "<offset>"
  When the node prepares the Offset for a request
  Then Offset is accepted
  And the query carries "offset=<sent>"

  Examples:
    | offset  | sent       |
    | +01:00  | %2B01:00   |
    | +02:00  | %2B02:00   |
    | +00:00  | %2B00:00   |
    | +05:30  | %2B05:30   |
    | +15:00  | %2B15:00   |
```

The first two rows match the queries recorded in `test/fixtures/sunrise/sr-sun-bergen-winter.meta.json` and `test/fixtures/sunrise/sr-sun-bergen-summer.meta.json`, which MET answered with 200.

### 2. Negative offsets go out as typed [R-SM-02]

```gherkin
Scenario Outline: An offset west of GMT is accepted unchanged
  Given Offset is "<offset>"
  When the node prepares the Offset for a request
  Then Offset is accepted
  And the query carries "offset=<offset>"

  Examples:
    | offset  |
    | -05:00  |
    | -09:30  |
    | -12:00  |
```

### 3. Values outside -12:00 to +15:00 are refused [R-SM-02]

```gherkin
Scenario Outline: An offset beyond the range is refused although MET would answer it
  Given Offset is "<offset>"
  When the node prepares the Offset for a request
  Then Offset is refused with an input error
  And no offset is produced for a request

  Examples:
    | offset  |
    | +15:01  |
    | +15:30  |
    | +25:00  |
    | -12:01  |
    | -13:00  |
```

### 4. Minus zero is refused [R-SM-02]

```gherkin
Scenario: GMT must be written with a plus sign
  Given Offset is "-00:00"
  When the node prepares the Offset for a request
  Then Offset is refused with an input error
  And no offset is produced for a request
```

### 5. Any other shape is refused [R-SM-02]

```gherkin
Scenario Outline: Only a sign, two hour digits, a colon and two minute digits are accepted
  Given Offset is "<offset>"
  When the node prepares the Offset for a request
  Then Offset is refused with an input error
  And no offset is produced for a request

  Examples:
    | offset     |
    | 01:00      |
    | +1:00      |
    | +01:5      |
    | +0100      |
    | +01        |
    | +01:60     |
    | +01:00:00  |
    | UTC+1      |
    | Z          |
```

## Recorded responses

- `test/fixtures/sunrise/sr-sun-bergen-winter.meta.json`: a request MET accepted with `offset=%2B01:00`.
- `test/fixtures/sunrise/sr-sun-bergen-summer.meta.json`: a request MET accepted with `offset=%2B02:00`.

## Out of scope

- The Sun and Moon operations, sending `offset` only when Offset is set, and the Date check: {{m07}}.
- Event times and `timeUtc`: {{s08}}.
- The Offset description and its `e.g.` example: {{h10}}.
- The specification fixes only the encoding of `+`. The colon is left unencoded in the recorded requests, and the scenarios follow them. The specification names no message text for a refused Offset, so the scenarios check only that it is refused as an input error. Whether spaces around an otherwise valid Offset, as in ` +01:00`, are trimmed or refused is not stated, and no scenario covers it.

## References

- `docs/specification.md` section 8.4, Sun and Moon.
- `docs/requirements.md`: R-SM-02.
