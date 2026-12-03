---
id: s09
title: Add the Nowcast Get operation
kind: Feature
requester: Maintainer
depends_on: [m04, m05]
requirements: [R-NC-01, R-NC-02, R-NC-03]
also_verifies: [R-ER-04]
fixtures: [nowcast/nc-complete-bergen.json, nowcast/nc-complete-tokyo.txt]
---

## What is wanted

Nowcast gives MET's short-range forecast for the Nordic area in five-minute steps, with precipitation taken from radar. A user picks the resource Nowcast and the operation Get, enters a latitude, a longitude and optionally an altitude, and gets one simplified item per time step, named the way Forecast items are named. Precipitation in Nowcast depends on radar coverage, so every item must say what the coverage was, and the many steps that hold nothing but `precipitation_rate`, or not even that, must come through without failing.

## Acceptance criteria

All scenarios use the MET Norway Weather node with Resource "Nowcast", Operation "Get" and a usable credential, for one input item. "MET answers with" a recorded file means the body of that file served with the status and headers given in its `.meta.json`. Items are counted from 1 in output order.

### 1. The request [R-NC-01]

```gherkin
Given Nowcast Get with Latitude 60.3913, Longitude 5.3221 and Altitude <altitude>
When the node runs
Then exactly one request is sent
And it is a GET to https://api.met.no/weatherapi/nowcast/2.0/complete
And its query parameters are exactly <query>, in any order

Examples:
  | altitude | query                                  |
  | 4        | lat=60.3913, lon=5.3221 and altitude=4 |
  | (empty)  | lat=60.3913 and lon=5.3221             |
```

### 2. One simplified item per time step, named and with units [R-NC-01]

```gherkin
Given Nowcast Get with Latitude 60.3913, Longitude 5.3221 and Output Simplified
And MET answers with test/fixtures/nowcast/nc-complete-bergen.json
When the node runs
Then the node outputs exactly 23 items
And item 1 has time "2026-12-03T21:15:00Z" and item 23 has time "2026-12-03T23:05:00Z"
And item 1 holds these values and units entries:
  | field                             | value    | unit in units |
  | precipitation_rate                | 0        | mm/h          |
  | air_temperature                   | 8.4      | celsius       |
  | apparent_air_temperature          | 7.8      | celsius       |
  | relative_humidity                 | 99.3     | %             |
  | ultraviolet_index_clear_sky       | 0        | 1             |
  | wind_from_direction               | 157.6    | degrees       |
  | wind_speed                        | 1.5      | m/s           |
  | wind_speed_of_gust                | 2.4      | m/s           |
  | next_1_hours_symbol_code          | "cloudy" | none          |
  | next_1_hours_precipitation_amount | 0        | mm            |
```

Here "none" means `units` has no entry for that field.

### 3. Every item carries the radar coverage [R-NC-02]

```gherkin
Given Nowcast Get with Latitude 60.3913, Longitude 5.3221 and Output Simplified
And MET answers with test/fixtures/nowcast/nc-complete-bergen.json
When the node runs
Then each of the 23 output items holds radar_coverage "ok"
And no item's units holds an entry for radar_coverage
```

### 4. Steps holding only the precipitation rate give items [R-NC-03]

```gherkin
Given Nowcast Get with Latitude 60.3913, Longitude 5.3221 and Output Simplified
And MET answers with test/fixtures/nowcast/nc-complete-bergen.json
When the node runs
Then the node does not fail
And item 2 has time "2026-12-03T21:20:00Z", precipitation_rate 0 and radar_coverage "ok"
And item 2 holds no air_temperature, wind_speed or other value of item 1 apart from precipitation_rate
And the units of item 2 is exactly {"precipitation_rate": "mm/h"}
And items 3 to 23 likewise each hold precipitation_rate and radar_coverage "ok"
```

### 5. Steps without a precipitation rate give items [R-NC-02, R-NC-03]

Described response, not recorded: status 200, `Content-Type: application/json`, body:

```json
{
  "type": "Feature",
  "geometry": {"type": "Point", "coordinates": [5.3221, 60.3913, 4]},
  "properties": {
    "meta": {
      "updated_at": "2026-12-03T21:12:04Z",
      "units": {"air_temperature": "celsius", "precipitation_rate": "mm/h"},
      "radar_coverage": "<coverage>"
    },
    "timeseries": [
      {"time": "2026-12-03T21:15:00Z", "data": {"instant": {"details": {"air_temperature": 8.4}}}},
      {"time": "2026-12-03T21:20:00Z", "data": {"instant": {"details": {}}}}
    ]
  }
}
```

```gherkin
Given Nowcast Get with Latitude 60.3913, Longitude 5.3221 and Output Simplified
And MET answers with the response described above with radar_coverage "<coverage>"
When the node runs
Then the node does not fail
And it outputs exactly two items
And item 1 has time "2026-12-03T21:15:00Z", air_temperature 8.4, radar_coverage "<coverage>" and units exactly {"air_temperature": "celsius"}
And item 2 has time "2026-12-03T21:20:00Z", radar_coverage "<coverage>" and units exactly {}
And neither item holds precipitation_rate, not even with the value null or 0

Examples:
  | coverage                |
  | temporarily unavailable |
  | no coverage             |
```

### 6. A point outside the Nordic area names the coverage [R-ER-04]

```gherkin
Given Nowcast Get with Latitude 35.6762, Longitude 139.6503 and Output Simplified
And MET answers with test/fixtures/nowcast/nc-complete-tokyo.txt
When the node runs
Then the item fails with an API error
And the failure cause is configuration-invalid
And the message is "The location is outside the area covered by Nowcast"
And the description names Norway, Sweden, Finland and Denmark as the coverage
```

The recorded answer is a 422 with `X-ErrorClass: Outsidegeographicarea` and a plain-text body whose own line reads `Nowcast is only available for the Nordic area`. A test checks that the description contains "Norway", "Sweden", "Finland" and "Denmark".

## Recorded responses

- `test/fixtures/nowcast/nc-complete-bergen.json`: 23 five-minute steps for Bergen with `radar_coverage` `ok`. Step 1 holds the full set of instant values and a one-hour period, steps 2 to 23 hold only `precipitation_rate`.

- `test/fixtures/nowcast/nc-complete-tokyo.txt`: the 422 answer for Tokyo, `lat=35.6762&lon=139.6503`.

Scenario 5 describes its response in full. No recorded response with poor radar coverage exists.

## Depends on

- {{m04}} simplified output with the naming and units rules of R-OUT-07 and R-OUT-08
- {{m05}} the mapping of failing statuses, which gives the 422 message checked in scenario 6

## Out of scope

- The naming and units rules themselves are verified in {{m04}}. Here they are applied to Nowcast.
- R-ER-04 is owned by {{m05}}. This issue verifies only the Nowcast part, the coverage named for a 422.
- Conditional repeats with `If-Modified-Since` and their answers belong to {{h02}}.
- The specification states `latitude`, `longitude`, `altitude` and `updated_at` for Forecast items only. Whether Nowcast items carry them is not stated, and this issue neither requires nor forbids them.
- The `source` block is {{m10}}. The Nowcast radar note in the parameter descriptions is {{h10}}.
- Resource and Operation must use the value `nowcast`, the value `get` and the action label "Get a nowcast for a location" of section 2 and R-UI-01 ({{m03}}).

## References

- docs/specification.md section 7 (Output), section 8.2 (Nowcast) and section 9 (Errors, coverage for 422)
- R-NC-01, R-NC-02, R-NC-03, and R-ER-04 for Nowcast
