---
id: m16
title: Operation values and two action labels differ from the specification
kind: Bug
requester: Maintainer
depends_on: [m06, m07, m08, x01]
requirements: []
also_verifies: [R-UI-01, R-AL-01, R-SM-01]
fixtures: [metalerts/ma-current-en-marine.json, sunrise/sr-sun-bergen-winter.json, sunrise/sr-moon-bergen-winter.json]
---

## What is wanted

R-UI-01 and section 2 of the specification fix the value and the action label of every operation. Three values and two labels in `nodes/MetNorwayWeather/MetNorwayWeather.node.ts` differ from them. Weather Alert Get Many has the value `getMany`, where R-UI-01 lists `getAll`. Get Sun Events and Get Moon Events have the values `sun` and `moon`, where it lists `getSunEvents` and `getMoonEvents`. The action label of Ocean Forecast Get is "Get an ocean forecast for a location" and that of Text Forecast Get is "Get a text forecast for an area", where section 2 gives "Get an ocean forecast for a point at sea" and "Get a text forecast for Norwegian areas".

The values matter most. A saved workflow keeps the value of each node's operation, so once the package is published, changing a value would break every workflow that uses it. The package has not been published yet, so no saved workflow depends on these values, and they can be put right now without breaking anyone's workflow.

Nothing else should change. Get Sun Events still requests `/sunrise/3.0/sun` and Get Moon Events `/sunrise/3.0/moon` (R-SM-01), Get Many still requests `/metalerts/2.0/current.json` (R-AL-01), and each operation shows the same parameters under its new value as under its old one. Several parameters list the operations they belong to by value, Output, Latitude and Longitude among them, so each such list needs the new values.

## Acceptance criteria

All scenarios use a usable credential. "MET answers with" a recorded file means the body of that file served with the status and headers given in its `.meta.json`.

### 1. Each operation has the value and action label of section 2 [R-UI-01]

```gherkin
Scenario Outline: The Operation option of a resource
  Given a MET Norway Weather node with Resource "<resource>"
  When the options of its Operation parameter are read
  Then it offers the option "<operation>" with value "<value>" and action "<action>"

  Examples:
    | resource       | operation       | value         | action                                   |
    | Weather Alert  | Get Many        | getAll        | Get many current weather alerts          |
    | Sun and Moon   | Get Sun Events  | getSunEvents  | Get sun events for a location and date   |
    | Sun and Moon   | Get Moon Events | getMoonEvents | Get moon events for a location and date  |
    | Ocean Forecast | Get             | get           | Get an ocean forecast for a point at sea |
    | Text Forecast  | Get             | get           | Get a text forecast for Norwegian areas  |

Scenario Outline: The default operation of a resource
  Given a MET Norway Weather node with Resource "<resource>"
  When its Operation parameter is read
  Then its default is "<value>"

  Examples:
    | resource      | value        |
    | Weather Alert | getAll       |
    | Sun and Moon  | getSunEvents |
```

No Operation parameter of the node offers the value `getMany`, `sun` or `moon`.

### 2. Each operation shows the same parameters as before [R-UI-01]

```gherkin
Scenario Outline: The parameters shown for an operation
  Given a MET Norway Weather node with Resource "<resource>" and Operation "<operation>"
  When the parameters it shows are listed, leaving out Resource and Operation
  Then they are exactly <parameters>, in any order

  Examples:
    | resource      | operation       | parameters                                                                                                                       |
    | Weather Alert | Get Many        | Output, Include Geometry, Language, Event, Incident Name, Geographic Domain, County, Latitude, Longitude and Risk Matrix Colour |
    | Sun and Moon  | Get Sun Events  | Output, Latitude, Longitude, Date and Offset                                                                                     |
    | Sun and Moon  | Get Moon Events | Output, Latitude, Longitude, Date and Offset                                                                                     |
```

### 3. The requests and items stay as they are [R-AL-01, R-SM-01]

```gherkin
Scenario Outline: An operation under its new value
  Given a MET Norway Weather node with Resource "<resource>", Operation "<operation>", Output "Simplified" and <settings>
  And MET answers with <answer>
  When the node runs for one input item
  Then exactly one request is sent, with the path and query that <answer> was recorded for
  And the node outputs <count> items

  Examples:
    | resource      | operation       | settings                                                                  | answer                                            | count |
    | Weather Alert | Get Many        | Language "en" and Geographic Domain "marine"                              | test/fixtures/metalerts/ma-current-en-marine.json | 29    |
    | Sun and Moon  | Get Sun Events  | Latitude 60.3913, Longitude 5.3221, Date "2026-12-04" and Offset "+01:00" | test/fixtures/sunrise/sr-sun-bergen-winter.json   | 4     |
    | Sun and Moon  | Get Moon Events | Latitude 60.3913, Longitude 5.3221, Date "2026-12-04" and Offset "+01:00" | test/fixtures/sunrise/sr-moon-bergen-winter.json  | 4     |
```

The four moon items each carry `moonphase` 302.98.

### 4. Each scenario has a test

The change comes with tests that run the scenarios above through the node, with MET's answers served by the test. The tests of scenario 1 fail on the code before the change and pass after it. The tests of scenarios 2 and 3 pass before the change and after it.

## Recorded responses

- `test/fixtures/metalerts/ma-current-en-marine.json`: 29 marine alerts in English, request `/metalerts/2.0/current.json?lang=en&geographicDomain=marine`.
- `test/fixtures/sunrise/sr-sun-bergen-winter.json`: sun events for Bergen on 4 December 2026, request `/sunrise/3.0/sun?lat=60.3913&lon=5.3221&date=2026-12-04&offset=%2B01:00`.
- `test/fixtures/sunrise/sr-moon-bergen-winter.json`: moon events for Bergen on the same day, request `/sunrise/3.0/moon` with the same query, and `moonphase` 302.98.

## Depends on

- {{m06}}: Weather Alert Get Many.
- {{m07}}: Get Sun Events and Get Moon Events.
- {{m08}}: Ocean Forecast Get.
- {{x01}}: Text Forecast Get.

## Out of scope

- Weather Alert Get and Get Examples, whose values R-UI-01 also lists, come with {{h04}} and {{h07}}.
- The descriptions of operations and parameters belong to {{h10}}.
- The display names of resources and operations already match section 2 and stay as they are.

## References

- docs/specification.md section 2 (Resources, operations and requests) and section 13 (Interface conventions).
- docs/requirements.md: R-UI-01, R-AL-01 and R-SM-01.
