---
id: m04
title: Give simplified forecast output with one item per time step
kind: Feature
requester: Maintainer
depends_on: [m03]
requirements: [R-FC-02, R-FC-03, R-FC-04, R-FC-05, R-OUT-07, R-OUT-08, R-OUT-09]
fixtures: [locationforecast/lf-compact-bergen.json, locationforecast/lf-complete-bergen.json, locationforecast/lf-complete-tokyo.json]
---

## What is wanted

With Output set to Simplified, Forecast Get turns MET's nested time series into flat items, one per time step, that a workflow can filter, chart or send on without a Code node. Each item names a value by its path inside the step, so `data.next_6_hours.details.precipitation_amount` becomes `next_6_hours_precipitation_amount`, and carries the unit of each value in `units`. MET's answer varies from step to step and from place to place, so an item must hold what MET sent for that step and nothing it did not send.

## Acceptance criteria

All scenarios use Forecast Get with Output set to Simplified and a usable credential. "MET answers with" a recorded file means the body of that file served with the status and headers given in its `.meta.json`. Items are counted from 1 in output order. The `source` field of each item is covered by {{m10}} and is left out of every comparison below.

### 1. The first compact step gives the worked item [R-FC-02, R-OUT-07, R-OUT-08]

```gherkin
Given Forecast Get with Detail Compact, Latitude 60.3913, Longitude 5.3221 and Altitude 12
And MET answers with test/fixtures/locationforecast/lf-compact-bergen.json
When the node runs for one input item
Then the first output item, with source left out, deep-equals the worked item in section 7 of docs/specification.md with source left out
And so it holds time "2026-12-03T21:00:00Z", latitude 60.3913, longitude 5.3221, altitude 12 and updated_at "2026-12-03T20:29:35Z"
And it holds next_1_hours_precipitation_amount 0 with units.next_1_hours_precipitation_amount "mm"
And units holds no entry for next_1_hours_symbol_code, next_6_hours_symbol_code or next_12_hours_symbol_code
```

### 2. One item per time step in MET's order [R-FC-02]

```gherkin
Given Forecast Get with Detail Compact, Latitude 60.3913, Longitude 5.3221 and Altitude 12
And MET answers with test/fixtures/locationforecast/lf-compact-bergen.json
When the node runs for one input item
Then the node outputs exactly 83 items
And the time of item n equals properties.timeseries[n-1].time of the file for every n from 1 to 83
And item 1 has time "2026-12-03T21:00:00Z" and item 83 has time "2026-12-13T18:00:00Z"
And every item has latitude 60.3913, longitude 5.3221, altitude 12 and updated_at "2026-12-03T20:29:35Z"
```

### 3. The last step holds instant values only [R-FC-03, R-OUT-09]

```gherkin
Given Forecast Get with Detail Compact, Latitude 60.3913, Longitude 5.3221 and Altitude 12
And MET answers with test/fixtures/locationforecast/lf-compact-bergen.json
When the node runs for one input item
Then item 83 holds, besides source, exactly time, latitude, longitude, altitude, updated_at, units and these values:
  | air_pressure_at_sea_level | 1017.4 |
  | air_temperature           | 7.7    |
  | cloud_area_fraction       | 100    |
  | relative_humidity         | 94     |
  | wind_from_direction       | 157.9  |
  | wind_speed                | 4.5    |
And it holds no field whose name starts with next_
And its units holds exactly the six entries for these values
```

### 4. A short-range step without six- or twelve-hour periods [R-FC-03]

```gherkin
Given Forecast Get with Detail Compact, Latitude 60.3913, Longitude 5.3221 and Altitude 12
And MET answers with test/fixtures/locationforecast/lf-compact-bergen.json
When the node runs for one input item
Then item 47 has time "2026-12-05T19:00:00Z"
And it holds next_1_hours_symbol_code "cloudy" and next_1_hours_precipitation_amount 0
And it holds no field whose name starts with next_6_hours or next_12_hours
```

### 5. An empty twelve-hour details object gives only the symbol code [R-FC-03]

```gherkin
Given Forecast Get with Detail Compact, Latitude 60.3913, Longitude 5.3221 and Altitude 12
And MET answers with test/fixtures/locationforecast/lf-compact-bergen.json
When the node runs for one input item
Then item 52 has time "2026-12-06T00:00:00Z"
And it holds next_12_hours_symbol_code "partlycloudy_day" and no other field whose name starts with next_12_hours
And it holds next_6_hours_symbol_code "fair_night" and next_6_hours_precipitation_amount 0
And it holds no field whose name starts with next_1_hours
```

### 6. Complete fields the data model omits are kept [R-FC-05, R-OUT-07, R-OUT-08]

```gherkin
Given Forecast Get with Detail Complete, Latitude 60.3913, Longitude 5.3221 and Altitude 12
And MET answers with test/fixtures/locationforecast/lf-complete-bergen.json
When the node runs for one input item
Then the node outputs exactly 84 items
And item 1 has time "2026-12-03T20:00:00Z" and holds 34 value fields besides time, latitude, longitude, altitude, updated_at, units and source
And item 1 holds these fields and units entries:
  | field                                      | value       | unit in units |
  | apparent_air_temperature                   | 7.5         | celsius       |
  | air_temperature_percentile_10              | 7.5         | celsius       |
  | wind_speed_of_gust                         | 3           | m/s           |
  | ultraviolet_index_clear_sky                | 0           | 1             |
  | next_12_hours_symbol_confidence            | "uncertain" | none          |
  | next_12_hours_probability_of_precipitation | 34.2        | %             |
  | next_1_hours_probability_of_thunder        | 0.9         | %             |
  | next_6_hours_air_temperature_max           | 8.5         | celsius       |
  | next_6_hours_precipitation_amount_max      | 1.3         | mm            |
```

Here "none" means `units` has no entry for that field.

### 7. Variables MET does not send are absent [R-OUT-09]

```gherkin
Given Forecast Get with Detail Complete, Latitude 35.6762 and Longitude 139.6503
And MET answers with test/fixtures/locationforecast/lf-complete-tokyo.json
When the node runs for one input item
Then the node outputs exactly 90 items
And item 1 has time "2026-12-03T21:00:00Z" and altitude 49
And no item holds a field named wind_speed_of_gust, air_temperature_percentile_10, air_temperature_percentile_90, wind_speed_percentile_10, wind_speed_percentile_90, next_1_hours_probability_of_precipitation, next_1_hours_precipitation_amount_max or next_12_hours_symbol_confidence, not even with the value null or 0
And no item's units holds an entry for any of those names
```

### 8. Misspelled symbol codes pass through, and a value without a unit gets no units entry [R-FC-04, R-OUT-08]

The response is described here and is not recorded. Status 200, `Content-Type: application/json`, body:

```json
{
  "type": "Feature",
  "geometry": {"type": "Point", "coordinates": [10.7522, 59.9139, 10]},
  "properties": {
    "meta": {"updated_at": "2026-12-03T20:29:35Z", "units": {"precipitation_amount": "mm"}},
    "timeseries": [
      {"time": "2026-12-04T15:00:00Z", "data": {
        "instant": {"details": {"air_temperature": -0.5}},
        "next_1_hours": {"summary": {"symbol_code": "lightssleetshowersandthunder"}, "details": {"precipitation_amount": 0.4}},
        "next_6_hours": {"summary": {"symbol_code": "lightssnowshowersandthunder"}, "details": {"precipitation_amount": 1.2}}
      }}
    ]
  }
}
```

```gherkin
Given Forecast Get with Detail Compact, Latitude 59.9139, Longitude 10.7522 and Altitude 10
And MET answers with the response described above
When the node runs for one input item
Then the node outputs exactly one item
And it holds next_1_hours_symbol_code "lightssleetshowersandthunder"
And it holds next_6_hours_symbol_code "lightssnowshowersandthunder"
And it holds air_temperature -0.5
And its units is exactly {"next_1_hours_precipitation_amount": "mm", "next_6_hours_precipitation_amount": "mm"}
```

### 9. Arrays are kept unchanged [R-OUT-07]

MET's Locationforecast sends no arrays inside a time step today. The field `levels` below is made up for this scenario. The response is described and not recorded. Status 200, `Content-Type: application/json`, body:

```json
{
  "type": "Feature",
  "geometry": {"type": "Point", "coordinates": [10.7522, 59.9139, 10]},
  "properties": {
    "meta": {"updated_at": "2026-12-03T20:29:35Z", "units": {}},
    "timeseries": [
      {"time": "2026-12-04T15:00:00Z", "data": {"instant": {"details": {"levels": [1, 2, 3]}}}}
    ]
  }
}
```

```gherkin
Given Forecast Get with Detail Compact, Latitude 59.9139, Longitude 10.7522 and Altitude 10
And MET answers with the response described above
When the node runs for one input item
Then the node outputs exactly one item
And it holds levels equal to the array [1, 2, 3]
And it holds no field named levels_0, levels_1 or levels_2
And its units is exactly {}
```

## Recorded responses

- `test/fixtures/locationforecast/lf-compact-bergen.json`: 83 Compact steps for Bergen. Step 1 is the worked item, step 47 has a one-hour period only, step 52 has an empty `next_12_hours.details`, and step 83 has `instant` alone.
- `test/fixtures/locationforecast/lf-complete-bergen.json`: 84 Complete steps for Bergen, with percentiles, gusts, probabilities and `symbol_confidence`.
- `test/fixtures/locationforecast/lf-complete-tokyo.json`: 90 Complete steps for Tokyo, with no gusts, percentiles, probabilities or `symbol_confidence` anywhere.

Scenarios 8 and 9 describe their responses in full.

## Depends on

- {{m03}} the node with Forecast Get, the request and Raw output

## Out of scope

- The `source` block on every item, with times, attribution and derived-field marking, is {{m10}}.
- Selected Fields, the Output default, empty responses and continue on fail are {{h09}}.
- Simplified output of Nowcast, Ocean Forecast and Subseasonal Forecast follows the same naming and units rules and comes with {{s09}}, {{m08}} and {{s10}}.
- The specification says nothing about a value MET sends as JSON null inside a time step. No scenario here covers it.

## References

- docs/specification.md section 7 (Output, including the worked item) and section 8.1 (Forecast)
- R-FC-02, R-FC-03, R-FC-04, R-FC-05, R-OUT-07, R-OUT-08, R-OUT-09
