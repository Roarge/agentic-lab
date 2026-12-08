---
id: m23
title: The alert trigger's polls emit items with no source
kind: Bug
requester: Maintainer
depends_on: [h07, h08, m10]
requirements: []
also_verifies: [R-OUT-04, R-OUT-05, R-ER-10]
fixtures: [metalerts/ma-current-nofilter.json, metalerts/ma-current-nofilter-ims.json, metalerts/ma-example-en.json]
---

## What is wanted

A poll of the MET Norway Weather Alert Trigger emits the items that `simplifyAlerts` gives, as they are, in `poll` in `nodes/MetNorwayWeatherAlertTrigger/MetNorwayWeatherAlertTrigger.node.ts`. No `source` object is added to them, so an item from a poll carries neither the credit and licence link MET's licence asks for nor the time it was fetched. The manual run is different: `manualSample` in the same file gives its sample a `source` built with `buildSource` from `nodes/MetNorwayWeather/source.ts`, as the items of Weather Alert Get Many on the MET Norway Weather node have.

R-OUT-04 asks that every item carry `source` with `fetchedAt`, `revalidatedAt`, `expires`, `lastModified`, `fromStore` and `product`, and R-OUT-05 that `source` hold `attribution` "Data from MET Norway" and `licenceUrl` `https://api.met.no/license_data.html`. The items of Weather Alert Get Many carry exactly these, with `product` "metalerts/2.0". A poll emits items only from a 200 or a 203 it has just received, since a 304 and a poll before the next allowed time emit nothing, so `fromStore` is false and `revalidatedAt` null on every item of a poll. Under R-ER-10 an item from a 203 also carries `source.warning` reading "MET Norway marks this product version as deprecated or in beta.", as the items of the MET Norway Weather node do through `withStatusWarning` in `nodes/MetNorwayWeather/source.ts`. Neither a poll nor a manual run adds it now.

The README of the package already says that every item carries a `source` object and explains its fields. This change makes that true of the trigger.

An item from a poll should carry the same `source` as an item of Weather Alert Get Many made from the same answer, and an item from a 203 the warning as well, in a poll and in a manual run.

## Acceptance criteria

All scenarios use a usable credential. Language is given by its value. "MET answers with" a recorded file means the body of that file served with the status and headers given in its `.meta.json`. Each earlier poll that a Given step names sent exactly one request and raised nothing.

"The source of the answer at T" means that `source` holds exactly these keys and values:

- `fetchedAt`: an ISO 8601 UTC string that denotes the time T,
- `revalidatedAt`: null,
- `expires` and `lastModified`: the values given in the scenario,
- `fromStore`: false,
- `product`: "metalerts/2.0",
- `attribution`: "Data from MET Norway",
- `licenceUrl`: `https://api.met.no/license_data.html`,

and, where the scenario says so, `warning`: "MET Norway marks this product version as deprecated or in beta.". An item holds no other key in `source`, so neither `derived` nor `derivedNote`.

Only the scenarios that end in "and the warning" expect `warning`, and an item from a 200 carries none. A step pattern that takes "and the warning" as an optional group of a regular expression gets `null` for that group, not `undefined`, when the step does not end in it, as `@cucumber/cucumber-expressions` passes an unmatched group.

### 1. A first poll emits items with their source [R-OUT-04, R-OUT-05]

```gherkin
Scenario: The alerts in force at the first poll
  Given a MET Norway Weather Alert Trigger with Language "no" and Include Alerts Active at Start on
  And the clock reads 2026-12-03T21:19:31Z
  And MET answers with the recorded response test/fixtures/metalerts/ma-current-nofilter.json
  When n8n polls the trigger
  Then exactly one request is sent
  And the trigger emits exactly the 31 items whose ids are in test/fixtures/metalerts/ma-current-nofilter.json
  And each of them carries the source of the answer at 2026-12-03T21:19:31Z, with expires "2026-12-03T21:20:05Z" and lastModified "2026-12-03T21:18:33Z"
```

### 2. A later poll emits its new items with their source [R-OUT-04, R-OUT-05]

```gherkin
Scenario: New alerts at a later poll
  Given a MET Norway Weather Alert Trigger with Language "no" and Include Alerts Active at Start off
  And its first poll at 2026-12-03T21:19:31Z was answered with test/fixtures/metalerts/ma-current-nofilter.json
  And the clock reads 2026-12-03T21:51:53Z
  And MET answers with the recorded response test/fixtures/metalerts/ma-current-nofilter-ims.json
  When n8n polls the trigger
  Then exactly one request is sent
  And the trigger emits exactly the 24 items whose ids are not in test/fixtures/metalerts/ma-current-nofilter.json
  And each of them carries the source of the answer at 2026-12-03T21:51:53Z, with expires "2026-12-03T21:53:01Z" and lastModified "2026-12-03T21:51:27Z"
```

The values of `expires` and `lastModified` are the `Expires` and `Last-Modified` of each recording, in ISO 8601 UTC. Ids are compared as sets.

### 3. An item from a 203 carries the warning [R-ER-10]

```gherkin
Scenario: A poll answered with 203
  Given a MET Norway Weather Alert Trigger with Language "no" and Include Alerts Active at Start on
  And the clock reads 2026-12-03T21:19:31Z
  And MET answers with status 203 and the body and the other headers of test/fixtures/metalerts/ma-current-nofilter.json and its .meta.json
  When n8n polls the trigger
  Then the trigger emits exactly the 31 items whose ids are in test/fixtures/metalerts/ma-current-nofilter.json
  And each of them carries the source of the answer at 2026-12-03T21:19:31Z, with expires "2026-12-03T21:20:05Z", lastModified "2026-12-03T21:18:33Z" and the warning

Scenario: A manual run answered with 203
  Given a MET Norway Weather Alert Trigger with Language "en"
  And the clock reads 2026-12-03T21:50:53Z
  And MET answers with status 203 and the body and the other headers of test/fixtures/metalerts/ma-example-en.json and its .meta.json
  When the trigger runs in manual mode
  Then exactly one request is sent
  And it returns 1 item with id "2.49.0.1.578.0.20240319110603.082" and sample true
  And the item carries the source of the answer at 2026-12-03T21:50:53Z, with expires "2026-12-03T21:52:59Z", lastModified "2026-12-03T21:50:52Z" and the warning
```

The answers with status 203 are described and not recorded.

### 4. Each scenario has a test that fails before the change

The change comes with tests that run every scenario above through the trigger, with MET's answers served by the test. Each of them fails on the code before the change and passes after it.

## Recorded responses

- `test/fixtures/metalerts/ma-current-nofilter.json`: the feed at 21:19:31 UTC with 31 alerts, `Expires` "Thu, 03 Dec 2026 21:20:05 GMT" and `Last-Modified` "Thu, 03 Dec 2026 21:18:33 GMT". It was recorded without `lang` and stands for the answer to `lang=no`, as in {{h07}}.
- `test/fixtures/metalerts/ma-current-nofilter-ims.json`: the conditional repeat at 21:51:53 UTC, a 200 with 37 alerts, 24 of them with ids not in `ma-current-nofilter.json`, `Expires` "Thu, 03 Dec 2026 21:53:01 GMT" and `Last-Modified` "Thu, 03 Dec 2026 21:51:27 GMT".
- `test/fixtures/metalerts/ma-example-en.json`: MET's five example alerts in English, the first with id `2.49.0.1.578.0.20240319110603.082`, answered for `/metalerts/2.0/example.json?lang=en` with `Expires` "Thu, 03 Dec 2026 21:52:59 GMT" and `Last-Modified` "Thu, 03 Dec 2026 21:50:52 GMT".

## Depends on

- {{h07}}: the trigger's conditional polls and its manual run.
- {{h08}}: the warning on items from a 203.
- {{m10}}: the source block of an item.

## Out of scope

- The other fields of an item, shaped as R-AL-04 and R-AL-05 ask, stay as they are.
- The source of the sample of a manual run answered with 200 already holds what R-OUT-04 and R-OUT-05 ask, and stays as it is.
- When a poll emits items and how many is not part of this issue.
- The README is not part of this issue.

## References

- docs/specification.md section 7 (Output), section 9 (Errors) and section 10 (Weather alert trigger).
- docs/requirements.md: R-OUT-04, R-OUT-05, R-ER-10, R-TR-01 and R-TR-07.
