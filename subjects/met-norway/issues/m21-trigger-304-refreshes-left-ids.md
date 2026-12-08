---
id: m21
title: A 304 keeps ids that left the alert feed from being forgotten
kind: Bug
requester: Maintainer
depends_on: [h06, m20]
requirements: []
also_verifies: [R-TR-03, R-TR-05, R-CA-11]
fixtures: [metalerts/ma-current-nofilter.json, metalerts/ma-current-nofilter-ims.json]
---

## What is wanted

When a poll of the MET Norway Weather Alert Trigger gets a 304, `poll` in `nodes/MetNorwayWeatherAlertTrigger/MetNorwayWeatherAlertTrigger.node.ts` sets the last-seen time of every id in its static data to the time of the 304. That includes the ids that were already missing from the last full answer. A 304 says the feed is the same as that answer, so those ids are still absent from it.

R-TR-03 asks that an id be forgotten 7 days after it was last present in the feed. With a 304 now and then, an id that left the feed is never forgotten. The stored ids then only grow, and an id that MET lists again more than 7 days after it left is not emitted. The decision file of {{h07}} under `docs/decisions/` gives the reason in its section 2 as "every stored id is still in force", which holds only for the ids of the last full answer.

A 304 should move the last-seen time of the ids of the feed's last full answer to the time of the 304, and of no other id. An id that was missing from that answer keeps the time it was last present.

This narrows the choice in section 2 of the decision file of {{h07}}, "A 304 means no new alerts, and its ids count as seen now", and in section 3 of the decision file of {{m20}}, "A 304 and the ids of its URL". As `docs/decisions/README.md` asks of a later issue that reverses a choice, the decision file of this change says so and names both files and headings.

A 200 whose body is valid JSON but holds no list of alerts, such as `{}`, is stored as the answer for the feed URL, as R-CA-11 has it for a 200 whose body parses. A 304 to the next conditional poll should still emit nothing and raise nothing, as section 2 of the decision file of {{h07}} has it for every 304 to a conditional poll.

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

### 2. A 304 raises nothing after an answer with no list of alerts [R-TR-05, R-CA-11]

```gherkin
Scenario Outline: A 304 after a stored answer that holds no list of alerts
  Given a MET Norway Weather Alert Trigger with Language "no" and Include Alerts Active at Start off
  And its first poll at 2026-12-03T21:19:31Z was answered with test/fixtures/metalerts/ma-current-nofilter.json
  And the clock reads 2026-12-03T21:35:00Z
  And MET answers with status 200, content type "application/json;charset=UTF-8", Last-Modified "Thu, 03 Dec 2026 21:34:00 GMT" and the body <body>
  When n8n polls the trigger
  Then exactly one request is sent
  When the clock reads 2026-12-03T21:46:00Z
  And MET answers with status 304, an empty body, Date "Thu, 03 Dec 2026 21:46:00 GMT" and Expires "Thu, 03 Dec 2026 21:47:10 GMT"
  And n8n polls the trigger
  Then exactly one request is sent, carrying If-Modified-Since "Thu, 03 Dec 2026 21:34:00 GMT"
  And the trigger emits nothing and raises nothing

  Examples:
    | body              |
    | {}                |
    | null              |
    | {"features":[{}]} |
```

The answer of 21:35 and the 304 are described and not recorded. The answer of 21:35 has only the headers it names and `content-length`, and its body is the text of the row, uncompressed. What the poll of 21:35 emits or raises is not checked.

The answer of 21:35 is valid JSON, which R-CA-11 lets replace the stored entry of the feed, and the `If-Modified-Since` of the last poll is its `Last-Modified`. It has no `Expires`, so its next allowed time is 21:45:00, the 10-minute minimum after it.

### 3. Each scenario has a test

The change comes with tests that run every scenario above through the trigger, every row of scenario 2 included, with MET's answers served by the test. The test of scenario 1 fails on the code before the change and passes after it. The tests of scenario 2 pass on the code before the change and after it.

## Recorded responses

- `test/fixtures/metalerts/ma-current-nofilter.json`: the feed at 21:19:31 UTC with 31 alerts and `Last-Modified` "Thu, 03 Dec 2026 21:18:33 GMT". It was recorded without `lang` and stands for the answer to `lang=no`.
- `test/fixtures/metalerts/ma-current-nofilter-ims.json`: the conditional repeat at 21:51:53 UTC, a 200 with 37 alerts and `Last-Modified` "Thu, 03 Dec 2026 21:51:27 GMT". 13 of its ids are also in `ma-current-nofilter.json`, and 18 ids of that file are not among its own.

## Depends on

- {{h06}}: the stored ids and the 7-day rule.
- {{m20}}: the state of the trigger kept for each feed URL.

## Out of scope

- {{h07}} left open whether a 304 counts as the ids of the last full answer being present again. This issue keeps the choice made there for those ids.
- What the trigger stores for each feed URL is {{m20}}.
- Whether a body that is valid JSON but holds no list of alerts, such as `{}`, is unreadable or gives no alerts is not part of this issue. The specification does not say, as {{m19}} and {{m22}} note. Scenario 2 does not check what the poll that gets such a body emits or raises.

## References

- docs/specification.md section 6 (stored responses) and section 10 (Weather alert trigger).
- docs/requirements.md: R-TR-03, R-TR-05 and R-CA-11.
