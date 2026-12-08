---
id: m37
title: Alert trigger sends If-Modified-Since for a sample it no longer holds
kind: Bug
requester: Maintainer
depends_on: [h07, m20, m26]
requirements: []
also_verifies: [R-TR-07, R-TR-08, R-CA-07, R-CA-08, R-CA-14, R-CA-12, R-CA-06]
fixtures: [metalerts/ma-example-en.json, metalerts/ma-current-county99.json]
---

## What is wanted

R-CA-07 sends `If-Modified-Since` for a URL with a stored body, after its next allowed time, and R-CA-08 answers a 304 to it with that stored body, marked as from the store. R-TR-08 puts the manual runs of the MET Norway Weather Alert Trigger under R-CA-01 to R-CA-14, and R-TR-07 has a manual run return the first alert of `example.json` with `sample: true`.

The limits of R-CA-12 can remove the body of the example URL and keep its timing, as R-CA-13 asks. The entry then keeps its `Last-Modified` with no body to go with it. In `execute` in `nodes/MetNorwayWeather/MetNorwayWeather.node.ts`, the MET Norway Weather node sends `If-Modified-Since` only when the entry still holds its body, so a URL whose body was removed is asked for in full and a 304 never reaches an entry without a body.

`manualSample` in `nodes/MetNorwayWeatherAlertTrigger/MetNorwayWeatherAlertTrigger.node.ts` does not look at the body. Once the next allowed time has passed it sends the stored `Last-Modified` as `If-Modified-Since` whether the body is kept or not. MET answers an unchanged example with a 304, and the trigger then has nothing to serve. In a trigger whose store was filled by one manual run with Language "en" and polls with County 01 to 20, the next manual run sent `If-Modified-Since` "Thu, 03 Dec 2026 21:50:52 GMT" for the example URL, whose body had been removed. A 304 to it made the run fail with "The answer from MET Norway has no list of alerts" in place of returning the sample. The 304 had also moved the entry's next allowed time, so every manual run in the 10 minutes after it was refused with "MET Norway allows this request again at <time>". No sample could be had until a later run asked again and MET answered with a full body.

The trigger's store reaches the limit of 20 bodies when its settings change, since the entry of each feed URL stays after a change of Language or a filter, and the limits of `storeResponse` in `nodes/MetNorwayWeather/store.ts` apply to it as to the MET Norway Weather node.

A manual run should send `If-Modified-Since` only for an example URL whose body is still stored:

- When the entry of the example URL has no body, the manual run sends its request without `If-Modified-Since`, so MET answers with the full example and the run returns its first alert with `sample: true` and `source.fromStore` false. That answer is stored as any 200 is (R-CA-11).
- One manual run sends at most one request (R-CA-14). Asking again after a 304 is not a way to get the body.
- When the body is kept, nothing changes. The run after the next allowed time sends the stored `Last-Modified`, unless the entry has status 203 (R-CA-09), and a 304 returns the stored sample marked as from the store (R-CA-08).
- A manual run still moves neither the stored ids nor the time of the last poll (R-TR-07).

## Acceptance criteria

All scenarios use a usable credential and one MET Norway Weather Alert Trigger whose static data is kept from one run to the next, failed or not. "MET answers with" a recorded file means the body of that file served with the status and headers given in its `.meta.json`. Include Alerts Active at Start is off in every scenario.

The trigger with Language "en" asks for `/metalerts/2.0/example.json?lang=en` in manual mode, whatever its County. With County "01" it polls `/metalerts/2.0/current.json?county=01&lang=en`, and likewise for every other county. "County is" a value sets the trigger's County parameter to that value for the runs after it.

"n8n polls the trigger with County 01 to 20, every 10 minutes from" a time means 20 polls in turn. The first is at that time with County "01", and each one after it is 10 minutes after the one before, with the next county written with two digits, up to County "20". MET answers each with the recorded file the step names. Each of these polls sends exactly one request, raises nothing and emits nothing.

"MET answers a request with If-Modified-Since with a 304, and any other request with" a recorded file means that, for each request of the runs after it, MET answers with the 304 of the table below when the request carries an `If-Modified-Since` header, and with that recorded file otherwise.

"Exactly one request is sent" checks the number of requests of the last run, and "no request is sent" checks that it sent none. "The request carries no If-Modified-Since" checks that the one request of the last run has no `If-Modified-Since` header, and "the request carries If-Modified-Since" a value checks that it has exactly one, equal to that value. For a manual run, "returns 1 item with id" and a value checks what `poll` returns in manual mode, with the fields named after it, and checks that the run raised nothing.

"N bodies are stored" counts the entries of the store in the trigger's static data whose body is kept. "The store keeps the body of" a path and query means that the entry whose normalised URL is `https://api.met.no/weatherapi` followed by that path and query holds a body. "Does not keep the body of" a path and query means that the store has no such entry or that its body is not kept.

The answer of this table is described and not recorded. It has only the headers it names and `content-length`:

| answer | status | headers | body |
|---|---|---|---|
| a 304 | 304 | a `Date` equal to the clock and an `Expires` one minute later | empty |

### 1. A manual run after the sample's body was removed returns the sample [R-TR-07, R-TR-08, R-CA-07, R-CA-08, R-CA-14, R-CA-12, R-CA-06]

```gherkin
Scenario: A manual run asks for the example in full once its body has been removed
  Given a MET Norway Weather Alert Trigger with Language "en" and an empty store
  And the clock reads 2026-12-03T12:00:00Z
  And MET answers with the recorded response test/fixtures/metalerts/ma-example-en.json
  When the trigger runs in manual mode
  Then exactly one request is sent
  And it returns 1 item with id "2.49.0.1.578.0.20240319110603.082" and sample true
  When n8n polls the trigger with County 01 to 20, every 10 minutes from 2026-12-03T12:10:00Z, and MET answers each with the recorded response test/fixtures/metalerts/ma-current-county99.json
  Then 20 bodies are stored
  And the store does not keep the body of /metalerts/2.0/example.json?lang=en
  And the store keeps the body of /metalerts/2.0/current.json?county=01&lang=en
  When the clock reads 2026-12-03T15:40:00Z
  And MET answers a request with If-Modified-Since with a 304, and any other request with the recorded response test/fixtures/metalerts/ma-example-en.json
  And the trigger runs in manual mode
  Then exactly one request is sent
  And the request carries no If-Modified-Since
  And it returns 1 item with id "2.49.0.1.578.0.20240319110603.082", sample true and source.fromStore false
  And the store keeps the body of /metalerts/2.0/example.json?lang=en
  When the clock reads 2026-12-03T15:45:00Z
  And the trigger runs in manual mode
  Then no request is sent
  And it returns 1 item with id "2.49.0.1.578.0.20240319110603.082", sample true and source.fromStore true
  When the clock reads 2026-12-03T15:51:00Z
  And the trigger runs in manual mode
  Then exactly one request is sent
  And the request carries If-Modified-Since "Thu, 03 Dec 2026 21:50:52 GMT"
  And it returns 1 item with id "2.49.0.1.578.0.20240319110603.082", sample true and source.fromStore true
```

The sample received at 12:00:00 is the least recently used body when the poll at 15:20:00 brings a 21st body, so its body goes and its timing stays, with the next allowed time 12:10:00. The run at 15:40:00 is long past that time. Without its body the entry holds nothing a 304 could return, so the run asks without `If-Modified-Since`, MET answers with the full example, and the body is stored again with the next allowed time 15:50:00 (R-CA-05). The run at 15:45:00 is answered from the store. The run at 15:51:00 finds the body kept, asks with its `Last-Modified`, and the 304 returns the stored sample.

### 2. The scenario has a test that fails before the change

The change comes with a test that runs the scenario above through the trigger, with MET's answers served by the test. It fails on the code before the change and passes after it. The acceptance tests of {{h07}}, {{m20}} and {{m26}} pass unchanged.

## Recorded responses

- `test/fixtures/metalerts/ma-example-en.json`: the example alerts in English, `Last-Modified` "Thu, 03 Dec 2026 21:50:52 GMT", a `Date` of 21:50:52 and an `Expires` of 21:52:59, about two minutes later. Its first alert has the id "2.49.0.1.578.0.20240319110603.082".
- `test/fixtures/metalerts/ma-current-county99.json`: a 200 from the alert feed with an empty list of alerts, `Last-Modified` "Thu, 03 Dec 2026 21:20:00 GMT", a `Date` of 21:20:00 and an `Expires` of 21:21:09. It was recorded for `county=99` without `lang` and stands for the answer to each feed URL of the scenario.

## Depends on

- {{h07}}: the trigger's manual runs under the store rules, with the sample from the store and its revalidation.
- {{m20}}: the store entry of each feed URL of the trigger.
- {{m26}}: the order in which the store's limits remove bodies.

## Out of scope

- A poll of a feed URL whose body was removed also sends `If-Modified-Since`. A 304 to it emits nothing and keeps the stored ids, as R-TR-05 asks, so the poll is not changed.
- The MET Norway Weather node already asks without `If-Modified-Since` when the body is gone and is not changed.
- The limits of the store and the order of R-CA-12 stay as {{h03}} and {{m26}} left them. Whether a sample served from the store counts as use is the subject of {{m36}}, and the scenario above holds either way, as no sample is served from the store before the body is removed.

## References

- `docs/specification.md` section 6 (Stored responses and repeat requests) and section 10 (Weather alert trigger).
- `docs/requirements.md`: R-CA-05, R-CA-07, R-CA-08, R-CA-09, R-CA-11, R-CA-12, R-CA-13, R-CA-14, R-TR-05, R-TR-07 and R-TR-08.
