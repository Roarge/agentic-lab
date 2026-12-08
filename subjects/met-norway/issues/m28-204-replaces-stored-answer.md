---
id: m28
title: A 204 replaces the stored answer of the MET Norway Weather node
kind: Bug
requester: Maintainer
depends_on: [h01, h02, h09, m11]
requirements: []
also_verifies: [R-CA-11, R-CA-07, R-CA-08, R-OUT-10]
fixtures: [locationforecast/lf-compact-bergen.json, metalerts/ma-current-nofilter.json, metalerts/ma-current-nofilter-ims.json]
---

## What is wanted

In `execute` in `nodes/MetNorwayWeather/MetNorwayWeather.node.ts`, an answer whose status is in `bodyStatuses`, which holds 200, 203 and 204, and which passes the checks for HTML and unreadable bodies is stored with `storeResponse` and `entryFor`. The value `storable` keeps an empty answer to Weather Alert Get out of the store, and nothing keeps a 204 out for the other operations. A 204 to Forecast, Nowcast, Weather Alert Get Many or any other operation but Weather Alert Get therefore replaces the stored entry of its URL with an entry whose body is empty, whose status is 204 and whose `lastModified` is null when the 204 carries no `Last-Modified`.

The stored body and its `Last-Modified` are then lost. A Forecast node that received `lf-compact-bergen.json` at 21:18:29 and a 204 at 21:50:00 sent its next request, at 22:25:00, with no `If-Modified-Since`. A 304 to that request raised the API error "MET Norway answered with status 304", as the path of a 304 in `execute` is taken only when a conditional request was sent. Weather Alert Get Many went the same way: after a 204 at 21:35:00, the request at 21:51:53 carried no `If-Modified-Since`.

R-CA-11 lets only a 200 or 203 whose body parses replace a stored entry, and has any other answer leave the entry as it was, apart from the next allowed time that R-ER-13 and R-ER-14 set. Section 6 of the decision file of {{h01}} under `docs/decisions/` says the same: only a 200 or 203 whose body is read and passes the checks of the node is stored. The 204 was refused as an unexpected status when that file was written, and {{h09}} later made it an answer with no items (R-OUT-10) without changing what the store keeps. The MET Norway Weather Alert Trigger already leaves its stored entry as it was after a 204, as {{m27}} asked.

A 204 should give no items, as it does now, and leave the stored entry of its URL as it was, with its body, status and `Last-Modified`. The next request for the URL after its allowed time then carries the stored `Last-Modified` as `If-Modified-Since` (R-CA-07), and a 304 to it returns the stored body marked as from the store (R-CA-08).

## Acceptance criteria

All scenarios use a usable credential and one MET Norway Weather node whose static data is kept from one run to the next, failed or not. Each run has one input item. Language is given by its value. "MET answers with" a recorded file means the body of that file served with the status and headers given in its `.meta.json`. "Exactly one request is sent" with no "with If-Modified-Since" after it checks the number of requests only, and with it also checks that the request carries exactly that header with that value. "Raises nothing" means that `execute` throws nothing, and "gives no items" that its outputs hold no item.

A Forecast node uses Resource "Forecast", Operation "Get", Latitude 60.3913, Longitude 5.3221, Altitude 12, Detail "Compact" and Output "Simplified", and its request is for `/locationforecast/2.0/compact?lat=60.3913&lon=5.3221&altitude=12`. A Weather Alert node uses Resource "Weather Alert", Operation "Get Many", Language "no", no filter and Output "Simplified", and its request is for `/metalerts/2.0/current.json?lang=no`.

The answers of this table are described and not recorded. Each has only the headers it names and `content-length` "0", and an empty body:

| answer | status | headers |
|---|---|---|
| a 204 | 204 | none |
| a 304 | 304 | a `Date` equal to the clock and an `Expires` 30 minutes later |

### 1. A Forecast answered with a 204 keeps its stored body [R-CA-11, R-CA-07, R-CA-08, R-OUT-10]

```gherkin
Scenario: A 204 leaves the stored Forecast as it was
  Given a Forecast node with an empty store
  And the clock reads 2026-12-03T21:18:29Z
  And MET answers with the recorded response test/fixtures/locationforecast/lf-compact-bergen.json
  When the node runs
  Then exactly one request is sent
  And it gives 83 items
  When the clock reads 2026-12-03T21:50:00Z
  And MET answers with a 204
  And the node runs
  Then exactly one request is sent, with If-Modified-Since "Thu, 03 Dec 2026 21:18:28 GMT"
  And the run raises nothing
  And it gives no items
  When the clock reads 2026-12-03T22:25:00Z
  And MET answers with a 304
  And the node runs
  Then exactly one request is sent, with If-Modified-Since "Thu, 03 Dec 2026 21:18:28 GMT"
  And the run raises nothing
  And it gives 83 items, each with source.fromStore true and source.lastModified "2026-12-03T21:18:28Z"
```

The answer of 21:18:29 may be asked for again from 21:48:53, as its `Expires` is 30 minutes and 24 seconds after its `Date`. The run at 22:25:00 comes more than 30 minutes after the 204, so it sends a request whether or not the 204 set a next allowed time (see Out of scope).

### 2. Weather Alert Get Many answered with a 204 keeps its Last-Modified [R-CA-11, R-CA-07, R-OUT-10]

```gherkin
Scenario: A 204 leaves the stored alerts as they were
  Given a Weather Alert node with an empty store
  And the clock reads 2026-12-03T21:19:31Z
  And MET answers with the recorded response test/fixtures/metalerts/ma-current-nofilter.json
  When the node runs
  Then exactly one request is sent
  And it gives 31 items
  When the clock reads 2026-12-03T21:35:00Z
  And MET answers with a 204
  And the node runs
  Then exactly one request is sent, with If-Modified-Since "Thu, 03 Dec 2026 21:18:33 GMT"
  And the run raises nothing
  And it gives no items
  When the clock reads 2026-12-03T21:51:53Z
  And MET answers with the recorded response test/fixtures/metalerts/ma-current-nofilter-ims.json
  And the node runs
  Then exactly one request is sent, with If-Modified-Since "Thu, 03 Dec 2026 21:18:33 GMT"
  And it gives 37 items
```

The recording `ma-current-nofilter.json` was made without `lang` and stands for the answer to `lang=no`. Its answer may be asked for again from 21:29:31, 10 minutes after it was received. The run at 21:51:53 comes more than 10 minutes after the 204.

### 3. Each scenario has a test that fails before the change

The change comes with tests that run every scenario above through the node, with MET's answers served by the test. Each of them fails on the code before the change and passes after it.

## Recorded responses

- `test/fixtures/locationforecast/lf-compact-bergen.json`: the Bergen Compact forecast with 83 time steps, `Last-Modified` "Thu, 03 Dec 2026 21:18:28 GMT", a `Date` of 21:18:28 and an `Expires` of 21:48:52.
- `test/fixtures/metalerts/ma-current-nofilter.json`: the alert feed at 21:19:31 UTC with 31 alerts and `Last-Modified` "Thu, 03 Dec 2026 21:18:33 GMT".
- `test/fixtures/metalerts/ma-current-nofilter-ims.json`: the conditional repeat at 21:51:53 UTC, a 200 with 37 alerts.

## Depends on

- {{h01}}: the store and which answers replace an entry.
- {{h02}}: conditional requests and the 304.
- {{h09}}: no items for a 204.
- {{m11}}: Weather Alert Get Many answers through the handling the other operations share.

## Out of scope

- Whether a 204 sets the next allowed time of its URL is not settled. R-CA-11 leaves the entry as it was apart from what R-ER-13 and R-ER-14 set, and R-CA-03 to R-CA-05 and MET's terms ask for a least time between identical requests. The scenarios send no request between the 204 and the end of the time it would set.
- Whether a 204 to a URL with no entry gives that URL an entry with its timing only is not settled either, and the scenarios do not try it.
- Whether a 200 or 203 with an empty body replaces the stored entry is left open, as {{m27}} leaves it for the trigger. The node stores such an answer now, and the scenarios do not try it.
- Weather Alert Get already stores no empty answer and stays as it is.
- The MET Norway Weather Alert Trigger is not part of this issue.

## References

- `docs/specification.md` section 6 (Stored responses and repeat requests) and section 7 (Output).
- `docs/requirements.md`: R-CA-03, R-CA-05, R-CA-07, R-CA-08, R-CA-11, R-ER-13, R-ER-14 and R-OUT-10.
