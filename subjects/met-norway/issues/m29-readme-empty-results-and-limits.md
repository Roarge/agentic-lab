---
id: m29
title: README passages on empty results, sun events and the store's limits
kind: Documentation
requester: Maintainer
depends_on: [x02, m25]
requirements: []
also_verifies: [R-DOC-03, R-DOC-07, R-OC-02, R-SM-03, R-CA-12, R-CA-13]
fixtures: [oceanforecast/of-complete-inland.json]
---

## What is wanted

Three passages of `README.md` leave out or misstate what the node does.

The part on empty results, under "Empty results and stored data", says that in Simplified and in Selected Fields output a response with no features or time steps gives no items. One such response does not. MET answers an Ocean Forecast for a point on land with a 200 whose `properties.meta.error` is set and whose `timeseries` is empty, as `test/fixtures/oceanforecast/of-complete-inland.json` shows. In Simplified and Selected Fields output the node fails that item with the input error "There is no ocean forecast for this location", from `oceanInlandError` in `nodes/MetNorwayWeather/ocean.ts`, or gives an error item under Continue On Fail. R-OUT-10 makes the same exception for R-OC-02. Raw output gives one item holding MET's answer. A user who reads the README expects no items and an empty result for Always Output Data to handle, and gets a failed item.

Step 6 of the sun events example says "With Output left on Simplified, each request gives four items". Selected Fields gives four items too, as R-SM-03 asks and as the code does, since `pickFields` keeps one item for each simplified item. The step names only Simplified and Raw.

The part on pauses after errors says that "MET Norway allows this request again at <time>" is given "for a body that was not stored because it was over 512 kB or was removed under the store limits". The store has three limits, and the passage does not say which it means. A body removed to keep the store within 20 bodies and 1 MB keeps its timing, so the message follows (R-CA-12, R-CA-13). The limit of 200 URLs removes timing. Once more than 200 URLs have timing, `enforceLimits` in `nodes/MetNorwayWeather/store.ts` deletes whole entries, those without a body first and the one received longest ago first among them, and a request for such a URL is then sent even before its allowed time, with no `If-Modified-Since`. A Forecast node that ran with Latitude 60.0001 at 12:00 and then with 200 other latitudes sent a new request for Latitude 60.0001 at 12:05, as its body had gone under the limit of 20 bodies and its timing under the limit of 200 URLs, where the README leads a user to expect the message until 12:30. The README says only that the node "keeps timing data for up to 200 requests", and under "Minimum intervals" that it never asks again before `Expires`. The part "Limits of the store and of the rules", which already names manual runs that may start with an empty store, is a fitting place to say it.

Each of these should say what the node does. The headings stay as they are, since the tests of {{m25}} read the parts under "Contact", "Empty results" and the examples by their headings.

## Acceptance criteria

The criteria say what each text must state. Where a criterion gives phrases, a test can look for them, and a reviewer reads the rest. The README's text is read with blockquote marks, backticks and asterisks removed. A sentence is a run of text that ends with ". ", "? " or "! ", or at the end of the paragraph or list item, and "e.g." does not end one. Phrases are compared in any letter case. "The part on empty results" is every section whose heading contains "Empty results", and "the part on what the node does" is the section under the heading "What the node does on your behalf", its subsections included.

### 1. The part on empty results names the Ocean Forecast on land [R-OC-02, R-DOC-07]

```gherkin
Scenario: An Ocean Forecast for a point on land
  Given the README
  When a reviewer reads the part on empty results
  Then it says that an Ocean Forecast for a point on land, which MET answers with no time steps, fails the item with "There is no ocean forecast for this location" in Simplified and Selected Fields output, instead of giving no items
  And it says that Raw output gives one item holding MET's answer
  And a sentence or list item of that part contains both "Ocean Forecast" and "There is no ocean forecast for this location"
  And every sentence of the README that contains "no items" and also "features", "time steps" or "alert" contains both "Simplified" and "Selected Fields"
```

The last line is the test of {{m25}} that already passes, and a new sentence on the Ocean Forecast that contains "no items" and "time steps" must meet it as well.

### 2. The sun events example names Selected Fields [R-SM-03, R-DOC-07]

```gherkin
Scenario: Four items in Simplified and Selected Fields output
  Given the README
  When a reviewer reads the example for sun events
  Then it says that each request gives four items in Simplified and in Selected Fields output
  And it says that Raw output gives one item for each request
  And every sentence of the README that contains "four items" contains both "Simplified" and "Selected Fields"
```

A sentence such as "With Output left on Simplified, or set to Selected Fields, each request gives four items" meets the last line.

### 3. The README says which limit keeps the timing [R-CA-12, R-CA-13, R-DOC-03]

```gherkin
Scenario: A body removed and a timing removed
  Given the README
  When a reviewer reads the part on what the node does
  Then it gives "MET Norway allows this request again at <time>" for a body that was over 512 kB, or was removed to keep the store within 20 bodies and 1 MB, as its timing stays
  And the paragraph or list item that contains "allows this request again" contains "512 kB", "20 bodies" and "1 MB", and does not contain "store limits"
  And it says that the node keeps the timing of at most 200 URLs, and that a request for a URL whose timing was removed under that limit is sent again even before its allowed time
  And a sentence or list item of that part contains "200", "timing" and "again"
  And no paragraph or list item that contains "429" contains "allows this request again"
```

Only one paragraph or list item of the README contains "allows this request again" now. A test of the second line takes every such paragraph or list item.

### 4. Each scenario has a test that fails before the change

The change comes with tests that check the phrases of every scenario above. Each scenario has a test that fails on the README before the change and passes after it. The tests that exist for the README, those of {{x02}} and {{m25}}, pass after it as well.

## Recorded responses

- `test/fixtures/oceanforecast/of-complete-inland.json`: a 200 for a point on land, with `properties.meta.error` "no data at the given location" and empty `units` and `timeseries`.

## Depends on

- {{x02}}: the README.
- {{m25}}: the README's lines on held-back requests, empty results and the sun events example, and the tests that read them.

## Out of scope

- The node's code and the messages it raises stay as they are. Only what the README says of them changes.
- The order in which the limit of 200 URLs removes entries is the one {{m26}} set, and the README need not give it.
- The tests of {{x02}} look for "MET Norway allows this request again at", "Requests to MET Norway are paused until", "20" followed by "bodies" within two words, "1 MB" and "200" followed by "requests", "URLs" or "addresses" within two words, so these stay in the README.
- Other parts of the README stay as they are.

## References

- `docs/specification.md` section 6 (Stored responses and repeat requests), section 7 (Output), section 8.4 (Sun and Moon), section 8.5 (Ocean Forecast) and section 14 (README).
- `docs/requirements.md`: R-OUT-10, R-OC-02, R-SM-03, R-CA-12, R-CA-13, R-DOC-03 and R-DOC-07.
