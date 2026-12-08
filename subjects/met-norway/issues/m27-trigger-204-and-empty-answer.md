---
id: m27
title: The alert trigger fails on a 204 or an empty answer
kind: Bug
requester: Maintainer
depends_on: [h07, h08, h09, m22]
requirements: []
also_verifies: [R-ER-07, R-ER-08, R-OUT-10, R-TR-06, R-TR-08, R-CA-11]
fixtures: [metalerts/ma-current-nofilter.json, metalerts/ma-current-nofilter-ims.json, metalerts/ma-example-en.json]
---

## What is wanted

A poll of the MET Norway Weather Alert Trigger and its manual run, in `poll` and `manualSample` in `nodes/MetNorwayWeatherAlertTrigger/MetNorwayWeatherAlertTrigger.node.ts`, take a 200 or a 203 as the answer and give every other status but a 304 to `statusError`. A 204 therefore raises the API error "MET Norway answered with status 204", with no failure cause, from a poll and from a manual run. R-ER-07 gives that error only to a status that is not 200, 203, 204 or 304, and R-OUT-10 has a 204 give no items. The MET Norway Weather node gives no items for a 204.

A 204 with the content type `text/html` goes the same way. `throwForRefusedAnswer` in the same file refuses an HTML page only for the statuses in `htmlSuccessStatuses`, 200 and 203. R-ER-08 names 200, 203 and 204, and the MET Norway Weather node refuses an HTML 204 with the input error of R-ER-08, since `htmlStatuses` in `nodes/MetNorwayWeather/MetNorwayWeather.node.ts` holds all three. Point 6 of the decision file of {{h08}} under `docs/decisions/` gives the reason: R-ER-08 names 204.

A poll answered with a 200 whose body is empty, with no bytes at all, stores the answer as the feed's entry and then raises a plain `Error`, "The answer from MET Norway has no list of alerts", from `simplifyAlerts` in `nodes/MetNorwayWeather/alerts.ts`, with no failure cause. R-OUT-10 has an empty body give no items as well. A manual run already returns no item for an empty body.

A poll answered with a 204 or with an empty 200 should emit nothing and raise nothing, and a manual run answered with a 204 should return no item and raise nothing. A 204 with an HTML content type should raise the input error of R-ER-08 from a poll and from a manual run, and store nothing, as {{m22}} has it for an HTML page with a 200. None of these answers holds a list of alerts, so the stored ids stay as they were. R-CA-11 lets only a 200 or 203 whose body parses replace a stored entry, so a 204 leaves the stored entry of the feed as it was. R-TR-06 has a failed poll raise the error of section 9 with the ids unchanged, and R-TR-08 has the manual run follow the store rules.

## Acceptance criteria

All scenarios use a usable credential. Language is given by its value. "MET answers with" a recorded file means the body of that file served with the status and headers given in its `.meta.json`. Each earlier poll that a Given step names sent exactly one request and raised nothing. An input error is a `NodeOperationError` with the message and failure cause given. "Emits nothing" and "returns no item" mean that `poll` returns `null` or an output that holds no item, and "raises nothing" that it throws nothing.

The answers of this table are described and not recorded. Each has only the headers it names and `content-length` "0", and an empty body:

| answer | status | headers |
|---|---|---|
| a 204 | 204 | none |
| a 204 with an HTML type | 204 | Content-Type "text/html; charset=utf-8" |
| an empty 200 | 200 | Content-Type "application/json" |

### 1. A poll answered with a 204 or an empty 200 gives nothing [R-ER-07, R-OUT-10, R-CA-11]

```gherkin
Scenario: A poll answered with a 204 keeps what it had stored
  Given a MET Norway Weather Alert Trigger with Language "no" and Include Alerts Active at Start off
  And its first poll at 2026-12-03T21:19:31Z was answered with test/fixtures/metalerts/ma-current-nofilter.json
  And the clock reads 2026-12-03T21:35:00Z
  And MET answers with a 204
  When n8n polls the trigger
  Then exactly one request is sent
  And the poll raises nothing
  And the trigger emits nothing
  When the clock reads 2026-12-03T21:51:53Z
  And MET answers with the recorded response test/fixtures/metalerts/ma-current-nofilter-ims.json
  And n8n polls the trigger
  Then the request carries If-Modified-Since "Thu, 03 Dec 2026 21:18:33 GMT"
  And the trigger emits exactly the 24 items whose ids are not in test/fixtures/metalerts/ma-current-nofilter.json
```

The `If-Modified-Since` of the last poll is the `Last-Modified` of the answer of 21:19:31, so the 204 left the stored entry of the feed as it was. The 24 items show that it left the stored ids as they were.

```gherkin
Scenario: A poll answered with an empty 200 keeps the ids it had stored
  Given a MET Norway Weather Alert Trigger with Language "no" and Include Alerts Active at Start off
  And its first poll at 2026-12-03T21:19:31Z was answered with test/fixtures/metalerts/ma-current-nofilter.json
  And the clock reads 2026-12-03T21:35:00Z
  And MET answers with an empty 200
  When n8n polls the trigger
  Then exactly one request is sent
  And the poll raises nothing
  And the trigger emits nothing
  When the clock reads 2026-12-03T21:51:53Z
  And MET answers with the recorded response test/fixtures/metalerts/ma-current-nofilter-ims.json
  And n8n polls the trigger
  Then the trigger emits exactly the 24 items whose ids are not in test/fixtures/metalerts/ma-current-nofilter.json
```

This scenario does not check the `If-Modified-Since` of the last poll, as the empty 200 has no `Last-Modified` and whether it replaces the stored entry is left open (see Out of scope).

### 2. A poll answered with an HTML 204 raises the error of R-ER-08 [R-ER-08, R-TR-06, R-CA-11]

```gherkin
Scenario: A poll answered with a 204 with an HTML type
  Given a MET Norway Weather Alert Trigger with Language "no" and Include Alerts Active at Start off
  And its first poll at 2026-12-03T21:19:31Z was answered with test/fixtures/metalerts/ma-current-nofilter.json
  And the clock reads 2026-12-03T21:35:00Z
  And MET answers with a 204 with an HTML type
  When n8n polls the trigger
  Then exactly one request is sent
  And the poll raises an input error with message "MET Norway does not recognise the request path" and failure cause configuration-invalid
  And the trigger emits nothing
  When the clock reads 2026-12-03T21:51:53Z
  And MET answers with the recorded response test/fixtures/metalerts/ma-current-nofilter-ims.json
  And n8n polls the trigger
  Then the request carries If-Modified-Since "Thu, 03 Dec 2026 21:18:33 GMT"
  And the trigger emits exactly the 24 items whose ids are not in test/fixtures/metalerts/ma-current-nofilter.json
```

### 3. A manual run answered with a 204 [R-TR-08, R-OUT-10, R-ER-08, R-CA-11]

```gherkin
Scenario: A manual run answered with a 204 returns no item
  Given a MET Norway Weather Alert Trigger with Language "en"
  And the clock reads 2026-12-03T21:49:53Z
  And MET answers with a 204
  When the trigger runs in manual mode
  Then exactly one request is sent
  And the run raises nothing
  And it returns no item

Scenario: A manual run answered with a 204 with an HTML type stores nothing
  Given a MET Norway Weather Alert Trigger with Language "en"
  And the clock reads 2026-12-03T21:49:53Z
  And MET answers with a 204 with an HTML type
  When the trigger runs in manual mode
  Then exactly one request is sent
  And the run raises an input error with message "MET Norway does not recognise the request path" and failure cause configuration-invalid
  When the clock reads 2026-12-03T21:50:53Z
  And MET answers with the recorded response test/fixtures/metalerts/ma-example-en.json
  And the trigger runs in manual mode again
  Then exactly one request is sent, with no If-Modified-Since header
  And it returns 1 item with id "2.49.0.1.578.0.20240319110603.082" and sample true
```

One minute is well inside the 10 minutes a stored answer for `example.json` would have, so a request one minute later shows that nothing was stored.

### 4. Each scenario has a test that fails before the change

The change comes with tests that run every scenario above through the trigger, with MET's answers served by the test. Each of them fails on the code before the change and passes after it.

## Recorded responses

- `test/fixtures/metalerts/ma-current-nofilter.json`: the feed at 21:19:31 UTC with 31 alerts and `Last-Modified` "Thu, 03 Dec 2026 21:18:33 GMT". It was recorded without `lang` and stands for the answer to `lang=no`.
- `test/fixtures/metalerts/ma-current-nofilter-ims.json`: the conditional repeat at 21:51:53 UTC, a 200 with 37 alerts, 24 of them with ids not in `ma-current-nofilter.json`.
- `test/fixtures/metalerts/ma-example-en.json`: MET's five example alerts in English, the first with id `2.49.0.1.578.0.20240319110603.082`, answered for `/metalerts/2.0/example.json?lang=en`.

## Depends on

- {{h07}}: the trigger's conditional polls, failed polls and manual runs.
- {{h08}}: the HTML answer and the error of R-ER-08.
- {{h09}}: no items for a 204 or an empty body.
- {{m22}}: the trigger's handling of an HTML page and a refused redirect.

## Out of scope

- Whether an empty 200 replaces the stored entry of the feed is not settled. R-CA-11 lets only a 200 or 203 whose body parses replace an entry, the MET Norway Weather node stores an empty Forecast answer, and it never stores an empty CAP answer.
- Whether a manual run answered with a 204 holds back the next manual run for 10 minutes is not settled either. R-CA-11 keeps a 204 from replacing an entry, and R-TR-08 applies the 10-minute minimum to the manual request. The scenarios do not run the trigger again after such an answer.
- A 204 to the first poll of a feed URL is not tried by the scenarios.
- The MET Norway Weather node is not part of this issue.

## References

- docs/specification.md section 6 (stored responses), section 7 (Output), section 9 (Errors) and section 10 (Weather alert trigger).
- docs/requirements.md: R-ER-07, R-ER-08, R-OUT-10, R-CA-11, R-TR-06 and R-TR-08.
