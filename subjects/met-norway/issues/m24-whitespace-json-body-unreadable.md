---
id: m24
title: A 200 whose body is only white space is stored and never unreadable
kind: Bug
requester: Maintainer
depends_on: [h01, h08, h09, m19, m22]
requirements: []
also_verifies: [R-ER-09, R-ER-11, R-CA-11, R-TR-06, R-TR-08]
fixtures: [locationforecast/lf-compact-bergen.json, metalerts/ma-current-nofilter.json, metalerts/ma-current-nofilter-ims.json, metalerts/ma-example-en.json]
---

## What is wanted

`sendOnce` in `nodes/MetNorwayWeather/transport.ts` reads the body of a JSON operation with `JSON.parse` only when the text is not empty after trimming. A 200 whose body is nothing but white space, such as a single space or a single line feed, is therefore never parsed and never flagged as unreadable, whatever its content type, `application/json` included. The text is passed on as it is. It is not empty either, so the rule of R-OUT-10 for an empty body does not take it.

On the MET Norway Weather node, in `execute` in `nodes/MetNorwayWeather/MetNorwayWeather.node.ts`, such an answer passes every check and is stored as the answer for its URL before its items are made. With Output "Simplified" or "Selected Fields", Forecast Get then hands the text to `simplifyForecast` in `nodes/MetNorwayWeather/simplify.ts`, which throws a plain `Error`, "The answer from MET Norway has no forecast geometry", with no failure cause. It is thrown where Continue On Fail does not catch it, so the execution stops with Continue On Fail on as well. With Output "Raw" the node gives one item whose `data` is the white space. A repeat within the next allowed time of the URL, 30 minutes for a point in Bergen, is answered from the store with no request and gives the same again.

The MET Norway Weather Alert Trigger goes the same way, as it reads its answers with the same transport. A poll, in `poll` in `nodes/MetNorwayWeatherAlertTrigger/MetNorwayWeatherAlertTrigger.node.ts`, stores the answer and its `Last-Modified` as the feed's entry, then raises a plain `Error`, "The answer from MET Norway has no list of alerts", from `simplifyAlerts`. The next poll sends that `Last-Modified` as `If-Modified-Since`. A manual run, in `manualSample` in the same file, stores the answer for `example.json` and raises the same plain `Error`, and a manual run one minute later is answered from the store with no request and raises it again.

R-ER-09 makes a non-empty 200 or 203 body that is not valid JSON for a JSON product an API error with failure cause `temporarily-unavailable` and the message "MET Norway sent a response that could not be read". White space alone is not valid JSON. R-ER-11 asks for an error item under Continue On Fail, R-CA-11 lets only a 200 or 203 whose body parses replace a stored entry, R-TR-06 has a failed poll raise the error that section 9 maps, and R-TR-08 has the manual run follow the store rules. A body of white space alone should give the unreadable answer in every Output mode and in the trigger, an error item under Continue On Fail, and no stored entry, as {{m19}} made it for other bodies that are not JSON. The scenarios try Forecast Get, and the fault lies in the reading every JSON operation shares.

## Acceptance criteria

All scenarios use a usable credential and, for the MET Norway Weather node, one input item, with Continue On Fail off unless a scenario sets it. "The unreadable answer" is an API error, a `NodeApiError`, with failure cause `temporarily-unavailable` and the message "MET Norway sent a response that could not be read". "MET answers with" a recorded file means the body of that file served with the status and headers given in its `.meta.json`. Each earlier poll that a Given step names sent exactly one request and raised nothing.

The MET Norway Weather node runs with Resource "Forecast", Operation "Get", Latitude 60.3913, Longitude 5.3221, Altitude 12 and Detail "Compact". Where Output is Selected Fields, Fields is "air_temperature".

The answers of this table are described and not recorded. Each has status 200, the headers Content-Type "application/json;charset=UTF-8", Last-Modified "Thu, 03 Dec 2026 21:34:00 GMT" and `content-length`, and nothing else, and an uncompressed body:

| answer | body |
|---|---|
| a single space | one byte, a space (0x20) |
| a single line feed | one byte, a line feed (0x0A) |

### 1. A body of white space is unreadable in every Output mode [R-ER-09]

```gherkin
Scenario Outline: White space where JSON was expected
  Given a MET Norway Weather node with its settings and Output "<output>"
  And MET answers with <answer>
  When the node runs for one input item
  Then exactly one request is sent
  And the item fails with the unreadable answer

  Examples:
    | output          | answer             |
    | Simplified      | a single space     |
    | Simplified      | a single line feed |
    | Raw             | a single space     |
    | Raw             | a single line feed |
    | Selected Fields | a single space     |
    | Selected Fields | a single line feed |
```

### 2. Under Continue On Fail the answer gives an error item [R-ER-11]

```gherkin
Scenario Outline: An error item instead of a stop
  Given Continue On Fail on
  And a MET Norway Weather node with its settings and Output "<output>"
  And MET answers with <answer>
  When the node runs for one input item
  Then exactly one request is sent
  And the node outputs exactly one item, {"error": "MET Norway sent a response that could not be read"}, paired with input item 0

  Examples:
    | output     | answer             |
    | Simplified | a single space     |
    | Simplified | a single line feed |
    | Raw        | a single space     |
```

"Paired with input item 0" means that the output item's paired item points to input index 0.

### 3. The answer is not stored, so the next execution asks again [R-CA-11]

```gherkin
Scenario Outline: A new request one minute later
  Given a MET Norway Weather node with its settings and Output "Simplified"
  And the clock reads 2026-12-07T12:00:00Z
  And MET answers with <answer>
  And the node has run once, failed with the unreadable answer, and its static data was kept
  When the clock reads 2026-12-07T12:01:00Z and the node runs again in a new execution with the same settings
  And MET answers that request with test/fixtures/locationforecast/lf-compact-bergen.json
  Then exactly one request is sent, with no If-Modified-Since header
  And the node outputs 83 items

  Examples:
    | answer             |
    | a single space     |
    | a single line feed |
```

One minute is well inside the next allowed time an answer that was stored would have.

### 4. A poll raises the unreadable answer and keeps what it had stored [R-ER-09, R-TR-06, R-CA-11]

```gherkin
Scenario Outline: A poll answered with white space
  Given a MET Norway Weather Alert Trigger with Language "no" and Include Alerts Active at Start off
  And its first poll at 2026-12-03T21:19:31Z was answered with test/fixtures/metalerts/ma-current-nofilter.json
  And the clock reads 2026-12-03T21:35:00Z
  And MET answers with <answer>
  When n8n polls the trigger
  Then exactly one request is sent
  And the poll raises the unreadable answer
  And the trigger emits nothing
  When the clock reads 2026-12-03T21:51:53Z
  And MET answers with the recorded response test/fixtures/metalerts/ma-current-nofilter-ims.json
  And n8n polls the trigger
  Then the request carries If-Modified-Since "Thu, 03 Dec 2026 21:18:33 GMT"
  And the trigger emits exactly the 24 items whose ids are not in test/fixtures/metalerts/ma-current-nofilter.json

  Examples:
    | answer             |
    | a single space     |
    | a single line feed |
```

The `If-Modified-Since` of the last poll is the `Last-Modified` of the answer of 21:19:31, so the answer of 21:35 left the stored entry of the feed as it was. The 24 items show that it left the stored ids as they were.

### 5. A manual run raises the unreadable answer and stores nothing [R-TR-08, R-CA-11, R-ER-09]

```gherkin
Scenario Outline: A manual run answered with white space
  Given a MET Norway Weather Alert Trigger with Language "en"
  And the clock reads 2026-12-03T21:49:53Z
  And MET answers with <answer>
  When the trigger runs in manual mode
  Then exactly one request is sent
  And the run raises the unreadable answer
  When the clock reads 2026-12-03T21:50:53Z
  And MET answers with the recorded response test/fixtures/metalerts/ma-example-en.json
  And the trigger runs in manual mode again
  Then exactly one request is sent, with no If-Modified-Since header
  And it returns 1 item with id "2.49.0.1.578.0.20240319110603.082" and sample true

  Examples:
    | answer             |
    | a single space     |
    | a single line feed |
```

One minute is well inside the 10 minutes a stored answer for `example.json` would have.

### 6. Each scenario has a test that fails before the change

The change comes with tests that run every row of the scenarios above through the node or the trigger, with MET's answers served by the test. Each of them fails on the code before the change and passes after it.

## Recorded responses

- `test/fixtures/locationforecast/lf-compact-bergen.json`: request `/locationforecast/2.0/compact?lat=60.3913&lon=5.3221&altitude=12`, 83 time steps.
- `test/fixtures/metalerts/ma-current-nofilter.json`: the feed at 21:19:31 UTC with 31 alerts and `Last-Modified` "Thu, 03 Dec 2026 21:18:33 GMT". It was recorded without `lang` and stands for the answer to `lang=no`.
- `test/fixtures/metalerts/ma-current-nofilter-ims.json`: the conditional repeat at 21:51:53 UTC, a 200 with 37 alerts, 24 of them with ids not in `ma-current-nofilter.json`.
- `test/fixtures/metalerts/ma-example-en.json`: MET's five example alerts in English, the first with id `2.49.0.1.578.0.20240319110603.082`, answered for `/metalerts/2.0/example.json?lang=en`.

## Depends on

- {{h01}}: the store of last responses and the rule for what may replace an entry.
- {{h08}}: the unreadable answer.
- {{h09}}: the Output choices and the error item under Continue On Fail.
- {{m19}}: the unreadable answer for a body that is not JSON, whatever its content type.
- {{m22}}: the trigger's handling of answers that are not the feed.

## Out of scope

- An empty body, with no bytes at all, and a 204 give no items under R-OUT-10 and stay as they are.
- A body that is valid JSON but holds no time steps or alerts is not part of this issue, as {{m19}} and {{m22}} note.
- A body of white space with a 203, or compressed with gzip, is not tried by the scenarios. It should go the same way.
- Tide and Weather Alert Get, whose answers are not JSON, already give the unreadable answer for such a body and stay as they are.

## References

- docs/specification.md section 6 (stored responses), section 7 (Output), section 9 (Errors) and section 10 (Weather alert trigger).
- docs/requirements.md: R-ER-09, R-ER-11, R-CA-11, R-OUT-10, R-TR-06 and R-TR-08.
