---
id: h09
title: Offer Output choices and Continue On Fail across every operation
kind: Improvement
requester: Maintainer
depends_on: [m06, m07, m08, m09, s09, s10, h05]
requirements: [R-OUT-01, R-OUT-03, R-OUT-10, R-OUT-12, R-ER-11]
also_verifies: [R-SM-03, R-OC-02]
fixtures: [locationforecast/lf-compact-bergen.json, metalerts/ma-current-en-marine.json, metalerts/ma-current-en-bergen.json, sunrise/sr-sun-bergen-winter.json, sunrise/sr-sun-longyearbyen-winter.json, sunrise/sr-moon-bergen-winter.json, oceanforecast/of-complete-inland.json, oceanforecast/of-complete-sea.json, oceanforecast/of-complete-outside.txt, nowcast/nc-complete-bergen.json, nowcast/nc-complete-tokyo.txt, subseasonal/ss-complete-bergen.json, subseasonal/ss-complete-tokyo.txt, airqualityforecast/aq-point-bergen.json, airqualityforecast/aq-point-tokyo.json, tidalwater/tw-harbor-oslo.txt, tidalwater/tw-harbor-invalid.txt]
---

## What is wanted

Once the operations exist, they should behave alike in the ways a workflow builder relies on. Every operation offers the same three Output choices, Simplified by default, Raw for MET's exact answer and Selected Fields for a trimmed item. An answer with nothing in it gives no items, so a workflow can use n8n's Always Output Data setting to handle "nothing to report". Each output item, error items included, is linked to the input item it came from. With Continue On Fail, a failing item becomes an error item and the remaining items still run. This makes the node predictable in long workflows and usable by AI agents, which need the trimmed output.

## Acceptance criteria

The specification does not fix the form of the Fields parameter. Scenarios name the fields to select, and the test sets them in whatever form the node offers. "Paired with input item n" means the output item's paired item points to input index n, counting from 0.

### 1. Every operation offers the three Output choices [R-OUT-01]

```gherkin
Scenario Outline: Output with Simplified as default
  Given a MET Norway Weather node with Resource "<resource>" and Operation "<operation>"
  When its parameters are read
  Then it shows a parameter "Output" with exactly the options "Simplified", "Raw" and "Selected Fields"
  And "Simplified" is the default

  Examples:
    | resource             | operation        |
    | Forecast             | Get              |
    | Nowcast              | Get              |
    | Weather Alert        | Get Many         |
    | Sun and Moon         | Get Sun Events   |
    | Sun and Moon         | Get Moon Events  |
    | Ocean Forecast       | Get              |
    | Tide                 | Get              |
    | Air Quality          | Get              |
    | Subseasonal Forecast | Get              |
```

### 2. Selected Fields keeps only the named fields and source [R-OUT-03]

```gherkin
Scenario: Forecast with two fields, one missing from the last step
  Given a MET Norway Weather node with Resource "Forecast", Operation "Get", Latitude 60.3913, Longitude 5.3221, Altitude 12, Detail "Compact"
  And Output "Selected Fields" with Fields "air_temperature" and "next_1_hours_precipitation_amount"
  When the node runs and MET answers with the recorded response lf-compact-bergen
  Then the node outputs 83 items, one per time step in the file
  And the first item has exactly the keys "air_temperature", "next_1_hours_precipitation_amount" and "source", with air_temperature 8.4 and next_1_hours_precipitation_amount 0
  And the last item has exactly the keys "air_temperature" and "source", with air_temperature 7.7
```

The last step of the file holds instant values only, so its precipitation field is absent rather than null.

```gherkin
Scenario: Sun events keep null values that Simplified keeps
  Given a MET Norway Weather node with Resource "Sun and Moon", Operation "Get Sun Events", Latitude 78.2232, Longitude 15.6267, Date "2026-12-04" and no Offset
  And Output "Selected Fields" with Fields "event" and "time"
  When the node runs and MET answers with the recorded response sr-sun-longyearbyen-winter
  Then the node outputs 4 items, each with exactly the keys "event", "time" and "source"
  And the items have, in order, event "sunrise" with time null, event "sunset" with time null, event "solarnoon" with time "2026-12-04T10:47+00:00", and event "solarmidnight" with time "2026-12-03T22:47+00:00"
```

```gherkin
Scenario: Weather alerts with a field the node adds
  Given a MET Norway Weather node with Resource "Weather Alert", Operation "Get Many", Language "en" and Geographic Domain "marine"
  And Output "Selected Fields" with Fields "area" and "intervalStart"
  When the node runs and MET answers with the recorded response ma-current-en-marine
  Then the node outputs 29 items, one per feature in the file
  And the first item has exactly the keys "area", "intervalStart" and "source", with area "Froeya - Roervik" and intervalStart "2026-12-02T17:00:00+00:00"
```

### 3. An empty answer gives no items in any mode [R-OUT-10]

```gherkin
Scenario Outline: 204 and empty bodies
  Given a MET Norway Weather node with Resource "Forecast", Operation "Get", Latitude 60.3913, Longitude 5.3221, Altitude 12, Detail "Compact" and Output "<output>"
  When the node runs and MET answers <response>
  Then the node outputs no items
  And the execution does not fail

  Examples:
    | output          | response                                                                        |
    | Simplified      | status 204 with no body                                                         |
    | Raw             | status 204 with no body                                                         |
    | Selected Fields | status 204 with no body                                                         |
    | Simplified      | status 200, Content-Type "application/json", Content-Length 0 and an empty body |
    | Raw             | status 200, Content-Type "application/json", Content-Length 0 and an empty body |
    | Selected Fields | status 200, Content-Type "application/json", Content-Length 0 and an empty body |
```

For Selected Fields, Fields is "air_temperature".

### 4. No features or no time steps give no items except in Raw [R-OUT-10]

```gherkin
Scenario Outline: An alert list with no features
  Given a MET Norway Weather node with Resource "Weather Alert", Operation "Get Many", Language "en", Latitude 60.3913, Longitude 5.3221 and Output "<output>"
  When the node runs and MET answers with the recorded response ma-current-en-bergen, whose features list is empty
  Then the node outputs <count>

  Examples:
    | output          | count                                                                                                                        |
    | Simplified      | no items                                                                                                                     |
    | Selected Fields | no items                                                                                                                     |
    | Raw             | one item whose data is {"features":[],"lang":"en","lastChange":"2026-12-03T21:19:53+00:00","type":"FeatureCollection"} and which has a source |
```

For Selected Fields, Fields is "area".

```gherkin
Scenario Outline: A forecast with no time steps
  Given a MET Norway Weather node with Resource "Forecast", Operation "Get", Latitude 60.3913, Longitude 5.3221, Altitude 12, Detail "Compact" and Output "<output>"
  When the node runs and MET answers 200 with the recorded headers of lf-compact-bergen and the body of lf-compact-bergen.json with properties.timeseries replaced by an empty list
  Then the node outputs <count>

  Examples:
    | output     | count                                            |
    | Simplified | no items                                         |
    | Raw        | one item whose data is that body, unchanged      |
```

### 5. Ocean Forecast on land is the exception [R-OUT-10, R-OC-02]

```gherkin
Scenario Outline: The land answer fails instead of giving nothing
  Given a MET Norway Weather node with Resource "Ocean Forecast", Operation "Get", Latitude 61.5, Longitude 9.5 and Output "<output>"
  When the node runs and MET answers with the recorded response of-complete-inland
  Then <result>

  Examples:
    | output          | result                                                                                     |
    | Simplified      | the item fails with an input error, failure cause "configuration-invalid" and message "There is no ocean forecast for this location" |
    | Selected Fields | the item fails with an input error, failure cause "configuration-invalid" and message "There is no ocean forecast for this location" |
    | Raw             | the node outputs one item whose data has the same content as of-complete-inland.json      |
```

For Selected Fields, Fields is "sea_water_temperature". The land case is an error in Selected Fields exactly as in Simplified.

### 6. Items stay linked to their input item [R-OUT-12]

```gherkin
Scenario Outline: Several inputs, several items each
  Given a MET Norway Weather node with Resource "Sun and Moon", Operation "Get Sun Events" and Output "<output>"
  When the node runs with two input items:
    | latitude | longitude | date       | offset |
    | 60.3913  | 5.3221    | 2026-12-04 | +01:00 |
    | 78.2232  | 15.6267   | 2026-12-04 |        |
  And MET answers the first with the recorded response sr-sun-bergen-winter and the second with the recorded response sr-sun-longyearbyen-winter
  Then the node outputs <items>

  Examples:
    | output     | items                                                                                   |
    | Simplified | 8 items, the first four paired with input item 0 and the last four with input item 1    |
    | Raw        | 2 items, the first paired with input item 0 and the second with input item 1            |
```

### 7. Continue On Fail gives an error item and goes on, for every operation [R-ER-11, R-OUT-12]

```gherkin
Scenario Outline: A failing first item does not stop the second
  Given a MET Norway Weather node with Resource "<resource>", Operation "<operation>", Output "Simplified" and Continue On Fail set
  When the node runs with two input items, the first with <failing input> and the second with <good input>
  And MET answers the first request with <failing answer> and the second with the recorded response <good answer>
  Then the first output item is exactly {"error": "<message>"} and is paired with input item 0
  And the remaining output items are the simplified items of <good answer>, each paired with input item 1

  Examples:
    | resource             | operation       | failing input                                    | failing answer                                                   | message                                                       | good input                                         | good answer          |
    | Forecast             | Get             | Latitude 35.6762, Longitude 139.6503              | status 404, Content-Type "text/plain;charset=UTF-8", body "404" | MET Norway has no data for this request                       | Latitude 60.3913, Longitude 5.3221, Altitude 12    | lf-compact-bergen    |
    | Nowcast              | Get             | Latitude 35.6762, Longitude 139.6503              | the recorded response nc-complete-tokyo                          | The location is outside the area covered by Nowcast           | Latitude 60.3913, Longitude 5.3221                 | nc-complete-bergen   |
    | Subseasonal Forecast | Get             | Latitude 35.6762, Longitude 139.6503              | the recorded response ss-complete-tokyo                          | The location is outside the area covered by Subseasonal Forecast | Latitude 60.3913, Longitude 5.3221, Altitude 12 | ss-complete-bergen   |
    | Ocean Forecast       | Get             | Latitude 1, Longitude 1                           | the recorded response of-complete-outside                        | The location is outside the area covered by Ocean Forecast    | Latitude 60.4, Longitude 4.5                       | of-complete-sea      |
    | Air Quality          | Get             | Latitude 35.6762, Longitude 139.6503              | the recorded response aq-point-tokyo                             | The location is outside the area covered by Air Quality       | Latitude 60.3913, Longitude 5.3221                 | aq-point-bergen      |
    | Tide                 | Get             | Harbour "narnia"                                  | the recorded response tw-harbor-invalid                          | MET Norway did not accept the request parameters              | Harbour "oslo"                                     | tw-harbor-oslo       |
    | Weather Alert        | Get Many        | Language "en", County "46"                   | status 503, Content-Type "text/plain;charset=UTF-8", body "503" | MET Norway is temporarily unavailable                         | Language "en", Geographic Domain "marine"     | ma-current-en-marine |
    | Sun and Moon         | Get Sun Events  | Latitude 60.3913, Longitude 5.3221, Date "2026-12-05", Offset "+01:00" | status 500, Content-Type "text/plain;charset=UTF-8", body "500" | MET Norway answered with status 500 | Latitude 60.3913, Longitude 5.3221, Date "2026-12-04", Offset "+01:00" | sr-sun-bergen-winter |
    | Sun and Moon         | Get Moon Events | Latitude 60.3913, Longitude 5.3221, Date "2026-12-05", Offset "+01:00" | status 500, Content-Type "text/plain;charset=UTF-8", body "500" | MET Norway answered with status 500 | Latitude 60.3913, Longitude 5.3221, Date "2026-12-04", Offset "+01:00" | sr-moon-bergen-winter |
```

Air Quality uses Location Type "Coordinates" in both rows. The first input fails before the second is sent, so the store is empty for the second request in every row.

### 8. Sun and moon give four items per request in Selected Fields too [R-SM-03]

```gherkin
Scenario Outline: Four events in a fixed order
  Given a MET Norway Weather node with Resource "Sun and Moon", Operation "<operation>", Latitude 60.3913, Longitude 5.3221, Date "2026-12-04" and Offset "+01:00"
  And Output "Selected Fields" with Fields "body" and "event"
  When the node runs and MET answers with the recorded response <recording>
  Then the node outputs exactly 4 items, each with exactly the keys "body", "event" and "source"
  And the items have, in order, body "<body>" and event <events>

  Examples:
    | operation       | recording             | body | events                                                 |
    | Get Sun Events  | sr-sun-bergen-winter  | Sun  | "sunrise", "sunset", "solarnoon" and "solarmidnight"   |
    | Get Moon Events | sr-moon-bergen-winter | Moon | "moonrise", "moonset", "high_moon" and "low_moon"      |
```

## Recorded responses

- `test/fixtures/locationforecast/lf-compact-bergen.json`: Bergen compact forecast with 83 time steps, the last holding instant values only.
- `test/fixtures/metalerts/ma-current-en-marine.json`: 29 marine alerts in English, the first for area "Froeya - Roervik" with `when.interval` starting "2026-12-02T17:00:00+00:00".
- `test/fixtures/metalerts/ma-current-en-bergen.json`: an alert list for a point in Bergen with an empty `features` list.
- `test/fixtures/sunrise/sr-sun-bergen-winter.json` and `test/fixtures/sunrise/sr-moon-bergen-winter.json`: sun and moon events for Bergen on 4 December 2026.
- `test/fixtures/sunrise/sr-sun-longyearbyen-winter.json`: polar night, with null `sunrise` and `sunset`.
- `test/fixtures/oceanforecast/of-complete-inland.json`: 200 with `meta.error` "no data at the given location" and empty `timeseries`.
- `test/fixtures/oceanforecast/of-complete-sea.json` and `test/fixtures/oceanforecast/of-complete-outside.txt`: an ocean forecast at sea and a 422 outside the model area.
- `test/fixtures/nowcast/nc-complete-bergen.json` and `test/fixtures/nowcast/nc-complete-tokyo.txt`: a nowcast for Bergen and a 422 for Tokyo.
- `test/fixtures/subseasonal/ss-complete-bergen.json` and `test/fixtures/subseasonal/ss-complete-tokyo.txt`: a subseasonal forecast for Bergen and a 422 for Tokyo.
- `test/fixtures/airqualityforecast/aq-point-bergen.json` and `test/fixtures/airqualityforecast/aq-point-tokyo.json`: an air quality forecast for Bergen and the 400 `unknown location` answer for Tokyo.
- `test/fixtures/tidalwater/tw-harbor-oslo.txt` and `test/fixtures/tidalwater/tw-harbor-invalid.txt`: the Oslo tide table and the 400 for an unknown harbour.

## Depends on

- {{m06}}: Weather Alert Get Many.
- {{m07}}: Sun and Moon events.
- {{m08}}: Ocean Forecast, including the land case.
- {{m09}}: Air Quality.
- {{s09}}: Nowcast.
- {{s10}}: Subseasonal Forecast.
- {{h05}}: Tide.

## Out of scope

- Raw output itself, one item per request with `data` and `source`, comes from {{m03}}. The simplified item shapes come from the product issues listed above and from {{m04}}.
- Text Forecast ({{x01}}), Weather Alert Get ({{h04}}) and Weather Alert Get Examples ({{h07}}) must offer the same Output choices and Continue On Fail behaviour. They are not among the dependencies of this issue and are not checked here.
- Include Geometry for Weather Alert and Text Forecast belongs to {{m06}} and {{x01}}.
- R-SM-03 is owned by {{m07}} and R-OC-02 by {{m08}}. This issue verifies only their Selected Fields part, in scenarios 5 and 8.
- The messages themselves belong to {{m05}}, {{m08}} and {{m09}}. After a 403 or 429, the remaining items get the same error without a request, which is {{m05}}.
- What Selected Fields does with an empty Fields list, or with a name that no simplified item has, is not stated in the specification and is not decided here.

## References

- `docs/specification.md` section 7 (Output) and section 9 (Errors).
- Requirements R-OUT-01, R-OUT-03, R-OUT-10, R-OUT-12 and R-ER-11 in `docs/requirements.md`, and the Selected Fields part of R-SM-03 and R-OC-02.
- `docs/specification.md` section 8.4 (Sun and Moon) and section 8.5 (Ocean Forecast).
