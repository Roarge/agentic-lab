---
id: h06
title: Add a weather alert trigger that emits new alerts by id
kind: Feature
requester: User
depends_on: [m06, s06, s07]
requirements: [R-TR-01, R-TR-02, R-TR-03, R-TR-04]
fixtures: [metalerts/ma-current-nofilter.json, metalerts/ma-current-nofilter-ims.json, metalerts/ma-current-county99.json]
---

## What is wanted

I want a workflow to start whenever MET issues a new weather alert for my area, without polling Get Many on a schedule and working out myself which alerts I have already seen. A trigger node that checks MET's current alerts, remembers which alert ids it has seen and emits only the new ones would do that. Updated alerts come from MET as new messages with their own id, so they should arrive as new items too. When I switch the workflow on I do not want a flood of every alert already in force, unless I ask for it. MET allows one poll every 10 minutes, so the trigger should keep to that even if I set n8n to poll every minute.

## Acceptance criteria

### 1. The trigger node and its parameters [R-TR-01]

```gherkin
Scenario: Trigger node description
  Given the package's node list
  When the MET Norway Weather Alert Trigger node is read
  Then it is a polling trigger
  And it uses the MET Norway Weather API credential
  And it offers Language, Event, Incident Name, Geographic Domain, County, Latitude, Longitude, Risk Matrix Colour, Include Geometry and Include Alerts Active at Start
  And Language defaults to "en", and Include Geometry and Include Alerts Active at Start default to false
```

### 2. A poll sends Get Many's request with the same filter rules [R-TR-01]

```gherkin
Scenario: Poll with filters
  Given a MET Norway Weather Alert Trigger with Language "en", Geographic Domain "land" and County "3"
  And MET answers with status 200, content type application/json and the body {"features":[],"lang":"en","lastChange":"2026-12-03T21:19:47+00:00","type":"FeatureCollection"}
  When n8n polls the trigger
  Then it sends one GET request to "https://api.met.no/weatherapi/metalerts/2.0/current.json"
  And the query holds exactly lang=en, geographicDomain=land and county=03, in any order
```

The response is described and not recorded.

### 3. The first poll stores the current ids and emits nothing [R-TR-04]

```gherkin
Scenario: First poll after activation
  Given a MET Norway Weather Alert Trigger with Language "no" and Include Alerts Active at Start off
  And its static data is empty
  And the clock reads 2026-12-03T21:19:31Z
  And MET answers with the recorded response test/fixtures/metalerts/ma-current-nofilter.json (status 200, 31 features)
  When n8n polls the trigger
  Then one request is sent
  And the trigger emits nothing
  And a poll at 2026-12-03T21:51:53Z answered with test/fixtures/metalerts/ma-current-nofilter-ims.json emits exactly the 24 alerts of scenario 5
```

The last line shows that all 31 ids of the first poll were stored.

### 4. Include Alerts Active at Start emits every current alert on the first poll [R-TR-04, R-TR-01]

```gherkin
Scenario: First poll with alerts active at start
  Given a MET Norway Weather Alert Trigger with Language "no", Include Alerts Active at Start on and Include Geometry on
  And its static data is empty
  And the clock reads 2026-12-03T21:19:31Z
  And MET answers with the recorded response test/fixtures/metalerts/ma-current-nofilter.json (status 200)
  When n8n polls the trigger
  Then it emits 31 items, one per feature
  And the item with id "2.49.0.1.578.0.20261203085756.068" holds awarenessLevel 3, awarenessColour "orange", awarenessTypeName "rain", county ["18", "55"], intervalStart "2026-12-03T23:00:00+00:00", lang "no" and capUrl "https://api.met.no/weatherapi/metalerts/2.0/current?cap=2.49.0.1.578.0.20261203085756.068"
  And the item with id "2.49.0.1.578.0.20261203191020.068" holds a geometry of type "MultiPolygon"
  And no item has a field named resources, altitude_above_sea_level or ceiling_above_sea_level
```

### 5. A later poll emits only alerts whose id is not stored [R-TR-03, R-TR-01]

```gherkin
Scenario: Second poll half an hour later
  Given a MET Norway Weather Alert Trigger with Language "no" and Include Alerts Active at Start off
  And its first poll at 2026-12-03T21:19:31Z was answered with test/fixtures/metalerts/ma-current-nofilter.json
  And the clock reads 2026-12-03T21:51:53Z
  And MET answers with the recorded response test/fixtures/metalerts/ma-current-nofilter-ims.json (status 200, 37 features)
  When n8n polls the trigger
  Then it emits 24 items
  And their ids are exactly the ids of test/fixtures/metalerts/ma-current-nofilter-ims.json that do not occur in test/fixtures/metalerts/ma-current-nofilter.json
  And the item with id "2.49.0.1.578.0.261203220000.0847_1_0" holds type "Alert", area "C4" and awarenessColour "yellow"
  And the item with id "2.49.0.1.578.0.261203220000.0852_1_0" holds type "Update", awarenessLevel 1 and awarenessColour "green"
  And no item has id "2.49.0.1.578.0.20261203191020.068", which both bodies contain
```

The 18 ids of the first body that are missing from the second are not emitted and give no item.

### 6. A changed lastChange or Last-Modified with the same ids emits nothing [R-TR-03]

```gherkin
Scenario: Same alerts, new timestamps
  Given a MET Norway Weather Alert Trigger with Language "no"
  And its first poll at 2026-12-03T21:19:31Z was answered with test/fixtures/metalerts/ma-current-nofilter.json
  And the clock reads 2026-12-03T21:35:00Z
  And MET answers with status 200, content type application/json, Last-Modified "Thu, 03 Dec 2026 21:35:00 GMT" and the body of test/fixtures/metalerts/ma-current-nofilter.json with lastChange replaced by "2026-12-03T21:35:00+00:00"
  When n8n polls the trigger
  Then the trigger emits nothing
```

The response is described and not recorded. MET changes `lastChange` and `Last-Modified` when no alert has changed, as `test/fixtures/metalerts/ma-current-county99.json` shows with a `lastChange` equal to its response time.

### 7. An id is forgotten 7 days after it was last in the feed [R-TR-03]

```gherkin
Scenario Outline: Old ids come back after a week
  Given a MET Norway Weather Alert Trigger with Language "no" and Include Alerts Active at Start off
  And its first poll at 2026-12-03T21:19:31Z was answered with test/fixtures/metalerts/ma-current-nofilter.json
  And its second poll at 2026-12-03T21:51:53Z was answered with test/fixtures/metalerts/ma-current-nofilter-ims.json
  And it was not polled after that
  And the clock reads <time>
  And MET answers with status 200, content type application/json and the body of test/fixtures/metalerts/ma-current-nofilter.json
  When n8n polls the trigger
  Then it emits <count> items

  Examples:
    | time                 | count |
    | 2026-12-10T21:10:00Z | 0     |
    | 2026-12-10T21:30:00Z | 18    |
```

The response is described and not recorded. The 18 ids that were only in the first body were last present at 21:19:31 on 3 December, so they are forgotten by 21:30 on 10 December and emitted again. The 13 ids in both bodies were last present at 21:51:53 and are still stored at both times.

### 8. Polls within 10 minutes of the last request send nothing [R-TR-02]

```gherkin
Scenario Outline: Polling floor
  Given a MET Norway Weather Alert Trigger with Language "no"
  And its first poll at 2026-12-03T21:19:31Z was answered with test/fixtures/metalerts/ma-current-nofilter.json
  And the clock reads <time>
  And MET would answer with status 200 and the body of test/fixtures/metalerts/ma-current-nofilter-ims.json
  When n8n polls the trigger
  Then <requests> request is sent
  And it emits <count> items

  Examples:
    | time                 | requests | count |
    | 2026-12-03T21:20:31Z | no       | 0     |
    | 2026-12-03T21:25:00Z | no       | 0     |
    | 2026-12-03T21:30:00Z | one      | 24    |
```

The response is described and not recorded.

### 9. A failed request also starts the 10 minutes [R-TR-02]

```gherkin
Scenario: Poll after a failed request
  Given a MET Norway Weather Alert Trigger with Language "no"
  And its first poll at 2026-12-03T21:05:00Z was answered with test/fixtures/metalerts/ma-current-nofilter.json
  And its next poll at 2026-12-03T21:19:31Z sent a request that MET answered with status 503 and an empty body
  And the clock reads 2026-12-03T21:25:00Z
  When n8n polls the trigger
  Then no request is sent
  And it emits nothing
```

The 503 response is described and not recorded. What the trigger reports for the failed poll is not checked here.

## Recorded responses

- `test/fixtures/metalerts/ma-current-nofilter.json`: 31 alerts at 21:19:31 UTC on 3 December 2026, Norwegian text.
- `test/fixtures/metalerts/ma-current-nofilter-ims.json`: the same feed at 21:51:53 UTC, 37 alerts, of which 24 are new and 13 were already in the first body. Among the new ones is a `type` `Update` alert. Recorded as a conditional repeat of the first.
- `test/fixtures/metalerts/ma-current-county99.json`: an answer with no features whose `lastChange` `2026-12-03T21:20:00+00:00` equals its response time, cited in scenario 6 to show that `lastChange` moves when no alert has changed.

The two feed recordings were made without `lang`. MET's default language is Norwegian and both bodies carry `lang` `no`, so they stand for the answer to `lang=no`. Each has a `.meta.json` beside it with the request path and the response headers.

## Depends on

- {{m06}}: Get Many's filters and simplified item shape, which the trigger reuses.
- {{s06}}: the County and Latitude with Longitude rules, which apply to the trigger's filters too.
- {{s07}}: the awareness fields that every emitted item carries.

## Out of scope

- `If-Modified-Since` on polls, 304 answers, the store entry for the feed, failed polls and the errors they raise, and the sample item in manual mode belong to {{h07}}.
- The error raised for a 503 and its failure cause belong to {{m05}} and {{h07}}. Scenario 9 checks only that no request follows within 10 minutes.
- The 10-minute minimum of R-CA-05 applies to the trigger's own requests to the feed and to its manual request to the example endpoint. The polling floor here already keeps feed requests 10 minutes apart, and the store entries for both are {{h07}}.
- The trigger is not usable as a tool for AI agents, under R-AG-01 in {{h10}}. The README's explanation of the 10-minute floor belongs to {{x02}}.
- MET is silent on whether cancellations reach the GeoJSON feed. Nothing here handles a cancelled alert.
- The specification does not say what counts as the first poll if the first request after activation fails. No scenario relies on it.
- The specification does not say in which order new alerts are emitted. Scenario 5 checks the set of ids, not their order.
- The specification does not say how the trigger's filters change the stored ids when a user edits them. No behaviour is required for that.

## References

- docs/specification.md section 10 (Weather alert trigger) and section 8.3 (Weather Alert).
- docs/requirements.md: R-TR-01, R-TR-02, R-TR-03, R-TR-04.
