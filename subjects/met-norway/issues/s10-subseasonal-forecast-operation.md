---
id: s10
title: Add the Subseasonal Forecast Get operation
kind: Feature
requester: Maintainer
depends_on: [m04, m05]
requirements: [R-SS-01]
also_verifies: [R-ER-04]
fixtures: [subseasonal/ss-complete-bergen.json, subseasonal/ss-complete-tokyo.txt]
---

## What is wanted

Subseasonal Forecast gives MET's daily outlook for the coming weeks in the Nordic area, with 24-hour values for every day and 7-day values for most of them. A user picks the resource Subseasonal Forecast and the operation Get, enters a latitude, a longitude and optionally an altitude, and gets one simplified item per day, named the way Forecast items are named, so that a workflow can look at frost risk or heavy rain a fortnight out without unpacking MET's JSON.

## Acceptance criteria

All scenarios use the MET Norway Weather node with Resource "Subseasonal Forecast", Operation "Get" and a usable credential, for one input item. "MET answers with" a recorded file means the body of that file served with the status and headers given in its `.meta.json`. Items are counted from 1 in output order.

### 1. The request [R-SS-01]

```gherkin
Given Subseasonal Forecast Get with Latitude 60.3913, Longitude 5.3221 and Altitude <altitude>
When the node runs
Then exactly one request is sent
And it is a GET to https://api.met.no/weatherapi/subseasonal/1.0/complete
And its query parameters are exactly <query>, in any order

Examples:
  | altitude | query                                   |
  | 12       | lat=60.3913, lon=5.3221 and altitude=12 |
  | (empty)  | lat=60.3913 and lon=5.3221              |
```

### 2. One item per day with 24-hour and 7-day values [R-SS-01]

```gherkin
Given Subseasonal Forecast Get with Latitude 60.3913, Longitude 5.3221, Altitude 12 and Output Simplified
And MET answers with test/fixtures/subseasonal/ss-complete-bergen.json
When the node runs
Then the node outputs exactly 26 items
And the time of item n equals properties.timeseries[n-1].time of the file for every n from 1 to 26
And item 1 has time "2026-12-04T00:00:00Z" and item 26 has time "2026-12-29T00:00:00Z"
And item 1 holds 19 values, 15 whose names start with next_24_hours_ and 4 whose names start with next_7_days_
And item 1 holds these values and units entries:
  | field                                          | value | unit in units |
  | next_24_hours_air_temperature_max              | 8.2   | celsius       |
  | next_24_hours_air_temperature_max_percentile_10 | 6.6  | celsius       |
  | next_24_hours_precipitation_amount             | 0     | mm            |
  | next_24_hours_probability_of_precipitation     | 5.2   | %             |
  | next_24_hours_probability_of_heavy_precipitation | 0   | %             |
  | next_7_days_precipitation_amount               | 39.2  | mm            |
  | next_7_days_precipitation_amount_percentile_90 | 69    | mm            |
  | next_7_days_probability_of_frost               | 10    | %             |
```

### 3. Days without 7-day values hold only 24-hour values [R-SS-01]

```gherkin
Given Subseasonal Forecast Get with Latitude 60.3913, Longitude 5.3221, Altitude 12 and Output Simplified
And MET answers with test/fixtures/subseasonal/ss-complete-bergen.json
When the node runs
Then items 1 to 20 each hold next_7_days_precipitation_amount
And item 20 has time "2026-12-23T00:00:00Z"
And item 21 has time "2026-12-24T00:00:00Z"
And items 21 to 26 hold no field whose name starts with next_7_days_ and no units entry for one
And item 26 holds next_24_hours_air_temperature_mean_percentile_10 -1.3 with unit "celsius"
```

### 4. A point outside the Nordic area names the coverage [R-ER-04]

```gherkin
Given Subseasonal Forecast Get with Latitude 35.6762, Longitude 139.6503 and Output Simplified
And MET answers with test/fixtures/subseasonal/ss-complete-tokyo.txt
When the node runs
Then the item fails with an API error
And the failure cause is configuration-invalid
And the message is "The location is outside the area covered by Subseasonal Forecast"
And the description names Norway, Sweden, Finland and Denmark as the coverage
```

The recorded answer is a 422 with `X-ErrorClass: Outsidegeographicarea` and a plain-text body whose own line reads `Subseasonal is only available for the Nordic area`. A test checks that the description contains "Norway", "Sweden", "Finland" and "Denmark".

## Recorded responses

- `test/fixtures/subseasonal/ss-complete-bergen.json`: 26 daily steps for Bergen at altitude 12. Steps 1 to 20 hold `next_24_hours` and `next_7_days`, steps 21 to 26 hold `next_24_hours` only.
- `test/fixtures/subseasonal/ss-complete-tokyo.txt`: the 422 answer for Tokyo, `lat=35.6762&lon=139.6503`.

## Depends on

- {{m04}} simplified output with the naming and units rules of R-OUT-07 and R-OUT-08
- {{m05}} the mapping of failing statuses, which gives the 422 message checked in scenario 4

## Out of scope

- The naming and units rules themselves are verified in {{m04}}. Here they are applied to Subseasonal Forecast.
- R-ER-04 is owned by {{m05}}. This issue verifies only the Subseasonal Forecast part, the coverage named for a 422.
- The specification states `latitude`, `longitude`, `altitude` and `updated_at` for Forecast items only. Whether Subseasonal Forecast items carry them is not stated, and this issue neither requires nor forbids them.
- The `source` block is {{m10}}. Parameter descriptions for AI agents are {{h10}}.
- Resource and Operation must use the value `subseasonalForecast`, the value `get` and the action label "Get a subseasonal forecast for a location" of section 2 and R-UI-01 ({{m03}}).

## References

- docs/specification.md section 7 (Output), section 8.9 (Subseasonal Forecast) and section 9 (Errors, coverage for 422)
- R-SS-01, and R-ER-04 for Subseasonal Forecast
