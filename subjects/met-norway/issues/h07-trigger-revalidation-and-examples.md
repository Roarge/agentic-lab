---
id: h07
title: Add conditional polls, failed polls and samples to the alert trigger
kind: Feature
requester: Maintainer
depends_on: [h06, h02]
requirements: [R-TR-05, R-TR-06, R-TR-07, R-TR-08, R-AL-10]
fixtures: [metalerts/ma-current-nofilter.json, metalerts/ma-current-nofilter-ims.json, metalerts/ma-current-nofilter-ims.meta.json, metalerts/ma-example-en.json]
---

## What is wanted

The weather alert trigger follows MET's terms on repeat requests the same way the action node does. It keeps the last answer for its feed, asks again with `If-Modified-Since`, and treats a 304 as nothing new. A poll that MET refuses or cannot answer raises the same error the action node would, with its failure cause, so n8n can back off, and the trigger forgets none of the alerts it has seen. When a user tests the trigger in the editor it shows one of MET's example alerts marked as a sample, without disturbing what the active trigger has stored, and that manual request also obeys the store rules. The action node gets the matching Get Examples operation, which returns MET's example alerts in Get Many's item shape, so workflows can be built and tried without waiting for real weather.

## Acceptance criteria

### 1. Polls after the first carry If-Modified-Since from the stored feed [R-TR-05]

```gherkin
Scenario: Conditional polls
  Given a MET Norway Weather Alert Trigger with Language "no" and empty static data
  And the clock reads 2026-12-03T21:19:31Z
  And MET answers with the recorded response test/fixtures/metalerts/ma-current-nofilter.json and the headers of its .meta.json (Last-Modified "Thu, 03 Dec 2026 21:18:33 GMT")
  When n8n polls the trigger
  Then the request carries no If-Modified-Since header
  When the clock reads 2026-12-03T21:51:53Z
  And MET answers with the recorded response test/fixtures/metalerts/ma-current-nofilter-ims.json and the headers of its .meta.json (Last-Modified "Thu, 03 Dec 2026 21:51:27 GMT")
  And n8n polls the trigger
  Then the request carries If-Modified-Since "Thu, 03 Dec 2026 21:18:33 GMT"
  When the clock reads 2026-12-03T22:05:00Z
  And n8n polls the trigger
  Then the request carries If-Modified-Since "Thu, 03 Dec 2026 21:51:27 GMT"
```

MET's answer to the third request is not checked. The second request matches the one recorded in `test/fixtures/metalerts/ma-current-nofilter-ims.meta.json`.

### 2. A 304 means no new alerts and keeps what is stored [R-TR-05]

```gherkin
Scenario: Feed not modified
  Given a MET Norway Weather Alert Trigger with Language "no" whose polls at 2026-12-03T21:19:31Z and 2026-12-03T21:51:53Z were answered as in scenario 1
  And the clock reads 2026-12-03T22:05:00Z
  And MET answers with status 304, an empty body, Date "Thu, 03 Dec 2026 22:05:00 GMT" and Expires "Thu, 03 Dec 2026 22:06:10 GMT"
  When n8n polls the trigger
  Then the trigger emits nothing and raises nothing
  When the clock reads 2026-12-03T22:20:00Z
  And MET answers with status 200, content type application/json, Last-Modified "Thu, 03 Dec 2026 21:51:27 GMT" and the body of test/fixtures/metalerts/ma-current-nofilter-ims.json
  And n8n polls the trigger
  Then the request carries If-Modified-Since "Thu, 03 Dec 2026 21:51:27 GMT"
  And the trigger emits nothing
```

The 304 and the 200 at 22:20 are described and not recorded. No 304 for MetAlerts was recorded, because MET answered the recorded conditional repeat with 200 and a new body.

### 3. A failed poll raises the mapped error and keeps the stored ids [R-TR-06]

```gherkin
Scenario Outline: Failed poll
  Given a MET Norway Weather Alert Trigger with Language "no" and Include Alerts Active at Start off
  And its first poll at 2026-12-03T21:19:31Z was answered with test/fixtures/metalerts/ma-current-nofilter.json
  And the clock reads 2026-12-03T21:35:00Z
  And MET answers with status <status> and an empty body
  When n8n polls the trigger
  Then the poll raises an API error with message "<message>" and failure cause <cause>
  And the trigger emits nothing
  When the clock reads 2026-12-03T21:51:53Z
  And MET answers with the recorded response test/fixtures/metalerts/ma-current-nofilter-ims.json (status 200)
  And n8n polls the trigger
  Then it emits exactly the 24 items whose ids are not in test/fixtures/metalerts/ma-current-nofilter.json

  Examples:
    | status | message                                                 | cause                   |
    | 403    | MET Norway refused the request                          | credential-invalid      |
    | 429    | MET Norway is limiting requests from this n8n instance  | rate-limited            |
    | 503    | MET Norway is temporarily unavailable                   | temporarily-unavailable |
    | 500    | MET Norway answered with status 500                     | none                    |
```

The failing responses are described and not recorded. "none" means the error carries no failure cause.

### 4. Manual mode returns the first example alert as a sample [R-TR-07]

```gherkin
Scenario: Testing the trigger in the editor
  Given a MET Norway Weather Alert Trigger with Language "en", Geographic Domain "marine" and County "46"
  And MET answers with the recorded response test/fixtures/metalerts/ma-example-en.json (status 200, 5 features)
  When the trigger runs in manual mode
  Then it sends one GET request to "https://api.met.no/weatherapi/metalerts/2.0/example.json"
  And the query holds exactly lang=en
  And it returns 1 item
  And the item holds:
    | field             | value                                                                                     |
    | id                | 2.49.0.1.578.0.20240319110603.082                                                         |
    | sample            | true                                                                                      |
    | status            | Test                                                                                      |
    | area              | Trøndelag                                                                                 |
    | awarenessColour   | yellow                                                                                    |
    | awarenessTypeName | forest-fire                                                                               |
    | lang              | en                                                                                        |
    | capUrl            | https://api.met.no/weatherapi/metalerts/2.0/example?cap=2.49.0.1.578.0.20240319110603.082 |
  And sample is the boolean true
```

The filters are not sent with the example request.

### 5. Manual mode leaves the stored ids and request time alone [R-TR-07]

```gherkin
Scenario: Manual run between two polls
  Given a MET Norway Weather Alert Trigger with Language "no" and Include Alerts Active at Start off
  And its first poll at 2026-12-03T21:19:31Z was answered with test/fixtures/metalerts/ma-current-nofilter.json
  And at 2026-12-03T21:28:00Z it ran in manual mode and MET answered the example request with status 200 and the body of test/fixtures/metalerts/ma-example-en.json
  And the clock reads 2026-12-03T21:30:00Z
  And MET answers the feed request with status 200, content type application/json and the body of test/fixtures/metalerts/ma-example-en.json
  When n8n polls the trigger
  Then one request is sent
  And it emits 5 items
  When the clock reads 2026-12-03T21:51:53Z
  And MET answers with the recorded response test/fixtures/metalerts/ma-current-nofilter-ims.json (status 200)
  And n8n polls the trigger
  Then it emits exactly the 24 items whose ids are not in test/fixtures/metalerts/ma-current-nofilter.json
```

The responses at 21:28 and 21:30 are described and not recorded. The poll at 21:30 is sent because the manual run did not move the request time, and it emits the five example alerts because the manual run did not store their ids. The poll at 21:51:53 shows the 31 ids of the first poll are still stored.

### 6. Manual-mode requests follow the store rules and the 10-minute minimum [R-TR-08]

```gherkin
Scenario: Four manual runs
  Given a MET Norway Weather Alert Trigger with Language "en"
  And the clock reads 2026-12-03T21:50:53Z
  And MET answers with the recorded response test/fixtures/metalerts/ma-example-en.json and the headers of its .meta.json (Expires "Thu, 03 Dec 2026 21:52:59 GMT", Date "Thu, 03 Dec 2026 21:50:52 GMT", Last-Modified "Thu, 03 Dec 2026 21:50:52 GMT")
  When the trigger runs in manual mode
  Then one request is sent
  When the clock reads 2026-12-03T21:52:00Z
  And the trigger runs in manual mode again
  Then no request is sent
  And it returns 1 item with id "2.49.0.1.578.0.20240319110603.082", sample true and source.fromStore true
  When the clock reads 2026-12-03T21:58:00Z
  And the trigger runs in manual mode again
  Then no request is sent
  And it returns 1 item with id "2.49.0.1.578.0.20240319110603.082", sample true and source.fromStore true
  When the clock reads 2026-12-03T22:01:00Z
  And the trigger runs in manual mode again
  Then one request is sent, carrying If-Modified-Since "Thu, 03 Dec 2026 21:50:52 GMT"
```

The 10-minute minimum of R-CA-05 applies to this request to the example endpoint, so the next allowed time is 22:00:53, the receipt time plus 10 minutes. `Expires` alone would allow a request from 21:53:00 and the five-minute floor from 21:55:53, so the run at 21:58:00 shows the minimum at work.

### 7. Get Examples gives Get Many's item shape [R-AL-10]

```gherkin
Scenario: Example alerts in English
  Given the Weather Alert resource with operation Get Examples and Output Simplified
  And Language "en"
  And MET answers with the recorded response test/fixtures/metalerts/ma-example-en.json (status 200)
  When the node runs for one input item
  Then it sends one GET request to "https://api.met.no/weatherapi/metalerts/2.0/example.json"
  And the query holds exactly lang=en
  And it outputs 5 items, one per feature, in MET's order
  And the third item holds:
    | field              | value                                                                                     |
    | id                 | 2.49.0.1.578.0.20240313092545.058                                                         |
    | status             | Test                                                                                      |
    | event              | rainFlood                                                                                 |
    | area               | Vestland                                                                                  |
    | lang               | en                                                                                        |
    | intervalStart      | 2024-03-13T13:15:00+00:00                                                                 |
    | intervalEnd        | 2034-03-13T15:15:00+00:00                                                                 |
    | capUrl             | https://api.met.no/weatherapi/metalerts/2.0/example?cap=2.49.0.1.578.0.20240313092545.058 |
    | awareness_type     | 13; rain-flood                                                                            |
    | awarenessLevel     | 2                                                                                         |
    | awarenessColour    | yellow                                                                                    |
    | awarenessTypeId    | 13                                                                                        |
    | awarenessTypeName  | rain-flood                                                                                |
  And the third item holds county ["46"]
  And no item has a field named resources, geometry, altitude_above_sea_level or ceiling_above_sea_level
```

This feature also has an `image/png` resource. `capUrl` comes from the `application/xml` one.

### 8. Get Examples sends Language and nothing else [R-AL-10]

```gherkin
Scenario: Example alerts in Norwegian
  Given the Weather Alert resource with operation Get Examples
  And Language "no"
  And MET answers with status 200, content type application/json and the body {"features":[],"lang":"no","lastChange":"2026-12-03T21:50:52+00:00","type":"FeatureCollection"}
  When the node runs for one input item
  Then it sends one GET request to "https://api.met.no/weatherapi/metalerts/2.0/example.json"
  And the query holds exactly lang=no
```

The response is described and not recorded.

## Recorded responses

- `test/fixtures/metalerts/ma-current-nofilter.json`: the feed at 21:19:31 UTC with 31 alerts and `Last-Modified` `Thu, 03 Dec 2026 21:18:33 GMT`.
- `test/fixtures/metalerts/ma-current-nofilter-ims.json`: the conditional repeat at 21:51:53 UTC. Its `.meta.json` shows the request header `If-Modified-Since: Thu, 03 Dec 2026 21:18:33 GMT` and a 200 answer with 37 alerts and `Last-Modified` `Thu, 03 Dec 2026 21:51:27 GMT`.
- `test/fixtures/metalerts/ma-example-en.json`: MET's five example alerts in English, all with `status` `Test`, periods running to 2034, CAP links of the form `example?cap=<id>`.

The two feed recordings were made without `lang`. MET's default language is Norwegian and both bodies carry `lang` `no`, so they stand for the answer to `lang=no`. No 304 from MetAlerts was recorded, so scenario 2 describes one. Each file has a `.meta.json` beside it with the request path and the response headers.

## Depends on

- {{h06}}: the trigger itself, its polling floor, its stored ids and its first poll.
- {{h02}}: serving from the store, conditional requests and the handling of 304.

## Out of scope

- How the store computes the next allowed time, and what a failed response may change in a store entry, belong to {{h01}}. The 10-minute minimum of R-CA-05 applies to the trigger's own requests to the feed, where the polling floor of {{h06}} already keeps them 10 minutes apart, and to its manual request to the example endpoint, checked in scenario 6. Quiet periods after a 429 or a server fault belong to {{h03}}.
- The error messages, failure causes and descriptions themselves belong to {{m05}}. This issue only requires the trigger to raise them and keep its ids.
- A 200 whose body does not parse, a redirect to a documentation page and a 203 belong to {{h08}}.
- Raw and Selected Fields output of Get Examples follow {{m03}} and {{h09}}. Include Geometry on Weather Alert items belongs to {{m06}}.
- The awareness fields come from {{s07}} and the rest of the item shape from {{m06}}.
- The specification does not say whether a 304 counts as the stored ids being present again for the 7-day rule of R-TR-03. A long run of 304 answers could otherwise let ids be forgotten while their alerts are still in force. No scenario relies on either reading. Record the choice in this issue's file under `docs/decisions/`.
- The specification does not say what manual mode returns when `example.json` has no features.
- Section 16 of the specification leaves open whether n8n saves static data after a manual run. Scenario 6 assumes the static data of one manual run is there for the next.

## References

- docs/specification.md section 2 (the Weather Alert Get Examples row), section 6 (stored responses), section 8.3 (Weather Alert), section 9 (errors), section 10 (Weather alert trigger) and section 16 (open questions).
- docs/requirements.md: R-TR-05, R-TR-06, R-TR-07, R-TR-08, R-AL-10.
