---
id: c21
title: Send a one-digit county as MET's OpenAPI types it
kind: Bug
requester: User
depends_on: []
requirements: []
fixtures: []
---

## What is wanted

Weather Alert Get Many pads a one-digit county, so County `3` goes out as `county=03`. MET's OpenAPI description for `metalerts/2.0/current.json` declares `county` as an integer, and an integer has no leading zero.

R-AL-02 says that a county has two digits. Read closely, it speaks of the county number a user may enter and leaves open how that number is written in the query, so the padding is a choice made in the code and not something the requirements settle. This issue settles it the way MET's own description of the parameter does.

## Acceptance criteria

### 1. A county is sent as an integer [R-AL-02]

```gherkin
Scenario Outline: County sent without padding
  Given the Weather Alert resource with operation Get Many
  And Language "en" and County "<county>"
  And MET answers with status 200, content type application/json and the body {"features":[],"lang":"en","lastChange":"2026-12-03T21:19:47+00:00","type":"FeatureCollection"}
  When the node runs for one input item
  Then it sends one GET request to "https://api.met.no/weatherapi/metalerts/2.0/current.json"
  And the query holds exactly lang=en and county=<sent>

  Examples:
    | county | sent |
    | 3      | 3    |
    | 03     | 3    |
    | 46     | 46   |
```

The response is described and not recorded.

## Out of scope

- The specification does not say whether County is trimmed of surrounding spaces. No scenario decides it.

## References

- `docs/requirements.md`: R-AL-02.
