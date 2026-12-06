---
id: s13
title: Sun and Moon items lack the source details other resources give
kind: Bug
requester: Maintainer
depends_on: [m07, s08]
requirements: []
also_verifies: [R-OUT-04, R-OUT-05, R-OUT-06]
fixtures: [sunrise/sr-sun-bergen-winter.json, sunrise/sr-moon-bergen-winter.json]
---

## What is wanted

The items of Get Sun Events and Get Moon Events carry a `source` that holds only `attribution` and `licenceUrl`, with `derived` and `derivedNote` on simplified items and `warning` added after a 203. Items of Forecast, Ocean Forecast, Subseasonal Forecast, Tide, Air Quality and Text Forecast also carry `fetchedAt`, `revalidatedAt`, `expires`, `lastModified`, `fromStore` and `product`, as R-OUT-04 asks of every item. Without them a workflow cannot tell when sun or moon data was fetched or when MET says it goes stale. Sun and Moon items should carry the same fields, in Simplified and in Raw output, with `product` named by the path and version of the request as the other products are: `sunrise/3.0` for both operations, whose paths are `/sunrise/3.0/sun` and `/sunrise/3.0/moon`.

## Acceptance criteria

All scenarios use a usable credential and one input item. "Sun" means Get Sun Events with Latitude 60.3913, Longitude 5.3221, Date "2026-12-04" and Offset "+01:00", which MET answers with `test/fixtures/sunrise/sr-sun-bergen-winter.json`. "Moon" means Get Moon Events with the same Latitude, Longitude, Date and Offset, which MET answers with `test/fixtures/sunrise/sr-moon-bergen-winter.json`. Each gives 4 items in Simplified output and one in Raw output. "MET answers with" a recorded file means the body of that file served with the status and headers given in its `.meta.json`, unless a scenario describes other headers. A `fetchedAt` value is checked by the instant it denotes, so `2026-12-03T21:21:00Z` and `2026-12-03T21:21:00.000Z` both pass. `expires` and `lastModified` are checked as exact strings.

### 1. fetchedAt is the time the answer was received [R-OUT-04]

```gherkin
Scenario Outline: fetchedAt on sun and moon items
  Given <operation> with Output <output>
  And the clock reads 2026-12-03T21:21:00Z when the response is received
  And MET answers with its recording
  When the node runs
  Then every output item has source.fetchedAt denoting 2026-12-03T21:21:00Z

  Examples:
    | operation | output     |
    | Sun       | Simplified |
    | Sun       | Raw        |
    | Moon      | Simplified |
    | Moon      | Raw        |
```

### 2. expires is MET's Expires header in UTC [R-OUT-04]

The `.meta.json` of `sr-sun-bergen-winter.json` gives `expires: Thu, 03 Dec 2026 21:26:57 GMT`, and that of `sr-moon-bergen-winter.json` gives `expires: Thu, 03 Dec 2026 21:26:45 GMT`.

```gherkin
Scenario Outline: expires on sun and moon items
  Given <operation> with Output <output>
  And MET answers with its recording
  When the node runs
  Then every output item has source.expires "<expires>"

  Examples:
    | operation | output     | expires              |
    | Sun       | Simplified | 2026-12-03T21:26:57Z |
    | Sun       | Raw        | 2026-12-03T21:26:57Z |
    | Moon      | Simplified | 2026-12-03T21:26:45Z |
    | Moon      | Raw        | 2026-12-03T21:26:45Z |
```

### 3. lastModified is MET's Last-Modified header in UTC [R-OUT-04]

The `.meta.json` of `sr-sun-bergen-winter.json` gives `last-modified: Thu, 03 Dec 2026 21:20:09 GMT`, and that of `sr-moon-bergen-winter.json` gives `last-modified: Thu, 03 Dec 2026 21:20:16 GMT`.

```gherkin
Scenario Outline: lastModified on sun and moon items
  Given <operation> with Output <output>
  And MET answers with its recording
  When the node runs
  Then every output item has source.lastModified "<last modified>"

  Examples:
    | operation | output     | last modified        |
    | Sun       | Simplified | 2026-12-03T21:20:09Z |
    | Sun       | Raw        | 2026-12-03T21:20:09Z |
    | Moon      | Simplified | 2026-12-03T21:20:16Z |
    | Moon      | Raw        | 2026-12-03T21:20:16Z |
```

### 4. Missing Expires and Last-Modified give null [R-OUT-04]

Described response, not recorded: status 200, the body of the operation's recording, and only the header `Content-Type: application/json`.

```gherkin
Scenario Outline: No Expires and no Last-Modified
  Given <operation> with Output Simplified
  And MET answers with the response described above
  When the node runs
  Then every output item has source.expires null and source.lastModified null

  Examples:
    | operation |
    | Sun       |
    | Moon      |
```

### 5. revalidatedAt is null for a fresh answer [R-OUT-04]

```gherkin
Scenario Outline: revalidatedAt on sun and moon items
  Given <operation> with Output <output>
  And MET answers with its recording
  When the node runs
  Then every output item has source.revalidatedAt present and null

  Examples:
    | operation | output     |
    | Sun       | Simplified |
    | Sun       | Raw        |
    | Moon      | Simplified |
    | Moon      | Raw        |
```

### 6. fromStore is false for a fresh answer [R-OUT-04]

```gherkin
Scenario Outline: fromStore on sun and moon items
  Given <operation> with Output <output>
  And MET answers with its recording
  When the node runs
  Then every output item has source.fromStore false, as a boolean

  Examples:
    | operation | output     |
    | Sun       | Simplified |
    | Sun       | Raw        |
    | Moon      | Simplified |
    | Moon      | Raw        |
```

### 7. product names the MET product [R-OUT-04]

```gherkin
Scenario Outline: product on sun and moon items
  Given <operation> with Output <output>
  And MET answers with its recording
  When the node runs
  Then every output item has source.product "sunrise/3.0"

  Examples:
    | operation | output     |
    | Sun       | Simplified |
    | Sun       | Raw        |
    | Moon      | Simplified |
    | Moon      | Raw        |
```

### 8. The source holds exactly the fields the other resources give, and the derived marking where it belongs [R-OUT-04, R-OUT-05, R-OUT-06]

```gherkin
Scenario Outline: The whole source of a simplified sun or moon item
  Given <operation> with Output Simplified
  And MET answers with its recording
  When the node runs
  Then the source of every output item holds exactly fetchedAt, revalidatedAt, expires, lastModified, fromStore, product, attribution, licenceUrl, derived and derivedNote
  And its attribution is "Data from MET Norway" and its licenceUrl is "https://api.met.no/license_data.html"
  And its derived is exactly ["timeUtc"]
  And its derivedNote is "Values in the derived fields are computed by n8n-nodes-metno and are not the responsibility of MET Norway."

  Examples:
    | operation |
    | Sun       |
    | Moon      |

Scenario Outline: The whole source of a raw sun or moon item
  Given <operation> with Output Raw
  And MET answers with its recording
  When the node runs
  Then the source of the output item holds exactly fetchedAt, revalidatedAt, expires, lastModified, fromStore, product, attribution and licenceUrl
  And it holds neither derived nor derivedNote

  Examples:
    | operation |
    | Sun       |
    | Moon      |
```

A raw item holds MET's body unchanged and no `timeUtc`, so its `source` names no derived field.

### 9. Each scenario has a test that fails before the change

The change comes with tests that run each scenario above through the node, with MET's answers served by the test. Each of them fails on the code before the change and passes after it.

## Recorded responses

- `test/fixtures/sunrise/sr-sun-bergen-winter.json`: sun events for Bergen on 4 December 2026, request `lat=60.3913&lon=5.3221&date=2026-12-04&offset=%2B01:00`, with the Expires and Last-Modified headers given above in its `.meta.json`.
- `test/fixtures/sunrise/sr-moon-bergen-winter.json`: moon events for the same place and date, with the Expires and Last-Modified headers given above in its `.meta.json`.

Scenario 4 describes its response in full.

## Depends on

- {{m07}}: Get Sun Events and Get Moon Events.
- {{s08}}: `timeUtc` on sun and moon items, with `derived` and `derivedNote` in their `source`.

## Out of scope

- `fromStore` true and a `revalidatedAt` set by a 304 belong to {{h01}} and {{h02}}. Here every answer is fresh and the store is empty.
- `source.warning` after a 203 stays as it is.
- Selected Fields keeping `source` belongs to {{h09}}.

## References

- docs/specification.md section 2 (the request paths) and section 7 (Output, the worked item's `source`).
- docs/requirements.md: R-OUT-04, R-OUT-05 and R-OUT-06.
