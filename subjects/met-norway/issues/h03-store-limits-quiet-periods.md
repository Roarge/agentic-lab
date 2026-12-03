---
id: h03
title: Limit the store, keep timing without bodies and pause after refusals
kind: Feature
requester: Maintainer
depends_on: [h01, m05, h04]
requirements: [R-CA-12, R-CA-13, R-CA-14, R-ER-13, R-ER-14, R-ER-15]
fixtures: [locationforecast/lf-compact-bergen.json, locationforecast/lf-complete-bergen.json, locationforecast/lf-complete-tokyo.json, metalerts/ma-cap-first-alert.xml]
---

## What is wanted

Workflow static data is saved with the workflow, so the store from {{h01}} must stay small. Large bodies are not kept, and older bodies make room for newer ones. Timing must outlive a dropped body, so that losing a body never lets the node ask MET early. A repeat that comes too early with nothing stored stops with a message saying when the request is allowed again. Within one execution, many input items for the same place cost one request. When MET signals overload, the node backs off: a 429 pauses every request from the node for 10 minutes and a 502, 503 or 504 holds back that URL for at least 60 seconds. A 403 sets no pause, because the operator may fix the Contact and try again at once.

## Acceptance criteria

Unless a step says otherwise, every MET answer below is status 200 with the body of `lf-compact-bergen.json`, a `Date` equal to the clock and an `Expires` one minute later. Every Forecast node uses Operation "Get", Detail "Compact", Longitude 5.3221, no Altitude and Raw output (Output "Raw" once {{h09}} offers the choice), and the latitudes used lie in the Nordic box, so each Forecast entry's next allowed time is its receipt time plus 30 minutes. A "body of N bytes" means a valid JSON body whose size after decompression is within 1,000 bytes of N, with no whitespace outside strings, for example `lf-complete-bergen.json` with its `properties.timeseries` list repeated until it reaches that size. Times in messages are written as in the specification's examples, such as `2026-12-03T12:30:00Z`.

### 1. A body over 512 kB is not stored, its timing is [R-CA-12, R-CA-13]

```gherkin
Scenario: Too large to keep
  Given a Forecast node with Latitude 60.01 and an empty store
  And the clock reads 2026-12-03T12:00:00Z
  When the node runs and MET answers with a body of 600000 bytes
  Then the item succeeds
  When the node runs again at 2026-12-03T12:10:00Z
  Then no request is sent
  And the item fails with an input error whose message is "MET Norway allows this request again at 2026-12-03T12:30:00Z"
  When the node runs again at 2026-12-03T12:30:01Z
  Then one request is sent
```

### 2. At most 20 bodies, least recently used removed first [R-CA-12, R-CA-13]

```gherkin
Scenario: Using a stored body protects it from removal
  Given a Forecast node with an empty store
  When it runs at 2026-12-03T12:00:00Z with Latitude 60.01
  And it runs at 2026-12-03T12:01:00Z with Latitude 60.02
  And it runs at 2026-12-03T12:02:00Z with 18 input items, Latitude 60.03 to 60.20 in steps of 0.01
  Then 20 requests have been sent and 20 bodies are stored
  When it runs at 2026-12-03T12:03:00Z with Latitude 60.01
  Then no request is sent and the item's source.fromStore is true
  When it runs at 2026-12-03T12:04:00Z with Latitude 60.21
  Then one request is sent
  When it runs at 2026-12-03T12:05:00Z with Latitude 60.02
  Then no request is sent
  And the item fails with an input error whose message is "MET Norway allows this request again at 2026-12-03T12:31:00Z"
  When it runs at 2026-12-03T12:05:10Z with Latitude 60.01
  Then no request is sent and the item's source.fromStore is true
```

Latitude 60.02 was the least recently used body when the 21st arrived. Latitude 60.01 was stored earlier but used at 12:03.

### 3. At most 1 MB of bodies in total [R-CA-12]

```gherkin
Scenario: The total size limit removes the oldest body
  Given a Forecast node with an empty store
  When it runs at 2026-12-03T12:00:00Z with Latitude 60.01 and MET answers with a body of 300000 bytes
  And it runs at 2026-12-03T12:01:00Z with Latitude 60.02 and MET answers with a body of 300000 bytes
  And it runs at 2026-12-03T12:02:00Z with Latitude 60.03 and MET answers with a body of 300000 bytes
  And it runs at 2026-12-03T12:03:00Z with Latitude 60.04 and MET answers with a body of 300000 bytes
  And it runs at 2026-12-03T12:04:00Z with Latitude 60.01
  Then no request is sent for Latitude 60.01
  And the item fails with an input error whose message is "MET Norway allows this request again at 2026-12-03T12:30:00Z"
  When it runs at 2026-12-03T12:04:10Z with Latitude 60.02
  Then no request is sent and the item's source.fromStore is true
```

The sizes stay clear of the question whether kB and MB mean 1000 or 1024: three bodies hold at most 903,000 bytes, four at least 1,196,000.

### 4. CAP files are removed last [R-CA-12]

```gherkin
Scenario: A CAP file outlives older Forecast bodies
  Given a MET Norway Weather node with an empty store
  When it runs at 2026-12-03T12:00:00Z with Resource "Weather Alert", Operation "Get" and the id "2.49.0.1.578.0.261203220000.0847_1_0"
  And MET answers with the recorded response ma-cap-first-alert
  And it runs at 2026-12-03T12:01:00Z as a Forecast node with Latitude 60.01
  And it runs at 2026-12-03T12:01:30Z as a Forecast node with 18 input items, Latitude 60.02 to 60.19 in steps of 0.01
  Then 20 bodies are stored
  When it runs at 2026-12-03T12:02:00Z as a Forecast node with Latitude 60.20
  Then one request is sent
  When it runs at 2026-12-03T12:03:00Z with Resource "Weather Alert", Operation "Get" and the same id
  Then no request is sent and the item's source.fromStore is true
  When it runs at 2026-12-03T12:03:10Z as a Forecast node with Latitude 60.01
  Then no request is sent
  And the item fails with an input error whose message is "MET Norway allows this request again at 2026-12-03T12:31:00Z"
```

The CAP body was the least recently used when the 21st body arrived, so the oldest Forecast body went instead.

### 5. Timing is kept for up to 200 URLs, oldest removed first [R-CA-13]

```gherkin
Scenario: The 201st URL pushes out the oldest timing
  Given a Forecast node with an empty store
  When it runs at 2026-12-03T12:00:00Z with Latitude 60.001
  And it runs at 2026-12-03T12:00:01Z with Latitude 60.002
  And it runs at 2026-12-03T12:00:02Z with 199 input items, Latitude 60.003 to 60.201 in steps of 0.001
  And it runs at 2026-12-03T12:10:00Z with Latitude 60.002
  Then no request is sent
  And the item fails with an input error whose message is "MET Norway allows this request again at 2026-12-03T12:30:01Z"
  When it runs at 2026-12-03T12:10:05Z with Latitude 60.001
  Then one request is sent
```

Latitude 60.002 keeps its timing although its body was removed under the 20-body limit. Latitude 60.001 has lost both.

### 6. One request per normalised URL within an execution [R-CA-14]

```gherkin
Scenario: Duplicate items share one request
  Given the clock reads 2026-12-03T12:00:00Z
  And a MET Norway Weather node with Resource "Forecast", Operation "Get", Detail "Complete", Raw output and an empty store
  When it runs once with these input items:
    | latitude | longitude | altitude |
    | 60.3913  | 5.3221    | 12       |
    | 35.6762  | 139.6503  |          |
    | 60.39134 | 5.32206   | 12       |
  And MET answers the Bergen request with the recorded response lf-complete-bergen and the Tokyo request with the recorded response lf-complete-tokyo
  Then exactly two requests are sent
  And the outputs for input items 1 and 3 both have data with the same content as test/fixtures/locationforecast/lf-complete-bergen.json
  And the output for input item 2 has data with the same content as test/fixtures/locationforecast/lf-complete-tokyo.json
```

```gherkin
Scenario: The rule holds when the body cannot be stored
  Given the clock reads 2026-12-03T12:00:00Z
  And a Forecast node with an empty store
  When it runs once with two input items, both with Latitude 60.01
  And MET answers with a body of 600000 bytes
  Then exactly one request is sent
  And the outputs for both input items have data with the content of that body
```

### 7. After a 502, 503 or 504 the URL rests for at least 60 seconds [R-ER-14]

```gherkin
Scenario Outline: A server fault holds back the URL
  Given a Forecast node with Latitude 60.01
  And the node stored a body for that URL at 2026-12-03T11:00:00Z, with next allowed time 2026-12-03T11:30:00Z
  And the clock reads 2026-12-03T12:00:00Z
  When the node runs and MET answers status <status> with Content-Type "text/plain;charset=UTF-8" and body "<status>"
  Then the item fails with the message "MET Norway is temporarily unavailable"
  When the node runs again at 2026-12-03T12:00:30Z
  Then no request is sent
  And the node outputs the body stored at 11:00 with source.fromStore true

  Examples:
    | status |
    | 502    |
    | 503    |
    | 504    |
```

```gherkin
Scenario: A server fault with no stored body stops the repeat
  Given a Forecast node with Latitude 60.02 and an empty store
  And the clock reads 2026-12-03T12:00:00Z
  When the node runs and MET answers status 503 with Content-Type "text/plain;charset=UTF-8" and body "503"
  And the node runs again at 2026-12-03T12:00:30Z
  Then no request is sent
  And the item fails with an input error whose message is "MET Norway allows this request again at " followed by a time no earlier than 2026-12-03T12:01:00Z
```

### 8. After a 429 the node pauses for 10 minutes [R-ER-13]

```gherkin
Scenario: A quiet period covers every URL of the node
  Given a Forecast node with Latitude 60.01
  And the node stored a body for that URL at 2026-12-03T11:00:00Z, with next allowed time 2026-12-03T11:30:00Z
  And the clock reads 2026-12-03T12:00:00Z
  When the node runs and MET answers status 429 with Content-Type "text/plain;charset=UTF-8", body "429" and no Retry-After header
  Then the item fails with the message "MET Norway is limiting requests from this n8n instance"
  When the node runs at 2026-12-03T12:05:00Z with Latitude 60.01
  Then no request is sent
  And the node outputs the body stored at 11:00 with source.fromStore true
  When the node runs at 2026-12-03T12:05:10Z with Latitude 60.02, for which nothing is stored
  Then no request is sent
  And the item fails with an input error whose message is "Requests to MET Norway are paused until 2026-12-03T12:10:00Z"
  When the node runs at 2026-12-03T12:10:01Z with Latitude 60.02
  Then one request is sent
```

The stored body for 60.01 is returned during the pause although its own next allowed time passed long before.

### 9. A 403 sets no pause [R-ER-15]

```gherkin
Scenario: The operator can try again at once
  Given a Forecast node with Latitude 60.01 and an empty store
  And the clock reads 2026-12-03T12:00:00Z
  When the node runs and MET answers status 403 with Content-Type "text/plain;charset=UTF-8" and body "403 Forbidden"
  Then the item fails with the message "MET Norway refused the request"
  When the node runs again at 2026-12-03T12:00:10Z
  Then one request is sent
  When the node runs at 2026-12-03T12:00:20Z with Latitude 60.02
  Then one request is sent
```

## Recorded responses

- `test/fixtures/locationforecast/lf-compact-bergen.json`: a 35,231-byte Forecast body, used as the ordinary answer with the headers set in each scenario.
- `test/fixtures/locationforecast/lf-complete-bergen.json`: the Bergen Complete forecast, 88,260 bytes, used in scenario 6 and as the base for larger bodies.
- `test/fixtures/locationforecast/lf-complete-tokyo.json`: the Tokyo Complete forecast, used in scenario 6.
- `test/fixtures/metalerts/ma-cap-first-alert.xml`: a CAP file for the alert `2.49.0.1.578.0.261203220000.0847_1_0`, used in scenario 4.

The 429, 403, 502, 503 and 504 responses are described in the scenarios and are not recorded. No recording with these statuses exists.

## Depends on

- {{h01}}: the store, its entries and the next allowed time.
- {{m05}}: the messages for 403, 429 and 502 to 504, and the stop after a 403 or 429 within an execution.
- {{h04}}: Weather Alert Get and its stored CAP files, used in scenario 4.

## Out of scope

- Serving a repeat from a stored body and conditional requests belong to {{h02}}. Scenarios here rely on them only to show that a body is still stored.
- Within one execution, a 403 or 429 stops all further requests, and with Continue On Fail each remaining item gets the same error. That is {{m05}}. This issue covers what carries over to later executions.
- Reusing a stored CAP file without any request belongs to {{h04}}.
- The trigger's 10-minute polling floor belongs to {{h06}}.
- The specification says "at least 60 seconds" after a 502, 503 or 504 and gives no upper bound, so the scenarios check only that a repeat within 60 seconds is held back.
- The specification does not say whether kB and MB count 1000 or 1024 bytes, nor whether size is measured on the body as received or as stored. The sizes in the scenarios give the same result under every reading.
- The output for the second of two duplicate items in scenario 6 is not marked here as from the store or not. The specification does not say.

## References

- `docs/specification.md` section 6 (Stored responses and repeat requests) and section 9 (Errors).
- Requirements R-CA-12, R-CA-13, R-CA-14, R-ER-13, R-ER-14 and R-ER-15 in `docs/requirements.md`.
