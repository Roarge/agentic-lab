---
id: m19
title: A non-JSON body sent with another content type is never unreadable
kind: Bug
requester: Maintainer
depends_on: [h01, h08, h09, x01]
requirements: []
also_verifies: [R-ER-09, R-ER-11, R-CA-11]
fixtures: [locationforecast/lf-compact-bergen.json, nowcast/nc-complete-bergen.json, metalerts/ma-current-en-marine.json, sunrise/sr-sun-bergen-winter.json, sunrise/sr-moon-bergen-winter.json, oceanforecast/of-complete-sea.json, airqualityforecast/aq-point-bergen.json, subseasonal/ss-complete-bergen.json, textforecast/tf-landoverview.json]
---

## What is wanted

Every operation whose answer is JSON reads its body as JSON only when the content type is `application/json`. `request` in `nodes/MetNorwayWeather/transport.ts` parses the text with `JSON.parse` in that case alone, and flags the answer as unreadable when the parse fails. A 200 whose body is not JSON and whose content type is anything else, such as `text/plain;charset=UTF-8` or `application/xml`, is passed on as text and never flagged.

From there it goes wrong in three ways, on all nine such operations: Forecast, Nowcast, Weather Alert Get Many, Get Sun Events, Get Moon Events, Ocean Forecast, Air Quality, Subseasonal Forecast and Text Forecast.

- The answer is stored before its items are made, so a repeat within the next allowed time is served from the store with no request and fails the same way.
- Simplified and Selected Fields output hand the text to the product's simplifier. Eight of the operations then throw a plain `Error` with a message such as "The answer from MET Norway has no forecast geometry", with no failure cause. Text Forecast gives no items and no error. Raw output gives the text as `data`.
- The plain `Error` is thrown where Continue On Fail does not catch it, so the whole execution stops with Continue On Fail on as well.

R-ER-09 says that a non-empty 200 or 203 body that is not valid JSON for a JSON product fails as an API error with failure cause `temporarily-unavailable` and the message "MET Norway sent a response that could not be read". The content type does not change that. R-ER-11 asks for an error item under Continue On Fail, and R-CA-11 lets only a 200 or 203 whose body parses replace a stored entry. A body that is not JSON should give the unreadable answer in every Output mode, an error item under Continue On Fail, and no stored entry, whatever its content type.

## Acceptance criteria

All scenarios use a usable credential and one input item, and Continue On Fail is off unless a scenario sets it. "The unreadable answer" is an API error with failure cause `temporarily-unavailable` and the message "MET Norway sent a response that could not be read". "MET answers with a body that is not JSON" means status 200, only the headers `content-type` and `content-length`, and the body as plain UTF-8 bytes, uncompressed. These answers are described and not recorded. "MET answers with" a recorded file means the body of that file served with the status and headers given in its `.meta.json`.

Each operation runs with the settings of this table in every scenario:

| resource             | operation       | settings                                                                  |
| -------------------- | --------------- | ------------------------------------------------------------------------- |
| Forecast             | Get             | Latitude 60.3913, Longitude 5.3221, Altitude 12 and Detail "Compact"      |
| Nowcast              | Get             | Latitude 60.3913 and Longitude 5.3221                                     |
| Weather Alert        | Get Many        | Language "en" and Geographic Domain "marine"                              |
| Sun and Moon         | Get Sun Events  | Latitude 60.3913, Longitude 5.3221, Date "2026-12-04" and Offset "+01:00" |
| Sun and Moon         | Get Moon Events | Latitude 60.3913, Longitude 5.3221, Date "2026-12-04" and Offset "+01:00" |
| Ocean Forecast       | Get             | Latitude 60.4 and Longitude 4.5                                           |
| Air Quality          | Get             | Location Type "Coordinates", Latitude 60.3913 and Longitude 5.3221        |
| Subseasonal Forecast | Get             | Latitude 60.3913, Longitude 5.3221 and Altitude 12                        |
| Text Forecast        | Get             | Forecast Type "Land Overview"                                             |

### 1. A body that is not JSON is unreadable on every JSON operation [R-ER-09]

```gherkin
Scenario Outline: Plain text where JSON was expected
  Given a MET Norway Weather node with Resource "<resource>", Operation "<operation>", its settings and Output "Simplified"
  And MET answers with a body that is not JSON: content type "text/plain;charset=UTF-8" and the body "not json"
  When the node runs for one input item
  Then exactly one request is sent
  And the item fails with the unreadable answer

  Examples:
    | resource             | operation       |
    | Forecast             | Get             |
    | Nowcast              | Get             |
    | Weather Alert        | Get Many        |
    | Sun and Moon         | Get Sun Events  |
    | Sun and Moon         | Get Moon Events |
    | Ocean Forecast       | Get             |
    | Air Quality          | Get             |
    | Subseasonal Forecast | Get             |
    | Text Forecast        | Get             |
```

### 2. The same holds in Raw and Selected Fields and for other content types [R-ER-09]

```gherkin
Scenario Outline: Raw and Selected Fields
  Given a MET Norway Weather node with Resource "<resource>", Operation "<operation>", its settings and Output "<output>"
  And MET answers with a body that is not JSON: content type "<content type>" and the body "<body>"
  When the node runs for one input item
  Then exactly one request is sent
  And the item fails with the unreadable answer

  Examples:
    | resource      | operation | output          | content type             | body           |
    | Forecast      | Get       | Raw             | text/plain;charset=UTF-8 | not json       |
    | Forecast      | Get       | Raw             | application/xml          | not xml at all |
    | Forecast      | Get       | Selected Fields | text/plain;charset=UTF-8 | not json       |
    | Forecast      | Get       | Selected Fields | application/xml          | not xml at all |
    | Weather Alert | Get Many  | Raw             | text/plain;charset=UTF-8 | not json       |
    | Weather Alert | Get Many  | Raw             | application/xml          | not xml at all |
    | Weather Alert | Get Many  | Selected Fields | text/plain;charset=UTF-8 | not json       |
    | Weather Alert | Get Many  | Selected Fields | application/xml          | not xml at all |
```

Where Output is Selected Fields, Fields is "air_temperature" for Forecast and "area" for Weather Alert.

### 3. Under Continue On Fail the answer gives an error item [R-ER-11]

```gherkin
Scenario Outline: An error item instead of a stop
  Given Continue On Fail on
  And a MET Norway Weather node with Resource "<resource>", Operation "<operation>", its settings and Output "Simplified"
  And MET answers with a body that is not JSON: content type "text/plain;charset=UTF-8" and the body "not json"
  When the node runs for one input item
  Then exactly one request is sent
  And the node outputs exactly one item, {"error": "MET Norway sent a response that could not be read"}, paired with input item 0

  Examples:
    | resource             | operation       |
    | Forecast             | Get             |
    | Nowcast              | Get             |
    | Weather Alert        | Get Many        |
    | Sun and Moon         | Get Sun Events  |
    | Sun and Moon         | Get Moon Events |
    | Ocean Forecast       | Get             |
    | Air Quality          | Get             |
    | Subseasonal Forecast | Get             |
    | Text Forecast        | Get             |
```

"Paired with input item 0" means that the output item's paired item points to input index 0.

### 4. The answer is not stored, so the next execution asks again [R-CA-11]

```gherkin
Scenario Outline: A new request one minute later
  Given a MET Norway Weather node with Resource "<resource>", Operation "<operation>", its settings and Output "Simplified"
  And the clock reads 2026-12-07T12:00:00Z
  And MET answers with a body that is not JSON: content type "text/plain;charset=UTF-8" and the body "not json"
  And the node has run once, failed with the unreadable answer, and its static data was kept
  When the clock reads 2026-12-07T12:01:00Z and the node runs again in a new execution with the same settings
  And MET answers that request with test/fixtures/<recording>
  Then exactly one request is sent
  And the node outputs <count> items

  Examples:
    | resource             | operation       | recording                                | count |
    | Forecast             | Get             | locationforecast/lf-compact-bergen.json  | 83    |
    | Nowcast              | Get             | nowcast/nc-complete-bergen.json          | 23    |
    | Weather Alert        | Get Many        | metalerts/ma-current-en-marine.json      | 29    |
    | Sun and Moon         | Get Sun Events  | sunrise/sr-sun-bergen-winter.json        | 4     |
    | Sun and Moon         | Get Moon Events | sunrise/sr-moon-bergen-winter.json       | 4     |
    | Ocean Forecast       | Get             | oceanforecast/of-complete-sea.json       | 195   |
    | Air Quality          | Get             | airqualityforecast/aq-point-bergen.json  | 57    |
    | Subseasonal Forecast | Get             | subseasonal/ss-complete-bergen.json      | 26    |
    | Text Forecast        | Get             | textforecast/tf-landoverview.json        | 36    |
```

One minute is well inside the next allowed time an answer that was stored would have. Each recording was made for the request its row sends.

### 5. Each scenario has a test that fails before the change

The change comes with tests that run every row of the scenarios above through the node, with MET's answers served by the test. Each of them fails on the code before the change and passes after it.

## Recorded responses

- `test/fixtures/locationforecast/lf-compact-bergen.json`: request `/locationforecast/2.0/compact?lat=60.3913&lon=5.3221&altitude=12`, 83 time steps.
- `test/fixtures/nowcast/nc-complete-bergen.json`: request `/nowcast/2.0/complete?lat=60.3913&lon=5.3221`, 23 time steps.
- `test/fixtures/metalerts/ma-current-en-marine.json`: request `/metalerts/2.0/current.json?lang=en&geographicDomain=marine`, 29 alerts.
- `test/fixtures/sunrise/sr-sun-bergen-winter.json` and `test/fixtures/sunrise/sr-moon-bergen-winter.json`: requests `/sunrise/3.0/sun` and `/sunrise/3.0/moon` with `lat=60.3913&lon=5.3221&date=2026-12-04&offset=%2B01:00`, four events each.
- `test/fixtures/oceanforecast/of-complete-sea.json`: request `/oceanforecast/2.0/complete?lat=60.4&lon=4.5`, 195 time steps.
- `test/fixtures/airqualityforecast/aq-point-bergen.json`: request `/airqualityforecast/0.1/?lat=60.3913&lon=5.3221&areaclass=grunnkrets`, 57 items in Simplified output.
- `test/fixtures/subseasonal/ss-complete-bergen.json`: request `/subseasonal/1.0/complete?lat=60.3913&lon=5.3221&altitude=12`, 26 time steps.
- `test/fixtures/textforecast/tf-landoverview.json`: request `/textforecast/3.0/landoverview.json`, 36 items in Simplified output.

## Depends on

- {{h01}}: the store of last responses and the rule for what may replace an entry.
- {{h08}}: the unreadable answer for a body that is not JSON.
- {{h09}}: the Output choices and the error item under Continue On Fail on every operation.
- {{x01}}: Text Forecast Get.

## Out of scope

- A body with an HTML content type is refused under R-ER-08 and stays as it is.
- A body that is valid JSON but holds no time steps, features or events of the product, such as `{"a":1}`, is not part of this issue. The specification does not say whether it is unreadable or gives no items.
- A body that is valid JSON but comes with another content type is not part of this issue either.
- An empty body or a 204 gives no items under R-OUT-10 and stays as it is.
- Weather Alert Get and Tide, whose answers are not JSON, are not part of this issue.

## References

- docs/specification.md section 6 (stored responses) and section 9 (Errors).
- docs/requirements.md: R-ER-09, R-ER-11 and R-CA-11.
