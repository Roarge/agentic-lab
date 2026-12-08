---
id: m36
title: Alert trigger's sample from the store does not count as use
kind: Bug
requester: Maintainer
depends_on: [h07, m26, m34]
requirements: []
also_verifies: [R-CA-12, R-TR-08, R-CA-06, R-ER-13]
fixtures: [metalerts/ma-example-en.json, metalerts/ma-current-county99.json]
---

## What is wanted

R-CA-12 says that when the store is full, the least recently used bodies are removed first, and R-TR-08 has the manual runs of the MET Norway Weather Alert Trigger follow R-CA-01 to R-CA-14. Section 4 of the decision file of {{h03}} under `docs/decisions/` says that `usedAt` moves to the current time whenever a stored body is served, and section 1 of the decision file of {{m26}} counts a 304 as use for that reason.

The MET Norway Weather node does this on every path that serves a stored body. In `execute` in `nodes/MetNorwayWeather/MetNorwayWeather.node.ts`, a run answered from the store calls `touchStored`, during a quiet period and before the next allowed time alike, and a 304 stores the entry that `revalidatedEntry` gives, with `usedAt` at the receipt time of the 304. The trigger's 304 paths, in `poll` and `manualSample`, also go through `revalidatedEntry`. A poll before the feed's next allowed time serves nothing.

`manualSample` in `nodes/MetNorwayWeatherAlertTrigger/MetNorwayWeatherAlertTrigger.node.ts` has one path that does not. When the example URL has a stored body and the run comes during a quiet period (R-ER-13) or before the entry's next allowed time (R-CA-06), it returns the stored sample marked as from the store and leaves the entry as it was. Its `usedAt` keeps the time the sample was received or last revalidated. In a trigger whose store was filled by running it with Language "en", then polling once with each County from 01 to 19, and later answering a manual run from the store, the 21st body removed the example URL's body and kept that of County 01, which had last been used before the served sample. The next manual run in a quiet period was refused with "Requests to MET Norway are paused until <time>" where it should have returned the sample.

The decision file of {{m26}} left the trigger out, as its store held one entry for each feed URL and one for `example.json`. The entry of a feed URL stays after a change of Language or a filter, so a trigger whose settings have changed often reaches the limit of 20 bodies, and the limits of `storeResponse` in `nodes/MetNorwayWeather/store.ts` then apply to it as to the MET Norway Weather node.

A manual run that returns the stored sample from the store should count as use of that body:

- The example URL's entry gets `usedAt` equal to the time of the run, whether the run is answered from the store during a quiet period or before the entry's next allowed time.
- Nothing else in the entry changes. The stored body, status, `Last-Modified`, `fetchedAt`, `receivedAt`, `revalidatedAt` and next allowed time stay as they were (R-CA-11).
- A manual run still moves neither the stored ids nor the time of the last poll (R-TR-07).

## Acceptance criteria

All scenarios use a usable credential and one MET Norway Weather Alert Trigger whose static data is kept from one run to the next, failed or not. "MET answers with" a recorded file means the body of that file served with the status and headers given in its `.meta.json`. Include Alerts Active at Start is off in every scenario. In a step that expects no request, MET would answer any request with the recorded file the step names, so that the step fails by its count of requests and not for want of an answer.

The trigger with Language "en" asks for `/metalerts/2.0/example.json?lang=en` in manual mode. With County "01" it polls `/metalerts/2.0/current.json?county=01&lang=en`, and likewise for every other county. "County is" a value sets the trigger's County parameter to that value for the runs after it.

"n8n polls the trigger with County 01 to 19, every 10 minutes from" a time means 19 polls in turn. The first is at that time with County "01", and each one after it is 10 minutes after the one before, with the next county written with two digits, up to County "19". MET answers each with the recorded file the step names. Each of these polls sends exactly one request, raises nothing and emits nothing.

"Exactly one request is sent" checks the number of requests of the last run, and "no request is sent" checks that it sent none. "The poll raises the API error" and a message checks that the error is a `NodeApiError` with that message and the failure cause given. For a poll, "emits nothing" means that `poll` returns `null` or an output that holds no item. For a manual run, "returns 1 item with id" and a value checks what `poll` returns in manual mode, with the fields named after it.

"N bodies are stored" counts the entries of the store in the trigger's static data whose body is kept. "The store keeps the body of" a path and query means that the entry whose normalised URL is `https://api.met.no/weatherapi` followed by that path and query holds a body. "Not the body of" a path and query means that the store has no such entry or that its body is not kept.

The answer of this table is described and not recorded. It has a `Content-Type` of `text/plain`, a `Date` equal to the clock, no other headers and a body of two lines, the status line given and `The backend did not answer`:

| answer | status | first line of the body |
|---|---|---|
| a 429 | 429 | `429 Too Many Requests` |

### 1. A sample served during a quiet period counts as use [R-CA-12, R-ER-13, R-TR-08]

```gherkin
Scenario: A sample served during a quiet period outlives the bodies used before it
  Given a MET Norway Weather Alert Trigger with Language "en" and an empty store
  And the clock reads 2026-12-03T12:00:00Z
  And MET answers with the recorded response test/fixtures/metalerts/ma-example-en.json
  When the trigger runs in manual mode
  Then exactly one request is sent
  And it returns 1 item with id "2.49.0.1.578.0.20240319110603.082" and sample true
  When n8n polls the trigger with County 01 to 19, every 10 minutes from 2026-12-03T12:01:00Z, and MET answers each with the recorded response test/fixtures/metalerts/ma-current-county99.json
  Then 20 bodies are stored
  When the clock reads 2026-12-03T15:11:00Z
  And County is "20"
  And MET answers with a 429
  And n8n polls the trigger
  Then exactly one request is sent
  And the poll raises the API error "MET Norway is limiting requests from this n8n instance" with failure cause rate-limited
  When the clock reads 2026-12-03T15:12:00Z
  And MET answers with the recorded response test/fixtures/metalerts/ma-example-en.json
  And the trigger runs in manual mode
  Then no request is sent
  And it returns 1 item with id "2.49.0.1.578.0.20240319110603.082", sample true and source.fromStore true
  When the clock reads 2026-12-03T15:22:00Z
  And MET answers with the recorded response test/fixtures/metalerts/ma-current-county99.json
  And n8n polls the trigger
  Then exactly one request is sent
  And the trigger emits nothing
  And 20 bodies are stored
  And the store keeps the body of /metalerts/2.0/example.json?lang=en
  And the store does not keep the body of /metalerts/2.0/current.json?county=01&lang=en
  When the clock reads 2026-12-03T15:32:00Z
  And County is "21"
  And MET answers with a 429
  And n8n polls the trigger
  Then exactly one request is sent
  And the poll raises the API error "MET Norway is limiting requests from this n8n instance" with failure cause rate-limited
  When the clock reads 2026-12-03T15:33:00Z
  And MET answers with the recorded response test/fixtures/metalerts/ma-example-en.json
  And the trigger runs in manual mode
  Then no request is sent
  And it returns 1 item with id "2.49.0.1.578.0.20240319110603.082", sample true and source.fromStore true
```

The sample's own next allowed time, 12:10:00, has long passed at 15:12:00. The quiet period after the 429 of 15:11:00, which ends at 15:21:00, is what holds the run back, and the run serves the stored sample at 15:12:00. The poll at 15:22:00 brings a 21st body. County 01, last used at 12:01:00, is then the least recently used body, and the example URL's body, used at 15:12:00, stays. The last run comes in the quiet period that ends at 15:42:00, so it can only return the sample if that body was kept.

### 2. A sample served before its next allowed time counts as use [R-CA-12, R-CA-06, R-TR-08]

```gherkin
Scenario: A sample served before its next allowed time outlives the bodies used before it
  Given a MET Norway Weather Alert Trigger with Language "en" and an empty store
  And the clock reads 2026-12-03T12:00:00Z
  And MET answers with the recorded response test/fixtures/metalerts/ma-example-en.json
  When the trigger runs in manual mode
  Then exactly one request is sent
  And it returns 1 item with id "2.49.0.1.578.0.20240319110603.082" and sample true
  When the clock reads 2026-12-03T12:01:00Z
  And County is "01"
  And MET answers with the recorded response test/fixtures/metalerts/ma-current-county99.json
  And n8n polls the trigger
  Then exactly one request is sent
  And the trigger emits nothing
  When the clock reads 2026-12-03T12:05:00Z
  And MET answers with the recorded response test/fixtures/metalerts/ma-example-en.json
  And the trigger runs in manual mode
  Then no request is sent
  And it returns 1 item with id "2.49.0.1.578.0.20240319110603.082", sample true and source.fromStore true
  When n8n polls the trigger with County 02 to 19, every 10 minutes from 2026-12-03T12:11:00Z, and MET answers each with the recorded response test/fixtures/metalerts/ma-current-county99.json
  Then 20 bodies are stored
  When the clock reads 2026-12-03T15:11:00Z
  And County is "20"
  And MET answers with the recorded response test/fixtures/metalerts/ma-current-county99.json
  And n8n polls the trigger
  Then exactly one request is sent
  And the trigger emits nothing
  And 20 bodies are stored
  And the store keeps the body of /metalerts/2.0/example.json?lang=en
  And the store does not keep the body of /metalerts/2.0/current.json?county=01&lang=en
  When the clock reads 2026-12-03T15:21:00Z
  And County is "21"
  And MET answers with a 429
  And n8n polls the trigger
  Then exactly one request is sent
  And the poll raises the API error "MET Norway is limiting requests from this n8n instance" with failure cause rate-limited
  When the clock reads 2026-12-03T15:22:00Z
  And MET answers with the recorded response test/fixtures/metalerts/ma-example-en.json
  And the trigger runs in manual mode
  Then no request is sent
  And it returns 1 item with id "2.49.0.1.578.0.20240319110603.082", sample true and source.fromStore true
```

"n8n polls the trigger with County 02 to 19" works as the step of scenario 1, starting from County "02", so it makes 18 polls, the last at 15:01:00. The sample received at 12:00:00 may be asked for again from 12:10:00 (R-CA-05), so the run at 12:05:00 is answered from the store. The poll at 15:11:00 brings a 21st body. County 01, used at 12:01:00, is then the least recently used body, and the example URL's body, used at 12:05:00, stays. The last run comes in the quiet period that ends at 15:31:00.

### 3. Each scenario has a test that fails before the change

The change comes with tests that run every scenario above through the trigger, with MET's answers served by the test. Each of them fails on the code before the change and passes after it. The acceptance tests of {{h07}}, {{m26}} and {{m34}} pass unchanged.

## Recorded responses

- `test/fixtures/metalerts/ma-example-en.json`: the example alerts in English, `Last-Modified` "Thu, 03 Dec 2026 21:50:52 GMT", a `Date` of 21:50:52 and an `Expires` of 21:52:59, about two minutes later. Its first alert has the id "2.49.0.1.578.0.20240319110603.082".
- `test/fixtures/metalerts/ma-current-county99.json`: a 200 from the alert feed with an empty list of alerts, `Last-Modified` "Thu, 03 Dec 2026 21:20:00 GMT", a `Date` of 21:20:00 and an `Expires` of 21:21:09. It was recorded for `county=99` without `lang` and stands for the answer to each feed URL of the scenarios.

## Depends on

- {{h07}}: the trigger's manual runs under the store rules, with the sample from the store.
- {{m26}}: the order in which the store's limits remove bodies.
- {{m34}}: the quiet period of the trigger and its manual runs during it.

## Out of scope

- The limits of the store, the order of R-CA-12 and the place of CAP files in it stay as {{h03}} and {{m26}} left them.
- The MET Norway Weather node already counts each body it serves from the store as used and is not changed.
- A manual run that is refused, with no stored body, serves nothing and changes no `usedAt`.

## References

- `docs/specification.md` section 6 (Stored responses and repeat requests), section 9 (Errors) and section 10 (Weather alert trigger).
- `docs/requirements.md`: R-CA-05, R-CA-06, R-CA-11, R-CA-12, R-ER-13, R-TR-07 and R-TR-08.
