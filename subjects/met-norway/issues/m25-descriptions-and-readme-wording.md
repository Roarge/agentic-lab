---
id: m25
title: Descriptions and README lines that misstate what the node does
kind: Bug
requester: Maintainer
depends_on: [h03, h10, x02]
requirements: []
also_verifies: [R-AG-03, R-SM-02, R-DOC-01, R-DOC-03, R-DOC-07]
fixtures: [subseasonal/ss-complete-bergen.json]
---

## What is wanted

Four parameter descriptions and five passages of `README.md` say something about the node that its code does not do.

The descriptions, in `nodes/MetNorwayWeather/MetNorwayWeather.node.ts` and `nodes/MetNorwayWeatherAlertTrigger/MetNorwayWeatherAlertTrigger.node.ts`:

- The description of Output on the MET Norway Weather node says "Forecast, Nowcast and Subseasonal Forecast: wind direction is the direction the wind is coming from, in degrees." Subseasonal Forecast gives no wind direction. Its recorded answer, `test/fixtures/subseasonal/ss-complete-bergen.json`, holds temperatures, precipitation and probabilities and no wind, and `simplifySubseasonal` in `nodes/MetNorwayWeather/subseasonal.ts` adds none.
- The description of Risk Matrix Colour, on Weather Alert Get Many and on the MET Norway Weather Alert Trigger, ends "Leave empty for every colour." The parameter is a list of options, so the user cannot leave it empty, and every colour is the option Any.
- The description of Offset on Get Sun Events and Get Moon Events writes the form as "+hh:mm or -hh:mm". The message `prepareOffset` in `nodes/MetNorwayWeather/offset.ts` raises for a refused Offset, and R-SM-02, write it "+HH:MM or -HH:MM".

The README:

- Under "Pauses after errors" it gives two messages for the pause after a 429, "MET Norway allows this request again at <time>" and "Requests to MET Norway are paused until <time>". During the pause `execute` raises only the second, for an item with no stored response (R-ER-13). The first is the message of R-CA-13, for a request repeated before its own allowed time when the node holds no stored body for it, such as within 60 seconds of a 502, 503 or 504 under R-ER-14. Neither line says what <time> is. `allowedAtText` in `nodes/MetNorwayWeather/store.ts` writes it in UTC as `YYYY-MM-DDTHH:MM:SSZ`, rounded up to the whole second.
- Under "Empty results and stored data" it says that a response with no features or time steps gives no items "in Simplified output", and that weather alerts give no items "in Simplified output" when no alert is active. R-OUT-10 and the code give no items in Simplified and in Selected Fields output, while Raw gives one item holding MET's answer.
- Step 6 of the sun events example says "Each request gives four items". R-SM-03 and the code give four items in Simplified and Selected Fields output, and Raw gives one.
- The part on the credential lists what the node refuses and never says that the host of the email address or web address must contain a dot, which R-ID-04 asks and `checkContact` in `credentials/contact.ts` enforces. A Contact such as `ops@localdomain` is refused with no word of it in the README.
- Step 5 of the trigger example says "Each new or updated alert starts the workflow as one item". That reads as one execution for each alert. One poll emits all the new alerts it found in one execution, one item for each, as `poll` in `nodes/MetNorwayWeatherAlertTrigger/MetNorwayWeatherAlertTrigger.node.ts` returns them in one list.

Each of these should say what the node does. The new descriptions are shown by the node, so each has to pass the node's own `npm run lint`, and the existing tests ask more of them. Every description on the MET Norway Weather node, County of Weather Alert Get Many apart, contains "e.g.". The descriptions shown for Forecast Get contain "coming from", those for Nowcast Get "coming from" and "radar", and those for Ocean Forecast Get "coming from" and "moving towards", and Output is the description that holds them for Nowcast and Ocean Forecast. No description contains "error", "problem", "failure" or "mistake". The README keeps the texts its own tests look for, both messages included.

These texts pass the lint and those tests, and are given as examples, not as the required wording:

- Output: "The form of the output items, e.g. Simplified. Forecast and Nowcast: wind direction is the direction the wind is coming from, in degrees. Subseasonal Forecast gives no wind direction." followed by the rest of the present text from "Nowcast: precipitation values".
- Risk Matrix Colour, on both nodes: "The colour of the alert in the risk matrix, e.g. Red. Choose Any for every colour."
- Offset: "The offset from GMT of the times in the answer, as +HH:MM or -HH:MM, e.g. +01:00. Leave empty to send no offset."

## Acceptance criteria

The criteria say what each text must state. Where a criterion gives phrases, a test can look for them, and a reviewer reads the rest. A sentence is a run of text that ends with ". ", "? " or "! ", or at the end of the description, paragraph or list item, and "e.g." does not end one. Phrases are compared in any letter case unless a scenario says otherwise.

### 1. Output names no wind direction for Subseasonal Forecast [R-AG-03]

```gherkin
Scenario: The Output description of the MET Norway Weather node
  Given the MET Norway Weather node
  When the description of its Output parameter is read
  Then no sentence of it contains both "Subseasonal" and "coming from"
  And it says that the wind direction of Forecast and Nowcast is the direction the wind is coming from
  And it contains "e.g.", "coming from", "radar" and "moving towards"
```

### 2. Risk Matrix Colour says to choose Any [R-AG-03]

```gherkin
Scenario Outline: The Risk Matrix Colour description
  Given <node>
  When the description of its Risk Matrix Colour parameter is read
  Then it does not contain "Leave empty"
  And it contains "Any"
  And the parameter still offers the options Any, Yellow, Orange and Red, with Any as the default and the values they have now

  Examples:
    | node                                                                             |
    | a MET Norway Weather node with Resource "Weather Alert" and Operation "Get Many" |
    | a MET Norway Weather Alert Trigger                                               |
```

On the MET Norway Weather node the description also contains "e.g.".

### 3. Offset writes the form as the node checks it [R-SM-02, R-AG-03]

```gherkin
Scenario Outline: The Offset description
  Given a MET Norway Weather node with Resource "Sun and Moon" and Operation "<operation>"
  When the description of its Offset parameter is read
  Then it contains "+HH:MM" and "-HH:MM"
  And it does not contain "hh:mm"
  And it contains "e.g."

  Examples:
    | operation       |
    | Get Sun Events  |
    | Get Moon Events |
```

The phrases are compared in the letter case given.

### 4. Each message for a request held back is given with its cause [R-DOC-03]

```gherkin
Scenario: The pause and the too-early repeat
  Given the README
  When a reviewer reads the part on stored responses
  Then it gives "Requests to MET Norway are paused until <time>" as what an item gets during the pause after a 429 when the node holds no stored response for it
  And it gives "MET Norway allows this request again at <time>" as what an item gets when its request is repeated before its allowed time and the node holds no stored body for it, such as within 60 seconds of a 502, 503 or 504
  And no paragraph or list item that contains "429" contains "allows this request again"
  And it says that <time> is in UTC, in the form YYYY-MM-DDTHH:MM:SSZ, such as 2026-12-08T10:15:00Z
```

A test can look for "UTC" and for "YYYY-MM-DDTHH:MM:SSZ" or a time of that form in the sentence or list item that holds either message. The README may show the time as `<time>` or as an example time.

### 5. Empty results are given for Simplified and Selected Fields [R-DOC-07]

```gherkin
Scenario: No items for an answer with no features or time steps
  Given the README
  When a reviewer reads the part on empty results
  Then it says that an answer with no features or time steps, such as the alerts when none is active, gives no items in Simplified and in Selected Fields output
  And every sentence that contains "no items" and also "features", "time steps" or "alert" contains both "Simplified" and "Selected Fields"
  And it says that Raw output gives one item holding MET's answer
```

### 6. The sun events example gives four items only where they come [R-DOC-07]

```gherkin
Scenario: Four items for each request
  Given the README
  When a reviewer reads the example for sun events
  Then every sentence that contains "four items" also contains "Simplified"
  And the example says that Raw output gives one item
```

A sentence such as "With Output left on Simplified, each request gives four items" meets the first line, as the example leaves Output at its default.

### 7. The README says the host must contain a dot [R-DOC-01]

```gherkin
Scenario: The host of the Contact
  Given the README
  When a reviewer reads the part on the credential
  Then it says that the host of the email address or web address must contain a dot
  And a sentence or list item of that part contains both "host" and "dot"
```

### 8. The trigger example says one poll starts the workflow once [R-DOC-07]

```gherkin
Scenario: New alerts from one poll
  Given the README
  When a reviewer reads the example for the weather alert trigger
  Then it says that a poll that finds new alerts starts the workflow once, with one item for each new alert
  And it contains "one item for each new" or "one item per new"
  And it does not contain "starts the workflow as one item"
```

### 9. Each scenario has a test that fails before the change

The change comes with tests that check the phrases of every scenario above. Each of them fails on the code and README before the change and passes after it. The tests that exist for the node's descriptions and its README pass after it as well.

## Recorded responses

- `test/fixtures/subseasonal/ss-complete-bergen.json`: request `/subseasonal/1.0/complete?lat=60.3913&lon=5.3221&altitude=12`, 26 time steps with `next_24_hours` values, `next_7_days` values in some of them, and no wind.

## Depends on

- {{h03}}: the pause after a 429 and the message for a request repeated too early.
- {{h10}}: the descriptions and the rules they follow.
- {{x02}}: the README.

## Out of scope

- No text that this issue changes is held word for word by an existing test, so none of it has to stay as it is. The tests of {{h10}} hold the phrases named above, and the tests of {{x02}} look for "MET Norway allows this request again at" and "Requests to MET Norway are paused until" in the README, so both messages stay in it.
- The messages the node raises stay as they are. Only what the README says of them changes.
- Other descriptions and other parts of the README stay as they are, the other refused forms of a Contact included.
- The County description of Weather Alert Get Many stays as {{m12}} gives it.

## References

- docs/specification.md section 3 (Credential and identification), section 6 (stored responses), section 7 (Output), section 8.4 (Sun and Moon), section 8.9 (Subseasonal Forecast), section 9 (Errors), section 11 (Use as a tool for AI agents) and section 14 (README).
- docs/requirements.md: R-AG-03, R-SM-02, R-SM-03, R-SS-01, R-OUT-10, R-ID-04, R-CA-13, R-ER-13, R-ER-14, R-DOC-01, R-DOC-03 and R-DOC-07.
