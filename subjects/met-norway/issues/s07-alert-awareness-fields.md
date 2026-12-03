---
id: s07
title: Split alert awareness level and type into separate fields
kind: Improvement
requester: User
depends_on: [m06]
requirements: [R-AL-05]
fixtures: [metalerts/ma-current-en-marine.json, metalerts/ma-current-nofilter.json, metalerts/ma-current-nofilter-ims.json, metalerts/ma-example-en.json]
---

## What is wanted

I use Weather Alert Get Many to post alerts to a team channel, and I only want orange and red alerts to go out. Each item gives me `awareness_level` as one string such as `2; yellow; Moderate` and `awareness_type` as `10; rain`, so every workflow needs a Code node or a string split before an IF node can look at the colour or the level. I would like the node to give me the level number, the colour, the level name, the type number and the type name as fields of their own, with MET's words left as they are, so I can filter on `awarenessColour` or compare `awarenessLevel` as a number straight away.

## Acceptance criteria

### 1. A yellow wind alert is split into five fields [R-AL-05]

```gherkin
Scenario: First English marine alert
  Given the Weather Alert resource with operation Get Many and Output Simplified
  And Language "en" and Geographic Domain "marine"
  And MET answers with the recorded response test/fixtures/metalerts/ma-current-en-marine.json (status 200)
  When the node runs for one input item
  Then the first item, id "2.49.0.1.578.0.20261203191020.068", holds:
    | field              | value    | type   |
    | awarenessLevel     | 2        | number |
    | awarenessColour    | yellow   | string |
    | awarenessLevelName | Moderate | string |
    | awarenessTypeId    | 1        | number |
    | awarenessTypeName  | Wind     | string |
```

MET sent `awareness_level` `"2; yellow; Moderate"` and `awareness_type` `"1; Wind"` for this alert. The capital W in `Wind` is MET's and is kept.

### 2. An orange rain alert gives a two-digit type id [R-AL-05]

```gherkin
Scenario: Orange rain alert in Norwegian
  Given the Weather Alert resource with operation Get Many and Output Simplified
  And Language "no"
  And MET answers with the recorded response test/fixtures/metalerts/ma-current-nofilter.json (status 200)
  When the node runs for one input item
  Then the item with id "2.49.0.1.578.0.20261203085756.068" holds awarenessLevel 3, awarenessColour "orange", awarenessLevelName "Severe", awarenessTypeId 10 and awarenessTypeName "rain"
  And awarenessLevel and awarenessTypeId are numbers, not strings
```

The recorded request carried no `lang`, and MET's default language is Norwegian, so this body stands for the answer to `lang=no`.

### 3. A green level is split the same way [R-AL-05]

```gherkin
Scenario: Green wind update
  Given the Weather Alert resource with operation Get Many and Output Simplified
  And Language "no"
  And MET answers with the recorded response test/fixtures/metalerts/ma-current-nofilter-ims.json (status 200)
  When the node runs for one input item
  Then the item with id "2.49.0.1.578.0.261203220000.0852_1_0" holds awarenessLevel 1, awarenessColour "green", awarenessLevelName "Minor", awarenessTypeId 1 and awarenessTypeName "Wind"
```

### 4. Type names with a hyphen or a capital are kept as sent [R-AL-05]

```gherkin
Scenario: Example alerts with unusual type names
  Given the Weather Alert resource with operation Get Many and Output Simplified
  And Language "en"
  And MET answers with status 200, content type application/json and the body of test/fixtures/metalerts/ma-example-en.json
  When the node runs for one input item
  Then the items hold, by id:
    | id                                 | awarenessLevel | awarenessColour | awarenessLevelName | awarenessTypeId | awarenessTypeName |
    | 2.49.0.1.578.0.20240319110603.082  | 2              | yellow          | Moderate           | 8               | forest-fire       |
    | 2.49.0.1.578.0.20240319110441.085  | 2              | yellow          | Moderate           | 2               | snow-ice          |
    | 2.49.0.1.578.0.20240313092545.058  | 2              | yellow          | Moderate           | 13              | rain-flood        |
    | 2.49.0.1.578.0.20240313091818.069  | 2              | yellow          | Moderate           | 3               | Thunderstorm      |
    | 2.49.0.1.578.0.20240313090115.099  | 3              | orange          | Severe             | 13              | rain-flood        |
```

The body is MET's example feed, recorded from `example.json`, served here as the answer to a Get Many request because it holds the widest set of type names among the recordings.

### 5. Every alert in a feed gets the fields [R-AL-05]

```gherkin
Scenario: All alerts of a feed
  Given the Weather Alert resource with operation Get Many and Output Simplified
  And Language "no"
  And MET answers with the recorded response test/fixtures/metalerts/ma-current-nofilter-ims.json (status 200)
  When the node runs for one input item
  Then each of the 37 items holds awarenessLevel, awarenessColour, awarenessLevelName, awarenessTypeId and awarenessTypeName
  And for each item, awarenessLevel, awarenessColour and awarenessLevelName joined with "; " give back that feature's awareness_level
  And for each item, awarenessTypeId and awarenessTypeName joined with "; " give back that feature's awareness_type
```

## Recorded responses

- `test/fixtures/metalerts/ma-current-en-marine.json`: 29 English marine alerts, the first with `"2; yellow; Moderate"` and `"1; Wind"`.
- `test/fixtures/metalerts/ma-current-nofilter.json`: 31 Norwegian alerts including an orange `"3; orange; Severe"` rain alert with `"10; rain"`. Recorded without `lang`.
- `test/fixtures/metalerts/ma-current-nofilter-ims.json`: 37 Norwegian alerts recorded half an hour later, including a green `"1; green; Minor"` update. Recorded without `lang`.
- `test/fixtures/metalerts/ma-example-en.json`: MET's five example alerts with the types `forest-fire`, `snow-ice`, `rain-flood` and `Thunderstorm`.

MET's default language is Norwegian, and the two feeds recorded without `lang` carry `lang` `no`, so they stand for the answer to `lang=no`. Each has a `.meta.json` beside it with the request path and the response headers.

## Depends on

- {{m06}}: Weather Alert Get Many with its simplified items, which this issue extends.

## Out of scope

- `awareness_level` and `awareness_type` themselves stay in the item as MET sent them, as {{m06}} requires.
- Raw output keeps MET's body unchanged and gets none of these fields, as {{m03}} requires.
- The same fields on Get Examples items and on items from the alert trigger come with {{h07}} and {{h06}}, which give their items the shape of Get Many.
- Selected Fields with these field names belongs to {{h09}}.
- The specification does not say what to do when `awareness_level` or `awareness_type` is missing or does not split into the expected parts. No recorded alert has such a value, and no behaviour is required for it here.

## References

- docs/specification.md section 8.3 (Weather Alert).
- docs/requirements.md: R-AL-05.
