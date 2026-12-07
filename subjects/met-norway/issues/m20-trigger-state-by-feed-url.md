---
id: m20
title: Key the alert trigger's state by feed URL
kind: Bug
requester: Maintainer
depends_on: [h01, h02, h06, h07]
requirements: []
also_verifies: [R-TR-05, R-CA-07, R-TR-04, R-TR-03, R-CA-01, R-CA-03, R-CA-09]
fixtures: [metalerts/ma-current-en-marine.json, metalerts/ma-current-en.json, metalerts/ma-current-nofilter.json, metalerts/ma-current-nofilter-ims.json]
---

## What is wanted

The MET Norway Weather Alert Trigger keeps one `feedLastModified` and one `seenAlerts` in its static data, whatever feed URL it polls. `poll` in `nodes/MetNorwayWeatherAlertTrigger/MetNorwayWeatherAlertTrigger.node.ts` builds the URL from Language and the filters on every poll. It then sends `If-Modified-Since` with the `Last-Modified` of the last answer from any URL, and compares the ids of the answer with every id it has stored so far.

After a change of Language or of a filter, the next poll goes wrong in two ways.

- The request to the new URL carries the `Last-Modified` of the old one. MET answers 304 when the new feed has not changed since that time, the trigger takes the 304 as no new alerts, and it goes on sending the same value until the new feed changes. The recorded answers show when that happens. A filtered feed answers with a `Last-Modified` equal to its `Date`, such as 21:19:39 in `ma-current-en-marine.json`. The unfiltered feed and the feed with only `lang` answer with an earlier one: 21:18:33 against a `Date` of 21:19:30 in `ma-current-nofilter.json`, and 21:50:00 against 21:50:44 in `ma-current-en.json`. A move from a filtered feed to a wider one therefore sends a time later than the wider feed's own whenever the wider feed has not changed since the filtered answer.
- The ids stored under the old settings decide what is new under the new ones. A move from Geographic Domain "Marine" to "Any" emits every alert of the wider feed that the marine feed did not hold, 26 of the 37 in `ma-current-en.json`, as if all of them were new. With Include Alerts Active at Start on, the same poll gives those 26 and leaves out the 11 alerts in force that the marine feed held.

Going back to the old settings later sends the `Last-Modified` of the other feed again.

The trigger also waits only the 10 minutes of R-TR-02 before the next poll and ignores the `Expires` of the feed's answer. And after a 203 it sends `If-Modified-Since` on the next poll.

R-TR-05 asks the trigger to keep an entry as R-CA-01 describes for its feed URL, which is one entry for each normalised request URL, and to send `If-Modified-Since` as R-CA-07 describes, with the stored `Last-Modified` of that URL only. R-CA-03 gives the entry its next allowed time from `Expires`, the 10-minute minimum and the five-minute floor, whichever is latest, and R-CA-09 rules out `If-Modified-Since` for a URL stored with status 203. The ids that decide what is new should belong to the feed they came from in the same way, so that the first poll of a feed URL the trigger holds no ids for stores them and emits nothing, or emits all of them with Include Alerts Active at Start on, as R-TR-04 has it. The time of the last request stays one for the whole trigger, as R-TR-02 has it.

n8n keeps a node's static data when the node's settings change, as far as a reading of n8n's source shows. Its documentation does not say so. Every scenario that changes a setting states in a Given that the static data was kept, so none of them depends on that reading.

## Acceptance criteria

All scenarios use a usable credential. Language is given by its value, such as "en", and Geographic Domain by the name of its option, such as "Marine" or "Any". "MET answers with" a recorded file means the body of that file served with the status and headers given in its `.meta.json`. A setting changed between two polls is changed on the same trigger, and the static data of the earlier polls is there for the later ones. Each earlier poll that a Given step names sent exactly one request and raised nothing.

### 1. The first poll after a change of filter sends no If-Modified-Since [R-TR-05, R-CA-07]

```gherkin
Scenario: From the marine feed to every alert
  Given a MET Norway Weather Alert Trigger with Language "en", Geographic Domain "Marine" and Include Alerts Active at Start off
  And its first poll at 2026-12-03T21:19:39Z was answered with test/fixtures/metalerts/ma-current-en-marine.json
  And its Geographic Domain was then changed to "Any", and its static data was kept
  And the clock reads 2026-12-03T21:50:44Z
  And MET answers with the recorded response test/fixtures/metalerts/ma-current-en.json
  When n8n polls the trigger
  Then exactly one request is sent, to "https://api.met.no/weatherapi/metalerts/2.0/current.json" with the query lang=en
  And the request carries no If-Modified-Since header
```

### 2. The first poll of a new feed is a first poll [R-TR-04, R-TR-03]

```gherkin
Scenario Outline: The ids of another feed do not count
  Given a MET Norway Weather Alert Trigger with Language "en", Geographic Domain "Marine" and Include Alerts Active at Start <include>
  And its first poll at 2026-12-03T21:19:39Z was answered with test/fixtures/metalerts/ma-current-en-marine.json
  And its Geographic Domain was then changed to "Any", and its static data was kept
  And the clock reads 2026-12-03T21:50:44Z
  And MET answers with the recorded response test/fixtures/metalerts/ma-current-en.json
  When n8n polls the trigger
  Then the trigger emits <count> items
  And their ids are <ids>

  Examples:
    | include | count | ids                                                   |
    | off     | 0     | none                                                  |
    | on      | 37    | exactly the ids of test/fixtures/metalerts/ma-current-en.json |
```

Ids are compared as sets. "Emits 0 items" means that the poll gives no output and raises nothing.

### 3. Each feed keeps its own Last-Modified and ids [R-TR-05, R-CA-01]

```gherkin
Scenario: Back to the marine feed
  Given a MET Norway Weather Alert Trigger with Language "en", Geographic Domain "Marine" and Include Alerts Active at Start off
  And its first poll at 2026-12-03T21:19:39Z was answered with test/fixtures/metalerts/ma-current-en-marine.json
  And its Geographic Domain was then changed to "Any", its static data was kept, and its poll at 2026-12-03T21:50:44Z was answered with test/fixtures/metalerts/ma-current-en.json
  And its Geographic Domain was then changed back to "Marine", and its static data was kept
  And the clock reads 2026-12-03T22:01:00Z
  And MET answers with status 200, content type "application/json;charset=UTF-8", Last-Modified "Thu, 03 Dec 2026 22:01:00 GMT" and the body of test/fixtures/metalerts/ma-current-en-marine.json
  When n8n polls the trigger
  Then exactly one request is sent, with the query geographicDomain=marine and lang=en
  And the request carries If-Modified-Since "Thu, 03 Dec 2026 21:19:39 GMT"
  And the trigger emits nothing and raises nothing
```

The answer at 22:01 is described and not recorded.

### 4. The feed is not asked again before its Expires [R-CA-03]

```gherkin
Scenario: An answer that expires after 30 minutes
  Given a MET Norway Weather Alert Trigger with Language "en" and Geographic Domain "Marine"
  And the clock reads 2026-12-03T21:19:39Z
  And MET answers with status 200, content type "application/json;charset=UTF-8", Date "Thu, 03 Dec 2026 21:19:39 GMT", Expires "Thu, 03 Dec 2026 21:49:39 GMT", Last-Modified "Thu, 03 Dec 2026 21:19:39 GMT" and the body of test/fixtures/metalerts/ma-current-en-marine.json
  When n8n polls the trigger
  Then exactly one request is sent
  When the clock reads 2026-12-03T21:30:00Z
  And n8n polls the trigger
  Then no request is sent
  And the trigger emits nothing and raises nothing
  When the clock reads 2026-12-03T21:49:40Z
  And n8n polls the trigger
  Then exactly one request is sent, carrying If-Modified-Since "Thu, 03 Dec 2026 21:19:39 GMT"
```

The answer is described and not recorded. Its next allowed time is 21:49:39, the receipt time plus `Expires` minus `Date`, which is later than the 10-minute minimum at 21:29:39. MET's answer to the third request is not checked.

### 5. No If-Modified-Since after a 203 [R-CA-09]

```gherkin
Scenario: A deprecated or beta answer
  Given a MET Norway Weather Alert Trigger with Language "no" and Include Alerts Active at Start off
  And the clock reads 2026-12-03T21:19:31Z
  And MET answers with status 203 and the body and the other headers of test/fixtures/metalerts/ma-current-nofilter.json and its .meta.json, with Last-Modified "Thu, 03 Dec 2026 21:18:33 GMT"
  When n8n polls the trigger
  Then exactly one request is sent
  When the clock reads 2026-12-03T21:51:53Z
  And MET answers with the recorded response test/fixtures/metalerts/ma-current-nofilter-ims.json
  And n8n polls the trigger
  Then the request carries no If-Modified-Since header
  And the trigger emits exactly the 24 items whose ids are not in test/fixtures/metalerts/ma-current-nofilter.json
```

The 203 is described and not recorded.

### 6. Each scenario has a test that fails before the change

The change comes with tests that run every scenario above through the trigger, with MET's answers served by the test. Each of them fails on the code before the change and passes after it.

## Recorded responses

- `test/fixtures/metalerts/ma-current-en-marine.json`: request `/metalerts/2.0/current.json?lang=en&geographicDomain=marine` at 21:19:39 UTC, 29 alerts, with `Last-Modified` and `Date` both "Thu, 03 Dec 2026 21:19:39 GMT".
- `test/fixtures/metalerts/ma-current-en.json`: request `/metalerts/2.0/current.json?lang=en` at 21:50:44 UTC, 37 alerts, with `Last-Modified` "Thu, 03 Dec 2026 21:50:00 GMT" and `Date` "Thu, 03 Dec 2026 21:50:44 GMT". 11 of its ids are among those of `ma-current-en-marine.json`.
- `test/fixtures/metalerts/ma-current-nofilter.json`: the feed without filters at 21:19:31 UTC, 31 alerts, with `Last-Modified` "Thu, 03 Dec 2026 21:18:33 GMT" and `Date` "Thu, 03 Dec 2026 21:19:30 GMT". It was recorded without `lang` and stands for the answer to `lang=no`, as in {{h07}}.
- `test/fixtures/metalerts/ma-current-nofilter-ims.json`: the conditional repeat at 21:51:53 UTC, 37 alerts, 24 of them with ids not in `ma-current-nofilter.json`.

## Depends on

- {{h01}}: the store entry of a request URL and its next allowed time.
- {{h02}}: conditional requests and the rule for a URL stored with status 203.
- {{h06}}: the trigger, its 10-minute floor, its stored ids and its first poll.
- {{h07}}: the trigger's conditional polls.

## Out of scope

- What a 304 does to the last-seen time of the stored ids is {{m21}}.
- How a poll or a manual run answers an HTML page, a redirect or a body that is not JSON is {{m22}}.
- The 10-minute floor of R-TR-02 stays one for the whole trigger, so a poll within 10 minutes of the last request sends nothing, also after a change of settings.
- How long the entry and the ids of a feed URL the trigger no longer polls are kept, beyond the 7 days of R-TR-03, is not part of this issue.
- A trigger that is deactivated and activated again with the same settings behaves as it does now.
- Manual runs and the stored answer of `example.json` stay as they are.

## References

- docs/specification.md section 6 (stored responses) and section 10 (Weather alert trigger).
- docs/requirements.md: R-TR-02, R-TR-03, R-TR-04, R-TR-05, R-CA-01, R-CA-03, R-CA-07 and R-CA-09.
