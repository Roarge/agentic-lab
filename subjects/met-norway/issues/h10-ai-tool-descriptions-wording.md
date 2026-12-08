---
id: h10
title: Make the node usable as an AI agent tool with clear English wording
kind: Improvement
requester: Maintainer
depends_on: [h09, x01]
requirements: [R-AG-01, R-AG-02, R-AG-03, R-UI-02, R-UI-03, R-LG-01, R-LG-03, R-LG-04]
fixtures: [metalerts/ma-current-nofilter.json, airqualityforecast/aq-point-bergen.json, airqualityforecast/aq-point-tokyo.json, nowcast/nc-complete-tokyo.txt, nowcast/nc-complete-bergen.json, tidalwater/tw-harbor-invalid.txt]
---

## What is wanted

An AI agent in n8n picks a tool and fills its parameters from the descriptions alone. The action node should be offered as such a tool, and every description should tell the agent what a value means, its unit or format, and give an example. The agent must learn that the node takes coordinates in decimal degrees and cannot look up a place by name, and it must not misread a direction or a missing Nowcast value. The same descriptions serve human users. This issue also settles the wording rules across the node: boolean descriptions and placeholders follow n8n's conventions, messages avoid alarming words and never carry the item number, everything is in English, and the descriptions say where MET's text is Norwegian, which passes through untranslated.

## Acceptance criteria

Phrases the scenarios check for are matched without regard to letter case. The rest of the wording is free.

### 1. The action node is a tool, a trigger is not [R-AG-01]

```gherkin
Scenario: Tool use is declared on the action node only
  Given the nodes listed in the package
  When their descriptions are read
  Then the MET Norway Weather node declares usableAsTool true
  And no trigger node in the package declares usableAsTool
```

### 2. Coordinates in decimal degrees, no place names [R-AG-02]

```gherkin
Scenario: The node description says what the node takes
  Given the MET Norway Weather node
  When its node description is read
  Then it contains "decimal degrees"
  And it states that the node cannot look up place names, containing the phrase "place name"
```

```gherkin
Scenario Outline: Every Latitude and Longitude description says the same
  Given a MET Norway Weather node with Resource "<resource>" and Operation "<operation>"
  When the descriptions of its Latitude and Longitude parameters are read
  Then each contains "decimal degrees" and the phrase "place name"

  Examples:
    | resource             | operation       |
    | Forecast             | Get             |
    | Nowcast              | Get             |
    | Weather Alert        | Get Many        |
    | Sun and Moon         | Get Sun Events  |
    | Sun and Moon         | Get Moon Events |
    | Ocean Forecast       | Get             |
    | Air Quality          | Get             |
    | Subseasonal Forecast | Get             |
```

For Air Quality the parameters are those shown when Location Type is "Coordinates".

### 3. Every parameter description gives an example [R-AG-03]

```gherkin
Scenario: Descriptions carry an e.g. example
  Given every parameter of the MET Norway Weather node other than Resource and Operation, under every resource and operation, and other than County of Weather Alert Get Many
  When its description is read
  Then the description is not empty
  And it contains "e.g."
  And a reviewer confirms that it says what the value is and its unit or format
```

The County description of Weather Alert Get Many is the text {{m12}} gives word for word, and the tests of {{m12}} hold it to that text. It gives its examples as "such as 3 or 46" and keeps them so. The parameter left out is the one named `county` that is shown for Resource "Weather Alert" and Operation "Get Many", and every other parameter, whatever it is named, is checked. A fresh instance of the node gives fresh parameter objects, so it is told apart by its name and where it is shown.

### 4. Directions and the radar note are spelled out [R-AG-03]

```gherkin
Scenario Outline: Conventions an agent could get wrong
  Given a MET Norway Weather node with Resource "<resource>" and Operation "Get"
  When the descriptions of the parameters shown for that operation are read
  Then at least one of them contains each of <phrases>

  Examples:
    | resource       | phrases                                   |
    | Forecast       | "coming from"                             |
    | Nowcast        | "coming from" and "radar"                 |
    | Ocean Forecast | "coming from" and "moving towards"        |
```

The Forecast and Nowcast text concerns wind direction, the Ocean Forecast text concerns waves ("coming from") and currents ("moving towards"). The Nowcast text must say that precipitation values depend on radar coverage.

### 5. Booleans start with "Whether", placeholders with "e.g." [R-UI-02]

```gherkin
Scenario: n8n's conventions for booleans and placeholders
  Given every node and credential listed in the package
  When the parameters are read, including those inside collections and options
  Then every parameter of type boolean has a description starting with "Whether"
  And every placeholder starts with "e.g."
```

### 6. No alarming words in descriptions [R-UI-03]

```gherkin
Scenario: Static descriptions
  Given every node and credential listed in the package
  When every description, hint and option description is read
  Then none contains the words "error", "problem", "failure" or "mistake", in any letter case and including plurals
```

### 7. No alarming words in raised messages [R-UI-03]

```gherkin
Scenario Outline: Messages and descriptions of raised errors
  Given a MET Norway Weather node set up as <setup>
  When the node runs and <event>
  Then the item fails
  And neither the message nor the description contains the words "error", "problem", "failure" or "mistake", in any letter case and including plurals

  Examples:
    | setup                                                                 | event                                                                          |
    | Resource "Nowcast", Latitude 35.6762, Longitude 139.6503              | MET answers with the recorded response nc-complete-tokyo                       |
    | Resource "Air Quality", Location Type "Coordinates", Latitude 35.6762, Longitude 139.6503 | MET answers with the recorded response aq-point-tokyo |
    | Resource "Tide", Harbour "narnia"                                     | MET answers with the recorded response tw-harbor-invalid                       |
    | Resource "Forecast", Latitude 60.3913, Longitude 5.3221               | MET answers status 403, Content-Type "text/plain;charset=UTF-8", body "403 Forbidden" |
    | Resource "Forecast", Latitude 60.3913, Longitude 5.3221               | MET answers status 429, Content-Type "text/plain;charset=UTF-8", body "429"   |
    | Resource "Forecast", Latitude 60.3913, Longitude 5.3221               | MET answers status 503, Content-Type "text/plain;charset=UTF-8", body "503"   |
    | Resource "Forecast", Latitude 60.3913, Longitude 5.3221               | MET answers status 404, Content-Type "text/plain;charset=UTF-8", body "404 Not Found" |
    | Resource "Forecast", Latitude 91, Longitude 5.3221                    | nothing is sent, because the latitude is refused                               |
    | Resource "Forecast", Latitude 60.3913, Longitude 5.3221, with Contact "MyTestApp" in the credential | nothing is sent, because the Contact is refused  |
```

### 8. The item index goes to n8n, not into the message [R-UI-03]

```gherkin
Scenario: The third item fails
  Given a MET Norway Weather node with Resource "Nowcast" and Operation "Get", without Continue On Fail
  When the node runs with three input items:
    | latitude | longitude |
    | 60.3913  | 5.3221    |
    | 60.3913  | 5.3221    |
    | 35.6762  | 139.6503  |
  And MET answers the Bergen request with the recorded response nc-complete-bergen and the Tokyo request with the recorded response nc-complete-tokyo
  Then the execution fails with an error whose item index is 2
  And the error's message is exactly "The location is outside the area covered by Nowcast"
```

### 9. Everything is in English [R-LG-01]

```gherkin
Scenario: Review of the interface, messages and documentation
  Given the nodes and the credential listed in the package, the messages the node raises and the documentation in the repository
  When a reviewer reads every display name, description, option name, message and documentation page
  Then all are in English
  And Norwegian appears only in values that come from MET or quote MET, such as harbour names and the Frøya example
```

### 10. Text Forecast language wording [R-LG-03, R-LG-04]

```gherkin
Scenario: Language default and option descriptions
  Given a MET Norway Weather node with Resource "Text Forecast" and Operation "Get"
  When its parameters are read
  Then Language is a parameter of its own, separate from Forecast Type, shown only when Forecast Type is "Coast" or "Sea"
  And Language defaults to English
  And the description of the Forecast Type option "Land Overview" contains "Norwegian" and states that the text is only in Norwegian
  And the description of the Forecast Type option "Severe Weather Outlook" contains "language" and states that MET does not say which language the text is in
  And the description of Forecast Type, or of its options "Coast" and "Sea", contains "Norwegian" and states that Coast and Sea text is in Norwegian when the Norwegian Language is chosen
```

### 11. Norwegian text passes through untranslated [R-LG-04]

```gherkin
Scenario: Alert text in Norwegian
  Given a MET Norway Weather node with Resource "Weather Alert", Operation "Get Many", Language "no" and Output "Simplified"
  When the node runs and MET answers with the recorded response ma-current-nofilter
  Then the first item has area "Frøya - Rørvik", eventAwarenessName "Kuling" and title "Kuling, gult nivå, Frøya - Rørvik, 2026-12-02T17:00:00+00:00, 2026-12-04T18:00:00+00:00"
```

The recorded request carried no `lang`, and MET's default is Norwegian, so the body is the Norwegian answer.

```gherkin
Scenario: Air Quality location names
  Given a MET Norway Weather node with Resource "Air Quality", Operation "Get", Location Type "Coordinates", Latitude 60.3913, Longitude 5.3221 and Output "Simplified"
  When the node runs and MET answers with the recorded response aq-point-bergen
  Then the first item has locationName "Vaskerelven" and path "Vestland/Bergen/Bergen Sentrum/Vaskerelven"
```

### 12. Descriptions say where text is Norwegian [R-LG-04]

```gherkin
Scenario: The descriptions that warn of Norwegian text
  Given the MET Norway Weather node
  When its descriptions are read
  Then the description of the Weather Alert Language option for Norwegian contains "Norwegian"
  And the description of the Air Quality operation contains "Norwegian" and refers to location names and paths
```

The Text Forecast descriptions that must say the same are checked in scenario 10.

## Recorded responses

- `test/fixtures/metalerts/ma-current-nofilter.json`: 31 current alerts in Norwegian, the first for area "Frøya - Rørvik".
- `test/fixtures/airqualityforecast/aq-point-bergen.json`: an air quality forecast whose location is "Vaskerelven" with path "Vestland/Bergen/Bergen Sentrum/Vaskerelven".
- `test/fixtures/airqualityforecast/aq-point-tokyo.json`: the 400 `unknown location` answer outside Norway.
- `test/fixtures/nowcast/nc-complete-bergen.json` and `test/fixtures/nowcast/nc-complete-tokyo.txt`: a Bergen nowcast and the 422 for Tokyo.
- `test/fixtures/tidalwater/tw-harbor-invalid.txt`: the 400 for an unknown harbour, listing every harbour.

## Depends on

- {{h09}}: the Output choices and Continue On Fail across the operations, the last change to the parameter set before the wording is settled.
- {{x01}}: Text Forecast Get with its Forecast Type and Language parameters, whose wording scenario 10 checks.

## Out of scope

- The Weather Alert Language default and its transliteration note (Frøya becomes Froeya) belong to {{m06}}. The County note on unknown codes belongs to {{m06}} as well.
- The County description of Weather Alert Get Many stays as {{m12}} gives it, word for word. Giving it an "e.g." example would change a text that the tests of {{m12}} require exactly, so it is left to an issue that changes both.
- The Resource and Operation parameters follow n8n's standard settings under {{m03}} and are not given descriptions here.
- The trigger of {{h06}} is covered by scenarios 1, 5 and 6 when it exists, since they read every node in the package.
- Some error descriptions must quote MET's own text, such as the second line of a 400 body. The specification does not say whether the word rule of R-UI-03 applies to quoted MET text. The scenarios use answers whose text contains none of the words.
- The README is {{x02}}.

## References

- `docs/specification.md` section 11 (Use as a tool for AI agents), section 12 (Language) and section 13 (Interface conventions).
- Requirements R-AG-01, R-AG-02, R-AG-03, R-UI-02, R-UI-03, R-LG-01, R-LG-03 and R-LG-04 in `docs/requirements.md`.
