---
id: h01
title: Keep a store of last responses and the next allowed request time
kind: Feature
requester: Maintainer
depends_on: [m03, m10, s09, m06]
requirements: [R-CA-01, R-CA-02, R-CA-03, R-CA-04, R-CA-05, R-CA-11]
fixtures: [locationforecast/lf-compact-bergen.json, locationforecast/lf-compact-bergen-ims.json, metalerts/ma-current-en.json, nowcast/nc-complete-bergen.json]
---

## What is wanted

MET's terms require clients to cache, to wait for `Expires` before asking again and to use conditional requests. A community node has no HTTP cache between executions and may not write files, so each workflow node must keep its own record of what MET last sent, in its workflow static data. This issue builds that record: one entry per normalised request URL, holding the body and the timing MET gave, and the next time the node is allowed to ask for that URL again. Serving from the record and sending conditional requests come in later issues. What this one delivers is an accurate record, so that those issues can trust it.

The specification fixes what an entry holds but not the names or layout inside workflow static data. The scenarios therefore state values. Times are compared as instants. Record the layout you choose in this issue's file under `docs/decisions/`.

## Acceptance criteria

### 1. A first response creates an entry with every field [R-CA-01, R-CA-03]

```gherkin
Scenario: The store records body, status and timing of a Forecast response
  Given the clock reads 2026-12-03T21:18:29Z
  And a MET Norway Weather node with Resource "Forecast", Operation "Get", Latitude 60.3913, Longitude 5.3221, Altitude 12 and Detail "Compact"
  And the node's workflow static data is empty
  When the node runs once
  And MET answers with the recorded response lf-compact-bergen
  Then the node's workflow static data holds exactly one entry, for the URL "https://api.met.no/weatherapi/locationforecast/2.0/compact?altitude=12&lat=60.3913&lon=5.3221"
  And the entry holds a body with the same content as test/fixtures/locationforecast/lf-compact-bergen.json
  And the entry holds status 200
  And the entry holds Last-Modified "Thu, 03 Dec 2026 21:18:28 GMT" exactly as received
  And the entry holds fetchedAt 2026-12-03T21:18:29Z
  And the entry holds Expires "Thu, 03 Dec 2026 21:48:52 GMT" and Date "Thu, 03 Dec 2026 21:18:28 GMT" exactly as received
  And the entry holds the receipt time 2026-12-03T21:18:29Z
  And the entry holds no revalidatedAt time
  And the entry holds the next allowed time 2026-12-03T21:48:53Z
```

The next allowed time is the receipt time plus 30 minutes 24 seconds (`Expires` minus `Date`), which is later than the 30-minute Forecast minimum (21:48:29) and the five-minute floor (21:23:29).

### 2. Each workflow node keeps its own store [R-CA-01]

```gherkin
Scenario: Two Forecast nodes in one workflow do not share entries
  Given a workflow with two MET Norway Weather nodes, "Forecast A" and "Forecast B", both with Resource "Forecast", Operation "Get", Latitude 60.3913, Longitude 5.3221, Altitude 12 and Detail "Compact"
  And both nodes have empty workflow static data
  When "Forecast A" runs at 2026-12-03T21:18:29Z and MET answers with the recorded response lf-compact-bergen
  And "Forecast B" runs at 2026-12-03T21:18:35Z and MET answers with the recorded response lf-compact-bergen
  Then two requests were sent, one by each node
  And the static data of "Forecast A" holds one entry with receipt time 2026-12-03T21:18:29Z and next allowed time 2026-12-03T21:48:53Z
  And the static data of "Forecast B" holds one entry with receipt time 2026-12-03T21:18:35Z and next allowed time 2026-12-03T21:48:59Z
```

### 3. Entries are keyed by the normalised URL [R-CA-02]

```gherkin
Scenario Outline: Parameters sorted by name, coordinates as sent, empty parameters left out
  Given the clock reads 2026-12-03T21:18:29Z
  And a MET Norway Weather node with Resource "Forecast", Operation "Get", Latitude <latitude>, Longitude <longitude>, Altitude <altitude> and Detail "<detail>"
  And the node's workflow static data is empty
  When the node runs once
  And MET answers 200 with the body and headers of the recorded response lf-compact-bergen
  Then the node's workflow static data holds exactly one entry, for the URL "<normalised URL>"

  Examples:
    | latitude | longitude | altitude | detail   | normalised URL                                                                                   |
    | 60.3913  | 5.3221    | 12       | Compact  | https://api.met.no/weatherapi/locationforecast/2.0/compact?altitude=12&lat=60.3913&lon=5.3221 |
    | 60.39134 | 5.32206   | 12       | Compact  | https://api.met.no/weatherapi/locationforecast/2.0/compact?altitude=12&lat=60.3913&lon=5.3221 |
    | 60.3913  | 5.3221    | (empty)  | Complete | https://api.met.no/weatherapi/locationforecast/2.0/complete?lat=60.3913&lon=5.3221            |
```

```gherkin
Scenario: Two spellings of the same point share one entry
  Given the node of scenario 1 ran at 2026-12-03T21:18:29Z with Latitude 60.3913, Longitude 5.3221 and Altitude 12, and MET answered with lf-compact-bergen
  When the same node runs at 2026-12-03T21:51:47Z with Latitude 60.39134, Longitude 5.32206 and Altitude 12
  And MET answers with the recorded response lf-compact-bergen-ims
  Then the node's workflow static data still holds exactly one entry, for the URL "https://api.met.no/weatherapi/locationforecast/2.0/compact?altitude=12&lat=60.3913&lon=5.3221"
```

### 4. The next allowed time follows MET's Expires on the local clock [R-CA-03]

```gherkin
Scenario: Expires is moved to the local clock using Date
  Given the clock reads 2026-12-03T21:20:00Z
  And the Forecast node of scenario 1 with an empty store
  When the node runs once
  And MET answers with the recorded response lf-compact-bergen, whose Date is "Thu, 03 Dec 2026 21:18:28 GMT" and Expires "Thu, 03 Dec 2026 21:48:52 GMT"
  Then the entry holds the next allowed time 2026-12-03T21:50:24Z
```

The node's clock is 92 seconds ahead of MET's here. The result is neither MET's `Expires` (21:48:52) nor the Forecast minimum (21:50:00).

### 5. A missing or unreadable Expires or Date counts as the receipt time [R-CA-03]

```gherkin
Scenario Outline: The first term falls back to the receipt time
  Given the clock reads 2026-12-03T21:18:29Z
  And the Forecast node of scenario 1 with an empty store
  When the node runs once
  And MET answers 200 with the body of lf-compact-bergen.json, Last-Modified "Thu, 03 Dec 2026 21:18:28 GMT", Expires <expires> and Date <date>
  Then the entry holds the next allowed time 2026-12-03T21:48:29Z

  Examples:
    | expires                         | date                            |
    | (header absent)                 | "Thu, 03 Dec 2026 21:18:28 GMT" |
    | "Thu, 03 Dec 2026 21:48:52 GMT" | (header absent)                 |
    | "0"                             | "Thu, 03 Dec 2026 21:18:28 GMT" |
```

With the first term gone, the 30-minute Forecast minimum decides.

### 6. Products without a minimum get the five-minute floor [R-CA-03]

```gherkin
Scenario Outline: The floor applies when Expires is near or already past
  Given the clock reads 2026-12-03T21:19:16Z
  And a MET Norway Weather node with Resource "Nowcast", Operation "Get", Latitude 60.3913 and Longitude 5.3221, and an empty store
  When the node runs once
  And MET answers 200 with the body of nc-complete-bergen.json, Last-Modified "Thu, 03 Dec 2026 21:16:54 GMT", Expires <expires> and Date <date>
  Then the entry holds the next allowed time 2026-12-03T21:24:16Z

  Examples:
    | expires                         | date                            | note                           |
    | "Thu, 03 Dec 2026 21:19:54 GMT" | "Thu, 03 Dec 2026 21:19:15 GMT" | as recorded in nc-complete-bergen |
    | "Thu, 03 Dec 2026 21:18:48 GMT" | "Thu, 03 Dec 2026 21:19:16 GMT" | Expires 28 seconds before Date |
```

### 7. Forecast minimum by region [R-CA-04]

```gherkin
Scenario Outline: 30 minutes inside the two Nordic boxes, 3 hours elsewhere
  Given the clock reads 2026-12-03T12:00:00Z
  And a MET Norway Weather node with Resource "Forecast", Operation "Get", Latitude <latitude>, Longitude <longitude>, no Altitude and Detail "Compact", and an empty store
  When the node runs once
  And MET answers 200 with the body of lf-compact-bergen.json, Date "Thu, 03 Dec 2026 12:00:00 GMT" and Expires "Thu, 03 Dec 2026 12:01:00 GMT"
  Then the entry holds the next allowed time <next allowed>

  Examples:
    | latitude | longitude | next allowed         | why                                     |
    | 60.3913  | 5.3221    | 2026-12-03T12:30:00Z | inside the first box                    |
    | 55       | 4         | 2026-12-03T12:30:00Z | corner of the first box, bounds inclusive |
    | 71.5     | 20        | 2026-12-03T12:30:00Z | corner of the first box                 |
    | 60       | 31.5      | 2026-12-03T12:30:00Z | corner of the second box                |
    | 54.99996 | 10        | 2026-12-03T12:30:00Z | rounds to 55 before the check           |
    | 54.9999  | 10        | 2026-12-03T15:00:00Z | just south of the first box             |
    | 60.3913  | 3.9999    | 2026-12-03T15:00:00Z | just west of the first box              |
    | 59.9999  | 25        | 2026-12-03T15:00:00Z | just south of the second box            |
    | 60       | 31.5001   | 2026-12-03T15:00:00Z | just east of the second box             |
    | 71.5001  | 10        | 2026-12-03T15:00:00Z | just north of both boxes                |
    | 35.6762  | 139.6503  | 2026-12-03T15:00:00Z | Tokyo                                   |
```

### 8. Weather alerts have a 10-minute minimum [R-CA-05]

```gherkin
Scenario: Get Many waits at least 10 minutes
  Given the clock reads 2026-12-03T21:50:44Z
  And a MET Norway Weather node with Resource "Weather Alert", Operation "Get Many", Language "en" and no filters, and an empty store
  When the node runs once
  And MET answers with the recorded response ma-current-en, whose Date is "Thu, 03 Dec 2026 21:50:44 GMT" and Expires "Thu, 03 Dec 2026 21:52:59 GMT"
  Then the node's workflow static data holds one entry, for the URL "https://api.met.no/weatherapi/metalerts/2.0/current.json?lang=en"
  And the entry holds the next allowed time 2026-12-03T22:00:44Z
```

### 9. A later 200 replaces the entry [R-CA-11]

```gherkin
Scenario: New data from MET replaces every field
  Given the entry of scenario 1, stored at 2026-12-03T21:18:29Z
  And the clock reads 2026-12-03T21:51:47Z
  When the same node runs again
  And MET answers with the recorded response lf-compact-bergen-ims (status 200)
  Then the entry holds a body with the same content as lf-compact-bergen-ims.json
  And the entry holds status 200 and Last-Modified "Thu, 03 Dec 2026 21:51:47 GMT"
  And the entry holds fetchedAt 2026-12-03T21:51:47Z and the receipt time 2026-12-03T21:51:47Z
  And the entry holds Expires "Thu, 03 Dec 2026 22:23:30 GMT" and Date "Thu, 03 Dec 2026 21:51:47 GMT"
  And the entry holds no revalidatedAt time
  And the entry holds the next allowed time 2026-12-03T22:23:30Z
```

### 10. A 203 is stored with its status [R-CA-11]

```gherkin
Scenario: A response from a deprecated or beta version is stored
  Given the clock reads 2026-12-03T21:18:29Z
  And the Forecast node of scenario 1 with an empty store
  When the node runs once
  And MET answers with status 203, the body of lf-compact-bergen.json and the recorded headers of lf-compact-bergen
  Then the entry holds status 203, Last-Modified "Thu, 03 Dec 2026 21:18:28 GMT" and the next allowed time 2026-12-03T21:48:53Z
```

### 11. Other responses leave an entry as it was [R-CA-11]

```gherkin
Scenario Outline: A failing or unreadable response does not touch the entry
  Given the entry of scenario 1, stored at 2026-12-03T21:18:29Z
  And the clock reads 2026-12-03T21:51:47Z
  When the same node runs again
  And MET answers <response>
  Then the item fails
  And every field of the entry is as it was after scenario 1, including the next allowed time 2026-12-03T21:48:53Z

  Examples:
    | response                                                                                                       |
    | status 500, Content-Type "text/plain;charset=UTF-8", body "500 Internal Server Error"                          |
    | status 404, Content-Type "text/plain;charset=UTF-8", body "404 Not Found"                                      |
    | status 403, Content-Type "text/plain;charset=UTF-8", body "403 Forbidden"                                      |
    | status 200, Content-Type "application/json", the recorded headers of lf-compact-bergen-ims and only the first 1000 bytes of lf-compact-bergen-ims.json |
```

The message each of these produces is not part of this issue.

### 12. A failing response creates no entry [R-CA-11]

```gherkin
Scenario: Nothing is stored for a URL whose first answer fails
  Given the clock reads 2026-12-03T12:00:00Z
  And a MET Norway Weather node with Resource "Forecast", Operation "Get", Latitude 35.6762, Longitude 139.6503, no Altitude and Detail "Complete", and an empty store
  When the node runs once
  And MET answers status 404 with Content-Type "text/plain;charset=UTF-8" and body "404 Not Found"
  Then the item fails
  And the node's workflow static data holds no entry for "https://api.met.no/weatherapi/locationforecast/2.0/complete?lat=35.6762&lon=139.6503"
```

## Recorded responses

- `test/fixtures/locationforecast/lf-compact-bergen.json`: the Bergen compact forecast, 200, received 21:18:29 UTC with `Date` 21:18:28, `Expires` 21:48:52 and `Last-Modified` 21:18:28 (all in its `.meta.json`).
- `test/fixtures/locationforecast/lf-compact-bergen-ims.json`: a later 200 for the same URL with new data, `Last-Modified` and `Date` 21:51:47, `Expires` 22:23:30.
- `test/fixtures/metalerts/ma-current-en.json`: current alerts in English, 200, `Date` 21:50:44 and `Expires` 21:52:59.
- `test/fixtures/nowcast/nc-complete-bergen.json`: a Bergen nowcast whose `Expires` is only 39 seconds after its `Date`.

## Depends on

- {{m03}}: the action node with Forecast Get and raw output.
- {{m10}}: the `source` block on every item, with the receipt and header times the store must keep.
- {{s09}}: Nowcast Get, used for the five-minute floor in scenario 6.
- {{m06}}: Weather Alert Get Many, used for the 10-minute minimum in scenario 8.

## Out of scope

- Returning a stored body instead of sending a request, `If-Modified-Since` and the handling of 304 belong to {{h02}}. How a 304 changes an entry is specified there.
- Size limits on stored bodies, timing kept without a body, one request per URL within an execution, and the times set after a 429 or a 502, 503 or 504 belong to {{h03}}.
- The 10-minute minimum also applies to Weather Alert Get Examples. That operation arrives with {{h07}} and is not checked here.
- Reuse of CAP files from Weather Alert Get belongs to {{h04}}.
- Output, Fields and Include Geometry are not part of the request, so by the rule of scenario 3 they cannot create a separate entry. The Output choices and Fields arrive with {{h09}}, Include Geometry with {{m06}}.
- The messages raised for 403, 404, 500 and unreadable bodies belong to {{m05}} and {{h08}}.
- The specification notes that n8n's documentation does not say when static data is saved, and that manual runs may start with an empty store. This is to be confirmed and is not decided here.

## References

- `docs/specification.md` section 6 (Stored responses and repeat requests) and section 16 (Known limits and open questions).
- Requirements R-CA-01, R-CA-02, R-CA-03, R-CA-04, R-CA-05 and R-CA-11 in `docs/requirements.md`.
