---
id: m06
title: Add Weather Alert Get Many with filters and simplified output
kind: Feature
requester: Maintainer
depends_on: [m03]
requirements: [R-AL-01, R-AL-04, R-AL-06, R-OUT-11, R-LG-02, R-AL-11]
fixtures: [metalerts/ma-current-en-marine.json, metalerts/ma-current-nofilter.json, metalerts/ma-current-en.json, metalerts/ma-current-county99.json]
---

## What is wanted

The Weather Alert resource gets its Get Many operation, which fetches MET's current weather alerts with optional filters. In Simplified output each alert becomes one flat item with MET's properties, the start and end of the alert period and a link to the alert's CAP file, so a workflow can route or post alerts without digging through GeoJSON. Polygons are large and rarely needed, so they are only included when Include Geometry is switched on. MET's altitude and ceiling values for an alert disagree on their unit, and they stay out of simplified items until that is settled. Language defaults to English, and its description warns that English alert text spells Norwegian letters out, so a user searching for Frøya knows to look for Froeya.

## Acceptance criteria

### 1. With no filters set, only the language is sent [R-AL-01]

```gherkin
Scenario: Get Many with default settings
  Given the Weather Alert resource with operation Get Many, Language left at its default and every filter left empty
  And MET answers with status 200, content type application/json and the body {"features":[],"lang":"en","lastChange":"2026-12-03T21:19:47+00:00","type":"FeatureCollection"}
  When the node runs for one input item
  Then it sends one GET request to "https://api.met.no/weatherapi/metalerts/2.0/current.json"
  And the query holds exactly lang=en
```

The response is described and not recorded.

### 2. Every filter that is set goes into the query [R-AL-01]

```gherkin
Scenario: Get Many with every filter set
  Given the Weather Alert resource with operation Get Many
  And Language "no", Event "gale", Incident Name "storm1", Geographic Domain "marine", County "46", Latitude 60.3913, Longitude 5.3221 and Risk Matrix Colour yellow
  And MET answers with status 200, content type application/json and the body {"features":[],"lang":"no","lastChange":"2026-12-03T21:20:00+00:00","type":"FeatureCollection"}
  When the node runs for one input item
  Then it sends one GET request to "https://api.met.no/weatherapi/metalerts/2.0/current.json"
  And the query holds exactly lang=no, event=gale, incidentName=storm1, geographicDomain=marine, county=46, lat=60.3913, lon=5.3221 and riskMatrixColor=yellow, in any order
  And the query holds no sort parameter
```

The response is described and not recorded. MET's own alerts spell the colour `Yellow`, but the request value is sent in lower case.

### 3. One item per alert, with the period and the CAP link [R-AL-01, R-AL-04]

```gherkin
Scenario: Simplified marine alerts in English
  Given the Weather Alert resource with operation Get Many and Output Simplified
  And Language "en" and Geographic Domain "marine"
  And MET answers with the recorded response test/fixtures/metalerts/ma-current-en-marine.json (status 200)
  When the node runs for one input item
  Then the query holds exactly lang=en and geographicDomain=marine
  And it outputs 29 items, one per feature, in MET's order
  And the first item holds:
    | field             | value                                                                                    |
    | id                | 2.49.0.1.578.0.20261203191020.068                                                        |
    | area              | Froeya - Roervik                                                                         |
    | event             | gale                                                                                     |
    | awareness_level   | 2; yellow; Moderate                                                                      |
    | type              | Update                                                                                   |
    | lang              | en                                                                                       |
    | intervalStart     | 2026-12-02T17:00:00+00:00                                                                |
    | intervalEnd       | 2026-12-04T18:00:00+00:00                                                                |
    | capUrl            | https://api.met.no/weatherapi/metalerts/2.0/current?cap=2.49.0.1.578.0.20261203191020.068 |
  And the first item holds county as an empty list
  And no item has a field named resources or geometry
```

### 4. Lists stay lists, and the CAP link ignores the map image [R-AL-04]

```gherkin
Scenario: Simplified land alert with a map image resource
  Given the Weather Alert resource with operation Get Many and Output Simplified
  And Language "no"
  And MET answers with the recorded response test/fixtures/metalerts/ma-current-nofilter.json (status 200)
  When the node runs for one input item
  Then it outputs 31 items
  And the item with id "2.49.0.1.578.0.20261203085756.068" holds:
    | field         | value                                                                                    |
    | area          | Indre deler av Salten, Ofoten og Sør-Troms                                               |
    | lang          | no                                                                                       |
    | intervalStart | 2026-12-03T23:00:00+00:00                                                                |
    | intervalEnd   | 2026-12-05T03:00:00+00:00                                                                |
    | capUrl        | https://api.met.no/weatherapi/metalerts/2.0/current?cap=2.49.0.1.578.0.20261203085756.068 |
  And that item holds county ["18", "55"] and municipality ["1806", "1845", "1853", "1875", "5516", "5518", "5520", "5522"], as lists of strings
```

This feature's `resources` holds an `application/xml` entry and an `image/png` entry. Only the first gives `capUrl`. The recorded request carried no `lang`, and MET's default language is Norwegian, so this body stands for the answer to `lang=no`.

### 5. Altitude and ceiling are left out, other properties are kept as sent [R-AL-06, R-AL-04]

```gherkin
Scenario: Simplified English alerts without altitude and ceiling
  Given the Weather Alert resource with operation Get Many and Output Simplified
  And Language "en"
  And MET answers with the recorded response test/fixtures/metalerts/ma-current-en.json (status 200)
  When the node runs for one input item
  Then it outputs 37 items
  And no item has a field named altitude_above_sea_level or ceiling_above_sea_level
  And the item with id "2.49.0.1.578.0.261203220000.0847_1_0" holds eventEndingTime "2026-12-04T22:00:00+00:00" and title "Gale Force, C4, 04 December 18:00 UTC to 04 December 22:00 UTC."
  And that item holds web exactly as MET sent it, a newline and six spaces, then "https://www.met.no/vaer-og-klima/Ekstremvaervarsler-og-andre-farevarsler", then a newline and four spaces
```

In the recorded body this feature has `altitude_above_sea_level` 0 and `ceiling_above_sea_level` 2743. The leading and trailing whitespace of `web` is MET's and is not trimmed.

### 6. Include Geometry is off by default and adds MET's geometry when on [R-OUT-11]

```gherkin
Scenario: Include Geometry default
  Given the Weather Alert resource with operation Get Many
  When the node's parameters are read
  Then Include Geometry is a boolean whose default is false

Scenario: Include Geometry switched on
  Given the Weather Alert resource with operation Get Many, Output Simplified and Include Geometry on
  And Language "no"
  And MET answers with the recorded response test/fixtures/metalerts/ma-current-nofilter.json (status 200)
  When the node runs for one input item
  Then every one of the 31 items holds geometry deeply equal to the geometry of its feature
  And the first item's geometry has type "MultiPolygon" and its first position is [8.1958, 63.7878]
  And the second item's geometry has type "Polygon"
```

### 7. An unknown county gives no items and no failure [R-AL-01, R-AL-04]

```gherkin
Scenario: County 99
  Given the Weather Alert resource with operation Get Many and Output Simplified
  And Language "no" and County "99"
  And MET answers with the recorded response test/fixtures/metalerts/ma-current-county99.json (status 200, empty features)
  When the node runs for one input item
  Then the query holds exactly lang=no and county=99
  And the node outputs no items
  And the item does not fail
```

### 8. The County description warns that an unknown code gives no alerts [R-AL-11]

```gherkin
Scenario: County description
  Given the Weather Alert resource with operation Get Many
  When the description of the County parameter is read
  Then it contains "no alerts"
  And it says that a county code MET does not know gives no alerts rather than a refusal
```

The second line is checked by review. The wording must also meet the interface rules of R-UI-03, which {{h10}} checks, so it cannot use the word "error".

### 9. Language defaults to English and explains transliteration [R-LG-02]

```gherkin
Scenario: Language parameter
  Given the Weather Alert resource with operation Get Many
  When the node's parameters are read
  Then Language offers exactly the values "en" and "no"
  And its default is "en"
  And its description contains "Frøya" and "Froeya"
```

The recorded English marine alert of scenario 3 shows the effect: MET's Norwegian feed names the same area `Frøya - Rørvik`.

## Recorded responses

- `test/fixtures/metalerts/ma-current-en-marine.json`: 29 English marine alerts, request `lang=en&geographicDomain=marine`, transliterated area names such as `Froeya - Roervik`.
- `test/fixtures/metalerts/ma-current-nofilter.json`: 31 alerts in Norwegian, 25 with Polygon and 6 with MultiPolygon geometry, two land alerts with an `image/png` resource beside the CAP file. Recorded without `lang`.
- `test/fixtures/metalerts/ma-current-en.json`: 37 English alerts, request `lang=en`, every feature with `altitude_above_sea_level` and `ceiling_above_sea_level`, and a `web` value wrapped in whitespace.
- `test/fixtures/metalerts/ma-current-county99.json`: MET's 200 answer with empty `features` for county `99`. Recorded without `lang`.

Each has a `.meta.json` beside it with the request path and the response headers.

## Depends on

- {{m03}}: the action node with its resources and operations, the request rules, Raw output and strict lint.

## Out of scope

- A one-digit County such as `3`, values County must refuse, and a Latitude given without Longitude belong to {{s06}}. This issue sends County as entered.
- The fields split out of `awareness_level` and `awareness_type` belong to {{s07}}. Here both stay as MET's strings.
- Weather Alert Get for one CAP file belongs to {{h04}}, and Get Examples to {{h07}}. The alert trigger belongs to {{h06}}.
- Rounding of Latitude and Longitude belongs to {{s01}}.
- Raw output follows {{m03}} and keeps `resources`, altitude, ceiling and geometry as MET sent them. Selected Fields, the Output parameter itself, Continue On Fail and empty responses in general belong to {{h09}}.
- The `source` block on each item belongs to {{m10}}. The 10-minute minimum between identical alert requests and the response store belong to {{h01}} and {{h02}}. Error statuses belong to {{m05}}.
- The note that the Norwegian Language option returns Norwegian text, and descriptions and examples of the other filters, belong to {{h10}}.
- Text Forecast also offers Include Geometry under R-OUT-11. That part is verified in {{x01}}.
- The specification does not list the Risk Matrix Colour options or say what Event and Geographic Domain accept beyond MET's own values. Take the values from MET's MetAlerts documentation and OpenAPI file and record the choice in this issue's file under `docs/decisions/`.
- The specification does not say what `capUrl` holds for a feature without an `application/xml` resource. Every recorded feature has one.

## References

- docs/specification.md section 2 (the Weather Alert Get Many row), section 7 (Include Geometry), section 8.3 (Weather Alert) and section 12 (Language).
- docs/requirements.md: R-AL-01, R-AL-04, R-AL-06, R-AL-11, R-OUT-11, R-LG-02.
