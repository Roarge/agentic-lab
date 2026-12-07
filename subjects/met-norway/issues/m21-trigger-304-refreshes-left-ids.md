---
id: m21
title: A 304 keeps ids that left the alert feed from being forgotten
kind: Bug
requester: Maintainer
depends_on: [h06, m20]
requirements: []
also_verifies: [R-TR-03]
fixtures: [metalerts/ma-current-nofilter.json, metalerts/ma-current-nofilter-ims.json]
---

## What is wanted

When a poll of the MET Norway Weather Alert Trigger gets a 304, `poll` in `nodes/MetNorwayWeatherAlertTrigger/MetNorwayWeatherAlertTrigger.node.ts` sets the last-seen time of every id in its static data to the time of the 304. That includes the ids that were already missing from the last full answer. A 304 says the feed is the same as that answer, so those ids are still absent from it.

R-TR-03 asks that an id be forgotten 7 days after it was last present in the feed. With a 304 now and then, an id that left the feed is never forgotten. The stored ids then only grow, and an id that MET lists again more than 7 days after it left is not emitted. The decision file of {{h07}} under `docs/decisions/` gives the reason in its section 2 as "every stored id is still in force", which holds only for the ids of the last full answer.

A 304 should move the last-seen time of the ids of the feed's last full answer to the time of the 304, and of no other id. An id that was missing from that answer keeps the time it was last present.

## Acceptance criteria

All scenarios use a usable credential. Language is given by its value. "MET answers with" a recorded file means the body of that file served with the status and headers given in its `.meta.json`. Each earlier poll that a Given step names sent exactly one request and raised nothing.

### 1. A 304 does not bring back ids that had left the feed [R-TR-03]

```gherkin
Scenario: An id that left the feed before a 304
  Given a MET Norway Weather Alert Trigger with Language "no" and Include Alerts Active at Start off
  And its first poll at 2026-12-03T21:19:31Z was answered with test/fixtures/metalerts/ma-current-nofilter.json
  And its poll at 2026-12-03T21:51:53Z was answered with test/fixtures/metalerts/ma-current-nofilter-ims.json
  And the clock reads 2026-12-09T21:00:00Z
  And MET answers with status 304, an empty body, Date "Wed, 09 Dec 2026 21:00:00 GMT" and Expires "Wed, 09 Dec 2026 21:01:10 GMT"
  When n8n polls the trigger
  Then the request carries If-Modified-Since "Thu, 03 Dec 2026 21:51:27 GMT"
  And the trigger emits nothing and raises nothing
  When the clock reads 2026-12-11T12:00:00Z
  And MET answers with status 200, content type "application/json;charset=UTF-8", Last-Modified "Fri, 11 Dec 2026 11:59:00 GMT" and the body of test/fixtures/metalerts/ma-current-nofilter.json
  And n8n polls the trigger
  Then the trigger emits exactly the 18 items whose ids are in test/fixtures/metalerts/ma-current-nofilter.json and not in test/fixtures/metalerts/ma-current-nofilter-ims.json
```

The 304 and the 200 of 11 December are described and not recorded. Ids are compared as sets.

The 18 ids were last present in the answer of 3 December at 21:19:31, more than 7 days before the last poll, so they are forgotten and new again. The other 13 ids of `ma-current-nofilter.json` were in the last full answer, so the 304 of 9 December moved their time, less than 7 days before the last poll, and they are not emitted.

### 2. Each scenario has a test that fails before the change

The change comes with a test that runs the scenario above through the trigger, with MET's answers served by the test. It fails on the code before the change and passes after it.

## Recorded responses

- `test/fixtures/metalerts/ma-current-nofilter.json`: the feed at 21:19:31 UTC with 31 alerts and `Last-Modified` "Thu, 03 Dec 2026 21:18:33 GMT". It was recorded without `lang` and stands for the answer to `lang=no`.
- `test/fixtures/metalerts/ma-current-nofilter-ims.json`: the conditional repeat at 21:51:53 UTC, a 200 with 37 alerts and `Last-Modified` "Thu, 03 Dec 2026 21:51:27 GMT". 13 of its ids are also in `ma-current-nofilter.json`, and 18 ids of that file are not among its own.

## Depends on

- {{h06}}: the stored ids and the 7-day rule.
- {{m20}}: the state of the trigger kept for each feed URL.

## Out of scope

- {{h07}} left open whether a 304 counts as the ids of the last full answer being present again. This issue keeps the choice made there for those ids.
- What the trigger stores for each feed URL is {{m20}}.

## References

- docs/specification.md section 10 (Weather alert trigger).
- docs/requirements.md: R-TR-03 and R-TR-05.
