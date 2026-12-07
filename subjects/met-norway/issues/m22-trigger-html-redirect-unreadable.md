---
id: m22
title: The alert trigger refuses no HTML page, redirect or non-JSON body
kind: Bug
requester: Maintainer
depends_on: [h07, h08, m19, m20]
requirements: []
also_verifies: [R-ER-08, R-ER-09, R-TR-06, R-TR-08, R-CA-11]
fixtures: [metalerts/ma-current-nofilter.json, metalerts/ma-current-nofilter-ims.json, metalerts/ma-example-en.json]
---

## What is wanted

A poll of the MET Norway Weather Alert Trigger and its manual run read MET's answer with checks of their own, in `poll` and `manualSample` in `nodes/MetNorwayWeatherAlertTrigger/MetNorwayWeatherAlertTrigger.node.ts`. Both check the status and an unreadable JSON body, and neither checks what the MET Norway Weather node refuses since {{h08}}: a redirect the node does not follow, and an HTML page given as a success. {{h08}} tried those answers on Forecast alone, and {{h07}} left them to it for the trigger.

- A 302 to `https://api.met.no/weatherapi/metalerts/2.0/documentation` raises the error for a failing status, "MET Norway answered with status 302", with no failure cause, from a poll and from a manual run.
- A 200 with the content type `text/html` raises a plain `Error`, "The answer from MET Norway has no list of alerts", with no failure cause. A poll keeps its `Last-Modified` first, so the next poll sends that value as `If-Modified-Since` for a page that held no alerts. A manual run stores the page as the answer for `example.json` first, so every manual run in the next 10 minutes is answered from the store with the same plain `Error` and sends no request.
- A 200 whose body is not JSON and whose content type is not `application/json`, such as `not json` as `text/plain;charset=UTF-8`, goes the same way. {{m19}} asks for the unreadable answer for such a body on the MET Norway Weather node, and the trigger needs it as well.

R-ER-08 makes a refused redirect and an HTML answer to a successful status an input error with failure cause `configuration-invalid` and the message "MET Norway does not recognise the request path". R-ER-09 makes a body that is not valid JSON an API error with failure cause `temporarily-unavailable` and the message "MET Norway sent a response that could not be read". R-TR-06 has a failed poll raise the error that section 9 maps and leave the stored ids unchanged, so that n8n can back off on its failure cause. R-TR-08 has the manual run follow the store rules, and R-CA-11 lets only a 200 or 203 whose body parses replace a stored entry. None of these answers should be stored, by a poll or by a manual run.

## Acceptance criteria

All scenarios use a usable credential. Language is given by its value. "MET answers with" a recorded file means the body of that file served with the status and headers given in its `.meta.json`. Each earlier poll that a Given step names sent exactly one request and raised nothing. An input error is a `NodeOperationError` and an API error a `NodeApiError`, each with the message and failure cause given.

The answers of this table are described and not recorded. Each has only the headers it names and `content-length`, and an uncompressed body:

| answer | status | headers | body |
|---|---|---|---|
| an HTML page | 200 | Content-Type "text/html; charset=utf-8" and Last-Modified "Thu, 03 Dec 2026 21:34:00 GMT" | `<!DOCTYPE html><html><head><title>MetAlerts</title></head><body></body></html>` |
| a redirect to the documentation | 302 | Location `https://api.met.no/weatherapi/metalerts/2.0/documentation` | empty |
| a body that is not JSON | 200 | Content-Type "text/plain;charset=UTF-8" and Last-Modified "Thu, 03 Dec 2026 21:34:00 GMT" | `not json` |

### 1. A poll raises the error of section 9 and keeps what it had stored [R-ER-08, R-ER-09, R-TR-06, R-CA-11]

```gherkin
Scenario Outline: A poll answered with something that is not the feed
  Given a MET Norway Weather Alert Trigger with Language "no" and Include Alerts Active at Start off
  And its first poll at 2026-12-03T21:19:31Z was answered with test/fixtures/metalerts/ma-current-nofilter.json
  And the clock reads 2026-12-03T21:35:00Z
  And MET answers with <answer>
  When n8n polls the trigger
  Then exactly one request is sent
  And the poll raises <error> with message "<message>" and failure cause <cause>
  And the trigger emits nothing
  When the clock reads 2026-12-03T21:51:53Z
  And MET answers with the recorded response test/fixtures/metalerts/ma-current-nofilter-ims.json
  And n8n polls the trigger
  Then the request carries If-Modified-Since "Thu, 03 Dec 2026 21:18:33 GMT"
  And the trigger emits exactly the 24 items whose ids are not in test/fixtures/metalerts/ma-current-nofilter.json

  Examples:
    | answer                          | error          | message                                           | cause                   |
    | an HTML page                    | an input error | MET Norway does not recognise the request path    | configuration-invalid   |
    | a redirect to the documentation | an input error | MET Norway does not recognise the request path    | configuration-invalid   |
    | a body that is not JSON         | an API error   | MET Norway sent a response that could not be read | temporarily-unavailable |
```

The `If-Modified-Since` of the last poll is the `Last-Modified` of the answer of 21:19:31, so the answer of 21:35 left the stored entry of the feed as it was. The 24 items show that it left the stored ids as they were.

### 2. A manual run raises the same error and stores nothing [R-TR-08, R-CA-11, R-ER-08, R-ER-09]

```gherkin
Scenario Outline: A manual run answered with something that is not the examples
  Given a MET Norway Weather Alert Trigger with Language "en"
  And the clock reads 2026-12-03T21:49:53Z
  And MET answers with <answer>
  When the trigger runs in manual mode
  Then exactly one request is sent
  And the run raises <error> with message "<message>" and failure cause <cause>
  When the clock reads 2026-12-03T21:50:53Z
  And MET answers with the recorded response test/fixtures/metalerts/ma-example-en.json
  And the trigger runs in manual mode again
  Then exactly one request is sent, with no If-Modified-Since header
  And it returns 1 item with id "2.49.0.1.578.0.20240319110603.082", sample true and source.fromStore false

  Examples:
    | answer                          | error          | message                                           | cause                   |
    | an HTML page                    | an input error | MET Norway does not recognise the request path    | configuration-invalid   |
    | a redirect to the documentation | an input error | MET Norway does not recognise the request path    | configuration-invalid   |
    | a body that is not JSON         | an API error   | MET Norway sent a response that could not be read | temporarily-unavailable |
```

One minute is well inside the 10 minutes a stored answer for `example.json` would have, so a request one minute later shows that nothing was stored.

### 3. Each scenario has a test

The change comes with tests that run every row of the scenarios above through the trigger, with MET's answers served by the test. The rows with an HTML page or a redirect fail on the code before the change. The rows with a body that is not JSON fail too, unless {{m19}} has already made such a body unreadable for every request the package sends. Every row passes after the change.

## Recorded responses

- `test/fixtures/metalerts/ma-current-nofilter.json`: the feed at 21:19:31 UTC with 31 alerts and `Last-Modified` "Thu, 03 Dec 2026 21:18:33 GMT". It was recorded without `lang` and stands for the answer to `lang=no`.
- `test/fixtures/metalerts/ma-current-nofilter-ims.json`: the conditional repeat at 21:51:53 UTC, a 200 with 37 alerts, 24 of them with ids not in `ma-current-nofilter.json`.
- `test/fixtures/metalerts/ma-example-en.json`: MET's five example alerts in English, the first with id `2.49.0.1.578.0.20240319110603.082`, answered for `/metalerts/2.0/example.json?lang=en`.

## Depends on

- {{h07}}: the trigger's conditional polls, failed polls and manual runs.
- {{h08}}: the refused redirect, the HTML answer and the unreadable answer.
- {{m19}}: the unreadable answer for a body that is not JSON, whatever its content type.
- {{m20}}: the stored entry of the feed for each feed URL.

## Out of scope

- A body that is valid JSON but holds no list of alerts, such as `{"a":1}`, is not part of this issue. The specification does not say whether it is unreadable or gives no alerts, as {{m19}} notes for the MET Norway Weather node.
- A failing status with an HTML body is reported by its status, as section 9 has it, and stays as it is.
- A 203 and the `If-Modified-Since` after it are {{m20}}.
- The MET Norway Weather node is not part of this issue.

## References

- docs/specification.md section 4 (Requests, redirects), section 6 (stored responses), section 9 (Errors) and section 10 (Weather alert trigger).
- docs/requirements.md: R-REQ-06, R-ER-08, R-ER-09, R-TR-06, R-TR-08 and R-CA-11.
