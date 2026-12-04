---
id: c22
title: Air Quality daily items show only nine variables
kind: Bug
requester: User
depends_on: []
requirements: []
fixtures: []
---

## What is wanted

I filter Air Quality Get output on `pm25_concentration` to send a warning for the next day. The two daily items from the node carry only nine variables, so the filter never matches them and the warning for tomorrow never goes out.

MET's answer for the same point now gives the daily entries the same 37 variables as the hourly ones, with `reason` holding empty lists. The node should pass every one of them on, as it does for the hourly entries.

## Acceptance criteria

```gherkin
Scenario: Simplified daily entry for Bergen with every variable
  Given the Air Quality resource with operation Get, Location Type Coordinates, Latitude 60.3913, Longitude 5.3221 and Output Simplified
  And MET answers with the recorded response described below
  When the node runs for one input item
  Then item 56 holds pm25_concentration with its value and its units
  And item 56 holds 37 variables
  And item 56 holds reasonVariables [] and reasonSources []
```

## Recorded responses

- The recorded Air Quality response for the point in Bergen, which the tests are to be given with its two daily entries carrying the 37 variables of the hourly entry at the same time and a `reason` of empty lists, since that is how MET answers today. The file itself stays as it is.
