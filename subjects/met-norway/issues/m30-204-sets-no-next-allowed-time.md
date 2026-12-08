---
id: m30
title: A 204 lets the MET Norway nodes ask again at once
kind: Bug
requester: Maintainer
depends_on: [h03, h07, m27, m28]
requirements: []
also_verifies: [R-CA-11, R-CA-03, R-CA-04, R-CA-05, R-CA-06, R-CA-07, R-CA-13, R-OUT-10, R-TR-02, R-TR-08]
fixtures: [locationforecast/lf-compact-bergen.json, metalerts/ma-current-nofilter.json, metalerts/ma-current-nofilter-ims.json, metalerts/ma-example-en.json]
---

## What is wanted

Since {{m27}} and {{m28}}, a 204 from MET leaves the stored entry of its URL as it was, in the MET Norway Weather node and in the MET Norway Weather Alert Trigger. In `execute` in `nodes/MetNorwayWeather/MetNorwayWeather.node.ts`, `storable` is false for every 204, and in `poll` and `manualSample` in `nodes/MetNorwayWeatherAlertTrigger/MetNorwayWeatherAlertTrigger.node.ts` a 204 returns before `storeResponse`. None of the three sets a next allowed time for the URL, and a 204 to a URL with no entry leaves it with none. Each run after a 204 therefore asks MET again at once.

A Forecast node for Bergen that received `lf-compact-bergen.json` at 21:18:29 and a 204 at 21:50:00 sent a request at 22:00:00 and another at 22:01:00, each with the stored `If-Modified-Since`. On a schedule of one minute it would ask every minute for as long as MET answers 204. Weather Alert Get Many sent a request 12 minutes after a 204 whose `Expires` was 20 minutes after its `Date`. A Forecast node whose first request was answered with a 204 at 12:00:00 kept no entry and sent requests at 12:10:00 and 12:11:00.

The trigger's polls are kept 10 minutes apart by R-TR-02, so there a 204 matters when its `Expires` is later than that. A poll 12 minutes after a 204 that expired 20 minutes after its `Date` sent a request, whether or not the feed had an entry before the 204. A manual run 5 minutes after a 204 sent a request too, with or without a stored sample, where R-TR-08 applies the 10-minute minimum of R-CA-05 to the manual request.

R-CA-03 to R-CA-05 and MET's terms of service ask for a least time between identical requests: never before `Expires`, 30 minutes for Forecast at a point in the Nordic boxes of R-CA-04, and 10 minutes for the alert feed and the example alerts. R-CA-11 lets an answer other than a 200, 203 or 304 change nothing in the entry apart from the next allowed time that R-ER-13 and R-ER-14 set, and names no other case. The specification therefore does not settle whether a 204 sets a next allowed time. The reading that keeps the node from being flagged by MET is wanted:

- A 204 sets the next allowed time of its URL as R-CA-03 to R-CA-05 would for an answer received at that time: from its `Expires` and `Date` when it has them, and never earlier than the product minimum and the floor of five minutes. The stored body, status and `Last-Modified` stay as they were, and so does the rest of the entry.
- A 204 to a URL with no entry gives the URL an entry that holds its timing and no body, as the entry kept after a 502 under R-ER-14 does. A request for the URL before that time sends nothing and fails with the input error "MET Norway allows this request again at <time>" (R-CA-13).
- A request before that time for a URL whose entry holds a body returns the stored body marked as from the store (R-CA-06).

This holds for every operation of the MET Norway Weather node, Weather Alert Get included, for the trigger's polls and for its manual runs, which follow R-CA-01 to R-CA-14 by R-TR-08. A poll held back by the next allowed time sends no request and emits nothing, as such a poll does now. A 204 still gives no items (R-OUT-10). A 204 with an HTML content type stays the error of R-ER-08 and sets nothing, as {{m27}} asked.

This narrows two choices. Section 2 of the decision file of {{m28}} under `docs/decisions/`, "Next allowed time after a 204 is not set", sets no next allowed time after a 204, and the last point of its section 3, "Open points left as they were", gives a URL with no entry no entry after a 204. The second and third points of section 4 of the decision file of {{m27}}, "Open points", send the next manual run at once after a 204 and store nothing for a 204 to the first poll of a feed URL. As `docs/decisions/README.md` asks of a later issue that reverses a choice, the decision file of this change says so and names the files and headings.

## Acceptance criteria

All scenarios use a usable credential and one node whose static data is kept from one run to the next, failed or not. Each run of the MET Norway Weather node has one input item and Continue On Fail off. Language is given by its value. "MET answers with" a recorded file means the body of that file served with the status and headers given in its `.meta.json`. Each earlier poll that a Given step names sent exactly one request and raised nothing.

"Exactly one request is sent" alone checks the number of requests only. With "with If-Modified-Since" and a value after it, it also checks that the request carries exactly that header with that value, and with "with no If-Modified-Since" that the request carries no such header. "No request is sent" checks that no request was sent. In a step that expects no request and names no answer, MET would answer any request with a 204, so that the step fails by its count of requests and not for want of an answer.

For the MET Norway Weather node, "it gives N items" and "it gives no items" mean that `execute` throws nothing and its outputs hold that many items. "Each with source.fromStore true" checks that field of every item, and "and source.lastModified" with a value after it checks that field too. For the trigger, "emits nothing" and "returns no item" mean that `poll` returns `null` or an output that holds no item, and "raises nothing" that it throws nothing. "It returns 1 item with id" and a value checks the one item's `id` and the fields named after it. An input error is a `NodeOperationError`, and "raises an input error whose message is" checks its message only. Times in messages are written as in the specification's examples, such as `2026-12-03T12:30:00Z`.

A Forecast node uses Resource "Forecast", Operation "Get", Latitude 60.3913, Longitude 5.3221, Altitude 12, Detail "Compact" and Output "Simplified", and its request is for `/locationforecast/2.0/compact?lat=60.3913&lon=5.3221&altitude=12`. Bergen lies in the Nordic box of R-CA-04, so its minimum is 30 minutes. A Weather Alert node uses Resource "Weather Alert", Operation "Get Many", Language "no", no filter and Output "Simplified", and its request is for `/metalerts/2.0/current.json?lang=no`. The trigger with Language "no" polls `/metalerts/2.0/current.json?lang=no`, and with Language "en" its manual run asks for `/metalerts/2.0/example.json?lang=en`.

The answers of this table are described and not recorded. Each has only the headers it names and `content-length` "0", and an empty body:

| answer | status | headers |
|---|---|---|
| a 204 | 204 | none |
| a 204 that expires in 20 minutes | 204 | a `Date` equal to the clock and an `Expires` 20 minutes later |
| a 204 that expires in 1 minute | 204 | a `Date` equal to the clock and an `Expires` 1 minute later |
| a 304 | 304 | a `Date` equal to the clock and an `Expires` 30 minutes later |

Every described answer with an `Expires` has a `Date` equal to the clock, so its `Expires` gives the same time whether it is read as it stands or, as R-CA-03 reads it, as the receipt time plus `Expires` minus `Date`. A 204 with no `Expires` gives the product minimum.

### 1. A Forecast answered with a 204 is held back for its minimum [R-CA-11, R-CA-03, R-CA-04, R-CA-06, R-CA-07, R-OUT-10]

```gherkin
Scenario: A 204 holds back the next Forecast request for 30 minutes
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
  And it gives no items
  When the clock reads 2026-12-03T22:00:00Z
  And the node runs
  Then no request is sent
  And it gives 83 items, each with source.fromStore true and source.lastModified "2026-12-03T21:18:28Z"
  When the clock reads 2026-12-03T22:25:00Z
  And MET answers with a 304
  And the node runs
  Then exactly one request is sent, with If-Modified-Since "Thu, 03 Dec 2026 21:18:28 GMT"
  And it gives 83 items, each with source.fromStore true and source.lastModified "2026-12-03T21:18:28Z"
```

The answer of 21:18:29 may be asked for again from 21:48:53, or from 21:48:52 if its `Expires` is read as it stands, and the 204 comes after both. The 204 has no `Expires`, so it sets 22:20:00, 30 minutes later. The run at 22:00:00 falls 10 minutes inside that time and the run at 22:25:00 5 minutes after it.

### 2. Weather Alert Get Many answered with a 204 is held back until its Expires [R-CA-03, R-CA-05, R-CA-06]

```gherkin
Scenario: A 204 with a later Expires holds back Weather Alert Get Many until then
  Given a Weather Alert node with an empty store
  And the clock reads 2026-12-03T21:19:31Z
  And MET answers with the recorded response test/fixtures/metalerts/ma-current-nofilter.json
  When the node runs
  Then exactly one request is sent
  And it gives 31 items
  When the clock reads 2026-12-03T21:35:00Z
  And MET answers with a 204 that expires in 20 minutes
  And the node runs
  Then exactly one request is sent, with If-Modified-Since "Thu, 03 Dec 2026 21:18:33 GMT"
  And it gives no items
  When the clock reads 2026-12-03T21:47:00Z
  And the node runs
  Then no request is sent
  And it gives 31 items, each with source.fromStore true
  When the clock reads 2026-12-03T21:56:00Z
  And MET answers with the recorded response test/fixtures/metalerts/ma-current-nofilter-ims.json
  And the node runs
  Then exactly one request is sent, with If-Modified-Since "Thu, 03 Dec 2026 21:18:33 GMT"
  And it gives 37 items
```

The recording `ma-current-nofilter.json` was made without `lang` and stands for the answer to `lang=no`. Its answer may be asked for again from 21:29:31. The 204 at 21:35:00 expires at 21:55:00, later than the 10-minute minimum of 21:45:00, so the run at 21:47:00 is held back and the run at 21:56:00 is not.

### 3. A 204 to a URL with no entry keeps its timing [R-CA-13, R-CA-03, R-CA-04]

```gherkin
Scenario: A first Forecast request answered with a 204 holds back the next one
  Given a Forecast node with an empty store
  And the clock reads 2026-12-03T12:00:00Z
  And MET answers with a 204 that expires in 1 minute
  When the node runs
  Then exactly one request is sent, with no If-Modified-Since
  And it gives no items
  When the clock reads 2026-12-03T12:10:00Z
  And the node runs
  Then no request is sent
  And the run raises an input error whose message is "MET Norway allows this request again at 2026-12-03T12:30:00Z"
  When the clock reads 2026-12-03T12:31:00Z
  And MET answers with a 204
  And the node runs
  Then exactly one request is sent, with no If-Modified-Since
  And it gives no items
```

The `Expires` of the 204 is 12:01:00, earlier than the minimum of 30 minutes, so the minimum sets the time (R-CA-03).

### 4. A poll of the trigger answered with a 204 is held back until its Expires [R-CA-11, R-CA-03, R-CA-05, R-TR-02]

```gherkin
Scenario: A 204 with a later Expires holds back the next poll until then
  Given a MET Norway Weather Alert Trigger with Language "no" and Include Alerts Active at Start off
  And its first poll at 2026-12-03T21:19:31Z was answered with test/fixtures/metalerts/ma-current-nofilter.json
  And the clock reads 2026-12-03T21:35:00Z
  And MET answers with a 204 that expires in 20 minutes
  When n8n polls the trigger
  Then exactly one request is sent, with If-Modified-Since "Thu, 03 Dec 2026 21:18:33 GMT"
  And the poll raises nothing
  And the trigger emits nothing
  When the clock reads 2026-12-03T21:47:00Z
  And n8n polls the trigger
  Then no request is sent
  And the poll raises nothing
  And the trigger emits nothing
  When the clock reads 2026-12-03T21:56:00Z
  And MET answers with the recorded response test/fixtures/metalerts/ma-current-nofilter-ims.json
  And n8n polls the trigger
  Then exactly one request is sent, with If-Modified-Since "Thu, 03 Dec 2026 21:18:33 GMT"
  And the trigger emits exactly the 24 items whose ids are not in test/fixtures/metalerts/ma-current-nofilter.json
```

The poll at 21:47:00 comes 12 minutes after the 204, past the 10 minutes of R-TR-02, and before the 21:55:00 of its `Expires`.

```gherkin
Scenario: A first poll answered with a 204 holds back the next poll
  Given a MET Norway Weather Alert Trigger with Language "no" and Include Alerts Active at Start off
  And the clock reads 2026-12-03T12:00:00Z
  And MET answers with a 204 that expires in 20 minutes
  When n8n polls the trigger
  Then exactly one request is sent, with no If-Modified-Since
  And the poll raises nothing
  And the trigger emits nothing
  When the clock reads 2026-12-03T12:12:00Z
  And n8n polls the trigger
  Then no request is sent
  And the poll raises nothing
  And the trigger emits nothing
  When the clock reads 2026-12-03T12:21:00Z
  And MET answers with the recorded response test/fixtures/metalerts/ma-current-nofilter.json
  And n8n polls the trigger
  Then exactly one request is sent, with no If-Modified-Since
  And the poll raises nothing
  And the trigger emits nothing
```

The 204 stores no ids, as {{m27}} asked, so the poll at 12:21:00 is the first to find a list of alerts. It stores the ids and emits nothing (R-TR-04).

### 5. A manual run of the trigger answered with a 204 is held back for 10 minutes [R-TR-08, R-CA-05, R-CA-06, R-CA-13]

```gherkin
Scenario: After a 204 a manual run returns the stored sample until its next allowed time
  Given a MET Norway Weather Alert Trigger with Language "en"
  And the clock reads 2026-12-03T21:50:53Z
  And MET answers with the recorded response test/fixtures/metalerts/ma-example-en.json
  When the trigger runs in manual mode
  Then exactly one request is sent
  And it returns 1 item with id "2.49.0.1.578.0.20240319110603.082" and sample true
  When the clock reads 2026-12-03T22:05:00Z
  And MET answers with a 204
  And the trigger runs in manual mode
  Then exactly one request is sent, with If-Modified-Since "Thu, 03 Dec 2026 21:50:52 GMT"
  And the run raises nothing
  And it returns no item
  When the clock reads 2026-12-03T22:10:00Z
  And the trigger runs in manual mode
  Then no request is sent
  And it returns 1 item with id "2.49.0.1.578.0.20240319110603.082", sample true and source.fromStore true
```

The answer of 21:50:53 may be asked for again from 22:00:53. The 204 at 22:05:00 has no `Expires` and sets 22:15:00.

```gherkin
Scenario: After a 204 with no stored sample a manual run is refused until its next allowed time
  Given a MET Norway Weather Alert Trigger with Language "en"
  And the clock reads 2026-12-03T12:00:00Z
  And MET answers with a 204
  When the trigger runs in manual mode
  Then exactly one request is sent, with no If-Modified-Since
  And the run raises nothing
  And it returns no item
  When the clock reads 2026-12-03T12:05:00Z
  And the trigger runs in manual mode
  Then no request is sent
  And the run raises an input error whose message is "MET Norway allows this request again at 2026-12-03T12:10:00Z"
  When the clock reads 2026-12-03T12:11:00Z
  And MET answers with the recorded response test/fixtures/metalerts/ma-example-en.json
  And the trigger runs in manual mode
  Then exactly one request is sent, with no If-Modified-Since
  And it returns 1 item with id "2.49.0.1.578.0.20240319110603.082" and sample true
```

A manual run follows R-CA-13 by R-TR-08, so it raises the input error where a poll before its time emits nothing.

### 6. Each scenario has a test that fails before the change

The change comes with tests that run every scenario above through the node or the trigger, with MET's answers served by the test. Each of them fails on the code before the change and passes after it. The acceptance tests of {{m27}} and {{m28}} pass unchanged.

## Recorded responses

- `test/fixtures/locationforecast/lf-compact-bergen.json`: the Bergen Compact forecast with 83 time steps, `Last-Modified` "Thu, 03 Dec 2026 21:18:28 GMT", a `Date` of 21:18:28 and an `Expires` of 21:48:52.
- `test/fixtures/metalerts/ma-current-nofilter.json`: the alert feed at 21:19:31 UTC with 31 alerts, `Last-Modified` "Thu, 03 Dec 2026 21:18:33 GMT", a `Date` of 21:19:30 and an `Expires` of 21:20:05.
- `test/fixtures/metalerts/ma-current-nofilter-ims.json`: the conditional repeat at 21:51:53 UTC, a 200 with 37 alerts.
- `test/fixtures/metalerts/ma-example-en.json`: the example alerts in English at 21:50:53 UTC, `Last-Modified` "Thu, 03 Dec 2026 21:50:52 GMT", a `Date` of 21:50:52 and an `Expires` of 21:52:59. Its first alert has the id "2.49.0.1.578.0.20240319110603.082".

## Depends on

- {{h03}}: timing kept without a body and the message of R-CA-13.
- {{h07}}: the trigger's stored entry and its manual runs under the store rules.
- {{m27}}: the trigger stores nothing for a 204.
- {{m28}}: the MET Norway Weather node stores nothing for a 204.

## Out of scope

- Whether a 200 or 203 with an empty body replaces the stored entry stays open, as {{m27}} and {{m28}} leave it.
- The 10 minutes of R-TR-02 between the trigger's polls, and the stored ids, stay as they are.
- A 204 to Weather Alert Get, Get Examples, Nowcast and the other operations follows the same rule and is not tried by the scenarios.

## References

- `docs/specification.md` section 6 (Stored responses and repeat requests), section 9 (Errors) and section 10 (Weather alert trigger).
- `docs/requirements.md`: R-CA-03, R-CA-04, R-CA-05, R-CA-06, R-CA-07, R-CA-11, R-CA-13, R-ER-14, R-OUT-10, R-TR-02, R-TR-04 and R-TR-08.
