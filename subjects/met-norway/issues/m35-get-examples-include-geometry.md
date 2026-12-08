---
id: m35
title: Weather Alert Get Examples offers no Include Geometry
kind: Bug
requester: Maintainer
depends_on: [m06, h07]
requirements: []
also_verifies: [R-OUT-11, R-AL-10, R-CA-02, R-CA-05, R-CA-06]
fixtures: [metalerts/ma-example-en.json]
---

## What is wanted

R-OUT-11 says that the Weather Alert and Text Forecast operations must offer Include Geometry, off by default, which adds MET's `geometry` unchanged to each simplified item when on. Weather Alert Get Examples does not offer it. In the MET Norway Weather node, the Include Geometry parameter of Weather Alert is shown for the operation Get Many only, and `execute` in `nodes/MetNorwayWeather/MetNorwayWeather.node.ts` sets `includeGeometry` to false for Get Examples whatever the parameter holds. So a user who wants to draw the example alerts on a map cannot, though Get Many can do it for the current alerts.

The MET Norway Weather Alert Trigger already does it for the same answer. Its manual run asks for `/metalerts/2.0/example.json` as Get Examples does, and with its Include Geometry on, the sample it returns for `test/fixtures/metalerts/ma-example-en.json` holds the geometry of the first example alert. Get Examples, asked for the same file with `includeGeometry` set to true in its parameters, returned 5 items and none of them had a `geometry`. Section 5 of the decision file of {{h07}} under `docs/decisions/` gives its items no geometry "since Include Geometry is left to" {{m06}}, which added the parameter to Get Many only.

Get Examples should offer Include Geometry as Get Many has it:

- The parameter is the one Get Many shows: display name Include Geometry, name `includeGeometry`, type boolean, default false and the description "Whether to add the geometry of each alert to its simplified item, e.g. for a map. Geometries are large.". It is shown whatever the Output, as it is for Get Many.
- With it on, each simplified item of Get Examples holds the `geometry` of its feature, unchanged, as Get Many's items do (R-OUT-11). With it off, the items stay as they are now, with no `geometry`.
- Include Geometry is not part of the request, so switching it on or off sends no new request when the example URL has a stored body whose next allowed time has not passed (R-CA-02, R-CA-06).

The description is already shipped for Get Many and meets the rules for parameter descriptions that earlier issues checked, among them the "e.g." example. No new text is shown.

## Acceptance criteria

All scenarios use a usable credential and one MET Norway Weather node. "MET answers with" a recorded file means the body of that file served with the status and headers given in its `.meta.json`. In scenario 3 the node's static data is kept from one run to the next. In a step that expects no request, MET would answer any request with the recorded file, so that the step fails by its count of requests and not for want of an answer.

"Every one of the 5 items holds geometry deeply equal to the geometry of its feature" compares the `geometry` of each item with the `geometry` of the feature at the same position in the recorded body, by deep equality.

### 1. Get Examples shows Include Geometry as Get Many does [R-OUT-11]

```gherkin
Scenario Outline: The parameters shown for Get Examples
  Given a MET Norway Weather node with Resource "Weather Alert", Operation "Get Examples" and Output "<output>"
  When the parameters it shows are listed, leaving out Resource and Operation
  Then they are exactly <parameters>, in any order
  And Include Geometry is a boolean whose default is false
  And its name is "includeGeometry"
  And its description is "Whether to add the geometry of each alert to its simplified item, e.g. for a map. Geometries are large."

  Examples:
    | output          | parameters                                    |
    | Simplified      | Output, Include Geometry and Language         |
    | Raw             | Output, Include Geometry and Language         |
    | Selected Fields | Output, Fields, Include Geometry and Language |
```

### 2. With Include Geometry on, each example alert holds its geometry [R-OUT-11, R-AL-10]

```gherkin
Scenario: Example alerts in English with Include Geometry on
  Given the Weather Alert resource with operation Get Examples, Output Simplified and Include Geometry on
  And Language "en"
  And MET answers with the recorded response test/fixtures/metalerts/ma-example-en.json (status 200)
  When the node runs for one input item
  Then it sends one GET request to "https://api.met.no/weatherapi/metalerts/2.0/example.json"
  And the query holds exactly lang=en
  And it outputs 5 items, one per feature, in MET's order
  And every one of the 5 items holds geometry deeply equal to the geometry of its feature
  And the first item's geometry has type "Polygon" and its first position is [10.579112, 65.471135]
  And no item has a field named resources, altitude_above_sea_level or ceiling_above_sea_level
```

### 3. Switching Include Geometry on sends no new request [R-CA-02, R-CA-05, R-CA-06, R-OUT-11]

```gherkin
Scenario: Include Geometry switched on between two runs
  Given the Weather Alert resource with operation Get Examples and Output Simplified
  And Language "en"
  And the clock reads 2026-12-03T21:50:53Z
  And MET answers with the recorded response test/fixtures/metalerts/ma-example-en.json (status 200)
  When the node runs for one input item
  Then exactly one request is sent
  And it outputs 5 items, one per feature, in MET's order
  And no item has a field named geometry
  When the clock reads 2026-12-03T21:55:00Z
  And Include Geometry is switched on
  And the node runs for one input item
  Then no request is sent
  And it outputs 5 items, one per feature, in MET's order
  And every one of the 5 items holds geometry deeply equal to the geometry of its feature
  And every item holds source.fromStore true
```

The answer's `Expires` of 21:52:59 has passed at 21:55:00. The 10 minutes of R-CA-05 for Get Examples, which end at 22:00:53, are what keep the second run from sending a request.

### 4. Each scenario has a test that fails before the change

The change comes with tests that run every scenario above through the node, with MET's answers served by the test. Each of them fails on the code before the change and passes after it. The acceptance tests of {{m06}}, {{h07}} and {{m16}} pass unchanged, among them the check of {{h07}} that Get Examples with Include Geometry at its default gives no item a `geometry`.

## Recorded responses

- `test/fixtures/metalerts/ma-example-en.json`: MET's five example alerts in English at 21:50:53 UTC, each with a `Polygon` geometry, with a `Date` of 21:50:52 and an `Expires` of 21:52:59. The first ring of the first alert, id "2.49.0.1.578.0.20240319110603.082", starts at [10.579112, 65.471135].

## Depends on

- {{m06}}: Include Geometry on Weather Alert Get Many and the geometry it adds to simplified items.
- {{h07}}: Weather Alert Get Examples and the trigger's manual run with the example alerts.

## Out of scope

- Raw output holds MET's body unchanged whatever Include Geometry says (R-OUT-02), as for Get Many.
- The trigger's own Include Geometry and its description stay as they are.
- Weather Alert Get, which reads a CAP file and not GeoJSON, is not changed. {{h04}} notes that the specification does not say whether it offers the option.

## References

- `docs/specification.md` section 2 (the Weather Alert Get Examples row), section 6 (Stored responses and repeat requests), section 7 (Include Geometry) and section 8.3 (Weather Alert).
- `docs/requirements.md`: R-OUT-11, R-AL-10, R-CA-02, R-CA-05 and R-CA-06.
