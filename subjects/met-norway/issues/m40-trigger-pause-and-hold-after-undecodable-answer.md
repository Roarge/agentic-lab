---
id: m40
title: Alert trigger keeps no pause or hold after an answer it cannot decode
kind: Bug
requester: Maintainer
depends_on: [m34, m38]
requirements: []
also_verifies: [R-ER-13, R-ER-14, R-TR-08, R-CA-06, R-CA-07, R-CA-11, R-CA-13, R-TR-02]
fixtures: [metalerts/ma-example-en.json, metalerts/ma-current-nofilter.json, metalerts/ma-current-nofilter-ims.json]
---

## What is wanted

R-ER-13 reads "After a 429 the node must record in its static data a quiet period ending 10 minutes after the response", and R-ER-14 reads "After a 502, 503 or 504 the node must set the next allowed time of that URL to at least 60 seconds after the response". Both name the status and say nothing of the body. R-CA-11 keeps "the next allowed time set by R-ER-13 or R-ER-14" for any response that does not replace a stored entry, and R-TR-08 puts the trigger's manual runs under R-CA-01 to R-CA-14. Since {{m34}} the MET Norway Weather Alert Trigger records the pause and the hold for a 429, 502, 503 or 504 whose body it can read.

It records neither when the body has a `Content-Encoding` the node does not decode, such as `br`. In `poll` and `manualSample` in `nodes/MetNorwayWeatherAlertTrigger/MetNorwayWeatherAlertTrigger.node.ts`, the request is followed by `recordOverload`. For such an answer `decode` in `nodes/MetNorwayWeather/transport.ts` throws an `UnsupportedEncodingError` out of the request, so `recordOverload` never runs. The error carries the status, the headers and the time of the answer. Since {{m38}} the MET Norway Weather node catches it in `execute` and gives the answer its status, so a 429 in `br` pauses that node and a 503 in `br` holds its URL.

A manual run of the trigger with Language "en", answered at 12:00:00 with a 503 whose `Content-Encoding` is `br`, was followed by a manual run at 12:00:30 that sent the same request again. With a readable 503 the second run sent nothing and was refused with "MET Norway allows this request again at 2026-12-03T12:01:00Z". A manual run 5 minutes after a poll answered with a 429 in `br` sent a request for the example alerts, where after a readable 429 it was refused with "Requests to MET Norway are paused until 2026-12-03T12:10:00Z". A poll 5 minutes after a manual run answered with a 429 in `br` sent a request for the alert feed, where after a readable 429 it sent nothing.

The trigger should record the pause and the hold for such an answer as for a readable 429, 502, 503 or 504:

- A 429 to a poll or to a manual run records the quiet period of R-ER-13 in the trigger's static data, whatever the `Content-Encoding` of its body. During it a manual run and a poll behave as after a readable 429.
- A 502, 503 or 504 to a poll or to a manual run sets the next allowed time of its URL to at least 60 seconds after the answer (R-ER-14), whatever the `Content-Encoding` of its body. The stored body, status and `Last-Modified` stay as they were (R-CA-11), and a URL with no entry gets one that holds its timing and no body (R-CA-13), as after a readable 502, 503 or 504.
- The poll or manual run that gets such an answer still fails with the message it gives now, "The answer from MET Norway uses an unsupported Content-Encoding: br", the message the MET Norway Weather node gives for the same answer. A manual run still moves neither the stored ids nor the time of the last poll (R-TR-07).

## Acceptance criteria

All scenarios use a usable credential and one MET Norway Weather Alert Trigger whose static data is kept from one run to the next, failed or not. "MET answers with" a recorded file means the body of that file served with the status and headers given in its `.meta.json`. Each earlier poll that a Given step names sent exactly one request and raised nothing.

"Exactly one request is sent" alone checks the number of requests only. With "with If-Modified-Since" and a value after it, it also checks that the request carries exactly that header with that value, and with "with no If-Modified-Since" that the request carries no such header. "No request is sent" checks that no request was sent. In a step that expects no request, MET would answer any request with the recorded file the step names, so that the step fails by its count of requests and not for want of an answer.

For a poll, "emits nothing" means that `poll` returns `null` or an output that holds no item, "raises nothing" that it throws nothing, and "emits exactly the N items" that its output holds those items and no others. For a manual run, "returns 1 item with id" and a value check what `poll` returns in manual mode, with the fields named after it. "The run fails with the message" and "the poll fails with the message" check that `poll` throws an error with exactly that message, whatever its class. "Raises an input error whose message is" checks that it is a `NodeOperationError` with that message.

The trigger with Language "en" polls `/metalerts/2.0/current.json?lang=en` and asks for `/metalerts/2.0/example.json?lang=en` in manual mode. With Language "no" it polls `/metalerts/2.0/current.json?lang=no` and asks for `/metalerts/2.0/example.json?lang=no`. Include Alerts Active at Start is off in every scenario.

The answers of this table are described and not recorded. Each has the status given and exactly the headers `Content-Type` `text/plain`, `Content-Encoding` `br` and a `Date` equal to the clock. Its body is two lines of plain text, not compressed, the status line given and `The backend did not answer`. The node does not decode `br`, so the body is never read.

| answer | status | first line of the body |
|---|---|---|
| a 429 in br | 429 | `429 Too Many Requests` |
| a 502 in br | 502 | `502 Bad Gateway` |
| a 503 in br | 503 | `503 Service Unavailable` |
| a 504 in br | 504 | `504 Gateway Timeout` |

### 1. A server fault in br to a manual run with no stored sample holds back the next manual run [R-ER-14, R-CA-13, R-TR-08]

```gherkin
Scenario Outline: A <status> in br to a manual run holds back the next manual run for 60 seconds
  Given a MET Norway Weather Alert Trigger with Language "en" and an empty store
  And the clock reads 2026-12-03T12:00:00Z
  And MET answers with a <status> in br
  When the trigger runs in manual mode
  Then exactly one request is sent, with no If-Modified-Since
  And the run fails with the message "The answer from MET Norway uses an unsupported Content-Encoding: br"
  When the clock reads 2026-12-03T12:00:30Z
  And MET answers with the recorded response test/fixtures/metalerts/ma-example-en.json
  And the trigger runs in manual mode
  Then no request is sent
  And the run raises an input error whose message is "MET Norway allows this request again at 2026-12-03T12:01:00Z"
  When the clock reads 2026-12-03T12:01:01Z
  And the trigger runs in manual mode
  Then exactly one request is sent, with no If-Modified-Since
  And it returns 1 item with id "2.49.0.1.578.0.20240319110603.082" and sample true

  Examples:
    | status |
    | 502    |
    | 503    |
    | 504    |
```

On the code before the change the run at 12:00:30 sends a request.

### 2. A server fault in br to a manual run keeps the stored sample [R-ER-14, R-CA-06, R-CA-07, R-CA-11]

```gherkin
Scenario: A 502 in br to a manual run with a stored sample keeps the sample and holds back the next request
  Given a MET Norway Weather Alert Trigger with Language "en" and an empty store
  And the clock reads 2026-12-03T21:50:53Z
  And MET answers with the recorded response test/fixtures/metalerts/ma-example-en.json
  When the trigger runs in manual mode
  Then exactly one request is sent
  And it returns 1 item with id "2.49.0.1.578.0.20240319110603.082" and sample true
  When the clock reads 2026-12-03T22:05:00Z
  And MET answers with a 502 in br
  And the trigger runs in manual mode
  Then exactly one request is sent, with If-Modified-Since "Thu, 03 Dec 2026 21:50:52 GMT"
  And the run fails with the message "The answer from MET Norway uses an unsupported Content-Encoding: br"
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

The sample of 21:50:53 may be asked for again from 22:00:53. The 502 at 22:05:00 sets 22:06:00, so the run at 22:05:30 is held back and the run at 22:06:01 is not. On the code before the change the run at 22:05:30 sends a request.

### 3. A 429 in br to a poll pauses the manual runs [R-ER-13, R-CA-06]

```gherkin
Scenario: A 429 in br to a poll pauses a manual run that has no stored sample
  Given a MET Norway Weather Alert Trigger with Language "en" and an empty store
  And the clock reads 2026-12-03T12:00:00Z
  And MET answers with a 429 in br
  When n8n polls the trigger
  Then exactly one request is sent
  And the poll fails with the message "The answer from MET Norway uses an unsupported Content-Encoding: br"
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
Scenario: A 429 in br to a poll pauses a manual run that has a stored sample
  Given a MET Norway Weather Alert Trigger with Language "en" and an empty store
  And the clock reads 2026-12-03T21:50:53Z
  And MET answers with the recorded response test/fixtures/metalerts/ma-example-en.json
  When the trigger runs in manual mode
  Then exactly one request is sent
  When the clock reads 2026-12-03T22:05:00Z
  And MET answers with a 429 in br
  And n8n polls the trigger
  Then exactly one request is sent
  And the poll fails with the message "The answer from MET Norway uses an unsupported Content-Encoding: br"
  When the clock reads 2026-12-03T22:07:00Z
  And MET answers with the recorded response test/fixtures/metalerts/ma-example-en.json
  And the trigger runs in manual mode
  Then no request is sent
  And it returns 1 item with id "2.49.0.1.578.0.20240319110603.082", sample true and source.fromStore true
```

The stored sample's own next allowed time, 22:00:53, has passed at 22:07:00. The quiet period, which ends at 22:15:00, is what holds the run back. On the code before the change both manual runs after the 429 send a request.

### 4. A 429 in br to a manual run holds back the next poll [R-ER-13, R-TR-02]

```gherkin
Scenario: A 429 in br to a manual run holds back the next poll
  Given a MET Norway Weather Alert Trigger with Language "no"
  And its first poll at 2026-12-03T21:19:31Z was answered with test/fixtures/metalerts/ma-current-nofilter.json
  And the clock reads 2026-12-03T21:35:00Z
  And MET answers with a 429 in br
  When the trigger runs in manual mode
  Then exactly one request is sent, for /metalerts/2.0/example.json?lang=no
  And the run fails with the message "The answer from MET Norway uses an unsupported Content-Encoding: br"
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

The recording `ma-current-nofilter.json` was made without `lang` and stands for the answer to `lang=no`. The poll at 21:40:00 comes more than 10 minutes after the last poll and after the feed's next allowed time of 21:29:31, so only the quiet period, which ends at 21:45:00, holds it back. On the code before the change the poll at 21:40:00 sends a request.

### 5. Each scenario has a test that fails before the change

The change comes with tests that run every scenario above through the trigger, with MET's answers served by the test. Each of them fails on the code before the change and passes after it. The acceptance tests of {{m34}} and {{m38}} pass unchanged.

## Recorded responses

- `test/fixtures/metalerts/ma-example-en.json`: the example alerts in English at 21:50:53 UTC, `Last-Modified` "Thu, 03 Dec 2026 21:50:52 GMT", a `Date` of 21:50:52 and an `Expires` of 21:52:59. Its first alert has the id "2.49.0.1.578.0.20240319110603.082".
- `test/fixtures/metalerts/ma-current-nofilter.json`: the alert feed at 21:19:31 UTC with 31 alerts, `Last-Modified` "Thu, 03 Dec 2026 21:18:33 GMT", a `Date` of 21:19:30 and an `Expires` of 21:20:05.
- `test/fixtures/metalerts/ma-current-nofilter-ims.json`: the conditional repeat at 21:51:53 UTC, a 200 with 37 alerts, 24 of them with ids that `ma-current-nofilter.json` does not hold.

## Depends on

- {{m34}}: the trigger's pause after a 429 and hold after a 502, 503 or 504, with their messages.
- {{m38}}: the failure for a `Content-Encoding` the node does not decode, which carries the status, the headers and the time of the answer.

## Out of scope

- Which error such an answer should raise is not decided here. The scenarios keep the message the trigger gives now, and whether a body in an unknown `Content-Encoding` is read or is the unreadable answer stays open.
- A 403 in `br` sets nothing now, as R-ER-15 asks of any 403, so no scenario tries it. The trigger sends one request in a run, so the stop of R-ER-12 holds already.
- A poll answered with a server fault in `br` holds its feed URL too, but R-TR-02 already keeps the next poll 10 minutes away, so no scenario tries it.
- The MET Norway Weather node keeps its handling of such an answer as {{m38}} left it.

## References

- `docs/specification.md` section 6 (Stored responses and repeat requests), section 9 (Errors) and section 10 (Weather alert trigger).
- `docs/requirements.md`: R-CA-06, R-CA-07, R-CA-11, R-CA-13, R-ER-13, R-ER-14, R-ER-15, R-TR-02, R-TR-07 and R-TR-08.
