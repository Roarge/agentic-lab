---
id: x01
title: Add a Text Forecast operation
kind: Feature
requester: User
depends_on: [m03]
requirements: [R-TX-01, R-TX-02]
also_verifies: [R-OUT-11]
fixtures: [textforecast/tf-sea-en.json, textforecast/tf-sea-en.meta.json, textforecast/tf-landoverview.json, textforecast/tf-landoverview.meta.json, textforecast/tf-available.json]
---

## What is wanted

I post MET's written forecasts for the coast and the sea areas to a channel for a sailing club every morning. Today I copy the texts by hand from MET's pages. I would like the node to fetch a text forecast by type, Land Overview, Coast, Sea, Sea in WMO Terms or Severe Weather Outlook, with English or Norwegian for Coast and Sea, and give me one item per area with the title and text exactly as MET wrote them. Each item should also say which period the text covers and carry the general fields of the forecast, such as the language, the time of the last change and the synoptic summary of the sea forecast, so I can post an area's text without looking anything up elsewhere. Warning fields that are empty in MET's answer should stay as empty strings, because my template checks for them.

## Acceptance criteria

### 1. Forecast Type and Language choose the request path [R-TX-01]

```gherkin
Scenario Outline: Text forecast request
  Given the Text Forecast resource with operation Get
  And Forecast Type <type> and Language <language>
  When the node runs for one input item
  Then it sends one GET request to "https://api.met.no/weatherapi/textforecast/3.0/<file>.json"
  And the request has no query parameters

  Examples:
    | type                   | language       | file                   |
    | Land Overview          | not offered    | landoverview           |
    | Coast                  | English        | coast_en               |
    | Coast                  | Norwegian      | coast_no               |
    | Sea                    | English        | sea_en                 |
    | Sea                    | Norwegian      | sea_no                 |
    | Sea in WMO Terms       | not offered    | sea_wmo                |
    | Severe Weather Outlook | not offered    | severe-weather-outlook |
```

```gherkin
Scenario Outline: Language is a separate parameter for Coast and Sea only
  Given the Text Forecast resource with operation Get and Forecast Type <type>
  When the node's parameters are read
  Then Language <shown>

  Examples:
    | type                   | shown                                              |
    | Coast                  | is shown, as a parameter of its own beside Forecast Type |
    | Sea                    | is shown, as a parameter of its own beside Forecast Type |
    | Land Overview          | is not shown                                       |
    | Sea in WMO Terms       | is not shown                                       |
    | Severe Weather Outlook | is not shown                                       |
```

Forecast Type offers five options, and the language is never folded into them. The seven names are the types `test/fixtures/textforecast/tf-available.json` lists. The requests in `test/fixtures/textforecast/tf-landoverview.meta.json` and `test/fixtures/textforecast/tf-sea-en.meta.json` match the first and fourth rows of the first scenario.

### 2. One item per feature with properties as sent and the period [R-TX-02]

```gherkin
Scenario: Sea forecast in English
  Given the Text Forecast resource with operation Get, Forecast Type Sea, Language English and Output Simplified
  And MET answers with the recorded response test/fixtures/textforecast/tf-sea-en.json (status 200)
  When the node runs for one input item
  Then it outputs 56 items, one per feature, in MET's order
  And the first item holds area "Inner Skagerrak"
  And the first item holds title "Forecast for Inner Skagerrak from Thursday, 3 December 22:00 to Saturday, 5 December 10:00"
  And the first item holds text "West 6. Slight or moderate. Dry and good. " with its trailing space
  And the first item holds wind_warning "", ice_warning "" and polarlow_warning "", each an empty string
  And the first item holds intervalStart "2026-12-03T22:00:00Z" and intervalEnd "2026-12-05T10:00:00Z"
  And the 15th item holds area "C4" and wind_warning "West gale 8 from Friday 18utc until 22utc"
```

### 3. Top-level fields of the collection go on every item [R-TX-02]

```gherkin
Scenario: Collection fields of the sea forecast
  Given the Text Forecast resource with operation Get, Forecast Type Sea, Language English and Output Simplified
  And MET answers with the recorded response test/fixtures/textforecast/tf-sea-en.json (status 200)
  When the node runs for one input item
  Then every item holds lang "en" and lastChange "2026-12-03T21:40:16Z"
  And every item holds synoptic equal to the top-level "synoptic" of the response, 245 characters starting "Low 988 hPa, 76 N 04 W, moving NE"
  And no item has a field "type" or "features"
```

### 4. Land Overview carries only what MET sent [R-TX-02]

```gherkin
Scenario: Land overview in Norwegian
  Given the Text Forecast resource with operation Get, Forecast Type Land Overview and Output Simplified
  And MET answers with the recorded response test/fixtures/textforecast/tf-landoverview.json (status 200)
  When the node runs for one input item
  Then it outputs 36 items
  And the first item holds area "Østlandet", title "Varsel for Østlandet fra torsdag 3. desember 18:00 til fredag 4. desember 00:00" and text "Vestlig bris, frisk bris utsatte steder i vest. Oppholdsvær og perioder med sol."
  And the first item holds intervalStart "2026-12-03T18:00:00Z" and intervalEnd "2026-12-04T00:00:00Z"
  And every item holds lang "no" and lastChange "2026-12-03T16:28:23Z"
  And no item has a field "synoptic", "name" or "forecasttype"
```

MET's format page lists `name`, `forecasttype` and `text`, but the responses carry `area`, `title` and `text`. The node passes on what MET sent and adds none of the documented names.

### 5. A top-level field the node has not seen before is passed on [R-TX-02]

```gherkin
Scenario: Extra field at the top of the collection
  Given the Text Forecast resource with operation Get, Forecast Type Land Overview and Output Simplified
  And MET answers with status 200, content type application/json and the body of test/fixtures/textforecast/tf-landoverview.json with the top-level field "issuedBy": "MET" added
  When the node runs for one input item
  Then every item holds issuedBy "MET", lang "no" and lastChange "2026-12-03T16:28:23Z"
```

This response is described and not recorded. The field name and value are made up for the scenario.

### 6. Include Geometry is off by default and adds the feature's geometry when on [R-OUT-11]

```gherkin
Scenario: Include Geometry default
  Given the Text Forecast resource with operation Get
  When the node's parameters are read
  Then Include Geometry is a boolean whose default is false

Scenario: Include Geometry off
  Given the Text Forecast resource with operation Get, Forecast Type Sea, Language English and Output Simplified
  And Include Geometry left at its default
  And MET answers with the recorded response test/fixtures/textforecast/tf-sea-en.json (status 200)
  When the node runs for one input item
  Then none of the 56 items has a field "geometry"

Scenario Outline: Include Geometry switched on
  Given the Text Forecast resource with operation Get, Forecast Type <type>, Language <language>, Output Simplified and Include Geometry on
  And MET answers with the recorded response test/fixtures/textforecast/<file> (status 200)
  When the node runs for one input item
  Then every one of the <count> items holds geometry deeply equal to the geometry of its feature
  And the first item's geometry has type "Polygon" and its first position is <first position>

  Examples:
    | type          | language    | file                  | count | first position                           |
    | Sea           | English     | tf-sea-en.json        | 56    | [10.544333333333334, 57.760333333333335] |
    | Land Overview | not offered | tf-landoverview.json  | 36    | [9.7847, 58.93]                          |
```

The coordinates are compared exactly as MET sent them, with no rounding.

## Recorded responses

- `test/fixtures/textforecast/tf-sea-en.json`: the English sea forecast, 56 features with `area`, `title`, `text` and three warning fields, mostly empty strings, and a top-level `synoptic`.
- `test/fixtures/textforecast/tf-landoverview.json`: the land overview, 36 features with `area`, `title` and `text` in Norwegian, top-level `lang` `no`.
- `test/fixtures/textforecast/tf-available.json`: the seven forecast types MET offers.

## Depends on

- {{m03}}: the action node with its resources and operations, the request rules and Raw output.

## Out of scope

- R-OUT-11 is owned by {{m06}}, which verifies it for Weather Alert. This issue verifies only the Text Forecast part.
- The default Language, the note that Land Overview is Norwegian only, the note that MET does not state the outlook's language, and the statement that Norwegian text passes through untranslated belong to {{h10}}.
- Responses with no features, Selected Fields and Continue On Fail belong to {{h09}}.
- The store and conditional requests for these URLs belong to {{h01}} and {{h02}}.
- Coast, Sea in Norwegian, Sea in WMO Terms and Severe Weather Outlook have no recorded response, so their output is not checked here beyond the request path.

## References

- docs/specification.md section 2 (the Text Forecast row) and section 8.6 (Text Forecast).
- docs/requirements.md: R-TX-01, R-TX-02, and R-OUT-11 for Text Forecast.
