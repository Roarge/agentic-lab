---
id: m43
title: Detail, Area Class and Language outside their options reach MET
kind: Bug
requester: Maintainer
depends_on: [m03, m06, m09, m12, h09]
requirements: []
also_verifies: [R-FC-01, R-REQ-03, R-AQ-01, R-AL-01, R-ER-11]
fixtures: [locationforecast/lf-compact-bergen.json, airqualityforecast/aq-point-bergen.json, metalerts/ma-current-en-marine.json]
---

## What is wanted

Detail on Forecast Get, Area Class on Air Quality Get and Language on Weather Alert Get Many are options parameters, and n8n lets each of them take an expression. An expression can resolve to any text, and the MET Norway Weather node puts that text into the request as it is.

- Detail goes into the path. With Detail "classic", Forecast Get sends a request to `/weatherapi/locationforecast/2.0/classic`, the legacy XML product that section 1 of the specification leaves out. "status" asks for `/locationforecast/2.0/status`, and "../../sunrise/3.0/sun" for a path of another product. Section 2 says that each operation must send exactly the request of its table, and R-FC-01 names `/locationforecast/2.0/compact` and `/locationforecast/2.0/complete` only.
- Area Class goes into the query. With Area Class "postnummer", Air Quality Get sends `areaclass=postnummer`, where R-AQ-01 sends `areaclass` as one of `grunnkrets`, `fylke`, `kommune` and `delomrade`.
- Language goes into the query of Get Many. With Language "de" it sends `lang=de`, where R-AL-01 sends `lang` as `en` or `no`.

Text Forecast already refuses, before any request, a Forecast Type it does not know and a Language other than `en` or `no` for Coast and Sea. The three parameters above should be checked in the same way:

- When Detail is a value other than `compact` and `complete`, when Area Class with Location Type Coordinates is a value other than the four of R-AQ-01, or when Language on Get Many is a value other than `en` and `no`, the node sends no request for that input item and fails it with an input error. Its message is not fixed here.
- Like the other values refused before a request since {{m12}}, the refusal follows Continue On Fail: with it on, the input item gives one error item and the next input item runs. With it off, the node stops.

## Acceptance criteria

All scenarios use a usable credential and Output Simplified. A parameter "given by an expression as" a text means that n8n gives the node that text, as a string, when the node reads the parameter for that input item, as it does for an expression that resolves to the text. "Input error" is the kind that section 9 of the specification defines. "MET answers with" a recorded file means the body of that file served with the status and headers given in its `.meta.json`. "Paired with input item n" means that the output item's paired item points to input index n, counting from 0.

### 1. A Detail other than Compact and Complete sends no request [R-FC-01, R-REQ-03]

```gherkin
Scenario Outline: Forecast Get refuses a Detail that none of its options has
  Given Continue On Fail off
  And a MET Norway Weather node with Resource "Forecast" and Operation "Get"
  And one input item with Latitude 60.3913, Longitude 5.3221, Altitude 12 and Detail given by an expression as "<detail>"
  And MET answers any request with test/fixtures/locationforecast/lf-compact-bergen.json
  When the node runs
  Then no request is sent
  And the node stops with an input error

  Examples:
    | detail                |
    | classic               |
    | status                |
    | ../../sunrise/3.0/sun |
```

On the code before the change, each row sends one request, to a path under `/weatherapi/locationforecast/2.0/` that is neither `compact` nor `complete`, and the run ends with items.

### 2. An Area Class other than the four of R-AQ-01 sends no request [R-AQ-01]

```gherkin
Scenario Outline: Air Quality Get refuses an Area Class that none of its options has
  Given Continue On Fail off
  And a MET Norway Weather node with Resource "Air Quality" and Operation "Get"
  And one input item with Location Type "Coordinates", Latitude 60.3913, Longitude 5.3221 and Area Class given by an expression as "<area class>"
  And MET answers any request with test/fixtures/airqualityforecast/aq-point-bergen.json
  When the node runs
  Then no request is sent
  And the node stops with an input error

  Examples:
    | area class    |
    | postnummer    |
    | fylke,kommune |
```

On the code before the change, each row sends one request whose `areaclass` is the text given, and the run ends with items.

### 3. A Language other than en and no sends no request on Get Many [R-AL-01]

```gherkin
Scenario Outline: Weather Alert Get Many refuses a Language that none of its options has
  Given Continue On Fail off
  And a MET Norway Weather node with Resource "Weather Alert" and Operation "Get Many"
  And one input item with Geographic Domain "marine" and Language given by an expression as "<language>"
  And MET answers any request with test/fixtures/metalerts/ma-current-en-marine.json
  When the node runs
  Then no request is sent
  And the node stops with an input error

  Examples:
    | language |
    | de       |
    | sv       |
```

On the code before the change, each row sends one request whose `lang` is the text given, and the run ends with items.

### 4. With Continue On Fail on, the refused item gives an error item and the next one runs [R-ER-11]

```gherkin
Scenario Outline: The first item is refused and the second still runs
  Given Continue On Fail on
  And a MET Norway Weather node with Resource "<resource>" and Operation "<operation>"
  And two input items, the first with <refused input> and the second with <good input>
  And MET answers each request with <answer>
  When the node runs
  Then exactly one request is sent, for the second input item
  And the first output item is exactly {"error": m}, paired with input item 0, where m is the message of the input error the node gives for the first input item alone with Continue On Fail off
  And the remaining output items are the simplified items of <answer>, each paired with input item 1

  Examples:
    | resource      | operation | refused input                                                                                                         | good input                                                                                                    | answer                                                 |
    | Forecast      | Get       | Latitude 60.3913, Longitude 5.3221, Altitude 12 and Detail given by an expression as "classic"                         | Latitude 60.3913, Longitude 5.3221, Altitude 12 and Detail "Compact"                                           | test/fixtures/locationforecast/lf-compact-bergen.json  |
    | Air Quality   | Get       | Location Type "Coordinates", Latitude 60.3913, Longitude 5.3221 and Area Class given by an expression as "postnummer" | Location Type "Coordinates", Latitude 60.3913, Longitude 5.3221 and Area Class "Basic Statistical Unit"        | test/fixtures/airqualityforecast/aq-point-bergen.json  |
    | Weather Alert | Get Many  | Geographic Domain "marine" and Language given by an expression as "de"                                                 | Geographic Domain "marine" and Language "en"                                                                   | test/fixtures/metalerts/ma-current-en-marine.json      |
```

The Area Class option Basic Statistical Unit has the value `grunnkrets`. On the code before the change, the first input item sends a request of its own, so each row sends two requests.

### 5. Each scenario has a test that fails before the change

The change comes with tests that run every row of the scenarios above through the node, with MET's answers served by the test. Each of them fails on the code before the change and passes after it. The acceptance tests of {{m03}}, {{m06}}, {{m09}} and {{m12}} pass unchanged.

## Recorded responses

- `test/fixtures/locationforecast/lf-compact-bergen.json`: request `/locationforecast/2.0/compact?lat=60.3913&lon=5.3221&altitude=12`, 83 time steps.
- `test/fixtures/airqualityforecast/aq-point-bergen.json`: request `/airqualityforecast/0.1/?lat=60.3913&lon=5.3221&areaclass=grunnkrets`.
- `test/fixtures/metalerts/ma-current-en-marine.json`: request `/metalerts/2.0/current.json?lang=en&geographicDomain=marine`, 29 alerts.

## Depends on

- {{m03}}: Forecast Get and its Detail.
- {{m06}}: Weather Alert Get Many and its Language.
- {{m09}}: Air Quality and its Area Class.
- {{m12}}: an error item under Continue On Fail for a value refused before a request.
- {{h09}}: Continue On Fail on every operation.

## Out of scope

- An empty text, a value with spaces round it, and an option's name or its value in another letter case, such as "Complete" or "EN", are not decided here. The scenarios use only values that name no option.
- A Language that resolves to null keeps its fallback `en`, as {{m12}} has it.
- Get Examples and the alert trigger read a Language as well. They are not part of this issue.
- The other options parameters, such as Output, Location Type and Geographic Domain, are not part of this issue.

## References

- `docs/specification.md` section 1 (Scope), section 2 (Resources, operations and requests), sections 8.1, 8.3 and 8.8, and section 9 (Errors).
- `docs/requirements.md`: R-FC-01, R-REQ-03, R-AQ-01, R-AL-01 and R-ER-11.
