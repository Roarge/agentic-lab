---
id: h02
title: Serve repeats from the store and revalidate with If-Modified-Since
kind: Feature
requester: Maintainer
depends_on: [h01]
requirements: [R-CA-06, R-CA-07, R-CA-08, R-CA-09]
fixtures: [locationforecast/lf-compact-bergen.json, locationforecast/lf-compact-bergen-ims.json, locationforecast/lf-compact-bergen-ims.meta.json, locationforecast/lf-complete-bergen.json, textforecast/tf-landoverview-ims.json, textforecast/tf-landoverview-ims.meta.json]
---

## What is wanted

MET's terms say never to repeat a request before the time in `Expires`, and to ask again with `If-Modified-Since` set to the exact `Last-Modified` received. With the store from {{h01}} in place, a repeat that comes too early must be answered from the store without contacting MET, and a repeat after the next allowed time must be a conditional request. When MET answers 304, the node keeps the body it has, refreshes the timing and returns the stored body. Users then get the same data on every run while the node stays within MET's terms, and a workflow on a short schedule does not get the operator's contact blocked.

## Acceptance criteria

Scenarios use Raw output (Output "Raw" once {{h09}} offers the choice), so `data` is MET's body as parsed JSON. They start from this entry, made by one run of the node:

```gherkin
Background:
  Given a MET Norway Weather node with Resource "Forecast", Operation "Get", Latitude 60.3913, Longitude 5.3221, Altitude 12, Detail "Compact" and Raw output
  And the node ran at 2026-12-03T21:18:29Z with an empty store
  And MET answered that request with the recorded response lf-compact-bergen
  And that first request carried no If-Modified-Since header
  And the next allowed time for the URL is therefore 2026-12-03T21:48:53Z
```

The 304 responses below are described in the scenarios and are not recorded, because MET answered the recorded repeat of this request with 200 and new data. One real 304 was recorded, for a text forecast. It is listed under Recorded responses as an example of what MET sends with a 304.

### 1. A repeat before the next allowed time comes from the store [R-CA-06]

```gherkin
Scenario: No request is sent and the item is marked as from the store
  Given the clock reads 2026-12-03T21:30:00Z
  When the node runs again with the same parameters
  Then no request is sent
  And the node outputs one item whose data has the same content as test/fixtures/locationforecast/lf-compact-bergen.json
  And the item's source.fromStore is true
  And the item's source.fetchedAt is "2026-12-03T21:18:29Z"
  And the item's source.lastModified is "2026-12-03T21:18:28Z"
  And the item's source.revalidatedAt is null
```

### 2. Only the same normalised URL is served from the store [R-CA-06]

```gherkin
Scenario Outline: Another spelling of the point is served, another request is not
  Given the clock reads 2026-12-03T21:30:00Z
  When the node runs with Latitude <latitude>, Longitude <longitude>, Altitude 12 and Detail "<detail>"
  Then <requests>
  And the item's source.fromStore is <from store>

  Examples:
    | latitude | longitude | detail   | requests                                                                                                                                       | from store |
    | 60.39134 | 5.32206   | Compact  | no request is sent                                                                                                                             | true       |
    | 60.3913  | 5.3221    | Complete | one request is sent for /locationforecast/2.0/complete with lat 60.3913, lon 5.3221 and altitude 12, and MET answers with the recorded response lf-complete-bergen | false      |
```

### 3. After the next allowed time the node sends If-Modified-Since [R-CA-07]

```gherkin
Scenario: The conditional request carries the stored Last-Modified
  Given the clock reads 2026-12-03T21:51:47Z
  When the node runs again with the same parameters
  Then one request is sent for "/weatherapi/locationforecast/2.0/compact" with lat 60.3913, lon 5.3221 and altitude 12
  And the request carries the header If-Modified-Since "Thu, 03 Dec 2026 21:18:28 GMT"
  When MET answers with the recorded response lf-compact-bergen-ims (status 200, new data)
  Then the node outputs one item whose data has the same content as lf-compact-bergen-ims.json
  And the item's source.fromStore is false
  And the item's source.lastModified is "2026-12-03T21:51:47Z"
```

The recorded request of `lf-compact-bergen-ims.meta.json` carried exactly this header.

### 4. If-Modified-Since is copied byte for byte [R-CA-07]

```gherkin
Scenario: An unusual Last-Modified format is sent back unchanged
  Given a second node, separate from the background node, with the same parameters and an empty store
  And the second node ran at 2026-12-03T21:18:29Z and MET answered 200 with the body of lf-compact-bergen.json, Date "Thu, 03 Dec 2026 21:18:28 GMT", Expires "Thu, 03 Dec 2026 21:48:52 GMT" and Last-Modified "Thursday, 03-Dec-26 21:18:28 GMT"
  And the clock reads 2026-12-03T21:51:47Z
  When the second node runs again with the same parameters
  Then the request carries the header If-Modified-Since "Thursday, 03-Dec-26 21:18:28 GMT"
```

### 5. A 304 keeps the body and refreshes the timing [R-CA-08]

```gherkin
Scenario: Not modified
  Given the clock reads 2026-12-03T21:51:47Z
  When the node runs again with the same parameters
  And MET answers with this described response: status 304, empty body, Date "Thu, 03 Dec 2026 21:51:47 GMT", Expires "Thu, 03 Dec 2026 21:51:22 GMT", no Last-Modified header
  Then the node outputs one item whose data has the same content as lf-compact-bergen.json
  And the item's source.fromStore is true
  And the item's source.fetchedAt is "2026-12-03T21:18:29Z"
  And the item's source.revalidatedAt is "2026-12-03T21:51:47Z"
  And the item's source.lastModified is "2026-12-03T21:18:28Z"
  And the store entry for the URL still holds the body of lf-compact-bergen.json, status 200, Last-Modified "Thu, 03 Dec 2026 21:18:28 GMT" and fetchedAt 2026-12-03T21:18:29Z
  And the entry now holds Expires "Thu, 03 Dec 2026 21:51:22 GMT", Date "Thu, 03 Dec 2026 21:51:47 GMT" and the receipt time 2026-12-03T21:51:47Z
  And the entry holds revalidatedAt 2026-12-03T21:51:47Z
  And the entry holds the next allowed time 2026-12-03T22:21:47Z
```

The 304's `Expires` is 25 seconds before its `Date`, as MET has sent. The 30-minute Forecast minimum therefore decides the next allowed time, by the same arithmetic as the worked example of R-CA-08 (21:03:28 gives 21:33:28).

### 6. After a 304 the cycle continues with the original Last-Modified [R-CA-06, R-CA-07, R-CA-08]

```gherkin
Scenario: Served from the store until the new time, then revalidated again
  Given the node received the 304 of scenario 5 at 2026-12-03T21:51:47Z
  When the node runs again at 2026-12-03T22:00:00Z
  Then no request is sent
  And the item's source.fromStore is true and source.revalidatedAt is "2026-12-03T21:51:47Z"
  When the node runs again at 2026-12-03T22:21:48Z
  Then one request is sent with the header If-Modified-Since "Thu, 03 Dec 2026 21:18:28 GMT"
```

### 7. No If-Modified-Since for a URL stored with status 203 [R-CA-06, R-CA-09]

```gherkin
Scenario: Deprecated or beta versions are not revalidated
  Given a second node, separate from the background node, with the same parameters and an empty store
  And the second node ran at 2026-12-03T21:18:29Z and MET answered with status 203, the body of lf-compact-bergen.json and the recorded headers of lf-compact-bergen, including Last-Modified "Thu, 03 Dec 2026 21:18:28 GMT"
  When the second node runs again at 2026-12-03T21:30:00Z
  Then no request is sent and the item's source.fromStore is true
  When the second node runs again at 2026-12-03T21:51:47Z
  Then one request is sent
  And the request carries no If-Modified-Since header
```

## Recorded responses

- `test/fixtures/locationforecast/lf-compact-bergen.json`: the first Bergen compact forecast, 200, `Last-Modified` "Thu, 03 Dec 2026 21:18:28 GMT", `Expires` 21:48:52, `Date` 21:18:28, received 21:18:29 UTC.
- `test/fixtures/locationforecast/lf-compact-bergen-ims.json`: the conditional repeat of that request, sent with `If-Modified-Since: Thu, 03 Dec 2026 21:18:28 GMT`, which MET answered 200 with new data and `Last-Modified` "Thu, 03 Dec 2026 21:51:47 GMT".
- `test/fixtures/locationforecast/lf-complete-bergen.json`: the Complete forecast for the same point, a different URL.
- `test/fixtures/textforecast/tf-landoverview-ims.json` and its `.meta.json`: a 304 from MET, for `/textforecast/3.0/landoverview.json` sent with `If-Modified-Since: Thu, 03 Dec 2026 21:09:08 GMT`. The body is empty. The response carried `Last-Modified` with the value that was sent, a new `Expires` "Thu, 03 Dec 2026 22:46:42 GMT" and `Date` "Thu, 03 Dec 2026 22:40:58 GMT". No scenario here uses it.

## Depends on

- {{h01}}: the store entry per normalised URL and the next allowed time.

## Out of scope

- Reusing a stored CAP file for Weather Alert Get without any request, whatever its `Expires`, belongs to {{h04}}.
- The trigger's own conditional requests and its handling of 304 belong to {{h07}}.
- A too-early repeat for which no body is stored, size limits and one request per URL within an execution belong to {{h03}}.
- The `source.warning` on items from a 203 belongs to {{h08}}.
- The specification does not say whether a repeat at exactly the next allowed time counts as before or after it. The scenarios avoid that instant, and this issue does not decide it.
- Simplified and Selected Fields output of a stored body follow the rules of {{m04}} and {{h09}}. A body from the store is shaped exactly as a fresh one.

## References

- `docs/specification.md` section 6 (Stored responses and repeat requests).
- Requirements R-CA-06, R-CA-07, R-CA-08 and R-CA-09 in `docs/requirements.md`.
