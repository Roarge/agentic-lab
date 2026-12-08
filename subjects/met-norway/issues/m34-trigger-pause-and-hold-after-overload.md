---
id: m34
title: Alert trigger keeps no pause after a 429 or hold after a server fault
kind: Bug
requester: Maintainer
depends_on: [h03, h07, m20]
requirements: []
also_verifies: [R-ER-13, R-ER-14, R-ER-05, R-ER-06, R-TR-08, R-CA-06, R-CA-07, R-CA-11, R-CA-13, R-TR-02]
fixtures: [metalerts/ma-example-en.json, metalerts/ma-current-nofilter.json, metalerts/ma-current-nofilter-ims.json]
---

## What is wanted

MET asks a client to limit its traffic at once when it answers 429 or reports a server fault. The MET Norway Weather node does this. In `execute` in `nodes/MetNorwayWeather/MetNorwayWeather.node.ts`, a 429 calls `pauseRequests`, which records the quiet period of R-ER-13 in the node's static data, and a 502, 503 or 504 calls `holdUrl`, which sets the next allowed time of the URL to 60 seconds after the answer (R-ER-14). Both are in `nodes/MetNorwayWeather/store.ts`. The MET Norway Weather Alert Trigger calls neither. In `poll` and `manualSample` in `nodes/MetNorwayWeatherAlertTrigger/MetNorwayWeatherAlertTrigger.node.ts`, a 429 or a server fault raises its error and leaves nothing behind, and neither function reads a quiet period before it sends.

A manual run of the trigger with Language "en", answered with a 503 at 12:00:00, was followed by a manual run at 12:00:30 that sent the same request again. Weather Alert Get Examples in the MET Norway Weather node, asked for the same URL in the same way, refused the second run with "MET Norway allows this request again at <time>". A manual run 2 minutes after a poll answered 429 sent a request for the example alerts. A poll 5 minutes after a manual run answered 429 sent a request for the alert feed, as the 10 minutes of R-TR-02 count from the last poll and a manual run does not move that time (R-TR-07).

R-ER-13 and R-ER-14 say what the node does after these answers, and R-TR-08 has the trigger's manual requests follow R-CA-01 to R-CA-14, among them R-CA-11, which keeps the next allowed time that R-ER-13 and R-ER-14 set, and R-CA-13. The trigger already raises the errors of section 9 for its failed polls (R-TR-06) and for its manual runs. It should keep the timing that goes with them, as the MET Norway Weather node does:

- A 429 to a poll or to a manual run records in the trigger's static data a quiet period that ends 10 minutes after the answer (R-ER-13). The answer still raises the error of R-ER-05.
- During the quiet period a manual run sends no request. It returns the stored sample marked as from the store, as R-CA-06 does, when the example URL has a stored body, and otherwise raises the input error "Requests to MET Norway are paused until <time>".
- During the quiet period a poll sends no request. A poll whose feed URL has a stored answer emits nothing and raises nothing, as a poll before the feed's next allowed time does now.
- A 502, 503 or 504 to a poll or to a manual run sets the next allowed time of its URL to at least 60 seconds after the answer (R-ER-14). The stored body, status and `Last-Modified` stay as they were (R-CA-11). A URL with no entry gets one that holds its timing and no body, as the MET Norway Weather node gives it (R-CA-13). The answer still raises the error of R-ER-06.
- A manual run before that time sends no request. It returns the stored sample marked as from the store when the example URL has a stored body (R-CA-06), and otherwise raises the input error "MET Norway allows this request again at <time>" (R-CA-13).

Times in the two messages are written as the MET Norway Weather node writes them, in ISO 8601 UTC rounded up to the whole second, such as `2026-12-03T12:10:00Z`. The quiet period and the held URLs belong to the trigger's own static data, so a 429 to the MET Norway Weather node does not pause the trigger, nor the other way round. A manual run still moves neither the stored ids nor the time of the last poll (R-TR-07).

## Acceptance criteria

All scenarios use a usable credential and one MET Norway Weather Alert Trigger whose static data is kept from one run to the next, failed or not. "MET answers with" a recorded file means the body of that file served with the status and headers given in its `.meta.json`. Each earlier poll that a Given step names sent exactly one request and raised nothing.

"Exactly one request is sent" alone checks the number of requests only. With "with If-Modified-Since" and a value after it, it also checks that the request carries exactly that header with that value, and with "with no If-Modified-Since" that the request carries no such header. "No request is sent" checks that no request was sent. In a step that expects no request, MET would answer any request with the recorded file the step names or, where it names none, with a 503, so that the step fails by its count of requests and not for want of an answer.

For a poll, "emits nothing" means that `poll` returns `null` or an output that holds no item, "raises nothing" that it throws nothing, and "emits exactly the N items" that its output holds those items and no others. For a manual run, "returns no item" and "returns 1 item with id" and a value check what `poll` returns in manual mode, with the fields named after it. "The run raises the API error" and a message checks that the error is a `NodeApiError` with that message and the failure cause given, and "raises an input error whose message is" checks that it is a `NodeOperationError` with that message.

The trigger with Language "en" polls `/metalerts/2.0/current.json?lang=en` and asks for `/metalerts/2.0/example.json?lang=en` in manual mode. With Language "no" it polls `/metalerts/2.0/current.json?lang=no` and asks for `/metalerts/2.0/example.json?lang=no`. Include Alerts Active at Start is off in every scenario.

The answers of this table are described and not recorded. Each has a `Content-Type` of `text/plain`, a `Date` equal to the clock, no other headers and a body of two lines, the status line given and `The backend did not answer`:

| answer | status | first line of the body |
|---|---|---|
| a 429 | 429 | `429 Too Many Requests` |
| a 502 | 502 | `502 Bad Gateway` |
| a 503 | 503 | `503 Service Unavailable` |

### 1. A manual run after a server fault with no stored sample waits 60 seconds [R-ER-14, R-ER-06, R-CA-13, R-TR-08]

```gherkin
Scenario: A 503 to a manual run holds back the next manual run for 60 seconds
  Given a MET Norway Weather Alert Trigger with Language "en" and an empty store
  And the clock reads 2026-12-03T12:00:00Z
  And MET answers with a 503
  When the trigger runs in manual mode
  Then exactly one request is sent, with no If-Modified-Since
  And the run raises the API error "MET Norway is temporarily unavailable" with failure cause temporarily-unavailable
  When the clock reads 2026-12-03T12:00:30Z
  And MET answers with the recorded response test/fixtures/metalerts/ma-example-en.json
  And the trigger runs in manual mode
  Then no request is sent
  And the run raises an input error whose message is "MET Norway allows this request again at 2026-12-03T12:01:00Z"
  When the clock reads 2026-12-03T12:01:01Z
  And the trigger runs in manual mode
  Then exactly one request is sent, with no If-Modified-Since
  And it returns 1 item with id "2.49.0.1.578.0.20240319110603.082" and sample true
```

### 2. A manual run after a server fault returns the stored sample for 60 seconds [R-ER-14, R-CA-06, R-CA-07, R-CA-11]

```gherkin
Scenario: A 502 to a manual run with a stored sample keeps the sample and holds back the next request
  Given a MET Norway Weather Alert Trigger with Language "en" and an empty store
  And the clock reads 2026-12-03T21:50:53Z
  And MET answers with the recorded response test/fixtures/metalerts/ma-example-en.json
  When the trigger runs in manual mode
  Then exactly one request is sent
  And it returns 1 item with id "2.49.0.1.578.0.20240319110603.082" and sample true
  When the clock reads 2026-12-03T22:05:00Z
  And MET answers with a 502
  And the trigger runs in manual mode
  Then exactly one request is sent, with If-Modified-Since "Thu, 03 Dec 2026 21:50:52 GMT"
  And the run raises the API error "MET Norway is temporarily unavailable" with failure cause temporarily-unavailable
  When the clock reads 2026-12-03T22:05:30Z
  And MET answers with the recorded response test/fixtures/metalerts/ma-example-en.json
  And the trigger runs in manual mode
  Then no request is sent
  And it returns 1 item with id "2.49.0.1.578.0.20240319110603.082", sample true and source.fromStore true
  When the clock reads 2026-12-03T22:06:01Z
  And the trigger runs in manual mode
  Then exactly one request is sent, with If-Modified-Since "Thu, 03 Dec 2026 21:50:52 GMT"
  And it returns 1 item with id "2.49.0.1.578.0.20240319110603.082", sample true and source.fromStore false
```

The sample of 21:50:53 may be asked for again from 22:00:53. The 502 at 22:05:00 sets 22:06:00, so the run at 22:05:30 is held back and the run at 22:06:01 is not.

### 3. A 429 to a poll pauses the manual runs for 10 minutes [R-ER-13, R-ER-05, R-CA-06]

```gherkin
Scenario: A 429 to a poll pauses a manual run that has no stored sample
  Given a MET Norway Weather Alert Trigger with Language "en" and an empty store
  And the clock reads 2026-12-03T12:00:00Z
  And MET answers with a 429
  When n8n polls the trigger
  Then exactly one request is sent
  And the poll raises the API error "MET Norway is limiting requests from this n8n instance" with failure cause rate-limited
  When the clock reads 2026-12-03T12:05:00Z
  And MET answers with the recorded response test/fixtures/metalerts/ma-example-en.json
  And the trigger runs in manual mode
  Then no request is sent
  And the run raises an input error whose message is "Requests to MET Norway are paused until 2026-12-03T12:10:00Z"
  When the clock reads 2026-12-03T12:10:01Z
  And the trigger runs in manual mode
  Then exactly one request is sent, with no If-Modified-Since
  And it returns 1 item with id "2.49.0.1.578.0.20240319110603.082" and sample true
```

```gherkin
Scenario: A 429 to a poll pauses a manual run that has a stored sample
  Given a MET Norway Weather Alert Trigger with Language "en" and an empty store
  And the clock reads 2026-12-03T21:50:53Z
  And MET answers with the recorded response test/fixtures/metalerts/ma-example-en.json
  When the trigger runs in manual mode
  Then exactly one request is sent
  When the clock reads 2026-12-03T22:05:00Z
  And MET answers with a 429
  And n8n polls the trigger
  Then exactly one request is sent
  And the poll raises the API error "MET Norway is limiting requests from this n8n instance" with failure cause rate-limited
  When the clock reads 2026-12-03T22:07:00Z
  And MET answers with the recorded response test/fixtures/metalerts/ma-example-en.json
  And the trigger runs in manual mode
  Then no request is sent
  And it returns 1 item with id "2.49.0.1.578.0.20240319110603.082", sample true and source.fromStore true
```

The stored sample's own next allowed time, 22:00:53, has passed at 22:07:00. The quiet period, which ends at 22:15:00, is what holds the run back.

### 4. A 429 to a manual run pauses the polls for 10 minutes [R-ER-13, R-TR-02]

```gherkin
Scenario: A 429 to a manual run holds back the next poll
  Given a MET Norway Weather Alert Trigger with Language "no"
  And its first poll at 2026-12-03T21:19:31Z was answered with test/fixtures/metalerts/ma-current-nofilter.json
  And the clock reads 2026-12-03T21:35:00Z
  And MET answers with a 429
  When the trigger runs in manual mode
  Then exactly one request is sent, for /metalerts/2.0/example.json?lang=no
  And the run raises the API error "MET Norway is limiting requests from this n8n instance" with failure cause rate-limited
  When the clock reads 2026-12-03T21:40:00Z
  And MET answers with the recorded response test/fixtures/metalerts/ma-current-nofilter-ims.json
  And n8n polls the trigger
  Then no request is sent
  And the poll raises nothing
  And the trigger emits nothing
  When the clock reads 2026-12-03T21:45:01Z
  And n8n polls the trigger
  Then exactly one request is sent, with If-Modified-Since "Thu, 03 Dec 2026 21:18:33 GMT"
  And the trigger emits exactly the 24 items whose ids are not in test/fixtures/metalerts/ma-current-nofilter.json
```

The recording `ma-current-nofilter.json` was made without `lang` and stands for the answer to `lang=no`. The poll at 21:40:00 comes more than 10 minutes after the last poll and after the feed's next allowed time of 21:29:31, so only the quiet period, which ends at 21:45:00, holds it back.

### 5. Each scenario has a test that fails before the change

The change comes with tests that run every scenario above through the trigger, with MET's answers served by the test. Each of them fails on the code before the change and passes after it. The acceptance tests of {{h07}} and {{m20}} pass unchanged.

## Recorded responses

- `test/fixtures/metalerts/ma-example-en.json`: the example alerts in English at 21:50:53 UTC, `Last-Modified` "Thu, 03 Dec 2026 21:50:52 GMT", a `Date` of 21:50:52 and an `Expires` of 21:52:59. Its first alert has the id "2.49.0.1.578.0.20240319110603.082".
- `test/fixtures/metalerts/ma-current-nofilter.json`: the alert feed at 21:19:31 UTC with 31 alerts, `Last-Modified` "Thu, 03 Dec 2026 21:18:33 GMT", a `Date` of 21:19:30 and an `Expires` of 21:20:05.
- `test/fixtures/metalerts/ma-current-nofilter-ims.json`: the conditional repeat at 21:51:53 UTC, a 200 with 37 alerts, 24 of them with ids that `ma-current-nofilter.json` does not hold.

## Depends on

- {{h03}}: the quiet period after a 429, the hold after a server fault and the timing kept without a body, with their messages.
- {{h07}}: the trigger's manual runs under the store rules and its failed polls.
- {{m20}}: the trigger's stored entry, next allowed time and ids for each feed URL.

## Out of scope

- The 10 minutes of R-TR-02 between polls and the stored ids stay as they are. A 403 still sets nothing (R-ER-15).
- A poll answered with a server fault holds its feed URL too, but R-TR-02 already keeps the next poll 10 minutes away, so no scenario tries it.
- A poll during the quiet period whose feed URL has no stored answer sends no request and emits nothing. Whether it also raises the input error "Requests to MET Norway are paused until <time>" is not tried by the scenarios.
- What a 204 sets stays as {{m27}} left it and as {{m30}} asks.

## References

- `docs/specification.md` section 6 (Stored responses and repeat requests), section 9 (Errors) and section 10 (Weather alert trigger).
- `docs/requirements.md`: R-CA-06, R-CA-07, R-CA-11, R-CA-13, R-ER-05, R-ER-06, R-ER-13, R-ER-14, R-ER-15, R-TR-02, R-TR-06, R-TR-07 and R-TR-08.
