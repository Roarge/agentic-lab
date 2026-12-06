---
id: m11
title: Weather Alert ignores Continue On Fail and the shared error handling
kind: Bug
requester: Maintainer
depends_on: [m06]
requirements: []
also_verifies: [R-ER-01, R-ER-02, R-ER-03, R-ER-04, R-ER-05, R-ER-06, R-ER-07, R-ER-08, R-ER-09, R-ER-10, R-ER-11, R-ER-12, R-OUT-10]
fixtures: [metalerts/ma-current-en-marine.json]
---

## What is wanted

The Weather Alert operation does not answer MET's responses the way the other resources of the node do. Every failing status gives the message "MET Norway answered with status <n>", where Forecast, Nowcast and the rest give the API errors of section 9 of the specification, and the node stops even with Continue On Fail on. In Simplified output an HTML page, a cut-off body and an empty body all end in "The answer from MET Norway has no list of alerts", and a 203 gives its alerts without the warning. Weather Alert Get Many should go through the same handling of responses as the other resources, with Weather Alert as the resource a 422 message names.

## Acceptance criteria

All scenarios use Weather Alert Get Many with Language "en", Geographic Domain "marine", Output Simplified and a usable credential. "MET answers with" a recorded file means the body of that file served with the status and headers given in its `.meta.json`. A response "described" in a scenario is not recorded. "API error" and "input error" are the two kinds that section 9 of the specification defines.

### 1. A failing status gives the API error the other resources give [R-ER-01, R-ER-02, R-ER-03, R-ER-04, R-ER-05, R-ER-06, R-ER-07]

Described response: status as in the table, `Content-Type: text/plain`, body of two lines, the status line and `Request could not be served`.

```gherkin
Given MET answers with status <status> as described above
When the node runs for one input item
Then the item fails with an API error
And the failure cause is <cause>
And the message is "<message>"

Examples:
  | status | cause                   | message                                                   |
  | 400    | configuration-invalid   | MET Norway did not accept the request parameters          |
  | 403    | credential-invalid      | MET Norway refused the request                            |
  | 404    | none                    | MET Norway has no data for this request                   |
  | 422    | configuration-invalid   | The location is outside the area covered by Weather Alert |
  | 429    | rate-limited            | MET Norway is limiting requests from this n8n instance    |
  | 503    | temporarily-unavailable | MET Norway is temporarily unavailable                     |
  | 500    | none                    | MET Norway answered with status 500                       |
```

A cause of none means the error has no failure cause. The descriptions are those the other resources give for the same status. Section 9 names no coverage for Weather Alert, so the description of a 422 holds MET's own line, as it does for Forecast.

### 2. Continue On Fail gives an error item and goes on [R-ER-11, R-ER-12]

```gherkin
Scenario: A failing first item does not stop the second
  Given Continue On Fail on
  And two input items, the first with County "46" and the second with no County
  And MET answers the first request with status 503 as described in scenario 1
  And MET answers the second request with test/fixtures/metalerts/ma-current-en-marine.json
  When the node runs
  Then exactly two requests are sent
  And the first output item is exactly {"error": "MET Norway is temporarily unavailable"} and is paired with input item 0
  And the next 29 output items are the simplified alerts of ma-current-en-marine.json, each paired with input item 1

Scenario: After a 429 nothing more is sent
  Given Continue On Fail on
  And three input items, with County "46", "50" and "18"
  And MET answers the first request with status 429 as described in scenario 1
  When the node runs
  Then exactly one request is sent
  And each of the three output items is exactly {"error": "MET Norway is limiting requests from this n8n instance"}, paired with its own input item
```

### 3. An HTML page is not read as alerts [R-ER-08]

Described response: status 200, `Content-Type: text/html`, body `<!DOCTYPE html><html><head><title>MetAlerts</title></head><body></body></html>`.

```gherkin
Given MET answers with the HTML response described above
When the node runs for one input item
Then the item fails with an input error
And the failure cause is configuration-invalid
And the message is "MET Norway does not recognise the request path"
```

### 4. A cut-off body fails as unreadable [R-ER-09]

Described response: status 200, `Content-Type: application/json`, and as body the first 4096 bytes of `test/fixtures/metalerts/ma-current-en-marine.json`, which cut the JSON off part way.

```gherkin
Given MET answers with the cut-off response described above
When the node runs for one input item
Then the item fails with an API error
And the failure cause is temporarily-unavailable
And the message is "MET Norway sent a response that could not be read"
```

### 5. A 203 gives its alerts with the warning [R-ER-10]

Described response: status 203 with the body and the other headers of `test/fixtures/metalerts/ma-current-en-marine.json` and its `.meta.json`.

```gherkin
Given MET answers with the 203 response described above
When the node runs for one input item
Then the node outputs 29 items and does not fail
And the source.warning of every item is "MET Norway marks this product version as deprecated or in beta."
```

### 6. An empty answer gives no items [R-OUT-10]

Described response: status 200, `Content-Type: application/json`, empty body.

```gherkin
Given MET answers with the empty response described above
When the node runs for one input item
Then the node outputs no items
And the item does not fail
```

### 7. Each scenario has a test that fails before the change

The change comes with tests that run each scenario above through the node, with MET's answers served by the test. Each of them fails on the code before the change and passes after it.

## Recorded responses

- `test/fixtures/metalerts/ma-current-en-marine.json`: 29 marine alerts in English, request `lang=en&geographicDomain=marine`. It is the answer to the second item in scenario 2, cut short in scenario 4 and served as a 203 in scenario 5.

The other responses are described in their scenarios.

## Depends on

- {{m06}}: Weather Alert Get Many.

## Out of scope

- The messages, descriptions and failure causes, and the rule that nothing more is sent after a 403 or 429, are those the other resources already give under {{m05}}. Redirects, HTML pages, unreadable bodies and 203 are handled as {{h08}} handles them for the other resources. Nothing here changes them.
- Raw output of an empty body, a 204 answer, Selected Fields and Continue On Fail across every operation belong to {{h09}}.
- Weather Alert Get for one CAP file belongs to {{h04}}, and the alert trigger to {{h06}}.

## References

- docs/specification.md section 7 (Output) and section 9 (Errors).
- docs/requirements.md: R-ER-01 to R-ER-12 and R-OUT-10.
