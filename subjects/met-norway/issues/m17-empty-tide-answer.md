---
id: m17
title: An empty Tide answer fails as unreadable instead of giving no items
kind: Bug
requester: Maintainer
depends_on: [h09, h05]
requirements: []
also_verifies: [R-OUT-10, R-TD-05]
fixtures: [tidalwater/tw-harbor-oslo.txt]
---

## What is wanted

When MET answers a Tide request with a 204, or with a 200 whose body is empty, the node stops with "MET Norway sent a response that could not be read". It does so in Simplified, Raw and Selected Fields alike, and under Continue On Fail the same answer becomes an error item. Every other operation gives no items for such an answer.

The cause is the order of two checks in `execute` in `nodes/MetNorwayWeather/MetNorwayWeather.node.ts`. Straight after the status checks, a Tide body is read with `readTideTable`, and `unreadableError` is raised when no table is found. An empty body holds no table, so it fails there, and the guard at the top of `itemsOf` that gives no items for an empty body is never reached.

R-OUT-10 says that a 204 or an empty body gives no output items in any Output mode, so a workflow can use n8n's Always Output Data setting to handle "nothing to report". R-TD-05 makes a Tide body unreadable through R-ER-09, and R-ER-09 covers a non-empty 200 or 203 body only. A 204 in particular should never get the message of R-ER-09. An empty Tide answer should give no items and no error, with Continue On Fail on or off. A Tide body that is not empty and holds no readable table should still fail as it does now.

## Acceptance criteria

All scenarios use a usable credential and one input item. Every scenario sends the request `/tidalwater/1.1/?harbor=oslo`, the one `test/fixtures/tidalwater/tw-harbor-oslo.txt` was recorded for. Where Output is Selected Fields, Fields is "total". "The unreadable answer" is an API error with failure cause `temporarily-unavailable` and the message "MET Norway sent a response that could not be read".

The answers of scenarios 1 to 3 are described and not recorded:

- "status 204 with no body": status 204, no headers and an empty body.
- "status 200 with an empty body": status 200, Content-Type "text/plain;charset=UTF-8", Content-Length 0 and an empty body.
- "status 200 with a table and no rows": status 200, Content-Type "text/plain;charset=UTF-8" and a body made of lines 1 to 9 of `test/fixtures/tidalwater/tw-harbor-oslo.txt`, which are the heading lines and the column heading line with no data row after them.

### 1. An empty answer gives no items in any Output mode [R-OUT-10]

```gherkin
Scenario Outline: 204 and empty bodies for Tide
  Given Continue On Fail off
  And a MET Norway Weather node with Resource "Tide", Operation "Get", Harbour "oslo" and Output "<output>"
  When the node runs for one input item and MET answers with <answer>
  Then exactly one request is sent
  And the node outputs no items
  And the execution does not fail

  Examples:
    | output          | answer                        |
    | Simplified      | status 204 with no body       |
    | Raw             | status 204 with no body       |
    | Selected Fields | status 204 with no body       |
    | Simplified      | status 200 with an empty body |
    | Raw             | status 200 with an empty body |
    | Selected Fields | status 200 with an empty body |
```

### 2. Under Continue On Fail an empty answer gives no error item [R-OUT-10]

```gherkin
Scenario Outline: 204 and empty bodies for Tide under Continue On Fail
  Given Continue On Fail on
  And a MET Norway Weather node with Resource "Tide", Operation "Get", Harbour "oslo" and Output "<output>"
  When the node runs for one input item and MET answers with <answer>
  Then exactly one request is sent
  And the node outputs no items, so no item has an error key

  Examples:
    | output          | answer                        |
    | Simplified      | status 204 with no body       |
    | Raw             | status 204 with no body       |
    | Selected Fields | status 204 with no body       |
    | Simplified      | status 200 with an empty body |
    | Raw             | status 200 with an empty body |
    | Selected Fields | status 200 with an empty body |
```

### 3. A Tide body that is not empty is read as before [R-TD-05]

```gherkin
Scenario Outline: A table with no rows is still unreadable
  Given Continue On Fail off
  And a MET Norway Weather node with Resource "Tide", Operation "Get", Harbour "oslo" and Output "<output>"
  When the node runs for one input item and MET answers with status 200 with a table and no rows
  Then exactly one request is sent
  And the node stops with the unreadable answer

  Examples:
    | output          |
    | Simplified      |
    | Raw             |
    | Selected Fields |

Scenario: The recorded table still gives its rows
  Given Continue On Fail off
  And a MET Norway Weather node with Resource "Tide", Operation "Get", Harbour "oslo" and Output "Selected Fields" with Fields "total"
  When the node runs for one input item and MET answers with test/fixtures/tidalwater/tw-harbor-oslo.txt, served with the status and headers of its .meta.json
  Then the node outputs 721 items, each with exactly the keys "total" and "source"
  And the first item has total 0.4
```

### 4. Each scenario has a test

The change comes with tests that run every row of the scenarios above through the node, with MET's answers served by the test. The tests of scenarios 1 and 2 fail on the code before the change and pass after it. The tests of scenario 3 pass before the change and after it.

## Recorded responses

- `test/fixtures/tidalwater/tw-harbor-oslo.txt`: the table for Oslo, request `/tidalwater/1.1/?harbor=oslo`, status 200 and content type `text/plain`. It has 730 lines: 8 heading lines, the column heading line and 721 data rows from `2026-12-03T00:00:00Z` to `2026-12-08T00:00:00Z`. Its lines 1 to 9 make the body of "status 200 with a table and no rows".

## Depends on

- {{h09}}: the Output choices, and the rule that an empty answer gives no items.
- {{h05}}: the Tide operation and its check of the table.

## Out of scope

- An empty answer to the other operations already gives no items and stays as it is.
- The message, description and failure cause of the unreadable answer stay as they are.
- What the node keeps in its store after an empty answer is not part of this issue.

## References

- docs/specification.md section 7 (Output), section 8.7 (Tide) and section 9 (Errors).
- docs/requirements.md: R-OUT-10, R-TD-05 and R-ER-09.
