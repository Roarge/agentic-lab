---
id: m09
title: Add the Air Quality operation with its own error shape
kind: Feature
requester: Maintainer
depends_on: [m04, m05]
requirements: [R-AQ-01, R-AQ-02, R-AQ-03, R-AQ-04, R-AQ-05]
fixtures: [airqualityforecast/aq-point-bergen.json, airqualityforecast/aq-point-bergen.meta.json, airqualityforecast/aq-point-tokyo.json]
---

## What is wanted

The Air Quality resource gets its Get operation, giving MET's air quality forecast for Norway by coordinates or by station. The response mixes hourly entries with two daily ones that carry fewer variables and a null `reason`, and its location coordinates arrive as strings. Simplified output turns every entry into one item with plain numbers, its units and the location, so a workflow can filter on `AQI` without knowing MET's nesting. This product also answers a point outside Norway with its own JSON error body instead of the usual 422, and the user must still learn that the location is outside the area covered.

## Acceptance criteria

### 1. Coordinates are sent with the area class [R-AQ-01]

```gherkin
Scenario Outline: Request by coordinates
  Given the Air Quality resource with operation Get and Location Type Coordinates
  And Latitude 60.3913, Longitude 5.3221 and area class <setting>
  And Variable empty
  When the node runs for one input item
  Then it sends one GET request to "https://api.met.no/weatherapi/airqualityforecast/0.1/"
  And the query holds exactly lat=60.3913, lon=5.3221 and areaclass=<sent>

  Examples:
    | setting                     | sent       |
    | left at its default         | grunnkrets |
    | set to grunnkrets           | grunnkrets |
    | set to fylke                | fylke      |
    | set to kommune              | kommune    |
    | set to delomrade            | delomrade  |
```

The recorded request in `test/fixtures/airqualityforecast/aq-point-bergen.meta.json` is the first row.

### 2. A station is sent alone [R-AQ-01]

```gherkin
Scenario: Request by station
  Given the Air Quality resource with operation Get and Location Type Station
  And Station "ABC123"
  And Variable empty
  When the node runs for one input item
  Then it sends one GET request to "https://api.met.no/weatherapi/airqualityforecast/0.1/"
  And the query holds exactly station=ABC123
```

### 3. A variable filter is sent only when set [R-AQ-01]

```gherkin
Scenario: Request with Variable
  Given the Air Quality resource with operation Get and Location Type Coordinates
  And Latitude 60.3913, Longitude 5.3221, the default area class and Variable "no2_concentration"
  When the node runs for one input item
  Then the query holds exactly lat=60.3913, lon=5.3221, areaclass=grunnkrets and filter_vars=no2_concentration
  And the query holds neither reftime nor show
```

### 4. The operation says MET may change the product without notice [R-AQ-02]

```gherkin
Scenario: Operation description
  Given the node description of MET Norway Weather
  When the Air Quality resource's Get operation option is read
  Then its description says that MET states the availability and content of this product may change without notice
  And the description contains the words "without notice"
```

### 5. Hourly entries become items with values, units and reason lists [R-AQ-03]

```gherkin
Scenario: Simplified hourly entry for Bergen
  Given the Air Quality resource with operation Get, Location Type Coordinates, Latitude 60.3913, Longitude 5.3221 and Output Simplified
  And MET answers with the recorded response test/fixtures/airqualityforecast/aq-point-bergen.json (status 200)
  When the node runs for one input item
  Then it outputs 57 items, one per entry of "data.time", in MET's order
  And the first item holds from "2026-12-03T18:00:00Z", to "2026-12-03T18:00:00Z" and reftime "2026-12-03T12:00:00Z"
  And the first item holds 37 variable fields, one per key of "variables" in that entry
  And the first item holds AQI 1.439693808555603 with units.AQI "1"
  And the first item holds no2_concentration 35.84809494018555 with units.no2_concentration "ug/m3"
  And the first item holds reasonVariables [] and reasonSources []
```

### 6. Daily entries become items without reason fields [R-AQ-03]

```gherkin
Scenario: Simplified daily entry for Bergen
  Given the Air Quality resource with operation Get, Location Type Coordinates, Latitude 60.3913, Longitude 5.3221 and Output Simplified
  And MET answers with the recorded response test/fixtures/airqualityforecast/aq-point-bergen.json (status 200)
  When the node runs for one input item
  Then item 56 holds from "2026-12-03T23:00:00Z" and to "2026-12-04T22:00:00Z"
  And item 56 holds 9 variable fields: AQI, AQI_no2, AQI_o3, AQI_pm10, AQI_pm25, no2_concentration, o3_concentration, pm10_concentration and pm25_concentration
  And item 56 holds AQI 1.705483317375183 with units.AQI "1" and o3_concentration 70.54833221435547 with units.o3_concentration "ug/m3"
  And item 56 has no field "reasonVariables" and no field "reasonSources"
  And item 57 holds from "2026-12-04T23:00:00Z" and to "2026-12-05T22:00:00Z"
```

Items are counted from 1. In the recorded response these are the 56th and 57th entries, the only ones with `reason` null.

### 7. A reason with content is copied into the item [R-AQ-03]

```gherkin
Scenario: Entry with variables and sources in reason
  Given the Air Quality resource with operation Get, Location Type Coordinates, Latitude 60.3913, Longitude 5.3221 and Output Simplified
  And MET answers with status 200, content type application/json and the body of test/fixtures/airqualityforecast/aq-point-bergen.json with the first entry's "reason" replaced by {"variables": ["pm10_concentration"], "sources": ["traffic"]}
  When the node runs for one input item
  Then the first item holds reasonVariables ["pm10_concentration"] and reasonSources ["traffic"]
```

This response is described and not recorded. The values in `reason` are made up for the scenario.

### 8. Every item carries the location with numeric coordinates [R-AQ-04]

```gherkin
Scenario: Location fields for Bergen
  Given the Air Quality resource with operation Get, Location Type Coordinates, Latitude 60.3913, Longitude 5.3221 and Output Simplified
  And MET answers with the recorded response test/fixtures/airqualityforecast/aq-point-bergen.json (status 200), whose "meta.location" holds latitude "60.39130" and longitude "5.32210" as strings
  When the node runs for one input item
  Then every item holds locationName "Vaskerelven", areaclass "grunnkrets", areacode "46010130" and path "Vestland/Bergen/Bergen Sentrum/Vaskerelven"
  And every item holds latitude 60.3913 and longitude 5.3221, both numbers
```

### 9. Unknown location is reported as outside Norway [R-AQ-05]

```gherkin
Scenario: Point in Tokyo
  Given the Air Quality resource with operation Get, Location Type Coordinates, Latitude 35.6762 and Longitude 139.6503
  And MET answers with the recorded response test/fixtures/airqualityforecast/aq-point-tokyo.json (status 400, content type application/json, body {"detail":"unknown location: (139.6503,35.6762)"})
  When the node runs for one input item
  Then the item fails with an API error
  And the failure cause is "configuration-invalid"
  And the message is "The location is outside the area covered by Air Quality"
  And the description names Norway as the area covered
  And the message is not "MET Norway did not accept the request parameters"
```

### 10. Another detail text reaches the description [R-AQ-05]

```gherkin
Scenario: 400 with a different detail
  Given the Air Quality resource with operation Get, Location Type Station and Station "ABC123"
  And MET answers with status 400, content type application/json and body {"detail":"station not found: ABC123"}
  When the node runs for one input item
  Then the item fails with an API error
  And the description contains "station not found: ABC123"
  And the message is not "The location is outside the area covered by Air Quality"
```

This response is described and not recorded. Its `detail` text is made up, since no such answer has been recorded.

## Recorded responses

- `test/fixtures/airqualityforecast/aq-point-bergen.json`: 57 entries in `data.time`, 55 hourly with 37 variables and an empty `reason`, then 2 daily with 9 variables and `reason` null. `meta.location` gives coordinates as strings.
- `test/fixtures/airqualityforecast/aq-point-tokyo.json`: status 400 with `{"detail":"unknown location: (139.6503,35.6762)"}` and no `X-ErrorClass` header.

## Depends on

- {{m04}}: simplified output and the shape of `units`, as Forecast has them.
- {{m05}}: the mapping of MET's statuses to errors, including the 422 message that R-AQ-05 reuses.

## Out of scope

- `reftime` and `show=metadata` are not offered, and the list of reference times MET publishes is not used.
- The statement that location names and paths are Norwegian text belongs to {{h10}}, with the other parameter descriptions.
- The specification does not name the area class parameter. This issue calls it the area class, and the display name is left to the contributor. The station code `ABC123` is an arbitrary value that the node passes on.
- For a 400 whose `detail` does not start with `unknown location`, R-AQ-05 fixes only that the text appears in the description. The specification does not settle whether the message and failure cause are then those of R-ER-01 in {{m05}}. Scenario 10 does not check them.
- Responses with an empty `data.time`, Selected Fields and Continue On Fail belong to {{h09}}.

## References

- docs/specification.md section 2 (the Air Quality row), section 8.8 (Air Quality) and section 9 (Errors, coverage for 422).
- docs/requirements.md: R-AQ-01, R-AQ-02, R-AQ-03, R-AQ-04, R-AQ-05.
