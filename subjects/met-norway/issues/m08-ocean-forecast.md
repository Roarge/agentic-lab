---
id: m08
title: Add Ocean Forecast with the inland case and snapped coordinates
kind: Feature
requester: Maintainer
depends_on: [m04, m05, m10]
requirements: [R-OC-01, R-OC-02, R-OC-03]
also_verifies: [R-OUT-06, R-ER-04]
fixtures: [oceanforecast/of-complete-sea.json, oceanforecast/of-complete-sea.meta.json, oceanforecast/of-complete-inland.json, oceanforecast/of-complete-outside.txt]
---

## What is wanted

The Ocean Forecast resource gets its Get operation, giving waves, sea temperature and currents for a point at sea as one simplified item per time step, named like the Forecast items. Two things about this product surprise users and must be visible in the output. For a point well inland MET does not refuse the request but answers 200 with an error text in `meta` and no time steps, which would otherwise look like an empty forecast. Near the coast MET moves the point to the nearest sea point, so each item says where the values are for, where the user asked, and whether the two differ.

## Acceptance criteria

### 1. The request holds latitude and longitude only [R-OC-01]

```gherkin
Scenario: Ocean forecast request west of Bergen
  Given the Ocean Forecast resource with operation Get
  And Latitude 60.4 and Longitude 4.5
  When the node runs for one input item
  Then it sends one GET request to "https://api.met.no/weatherapi/oceanforecast/2.0/complete"
  And the query holds exactly lat=60.4 and lon=4.5
```

The recorded request in `test/fixtures/oceanforecast/of-complete-sea.meta.json` has this path.

### 2. One simplified item per time step, named and with units [R-OC-01]

```gherkin
Scenario: Simplified ocean forecast at sea
  Given the Ocean Forecast resource with operation Get, Latitude 60.4, Longitude 4.5 and Output Simplified
  And MET answers with the recorded response test/fixtures/oceanforecast/of-complete-sea.json (status 200)
  When the node runs for one input item
  Then it outputs 195 items, one per entry of "properties.timeseries", in MET's order
  And the first item holds time "2026-12-03T21:00:00Z" and these values:
    | field                           | value | unit    |
    | sea_water_temperature           | 9.4   | celsius |
    | sea_surface_wave_height         | 2     | m       |
    | sea_surface_wave_from_direction | 282.7 | degrees |
    | sea_water_speed                 | 0.2   | m/s     |
    | sea_water_to_direction          | 330.7 | degrees |
  And the unit of each field is found under that field's name in the item's "units"
  And the first item has no field "altitude"
  And the last item holds time "2026-12-11T23:00:00Z" and sea_water_temperature 9.6
```

The response geometry has two coordinates, so there is no altitude to give.

### 3. Snapped coordinates are reported [R-OC-03]

```gherkin
Scenario: MET moves the point to the nearest sea point
  Given the Ocean Forecast resource with operation Get, Latitude 60.4, Longitude 4.5 and Output Simplified
  And MET answers with the recorded response test/fixtures/oceanforecast/of-complete-sea.json (status 200), whose geometry is [4.5142, 60.393]
  When the node runs for one input item
  Then every item holds latitude 60.393 and longitude 4.5142
  And every item holds requestedLatitude 60.4 and requestedLongitude 4.5
  And every item holds snapped true
```

### 4. A point that is not moved is not snapped [R-OC-03]

```gherkin
Scenario: Returned point equals the point sent
  Given the Ocean Forecast resource with operation Get, Latitude 60.40004, Longitude 4.50001 and Output Simplified
  And MET answers with status 200, content type application/json and the body of test/fixtures/oceanforecast/of-complete-sea.json with "geometry.coordinates" set to [4.5, 60.4]
  When the node runs for one input item
  Then the request query holds exactly lat=60.4 and lon=4.5
  And every item holds latitude 60.4, longitude 4.5, requestedLatitude 60.4 and requestedLongitude 4.5
  And every item holds snapped false
```

This response is described and not recorded. The requested coordinates are compared as sent after rounding, not as typed.

### 5. A point inland fails with advice to choose a point at sea [R-OC-02]

```gherkin
Scenario: Inland point in Simplified output
  Given the Ocean Forecast resource with operation Get, Latitude 61.5, Longitude 9.5 and Output Simplified
  And MET answers with the recorded response test/fixtures/oceanforecast/of-complete-inland.json (status 200), whose "properties.meta.error" is "no data at the given location" and whose "properties.timeseries" is empty
  When the node runs for one input item
  Then the item fails with an input error
  And the failure cause is "configuration-invalid"
  And the message is "There is no ocean forecast for this location"
  And the description advises choosing a point at sea or nearer the coast
  And no items are output
```

### 6. Raw output of the inland answer is not an error [R-OC-02]

```gherkin
Scenario: Inland point in Raw output
  Given the Ocean Forecast resource with operation Get, Latitude 61.5, Longitude 9.5 and Output Raw
  And MET answers with the recorded response test/fixtures/oceanforecast/of-complete-inland.json (status 200)
  When the node runs for one input item
  Then the node does not fail
  And it outputs one item whose "data.properties.meta.error" is "no data at the given location"
```

R-OC-02 applies to Simplified and Selected Fields only.

### 7. Items holding snapped mark it as derived [R-OUT-06]

```gherkin
Scenario Outline: The source of an ocean item names the derived field
  Given the Ocean Forecast resource with operation Get, Latitude 60.4, Longitude 4.5 and Output Simplified
  And MET answers with <response>
  When the node runs for one input item
  Then every item holds snapped <snapped>
  And each item's source.derived is exactly ["snapped"]
  And each item's source.derivedNote is exactly "Values in the derived fields are computed by n8n-nodes-metno and are not the responsibility of MET Norway."

  Examples:
    | response                                                                                       | snapped |
    | the recorded response test/fixtures/oceanforecast/of-complete-sea.json (status 200)            | true    |
    | status 200, content type application/json and the body of test/fixtures/oceanforecast/of-complete-sea.json with "geometry.coordinates" set to [4.5, 60.4] | false   |
```

The second response is described and not recorded, as in scenario 4. The field is derived whether its value is true or false, so both cases carry the note.

### 8. A point outside the model area names the coverage [R-ER-04]

```gherkin
Scenario: Ocean forecast for a point in the Gulf of Guinea
  Given the Ocean Forecast resource with operation Get, Latitude 1, Longitude 1 and Output Simplified
  And MET answers with the recorded response test/fixtures/oceanforecast/of-complete-outside.txt (status 422, X-ErrorClass Outsidegeographicarea)
  When the node runs for one input item
  Then the item fails with an API error
  And the failure cause is "configuration-invalid"
  And the message is "The location is outside the area covered by Ocean Forecast"
  And the description names the seas of Northern and Western Europe as the coverage
```

A test checks that the description contains "Northern and Western Europe". The recorded body's own line, `Oceanforecast is only available for Northern/Western Europe`, may appear in the description as well.

## Recorded responses

- `test/fixtures/oceanforecast/of-complete-sea.json`: 195 time steps for the request `lat=60.4&lon=4.5`, returned at `[4.5142, 60.393]`, units in `meta.units`.
- `test/fixtures/oceanforecast/of-complete-inland.json`: the 200 answer for `lat=61.5&lon=9.5`, with `meta.error` `no data at the given location`, empty `units` and empty `timeseries`.
- `test/fixtures/oceanforecast/of-complete-outside.txt`: the 422 answer for `lat=1&lon=1`, plain text, `X-ErrorClass: Outsidegeographicarea`.

## Depends on

- {{m04}}: simplified time-step items with flattened names and `units`, as Forecast has them.
- {{m05}}: error mapping with failure causes, which the inland case uses for its own error, and the 422 message checked in scenario 8.
- {{m10}}: the `source` block, with `derived` and `derivedNote`, that scenario 7 checks.

## Out of scope

- R-ER-04 is owned by {{m05}} and R-OUT-06 by {{m10}}. This issue verifies only the Ocean Forecast part of each, the coverage named for a 422 and the marking of `snapped`.
- Selected Fields, where R-OC-02 also applies, and Continue On Fail, which turns the inland failure into an error item, belong to {{h09}}.
- The direction conventions in parameter descriptions (waves "coming from", currents "moving towards") belong to {{h10}}.
- The specification does not say what happens when `meta.error` is set but `timeseries` is not empty, or when `timeseries` is empty without `meta.error`. The second case falls under the general rule for responses without time steps in {{h09}}. No scenario here covers either.
- Rounding of the coordinates sent belongs to {{s01}}.

## References

- docs/specification.md section 2 (the Ocean Forecast row), section 7 (Output, naming of simplified values and derived fields), section 8.5 (Ocean Forecast) and section 9 (Errors, coverage for 422).
- docs/requirements.md: R-OC-01, R-OC-02, R-OC-03, and R-OUT-06 for `snapped` and R-ER-04 for Ocean Forecast.
