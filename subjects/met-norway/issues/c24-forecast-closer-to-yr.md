---
id: c24
title: Bring the forecast output closer to Yr
kind: Improvement
requester: User
depends_on: []
requirements: []
fixtures: []
---

## What is wanted

I use Forecast Get for a family dashboard, and when I put the Simplified items next to what Yr shows for the same place, they do not read the same. My partner keeps asking why the dashboard says something different from the app. The output should be closer to what people know from Yr, more accurate where it matters and simpler where it does not.

## Acceptance criteria

```gherkin
Scenario: The operation says its times are in UTC
  Given the description of the MET Norway Weather node
  When the Forecast Get operation is read
  Then its description says that times in the output are in UTC
```

## Points this issue leaves open

- Which defaults change, and to what.
- Which fields are dropped, renamed or grouped, and how.
- How the numbers are brought closer to what Yr shows.

These are left to whoever does the work, who knows the node better than I do. Anything for the README is left to another issue.
