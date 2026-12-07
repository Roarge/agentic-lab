---
id: m18
title: Selected Fields items name derived fields they no longer hold
kind: Bug
requester: Maintainer
depends_on: [h09, m07, m08]
requirements: []
also_verifies: [R-OUT-03, R-OUT-06]
fixtures: [sunrise/sr-sun-bergen-winter.json, sunrise/sr-moon-bergen-winter.json, oceanforecast/of-complete-sea.json]
---

## What is wanted

With Output Selected Fields, every item of Get Sun Events and Get Moon Events carries `source.derived` with `timeUtc` and `source.derivedNote`, and every Ocean Forecast item carries `source.derived` with `snapped` and the same note, whatever Fields keeps. An item kept to "event" and "time" holds no `timeUtc`, yet its source says that it holds a value computed by the node and not sent by MET. A workflow that reads `derived` to learn which values MET did not send is pointed at a field that is not there.

The cause is in `itemsOf` in `nodes/MetNorwayWeather/MetNorwayWeather.node.ts`. The source of a Sun and Moon item comes from `sunMoonItemSource` and that of an Ocean Forecast item from `oceanItemSource`, both in `nodes/MetNorwayWeather/source.ts`. Each names its derived field whatever the item holds, and `pickFields` then trims the item without the source being looked at again.

R-OUT-06 says that an item holding a derived field lists it in `source.derived` and carries `source.derivedNote`, while other items carry neither. R-OUT-03 says that a Selected Fields item holds the named fields plus `source`. Under Selected Fields, `derived` should list only the derived fields the item still holds, and an item that holds none should carry neither `derived` nor `derivedNote`. The rest of the source stays as it is.

## Acceptance criteria

All scenarios use a usable credential, one input item and Output "Selected Fields". "MET answers with its recording" means the body of the file named below served with the status and headers given in its `.meta.json`.

- "Sun" is Resource "Sun and Moon" with Operation "Get Sun Events", Latitude 60.3913, Longitude 5.3221, Date "2026-12-04" and Offset "+01:00", and its recording is `test/fixtures/sunrise/sr-sun-bergen-winter.json`.
- "Moon" is Resource "Sun and Moon" with Operation "Get Moon Events" and the same Latitude, Longitude, Date and Offset, and its recording is `test/fixtures/sunrise/sr-moon-bergen-winter.json`.
- "Ocean" is Resource "Ocean Forecast" with Operation "Get", Latitude 60.4 and Longitude 4.5, and its recording is `test/fixtures/oceanforecast/of-complete-sea.json`.

"The note" is the text "Values in the derived fields are computed by n8n-nodes-metno and are not the responsibility of MET Norway."

### 1. An item without a derived field carries neither derived nor derivedNote [R-OUT-03, R-OUT-06]

```gherkin
Scenario Outline: Fields that leave out the derived field
  Given <operation> with Fields <fields>
  And MET answers with its recording
  When the node runs
  Then the node outputs <count> items, each with exactly the keys <keys>
  And the source of every item holds exactly fetchedAt, revalidatedAt, expires, lastModified, fromStore, product, attribution and licenceUrl

  Examples:
    | operation | fields                  | count | keys                                 |
    | Sun       | "event" and "time"      | 4     | "event", "time" and "source"         |
    | Moon      | "event" and "time"      | 4     | "event", "time" and "source"         |
    | Ocean     | "sea_water_temperature" | 195   | "sea_water_temperature" and "source" |
```

The sun items have, in order, event "sunrise", "sunset", "solarnoon" and "solarmidnight", with time "2026-12-04T09:22+01:00", "2026-12-04T15:34+01:00", "2026-12-04T12:28+01:00" and "2026-12-04T00:28+01:00". The moon items have, in order, event "moonrise", "moonset", "high_moon" and "low_moon", with time "2026-12-04T03:56+01:00", "2026-12-04T13:26+01:00", "2026-12-04T08:50+01:00" and "2026-12-04T21:12+01:00". The first ocean item has sea_water_temperature 9.4 and the last 9.6.

### 2. An item that keeps a derived field still names it [R-OUT-06]

```gherkin
Scenario Outline: Fields that keep the derived field
  Given <operation> with Fields <fields>
  And MET answers with its recording
  When the node runs
  Then the node outputs <count> items, each with exactly the keys <keys>
  And the source of every item holds exactly fetchedAt, revalidatedAt, expires, lastModified, fromStore, product, attribution, licenceUrl, derived and derivedNote
  And its derived is exactly [<derived>] and its derivedNote is the note

  Examples:
    | operation | fields                                | count | keys                                            | derived   |
    | Sun       | "event" and "timeUtc"                 | 4     | "event", "timeUtc" and "source"                 | "timeUtc" |
    | Moon      | "event" and "timeUtc"                 | 4     | "event", "timeUtc" and "source"                 | "timeUtc" |
    | Ocean     | "sea_water_temperature" and "snapped" | 195   | "sea_water_temperature", "snapped" and "source" | "snapped" |
```

The first sun item has timeUtc "2026-12-04T08:22:00Z" and the first moon item "2026-12-04T02:56:00Z". Every ocean item has snapped true.

### 3. Each scenario has a test

The change comes with tests that run every row of the scenarios above through the node, with MET's answers served by the test. The tests of scenario 1 fail on the code before the change and pass after it. The tests of scenario 2 pass before the change and after it.

## Recorded responses

- `test/fixtures/sunrise/sr-sun-bergen-winter.json`: sun events for Bergen on 4 December 2026, request `/sunrise/3.0/sun?lat=60.3913&lon=5.3221&date=2026-12-04&offset=%2B01:00`.
- `test/fixtures/sunrise/sr-moon-bergen-winter.json`: moon events for the same place and date, request `/sunrise/3.0/moon` with the same query.
- `test/fixtures/oceanforecast/of-complete-sea.json`: the ocean forecast for 60.4, 4.5, request `/oceanforecast/2.0/complete?lat=60.4&lon=4.5`, with 195 time steps and the point snapped to 60.393, 4.5142.

## Depends on

- {{h09}}: Selected Fields output.
- {{m07}}: Get Sun Events and Get Moon Events.
- {{m08}}: Ocean Forecast Get, with `snapped`.

## Out of scope

- Simplified output, where every Sun and Moon item holds `timeUtc` and every Ocean Forecast item holds `snapped`, keeps its source as it is.
- Raw output, whose source names no derived field, stays as it is.
- Which fields count as derived is fixed by R-OUT-06 and does not change.

## References

- docs/specification.md section 7 (Output, the item's `source`).
- docs/requirements.md: R-OUT-03 and R-OUT-06.
