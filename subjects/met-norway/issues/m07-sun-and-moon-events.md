---
id: m07
title: Add Sun and Moon operations with four event items per request
kind: Feature
requester: Maintainer
depends_on: [m03, s05]
requirements: [R-SM-01, R-SM-03, R-SM-04]
fixtures: [sunrise/sr-sun-bergen-winter.json, sunrise/sr-sun-bergen-winter.meta.json, sunrise/sr-moon-bergen-winter.json, sunrise/sr-moon-bergen-winter.meta.json, sunrise/sr-sun-longyearbyen-winter.json, sunrise/sr-moon-longyearbyen-winter.json]
---

## What is wanted

The Sun and Moon resource gets its two operations, Get Sun Events and Get Moon Events, for a location and an optional date and offset. In Simplified output each request gives exactly four items, one per event, always in the same order, so a workflow can pick sunrise or moonset by position or by `event` without searching the response. Polar night and polar day are normal in Norway, and MET then sends events with null values. Those events must still give their item with null fields, so a workflow running in Longyearbyen in December gets four items like anywhere else and can test for null.

## Acceptance criteria

### 1. Sun and moon requests carry the date and offset when they are set [R-SM-01]

```gherkin
Scenario Outline: Request for sun or moon events with Date and Offset
  Given the Sun and Moon resource with operation <operation>
  And Latitude 60.3913, Longitude 5.3221, Date "2026-12-04" and Offset "+01:00"
  When the node runs for one input item
  Then it sends one GET request to "https://api.met.no/weatherapi/sunrise/3.0/<path>"
  And the query holds exactly lat=60.3913, lon=5.3221, date=2026-12-04 and offset=%2B01:00

  Examples:
    | operation       | path |
    | Get Sun Events  | sun  |
    | Get Moon Events | moon |
```

The recorded requests in `test/fixtures/sunrise/sr-sun-bergen-winter.meta.json` and `test/fixtures/sunrise/sr-moon-bergen-winter.meta.json` have these paths.

### 2. Date and Offset are left out of the request when empty [R-SM-01]

```gherkin
Scenario: Moon request without Offset
  Given the Sun and Moon resource with operation Get Moon Events
  And Latitude 78.2232, Longitude 15.6267, Date "2026-12-04" and Offset empty
  When the node runs for one input item
  Then it sends one GET request to "https://api.met.no/weatherapi/sunrise/3.0/moon"
  And the query holds exactly lat=78.2232, lon=15.6267 and date=2026-12-04

Scenario: Sun request without Date and Offset
  Given the Sun and Moon resource with operation Get Sun Events
  And Latitude 60.3913, Longitude 5.3221, Date empty and Offset empty
  When the node runs for one input item
  Then it sends one GET request to "https://api.met.no/weatherapi/sunrise/3.0/sun"
  And the query holds exactly lat=60.3913 and lon=5.3221
```

### 3. A Date that is not a valid YYYY-MM-DD is refused before any request [R-SM-01]

```gherkin
Scenario Outline: Date refused
  Given the Sun and Moon resource with operation Get Sun Events
  And Latitude 60.3913, Longitude 5.3221 and Date "<date>"
  When the node runs for one input item
  Then no request is sent
  And the item fails with an input error

  Examples:
    | date             | why                         |
    | 2026-12-4        | day not two digits          |
    | 04.12.2026       | wrong order and separator   |
    | 2026-12-04T00:00 | a time is attached          |
    | 2026-02-30       | not a date in the calendar  |
```

### 4. Sun events give four items with MET's fields for each event [R-SM-03]

```gherkin
Scenario: Simplified sun events for Bergen in winter
  Given the Sun and Moon resource with operation Get Sun Events and Output Simplified
  And MET answers with the recorded response test/fixtures/sunrise/sr-sun-bergen-winter.json (status 200)
  When the node runs for one input item
  Then it outputs 4 items
  And every item holds body "Sun", latitude 60.3913, longitude 5.3221, intervalStart "2026-12-03T23:28:00Z" and intervalEnd "2026-12-04T23:38:00Z"
  And the items hold, in this order:
    | event         | time                   | azimuth | disc_centre_elevation | visible |
    | sunrise       | 2026-12-04T09:22+01:00 | 137.83  |                       |         |
    | sunset        | 2026-12-04T15:34+01:00 | 222.09  |                       |         |
    | solarnoon     | 2026-12-04T12:28+01:00 |         | 7.34                  | true    |
    | solarmidnight | 2026-12-04T00:28+01:00 |         | -51.81                | false   |
  And a blank cell means the item has no field of that name
```

### 5. Moon events give four items with MET's fields for each event [R-SM-03]

```gherkin
Scenario: Simplified moon events for Bergen in winter
  Given the Sun and Moon resource with operation Get Moon Events and Output Simplified
  And MET answers with the recorded response test/fixtures/sunrise/sr-moon-bergen-winter.json (status 200)
  When the node runs for one input item
  Then it outputs 4 items
  And every item holds body "Moon", latitude 60.3913, longitude 5.3221, intervalStart "2026-12-03T23:38:00Z" and intervalEnd "2026-12-04T23:38:00Z"
  And the items hold, in this order:
    | event     | time                   | azimuth | disc_centre_elevation | visible |
    | moonrise  | 2026-12-04T03:56+01:00 | 111.21  |                       |         |
    | moonset   | 2026-12-04T13:26+01:00 | 244.15  |                       |         |
    | high_moon | 2026-12-04T08:50+01:00 |         | 17.39                 | true    |
    | low_moon  | 2026-12-04T21:12+01:00 |         | -44.31                | false   |
  And a blank cell means the item has no field of that name
```

### 6. The order of the items does not follow the order in MET's body [R-SM-03]

```gherkin
Scenario: Moon events arrive in another order
  Given the Sun and Moon resource with operation Get Moon Events and Output Simplified
  And MET answers with status 200, content type application/json and the body of test/fixtures/sunrise/sr-moon-bergen-winter.json with the keys of "properties" rewritten in the order body, low_moon, high_moon, moonset, moonrise, moonphase and the values unchanged
  When the node runs for one input item
  Then it outputs 4 items whose event values are, in order, "moonrise", "moonset", "high_moon" and "low_moon"
```

This response is described and not recorded.

### 7. Polar night keeps the sunrise and sunset items with null values [R-SM-04]

```gherkin
Scenario: Sun events in Longyearbyen in December
  Given the Sun and Moon resource with operation Get Sun Events and Output Simplified
  And MET answers with the recorded response test/fixtures/sunrise/sr-sun-longyearbyen-winter.json (status 200)
  When the node runs for one input item
  Then it outputs 4 items
  And every item holds body "Sun", latitude 78.2232 and longitude 15.6267
  And the items hold, in this order:
    | event         | time                   | timeUtc | azimuth | disc_centre_elevation | visible |
    | sunrise       | null                   | null    | null    |                       |         |
    | sunset        | null                   | null    | null    |                       |         |
    | solarnoon     | 2026-12-04T10:47+00:00 |         |         | -10.49                | false   |
    | solarmidnight | 2026-12-03T22:47+00:00 |         |         | -33.98                | false   |
  And "null" means the field is present with the value null
  And a blank cell is not checked by this scenario
```

### 8. A missing sun event object still gives its item [R-SM-04]

```gherkin
Scenario: Sunset and solar noon are missing from the response
  Given the Sun and Moon resource with operation Get Sun Events and Output Simplified
  And MET answers with status 200, content type application/json and the body of test/fixtures/sunrise/sr-sun-bergen-winter.json with the "sunset" and "solarnoon" keys removed from "properties"
  When the node runs for one input item
  Then it outputs 4 items whose event values are, in order, "sunrise", "sunset", "solarnoon" and "solarmidnight"
  And the "sunset" item holds body "Sun", latitude 60.3913, longitude 5.3221, intervalStart "2026-12-03T23:28:00Z", intervalEnd "2026-12-04T23:38:00Z", and time, timeUtc and azimuth each present with the value null
  And the "solarnoon" item holds time, timeUtc, disc_centre_elevation and visible each present with the value null
  And the "sunrise" item holds time "2026-12-04T09:22+01:00" and azimuth 137.83
```

This response is described and not recorded.

### 9. A missing or null moon event still gives its item [R-SM-04]

```gherkin
Scenario: Moonrise is missing and low moon has null values
  Given the Sun and Moon resource with operation Get Moon Events and Output Simplified
  And MET answers with status 200, content type application/json and the body of test/fixtures/sunrise/sr-moon-longyearbyen-winter.json with the "moonrise" key removed from "properties" and "low_moon" replaced by {"time": null, "disc_centre_elevation": null, "visible": null}
  When the node runs for one input item
  Then it outputs 4 items whose event values are, in order, "moonrise", "moonset", "high_moon" and "low_moon"
  And the "moonrise" item holds body "Moon", latitude 78.2232, longitude 15.6267, and time, timeUtc and azimuth each present with the value null
  And the "low_moon" item holds time, timeUtc, disc_centre_elevation and visible each present with the value null
  And the "moonset" item holds time "2026-12-04T08:02+00:00" and azimuth 193.03
```

This response is described and not recorded.

## Recorded responses

- `test/fixtures/sunrise/sr-sun-bergen-winter.json`: sun events for Bergen on 4 December with offset `+01:00`, all four events filled, times without seconds.
- `test/fixtures/sunrise/sr-moon-bergen-winter.json`: moon events for Bergen on the same day, all four events filled.
- `test/fixtures/sunrise/sr-sun-longyearbyen-winter.json`: polar night, `sunrise` and `sunset` present with null `time` and `azimuth`, no offset sent.
- `test/fixtures/sunrise/sr-moon-longyearbyen-winter.json`: moon events for Longyearbyen, request without offset, used as the base of a described response.

Each has a `.meta.json` beside it with the request path and the response headers.

## Depends on

- {{m03}}: the action node with its resources and operations, the request rules and Raw output.
- {{s05}}: the check and encoding of Offset, so `+01:00` goes out as `%2B01:00`.

## Out of scope

- Which Offset values are accepted, and how `+` is encoded, belong to {{s05}}.
- The value of `timeUtc` for an event that has a time, and `moonphase` on moon items, belong to {{s08}}. This issue only requires `timeUtc` to be null where `time` is null or missing.
- `source.derived` and `source.derivedNote` on items that hold `timeUtc` belong to {{m10}}.
- Raw output for these operations follows {{m03}}. Selected Fields, which by R-SM-03 also gives four items, the Output parameter itself and Continue On Fail belong to {{h09}}.
- The specification fixes no message text for a refused Date. Scenario 3 checks only that the item fails as an input error without a request.
- Parameter descriptions and examples for Date and Offset belong to {{h10}}.
- The response store and repeat requests belong to {{h01}} and {{h02}}.

## References

- docs/specification.md section 2 (the Sun and Moon rows of the table) and section 8.4 (Sun and Moon).
- docs/requirements.md: R-SM-01, R-SM-03, R-SM-04. R-OUT-09 names the Sun and Moon items as the one place where null values are kept.
