---
id: m12
title: Values refused before a request ignore Continue On Fail
kind: Bug
requester: Maintainer
depends_on: [s01, s06, m11]
requirements: []
also_verifies: [R-ER-11, R-AL-01, R-AL-02, R-AL-03, R-AL-11]
fixtures: [metalerts/ma-current-en-marine.json, locationforecast/lf-compact-bergen.json, nowcast/nc-complete-bergen.json, sunrise/sr-sun-bergen-winter.json]
---

## What is wanted

With Continue On Fail on, a value the node refuses before it sends a request still stops the whole execution. A County such as `4a` or a Latitude without a Longitude in Weather Alert Get Many, or a Latitude of 91 in Forecast, throws out of `execute`, and the input items after it never run. R-ER-11 asks every operation for an item `{ "error": <message> }` paired with the failing input item, and the node already gives one when an answer from MET fails. The County and half-point checks are recent, but the gap is older. `prepareCoordinates` and the other checks run before the request, outside the part of `execute` that turns a failure into an error item. Every value refused before a request should give the error item in the same way. With Continue On Fail off, nothing should change.

Weather Alert Get Many has two smaller faults. Its filters are read as text, so an expression that resolves to null becomes the text `null`. A null County is then refused as if `null` had been typed, and a null Event is sent as `event=null`. A filter whose value is null should count as left empty. The County description also still calls the code two-digit, although one digit is now accepted and sent with a leading zero.

## Acceptance criteria

All scenarios use a usable credential and Output Simplified. "MET answers with" a recorded file means the body of that file served with the status and headers given in its `.meta.json`. "Input error" is the kind that section 9 of the specification defines. "Paired with input item n" means that the output item's paired item points to input index n, counting from 0.

### 1. A value refused before a request gives an error item under Continue On Fail [R-ER-11, R-AL-02, R-AL-03]

```gherkin
Scenario Outline: The first item is refused and the second still runs
  Given Continue On Fail on
  And a MET Norway Weather node with Resource "<resource>" and Operation "<operation>"
  And two input items, the first with <refused input> and the second with <good input>
  And MET answers the request of the second item with <answer>
  When the node runs
  Then exactly one request is sent, for the second input item
  And the first output item is exactly {"error": m}, paired with input item 0, where m is the message of the input error the node gives for the first item with Continue On Fail off
  And the remaining output items are the simplified items of <answer>, each paired with input item 1

  Examples:
    | resource      | operation      | refused input                                                        | good input                                                               | answer                                                   |
    | Weather Alert | Get Many       | Language "en" and County "4a"                                        | Language "en" and Geographic Domain "marine"                             | test/fixtures/metalerts/ma-current-en-marine.json        |
    | Weather Alert | Get Many       | Language "en", Latitude 60.3913 and Longitude left empty             | Language "en" and Geographic Domain "marine"                             | test/fixtures/metalerts/ma-current-en-marine.json        |
    | Forecast      | Get            | Latitude 91, Longitude 5.3221 and Detail "Compact"                   | Latitude 60.3913, Longitude 5.3221, Altitude 12 and Detail "Compact"     | test/fixtures/locationforecast/lf-compact-bergen.json    |
    | Nowcast       | Get            | Latitude 60.3913 and Longitude 181                                   | Latitude 60.3913 and Longitude 5.3221                                    | test/fixtures/nowcast/nc-complete-bergen.json            |
    | Sun and Moon  | Get Sun Events | Latitude 91, Longitude 5.3221, Date "2026-12-04" and Offset "+01:00" | Latitude 60.3913, Longitude 5.3221, Date "2026-12-04" and Offset "+01:00" | test/fixtures/sunrise/sr-sun-bergen-winter.json         |
```

### 2. Without Continue On Fail a refused value still stops the node [R-ER-11]

```gherkin
Scenario Outline: The refused item stops the node as before
  Given Continue On Fail off
  And the node and the two input items of a row of scenario 1
  When the node runs
  Then no request is sent
  And the node stops with the input error for the first item
```

Every row of scenario 1 is run this way.

### 3. A null filter counts as left empty [R-AL-01, R-AL-02, R-AL-03]

```gherkin
Scenario Outline: A filter whose expression resolves to null is not sent
  Given Weather Alert Get Many with Language "en" and Geographic Domain "marine"
  And <filter> set to an expression that resolves to null
  And MET answers with test/fixtures/metalerts/ma-current-en-marine.json
  When the node runs for one input item
  Then exactly one request is sent
  And its query holds exactly lang=en and geographicDomain=marine, in any order
  And the node outputs the simplified items of ma-current-en-marine.json and does not fail

  Examples:
    | filter                       |
    | County                       |
    | Event                        |
    | Incident Name                |
    | Latitude and Longitude, both |

Scenario: A null Longitude with a Latitude is half a point
  Given Weather Alert Get Many with Language "en", Latitude 60.3913 and Longitude set to an expression that resolves to null
  When the node runs for one input item
  Then no request is sent
  And the item fails with the same input error and message as for Latitude 60.3913 with Longitude left empty
```

### 4. The County description matches what County accepts [R-AL-02, R-AL-11]

```gherkin
Scenario: County description
  Given Weather Alert Get Many
  When the description of the County parameter is read
  Then it is exactly "The county code, one or two digits such as 3 or 46. One digit is sent with a leading zero, so 3 goes out as 03. A county code MET does not know gives no alerts rather than a refusal."
```

### 5. Each scenario has a test that fails before the change

The change comes with tests that run the scenarios of criteria 1, 3 and 4 through the node, with MET's answers served by the test. Each of them fails on the code before the change and passes after it. The test of criterion 2 passes before the change and after it.

## Recorded responses

- `test/fixtures/metalerts/ma-current-en-marine.json`: 29 marine alerts in English, request `lang=en&geographicDomain=marine`. It answers the second item of the Weather Alert rows of scenario 1 and the requests of scenario 3.
- `test/fixtures/locationforecast/lf-compact-bergen.json`: the compact forecast for Bergen, request `lat=60.3913&lon=5.3221&altitude=12`.
- `test/fixtures/nowcast/nc-complete-bergen.json`: the nowcast for Bergen, request `lat=60.3913&lon=5.3221`.
- `test/fixtures/sunrise/sr-sun-bergen-winter.json`: sun events for Bergen on 4 December 2026, request `lat=60.3913&lon=5.3221&date=2026-12-04&offset=%2B01:00`.

## Depends on

- {{s01}}: the rounding and range checks of Latitude and Longitude.
- {{s06}}: County with one or two digits, and the refusal of half a point.
- {{m11}}: Continue On Fail for Weather Alert's answers from MET.

## Out of scope

- Continue On Fail for answers from MET on every operation, with Raw and Selected Fields output, belongs to {{h09}}. This issue covers the values the node refuses before it sends anything.
- After a 403 or 429 the remaining items get the same error without a request (R-ER-12). Nothing here changes that.
- The messages stay as they are. That they follow R-UI-03, and that an input error carries its item index, belongs to {{h10}}.
- Parameters of the other resources whose expression resolves to null are not part of this issue.

## References

- docs/specification.md section 8.3 (Weather Alert) and section 9 (Errors).
- docs/requirements.md: R-ER-11, R-AL-01, R-AL-02, R-AL-03 and R-AL-11.
