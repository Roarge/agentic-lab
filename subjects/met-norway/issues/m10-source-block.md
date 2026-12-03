---
id: m10
title: Add the source block with times and attribution to every item
kind: Feature
requester: Maintainer
depends_on: [m04]
requirements: [R-OUT-04, R-OUT-05, R-OUT-06]
fixtures: [locationforecast/lf-compact-bergen.json, locationforecast/lf-complete-bergen.json]
---

## What is wanted

Every item the node outputs carries a `source` object that tells the user when the data was fetched, when MET says it expires and was last modified, whether it came from the node's own store, which MET product it is, and the credit MET's licence requires. MET's terms ask clients to tell users when data was retrieved and to credit "Data from MET Norway" with a licence link. MET also asks that values a client computes itself are marked, so `source` must say when an item holds a derived field and must say nothing of the kind when it does not.

## Acceptance criteria

All scenarios use Forecast Get with a usable credential. "MET answers with" a recorded file means the body of that file served with the status and headers given in its `.meta.json`. The clock is stated in each scenario. A `fetchedAt` value is checked by the instant it denotes, so `2026-12-03T21:18:29Z` and `2026-12-03T21:18:29.000Z` both pass. `expires` and `lastModified` are checked as exact strings, as R-OUT-04 gives them.

### 1. Every simplified item carries the full source [R-OUT-04, R-OUT-05, R-OUT-06]

```gherkin
Given Forecast Get with Detail Compact, Latitude 60.3913, Longitude 5.3221, Altitude 12 and Output Simplified
And the clock reads 2026-12-03T21:18:29Z when the response is received
And MET answers with test/fixtures/locationforecast/lf-compact-bergen.json
When the node runs for one input item
Then each of the 83 output items has a source object with exactly these fields:
  | field        | value                                    |
  | fetchedAt    | an ISO 8601 UTC string for 2026-12-03T21:18:29Z |
  | revalidatedAt | null                                    |
  | expires      | "2026-12-03T21:48:52Z"                   |
  | lastModified | "2026-12-03T21:18:28Z"                   |
  | fromStore    | false                                    |
  | product      | "locationforecast/2.0"                   |
  | attribution  | "Data from MET Norway"                   |
  | licenceUrl   | "https://api.met.no/license_data.html"   |
And no item's source holds derived or derivedNote
```

### 2. The Raw item carries the same source [R-OUT-04, R-OUT-05, R-OUT-06]

```gherkin
Given Forecast Get with Detail Compact, Latitude 60.3913, Longitude 5.3221, Altitude 12 and Output Raw
And the clock reads 2026-12-03T21:18:29Z when the response is received
And MET answers with test/fixtures/locationforecast/lf-compact-bergen.json
When the node runs for one input item
Then the single output item has a source object with exactly the fields and values of scenario 1
And its source holds neither derived nor derivedNote
```

### 3. fetchedAt is the receipt time, not a header [R-OUT-04]

The recorded response has `Date: Thu, 03 Dec 2026 21:18:37 GMT`, `Age: 1614`, `Last-Modified: Thu, 03 Dec 2026 20:51:43 GMT` and an `Expires` of 21:23:21 GMT.

```gherkin
Given Forecast Get with Detail Complete, Latitude 60.3913, Longitude 5.3221, Altitude 12 and Output Simplified
And the clock reads 2026-12-03T21:18:40Z when the response is received
And MET answers with test/fixtures/locationforecast/lf-complete-bergen.json
When the node runs for one input item
Then every one of the 84 output items has source.fetchedAt denoting 2026-12-03T21:18:40Z
And source.expires is "2026-12-03T21:23:21Z"
And source.lastModified is "2026-12-03T20:51:43Z"
And source.product is "locationforecast/2.0"
And source.revalidatedAt is null and source.fromStore is false
```

### 4. Missing Expires and Last-Modified give null [R-OUT-04]

Described response, not recorded: status 200, the body of `test/fixtures/locationforecast/lf-compact-bergen.json`, and only the headers `Content-Type: application/json` and `Date: Thu, 03 Dec 2026 21:18:28 GMT`.

```gherkin
Given Forecast Get with Detail Compact, Latitude 60.3913, Longitude 5.3221, Altitude 12 and Output Simplified
And the clock reads 2026-12-03T21:18:29Z when the response is received
And MET answers with the response described above
When the node runs for one input item
Then every output item has source.expires null and source.lastModified null
And source.fetchedAt denotes 2026-12-03T21:18:29Z
And source.attribution is "Data from MET Norway" and source.licenceUrl is "https://api.met.no/license_data.html"
```

## Recorded responses

- `test/fixtures/locationforecast/lf-compact-bergen.json`: a 200 with `expires: Thu, 03 Dec 2026 21:48:52 GMT` and `last-modified: Thu, 03 Dec 2026 21:18:28 GMT` in its `.meta.json`.
- `test/fixtures/locationforecast/lf-complete-bergen.json`: a 200 served from MET's cache (`age: 1614`) whose `Expires` and `Last-Modified` differ from the Compact one.

Scenario 4 describes its response in full.

## Depends on

- {{m04}} simplified Forecast items, which this issue gives their `source`

## Out of scope

- `fromStore` true, `revalidatedAt` set by a 304, and stored bodies are {{h01}} and {{h02}}. Here every item comes from a fresh 200 and the store is empty.
- `source.warning` on a 203 is {{h08}}.
- The derived fields themselves come with other operations: `timeUtc` with Sun and Moon ({{m07}}, {{s08}}) and `snapped` with Ocean Forecast ({{m08}}). No such item exists before those issues, so this issue checks only that Forecast items carry neither `source.derived` nor `source.derivedNote`.
- The part of R-OUT-06 for items that hold a derived field is verified in {{s08}} for `timeUtc` and in {{m08}} for `snapped`.
- R-OUT-04 gives `locationforecast/2.0` as an example of `product`. The specification does not spell out the value for the other products. They come with their own issues.
- Selected Fields keeping `source` is {{h09}}.

## References

- docs/specification.md section 7 (Output, the worked item's `source`) and section 6 (Stored responses and repeat requests, for `fetchedAt` and `revalidatedAt`)
- R-OUT-04, R-OUT-05, R-OUT-06
