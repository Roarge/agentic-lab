---
id: h05
title: Add a Tide operation that turns MET's text table into items
kind: Feature
requester: User
depends_on: [m03, m05]
requirements: [R-TD-01, R-TD-02, R-TD-03, R-TD-04, R-TD-05]
fixtures: [tidalwater/tw-harbor-oslo.txt, tidalwater/tw-harbor-oslo.meta.json, tidalwater/tw-harbor-invalid.txt, tidalwater/tw-available.json]
---

## What is wanted

I keep an eye on water levels at a few Norwegian harbours and want an n8n workflow to warn me when the forecast total water level goes above a threshold. MET's tide forecast comes as a fixed-column text table with Norwegian headings, one row every ten minutes, and I cannot use it in a workflow without parsing it myself. I would like a Tide operation where I type a harbour name such as Oslo or Bodø and get one item per row, with the time in UTC and surge, tide, total and the surge percentiles as numbers in metres, plus the harbour and when MET last updated the table. If I mistype the harbour, I want the error to show me the names MET accepts, because the list changes and I have no other place to look it up. If the table ever comes back in a shape that cannot be read, I would rather get an error than wrong numbers.

## Acceptance criteria

### 1. Harbour is sent trimmed, in lower case and UTF-8 encoded [R-TD-01]

```gherkin
Scenario Outline: Harbour as typed and as sent
  Given the Tide resource with operation Get
  And Harbour <typed>
  When the node runs for one input item
  Then it sends one GET request to "https://api.met.no/weatherapi/tidalwater/1.1/"
  And the query holds exactly harbor=<sent>

  Examples:
    | typed          | sent            |
    | "oslo"         | oslo            |
    | "OSLO  "       | oslo            |
    | " Bodø "       | bod%C3%B8       |
    | "Ny-Ålesund"   | ny-%C3%A5lesund |
```

The quotes mark the exact value typed, spaces included. The encoding of `bodø` matches the `uri` that `test/fixtures/tidalwater/tw-available.json` lists for that harbour, and the request in `test/fixtures/tidalwater/tw-harbor-oslo.meta.json` matches the first row.

### 2. An unknown harbour gives an error that lists MET's harbours [R-TD-02]

```gherkin
Scenario: Harbour narnia
  Given the Tide resource with operation Get and Harbour "narnia"
  And MET answers with the recorded response test/fixtures/tidalwater/tw-harbor-invalid.txt (status 400, X-ErrorClass "Parameter")
  When the node runs for one input item
  Then the item fails with an API error
  And the error description contains each of the 35 harbour names that the second line of the body lists after "possible values are", from "andenes" to "ålesund"
  And among them "bodø", "ny-ålesund" and "tromsø" appear in UTF-8 as MET sent them
```

### 3. Each data row becomes one item with UTC time and numbers [R-TD-03]

```gherkin
Scenario: Tide table for Oslo
  Given the Tide resource with operation Get, Harbour "oslo" and Output Simplified
  And MET answers with the recorded response test/fixtures/tidalwater/tw-harbor-oslo.txt (status 200, content type text/plain, no content encoding)
  When the node runs for one input item
  Then it outputs 721 items, one per data row, in the order of the body
  And the items hold, among others:
    | item | time                 | surge | tide | total | surgePercentile0 | surgePercentile25 | surgePercentile50 | surgePercentile75 | surgePercentile100 |
    | 1    | 2026-12-03T00:00:00Z | 0.15  | 0.25 | 0.4   | 0.1              | 0.15              | 0.15              | 0.15              | 0.2                |
    | 2    | 2026-12-03T00:10:00Z | 0.16  | 0.24 | 0.4   | 0.1              | 0.15              | 0.15              | 0.16              | 0.21               |
    | 721  | 2026-12-08T00:00:00Z | 0.02  | 0.09 | 0.11  | -0.21            | -0.11             | -0.04             | 0.01              | 0.12               |
  And every value in the numeric columns is a number, not a string
```

The heading line `AAR MND DAG TIM MIN SURGE ...` also has 13 tokens but is not numeric, so it gives no item. Hour and minute in the body are not zero-padded, as in `2026  12   3   0  10`.

### 4. Negative zero is read as 0 [R-TD-03]

```gherkin
Scenario: Row with -0.00
  Given the Tide resource with operation Get, Harbour "oslo" and Output Simplified
  And MET answers with the recorded response test/fixtures/tidalwater/tw-harbor-oslo.txt (status 200)
  When the node runs for one input item
  Then the item with time "2026-12-03T04:50:00Z" holds surge 0.11, tide -0.11 and total 0
  And its total is positive zero, not negative zero
```

The row is line 39 of the body: ` 2026  12   3   4  50   0.11  -0.11  -0.00   0.06   0.10   0.10   0.10   0.16`.

### 5. A cut-off last line is not a data row [R-TD-03]

```gherkin
Scenario: Body that ends inside a row
  Given the Tide resource with operation Get, Harbour "oslo" and Output Simplified
  And MET answers with status 200, content type text/plain and a body made of lines 1 to 11 of test/fixtures/tidalwater/tw-harbor-oslo.txt followed by the line " 2026  12   3   0  20   0.16"
  When the node runs for one input item
  Then it outputs 2 items, with time "2026-12-03T00:00:00Z" and "2026-12-03T00:10:00Z"
```

This response is described and not recorded. The last line has 6 tokens, not 13, so it is not a data row. The body still has its heading line and two data rows, so it is readable.

### 6. Harbour, last update and units on every item [R-TD-04]

```gherkin
Scenario: Heading values for Oslo
  Given the Tide resource with operation Get, Harbour "oslo" and Output Simplified
  And MET answers with the recorded response test/fixtures/tidalwater/tw-harbor-oslo.txt (status 200)
  When the node runs for one input item
  Then every item holds harbour "OSLO", taken from the line after the "=====" line and trimmed
  And every item holds lastUpdated "2026-12-03T21:03:00Z", taken from the line " SIST OPPDATERT: 20261203 21:03 UTC "
  And every item holds units {"surge": "m", "tide": "m", "total": "m", "surgePercentile0": "m", "surgePercentile25": "m", "surgePercentile50": "m", "surgePercentile75": "m", "surgePercentile100": "m"}
```

### 7. A body without the column heading line is unreadable [R-TD-05]

```gherkin
Scenario Outline: Heading line missing or changed
  Given the Tide resource with operation Get, Harbour "oslo" and Output Simplified
  And MET answers with status 200, content type text/plain and the body of test/fixtures/tidalwater/tw-harbor-oslo.txt <change>
  When the node runs for one input item
  Then the item fails with an API error
  And the failure cause is "temporarily-unavailable"
  And the message is "MET Norway sent a response that could not be read"
  And no items are output

  Examples:
    | change                                         |
    | with line 9, the column heading line, removed |
    | with "TOTAL" in line 9 replaced by "SUM"       |
    | with "100p" removed from line 9                |
```

These responses are described and not recorded. All 721 data rows are still present, so the failure comes from the heading line alone.

### 8. A body with no data rows is unreadable [R-TD-05]

```gherkin
Scenario: Heading present but no rows
  Given the Tide resource with operation Get, Harbour "oslo" and Output Simplified
  And MET answers with status 200, content type text/plain and a body made of lines 1 to 9 of test/fixtures/tidalwater/tw-harbor-oslo.txt
  When the node runs for one input item
  Then the item fails with an API error
  And the failure cause is "temporarily-unavailable"
  And the message is "MET Norway sent a response that could not be read"
```

This response is described and not recorded.

## Recorded responses

- `test/fixtures/tidalwater/tw-harbor-oslo.txt`: the table for Oslo, 730 lines, 8 heading lines, the column heading line with two leading spaces, then 721 data rows from `2026-12-03T00:00:00Z` to `2026-12-08T00:00:00Z`. Sent without content encoding although gzip was offered.
- `test/fixtures/tidalwater/tw-harbor-invalid.txt`: status 400 for `harbor=narnia`, the second line listing 35 harbours separated by `|`.
- `test/fixtures/tidalwater/tw-available.json`: MET's list of harbours with their request addresses, showing `harbor=bod%C3%B8`.

## Depends on

- {{m03}}: the action node, Raw output of text bodies as a string, and the request rules.
- {{m05}}: the mapping of 400 responses to an API error, whose description carries MET's explanation.

## Out of scope

- The general rule for bodies that cannot be read, for other products and for empty or truncated JSON, belongs to {{h08}}. This issue covers only the Tide cases of R-TD-05.
- The message and failure cause of the 400 itself come from R-ER-01 in {{m05}}. Scenario 2 checks only that the list of harbours reaches the description.
- Reading gzip and plain bodies alike belongs to {{m02}}.
- Raw output, which gives the text body unchanged as a string, comes from {{m03}}.
- The Harbour parameter description and its example belong to {{h10}}.
- The specification does not ask the node to check Harbour against a list before sending, since MET's list changes without notice.

## References

- docs/specification.md section 2 (the Tide row) and section 8.7 (Tide).
- docs/requirements.md: R-TD-01, R-TD-02, R-TD-03, R-TD-04, R-TD-05. R-ER-09 gives the message used for an unreadable body.
