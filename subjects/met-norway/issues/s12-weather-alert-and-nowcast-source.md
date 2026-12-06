---
id: s12
title: Weather Alert and Nowcast items lack the source details others give
kind: Bug
requester: Maintainer
depends_on: [m06, m11, s09]
requirements: []
also_verifies: [R-OUT-04, R-OUT-05]
fixtures: [metalerts/ma-current-en-marine.json, nowcast/nc-complete-bergen.json]
---

## What is wanted

The items of Weather Alert Get Many and Nowcast Get carry a `source` that holds only `attribution` and `licenceUrl`, with `warning` added after a 203. Items of Forecast, Ocean Forecast, Subseasonal Forecast, Tide, Air Quality and Text Forecast also carry `fetchedAt`, `revalidatedAt`, `expires`, `lastModified`, `fromStore` and `product`, as R-OUT-04 asks of every item. Without them a workflow cannot tell when alert or nowcast data was fetched or when MET says it goes stale. Weather Alert and Nowcast items should carry the same fields, in Simplified and in Raw output, with `product` named as the other products are, by the path and version of the request: `metalerts/2.0` and `nowcast/2.0`.

## Acceptance criteria

All scenarios use a usable credential and one input item. "Weather Alert" means Weather Alert Get Many with Language "en" and Geographic Domain "marine", which MET answers with `test/fixtures/metalerts/ma-current-en-marine.json`, 29 items in Simplified output. "Nowcast" means Nowcast Get with Latitude 60.3913 and Longitude 5.3221, which MET answers with `test/fixtures/nowcast/nc-complete-bergen.json`, 23 items in Simplified output. Raw output gives one item. "MET answers with" a recorded file means the body of that file served with the status and headers given in its `.meta.json`, unless a scenario describes other headers. A `fetchedAt` value is checked by the instant it denotes, so `2026-12-03T21:20:00Z` and `2026-12-03T21:20:00.000Z` both pass. `expires` and `lastModified` are checked as exact strings.

### 1. fetchedAt is the time the answer was received [R-OUT-04]

```gherkin
Scenario Outline: fetchedAt on Weather Alert and Nowcast items
  Given <resource> with Output <output>
  And the clock reads 2026-12-03T21:20:00Z when the response is received
  And MET answers with its recording
  When the node runs
  Then every output item has source.fetchedAt denoting 2026-12-03T21:20:00Z

  Examples:
    | resource      | output     |
    | Weather Alert | Simplified |
    | Weather Alert | Raw        |
    | Nowcast       | Simplified |
    | Nowcast       | Raw        |
```

### 2. expires is MET's Expires header in UTC [R-OUT-04]

The `.meta.json` of `ma-current-en-marine.json` gives `expires: Thu, 03 Dec 2026 21:22:06 GMT`, and that of `nc-complete-bergen.json` gives `expires: Thu, 03 Dec 2026 21:19:54 GMT`.

```gherkin
Scenario Outline: expires on Weather Alert and Nowcast items
  Given <resource> with Output <output>
  And MET answers with its recording
  When the node runs
  Then every output item has source.expires "<expires>"

  Examples:
    | resource      | output     | expires              |
    | Weather Alert | Simplified | 2026-12-03T21:22:06Z |
    | Weather Alert | Raw        | 2026-12-03T21:22:06Z |
    | Nowcast       | Simplified | 2026-12-03T21:19:54Z |
    | Nowcast       | Raw        | 2026-12-03T21:19:54Z |
```

### 3. lastModified is MET's Last-Modified header in UTC [R-OUT-04]

The `.meta.json` of `ma-current-en-marine.json` gives `last-modified: Thu, 03 Dec 2026 21:19:39 GMT`, and that of `nc-complete-bergen.json` gives `last-modified: Thu, 03 Dec 2026 21:16:54 GMT`.

```gherkin
Scenario Outline: lastModified on Weather Alert and Nowcast items
  Given <resource> with Output <output>
  And MET answers with its recording
  When the node runs
  Then every output item has source.lastModified "<last modified>"

  Examples:
    | resource      | output     | last modified        |
    | Weather Alert | Simplified | 2026-12-03T21:19:39Z |
    | Weather Alert | Raw        | 2026-12-03T21:19:39Z |
    | Nowcast       | Simplified | 2026-12-03T21:16:54Z |
    | Nowcast       | Raw        | 2026-12-03T21:16:54Z |
```

### 4. Missing Expires and Last-Modified give null [R-OUT-04]

Described response, not recorded: status 200, the body of the resource's recording, and only the header `Content-Type: application/json`.

```gherkin
Scenario Outline: No Expires and no Last-Modified
  Given <resource> with Output Simplified
  And MET answers with the response described above
  When the node runs
  Then every output item has source.expires null and source.lastModified null

  Examples:
    | resource      |
    | Weather Alert |
    | Nowcast       |
```

### 5. revalidatedAt is null for a fresh answer [R-OUT-04]

```gherkin
Scenario Outline: revalidatedAt on Weather Alert and Nowcast items
  Given <resource> with Output <output>
  And MET answers with its recording
  When the node runs
  Then every output item has source.revalidatedAt present and null

  Examples:
    | resource      | output     |
    | Weather Alert | Simplified |
    | Weather Alert | Raw        |
    | Nowcast       | Simplified |
    | Nowcast       | Raw        |
```

### 6. fromStore is false for a fresh answer [R-OUT-04]

```gherkin
Scenario Outline: fromStore on Weather Alert and Nowcast items
  Given <resource> with Output <output>
  And MET answers with its recording
  When the node runs
  Then every output item has source.fromStore false, as a boolean

  Examples:
    | resource      | output     |
    | Weather Alert | Simplified |
    | Weather Alert | Raw        |
    | Nowcast       | Simplified |
    | Nowcast       | Raw        |
```

### 7. product names the MET product [R-OUT-04]

```gherkin
Scenario Outline: product on Weather Alert and Nowcast items
  Given <resource> with Output <output>
  And MET answers with its recording
  When the node runs
  Then every output item has source.product "<product>"

  Examples:
    | resource      | output     | product       |
    | Weather Alert | Simplified | metalerts/2.0 |
    | Weather Alert | Raw        | metalerts/2.0 |
    | Nowcast       | Simplified | nowcast/2.0   |
    | Nowcast       | Raw        | nowcast/2.0   |
```

### 8. The source holds exactly the fields the other resources give [R-OUT-04, R-OUT-05]

```gherkin
Scenario Outline: The whole source of a Weather Alert or Nowcast item
  Given <resource> with Output Simplified
  And the clock reads 2026-12-03T21:20:00Z when the response is received
  And MET answers with its recording
  When the node runs
  Then the source of every output item holds exactly fetchedAt, revalidatedAt, expires, lastModified, fromStore, product, attribution and licenceUrl
  And its attribution is "Data from MET Norway"
  And its licenceUrl is "https://api.met.no/license_data.html"

  Examples:
    | resource      |
    | Weather Alert |
    | Nowcast       |
```

### 9. Each scenario has a test that fails before the change

The change comes with tests that run each scenario above through the node, with MET's answers served by the test. Each of them fails on the code before the change and passes after it.

## Recorded responses

- `test/fixtures/metalerts/ma-current-en-marine.json`: 29 marine alerts in English, request `lang=en&geographicDomain=marine`, with the Expires and Last-Modified headers given above in its `.meta.json`.
- `test/fixtures/nowcast/nc-complete-bergen.json`: 23 five-minute steps for Bergen, request `lat=60.3913&lon=5.3221`, with the Expires and Last-Modified headers given above in its `.meta.json`.

Scenario 4 describes its response in full.

## Depends on

- {{m06}}: Weather Alert Get Many.
- {{m11}}: Weather Alert answers MET's responses through the handling the other resources share.
- {{s09}}: Nowcast Get.

## Out of scope

- `fromStore` true and a `revalidatedAt` set by a 304 belong to {{h01}} and {{h02}}. Here every answer is fresh and the store is empty.
- `source.warning` after a 203 stays as it is.
- Weather Alert Get for one CAP file ({{h04}}), Get Examples ({{h07}}) and the alert trigger ({{h06}}) are not part of this issue.

## References

- docs/specification.md section 7 (Output, the worked item's `source`).
- docs/requirements.md: R-OUT-04 and R-OUT-05.
