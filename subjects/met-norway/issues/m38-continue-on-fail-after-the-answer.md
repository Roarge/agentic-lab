---
id: m38
title: Continue On Fail misses failures in reading an answer
kind: Bug
requester: Maintainer
depends_on: [h09, h07, m15]
requirements: []
also_verifies: [R-ER-11, R-OUT-12]
fixtures: [locationforecast/lf-status.json, locationforecast/lf-compact-bergen.json, nowcast/nc-complete-bergen.json, subseasonal/ss-complete-bergen.json, oceanforecast/of-complete-sea.json, airqualityforecast/aq-point-bergen.json, sunrise/sr-sun-bergen-winter.json, sunrise/sr-moon-bergen-winter.json, metalerts/ma-current-en-marine.json, metalerts/ma-example-en.json]
---

## What is wanted

R-ER-11 says that with Continue On Fail set, every operation outputs an item `{ "error": <message> }` paired with the failing input item and continues with the next input item. R-OUT-12 pairs every output item, error items included, with the input item it came from.

In `execute` in `nodes/MetNorwayWeather/MetNorwayWeather.node.ts`, Continue On Fail covers the checks of the parameters, the failing statuses, refused redirects and HTML pages, and the unreadable answer of R-ER-09. Two failures that come later in the work on an item are not covered, and each leaves `execute` with Continue On Fail on as well as off.

- Simplified and Selected Fields output hand a 200 body that is valid JSON to the product's simplifier in `itemsOf`. When the body lacks what the simplifier reads, the simplifier throws a plain `Error`. Served the recorded body of `lf-status.json`, which is `{"last_update": ...}`, Forecast, Nowcast, Subseasonal Forecast and Ocean Forecast throw "The answer from MET Norway has no forecast geometry", Air Quality "The answer from MET Norway has no air quality time list", Get Sun Events and Get Moon Events "The answer from MET Norway has no sun or moon events", and Weather Alert Get Many and Get Examples "The answer from MET Norway has no list of alerts". Raw output passes the body on, and Text Forecast gives no items for it.
- `decode` in `nodes/MetNorwayWeather/transport.ts` throws "The answer from MET Norway uses an unsupported Content-Encoding: br" for an answer whose `Content-Encoding` is `br`, and the throw leaves `request` and `execute` with it.

In both cases a run with Continue On Fail and two input items sends one request, outputs nothing and fails, so the second input item is never asked for.

This issue does not decide what such an answer should give. It asks only that Continue On Fail covers whatever failure the node raises for it:

- With Continue On Fail on, a failure of either kind gives exactly one item `{ "error": <message> }` for its input item, paired with that item, where `<message>` is the message the same input item fails with when Continue On Fail is off. The node then goes on with the next input item.
- With Continue On Fail off, the run still fails at that item, with the same message, and sends no further request.
- The items of an input item that does not fail are unchanged.

## Acceptance criteria

All scenarios use a usable credential and two input items, with Continue On Fail set. "MET answers with" a recorded file means the body of that file served with the status and headers given in its `.meta.json`. MET's answers are given to the requests in the order they are sent. Air Quality uses Location Type "Coordinates" in both input items.

"What the first input item alone gives with Continue On Fail off" is the result of a separate run of the node, with fresh static data, the same settings, only the first input item and Continue On Fail off, in which MET answers its request as the scenario answers the first request. "The output for input item 0 is what the first input item alone gives with Continue On Fail off" checks the output items paired with input item 0 against that run. When that run fails, they must be exactly one item `{"error": <message>}`, with the message of that failure. When it does not fail, they must be the items it outputs. "Paired with input item N" means that the output item's paired item points to input index N.

### 1. A valid JSON answer that Simplified output cannot read [R-ER-11, R-OUT-12]

```gherkin
Scenario Outline: The second input item runs after the first answer fails
  Given a MET Norway Weather node with Resource "<resource>", Operation "<operation>", Output "Simplified" and Continue On Fail set
  When the node runs with two input items, the first with <first input> and the second with <second input>
  And MET answers the first request with the recorded response lf-status and the second with the recorded response <good answer>
  Then exactly 2 requests are sent
  And the output for input item 0 is what the first input item alone gives with Continue On Fail off
  And <count> output items follow, the simplified items of <good answer>, each paired with input item 1

  Examples:
    | resource             | operation       | first input                                                            | second input                                                           | good answer          | count |
    | Forecast             | Get             | Latitude 59.9139, Longitude 10.7522                                    | Latitude 60.3913, Longitude 5.3221, Altitude 12                        | lf-compact-bergen    | 83    |
    | Nowcast              | Get             | Latitude 59.9139, Longitude 10.7522                                    | Latitude 60.3913, Longitude 5.3221                                     | nc-complete-bergen   | 23    |
    | Subseasonal Forecast | Get             | Latitude 59.9139, Longitude 10.7522                                    | Latitude 60.3913, Longitude 5.3221, Altitude 12                        | ss-complete-bergen   | 26    |
    | Ocean Forecast       | Get             | Latitude 59.9, Longitude 4.5                                           | Latitude 60.4, Longitude 4.5                                           | of-complete-sea      | 195   |
    | Air Quality          | Get             | Latitude 59.9139, Longitude 10.7522                                    | Latitude 60.3913, Longitude 5.3221                                     | aq-point-bergen      | 57    |
    | Sun and Moon         | Get Sun Events  | Latitude 60.3913, Longitude 5.3221, Date "2026-12-05", Offset "+01:00" | Latitude 60.3913, Longitude 5.3221, Date "2026-12-04", Offset "+01:00" | sr-sun-bergen-winter  | 4     |
    | Sun and Moon         | Get Moon Events | Latitude 60.3913, Longitude 5.3221, Date "2026-12-05", Offset "+01:00" | Latitude 60.3913, Longitude 5.3221, Date "2026-12-04", Offset "+01:00" | sr-moon-bergen-winter | 4     |
    | Weather Alert        | Get Many        | Language "en", County "46"                                             | Language "en", Geographic Domain "marine"                              | ma-current-en-marine | 29    |
    | Weather Alert        | Get Examples    | Language "no"                                                          | Language "en"                                                          | ma-example-en        | 5     |
```

The two input items of each row ask for different URLs, so the second sends a request of its own (R-CA-14). On the code before the change, every row sends one request and fails with the message the "What is wanted" section gives for its operation.

### 2. The same holds for Selected Fields [R-ER-11, R-OUT-12]

```gherkin
Scenario: Selected Fields after an answer it cannot read
  Given a MET Norway Weather node with Resource "Forecast", Operation "Get", Output "Selected Fields" with Fields "air_temperature" and Continue On Fail set
  When the node runs with two input items, the first with Latitude 59.9139, Longitude 10.7522 and the second with Latitude 60.3913, Longitude 5.3221, Altitude 12
  And MET answers the first request with the recorded response lf-status and the second with the recorded response lf-compact-bergen
  Then exactly 2 requests are sent
  And the output for input item 0 is what the first input item alone gives with Continue On Fail off
  And 83 output items follow, each with exactly the keys "air_temperature" and "source", each paired with input item 1
```

### 3. An answer with a Content-Encoding the node does not read [R-ER-11, R-OUT-12]

The first answer of this scenario is described and not recorded: status 200, only the headers `content-type` "application/json", `content-encoding` "br" and `content-length`, and the body of `lf-compact-bergen.json` as it is stored, uncompressed.

```gherkin
Scenario: The second input item runs after an answer in an unknown encoding
  Given a MET Norway Weather node with Resource "Forecast", Operation "Get", Output "Raw" and Continue On Fail set
  When the node runs with two input items, the first with Latitude 59.9139, Longitude 10.7522 and the second with Latitude 60.3913, Longitude 5.3221, Altitude 12
  And MET answers the first request with the body of lf-compact-bergen and the header content-encoding "br", and the second with the recorded response lf-compact-bergen
  Then exactly 2 requests are sent
  And the output for input item 0 is what the first input item alone gives with Continue On Fail off
  And 1 output item follows, with data equal to the body of lf-compact-bergen, paired with input item 1
```

### 4. Each scenario has a test that fails before the change

The change comes with tests that run every row of the scenarios above through the node, with MET's answers served by the test. Each of them fails on the code before the change and passes after it. The acceptance tests of {{h09}}, {{h07}} and {{m15}} pass unchanged.

## Recorded responses

- `test/fixtures/locationforecast/lf-status.json`: request `/locationforecast/2.0/status.json`, status 200, the body `{"last_update":"2026-12-03T21:29:07Z"}`. It holds no geometry, time series, events, time list or list of alerts, and stands here for a valid JSON answer that the simplified output of each product cannot read.
- `test/fixtures/locationforecast/lf-compact-bergen.json`: request `/locationforecast/2.0/compact?lat=60.3913&lon=5.3221&altitude=12`, 83 time steps.
- `test/fixtures/nowcast/nc-complete-bergen.json`: request `/nowcast/2.0/complete?lat=60.3913&lon=5.3221`, 23 time steps.
- `test/fixtures/subseasonal/ss-complete-bergen.json`: request `/subseasonal/1.0/complete?lat=60.3913&lon=5.3221&altitude=12`, 26 time steps.
- `test/fixtures/oceanforecast/of-complete-sea.json`: request `/oceanforecast/2.0/complete?lat=60.4&lon=4.5`, 195 time steps.
- `test/fixtures/airqualityforecast/aq-point-bergen.json`: request `/airqualityforecast/0.1/?lat=60.3913&lon=5.3221&areaclass=grunnkrets`, 57 items in Simplified output.
- `test/fixtures/sunrise/sr-sun-bergen-winter.json` and `test/fixtures/sunrise/sr-moon-bergen-winter.json`: requests `/sunrise/3.0/sun` and `/sunrise/3.0/moon` with `lat=60.3913&lon=5.3221&date=2026-12-04&offset=%2B01:00`, four events each.
- `test/fixtures/metalerts/ma-current-en-marine.json`: request `/metalerts/2.0/current.json?lang=en&geographicDomain=marine`, 29 alerts.
- `test/fixtures/metalerts/ma-example-en.json`: request `/metalerts/2.0/example.json?lang=en`, 5 example alerts.

## Depends on

- {{h09}}: the Output choices and the error item under Continue On Fail on every operation.
- {{h07}}: Weather Alert Get Examples.
- {{m15}}: the decoding of a body, and the unreadable answer for one that cannot be decoded.

## Out of scope

- What a valid JSON answer that lacks the parts of its product should give, an error or no items, is not decided here, as {{m19}} left it. Only Continue On Fail's handling of the failure the node raises for it is asked for.
- Whether a `Content-Encoding` other than gzip, deflate or none should be read, or reported as R-ER-09 reports a body that cannot be decoded, is not decided here either.
- The check of the Contact before a request, which {{m12}} left outside Continue On Fail, a request that fails on the network with no answer, and the alert trigger, which has no Continue On Fail, are not part of this issue.
- The 200 of the first input item is stored before its items are made, as R-CA-11 allows, and that is not changed.

## References

- `docs/specification.md` section 7 (Output) and section 9 (Errors).
- `docs/requirements.md`: R-ER-09, R-ER-11, R-OUT-12 and R-CA-11.
