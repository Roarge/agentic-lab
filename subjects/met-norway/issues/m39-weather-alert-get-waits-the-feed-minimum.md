---
id: m39
title: Weather Alert Get waits the 10-minute minimum of the alert feed
kind: Bug
requester: Maintainer
depends_on: [h01, h03, h04]
requirements: []
also_verifies: [R-CA-01, R-CA-03, R-CA-05, R-CA-12, R-CA-13]
fixtures: [metalerts/ma-cap-first-alert.xml, metalerts/ma-cap-first-alert.meta.json]
---

## What is wanted

R-CA-05 gives a product minimum of 10 minutes to Weather Alert Get Many and Get Examples. R-CA-03 computes the next allowed time from the receipt time, `Expires` minus `Date`, the product minimum and a floor of five minutes, where "a product without a minimum in R-CA-04 or R-CA-05 has a minimum of zero". Weather Alert Get, which asks for one CAP file, is named in neither R-CA-04 nor R-CA-05, so its minimum is zero and the next allowed time of its entry is the later of `Expires` moved to the local clock and five minutes after the receipt. The README's list under "Minimum intervals" says the same, and so does section 5 of the decision file of {{h01}}, "Product minimums".

In `execute` in `nodes/MetNorwayWeather/MetNorwayWeather.node.ts`, the branch for `capRequest` sets `minimumMs = alertMinimumMs`, the 10 minutes of the alert feed. Every CAP entry therefore gets a next allowed time of at least 10 minutes after its receipt. Served the recorded `ma-cap-first-alert` at 21:51:00, whose `Date` is 21:51:00 and whose `Expires` is 21:58:12, the entry holds the next allowed time 22:01:00, where R-CA-03 gives 21:58:12.

A stored CAP file is served whatever its timing (R-CA-10), so the difference shows once its body has left the store. The store keeps at most 20 bodies and removes CAP files last (R-CA-12), and a removed body keeps its timing (R-CA-13). After 20 more CAP files had pushed out the body of the first one, a request for the first at 21:59:00 sent nothing and failed with "MET Norway allows this request again at 2026-12-03T22:01:00Z".

Weather Alert Get should take no product minimum:

- The next allowed time of a Weather Alert Get entry is computed by R-CA-03 with a product minimum of zero.
- Get Many, Get Examples and the alert trigger keep the 10 minutes of R-CA-05 and R-TR-08, and every other product keeps its minimum.

## Acceptance criteria

All scenarios use a usable credential and one MET Norway Weather node whose static data is kept from one run to the next. Each run has Continue On Fail off. A Weather Alert Get node uses Resource "Weather Alert", Operation "Get" and Output "Raw", and each input item gives its value of Alert ID or URL. The first id is `2.49.0.1.578.0.261203220000.0847_1_0`, the alert of the recorded CAP file. "MET answers with the recorded response ma-cap-first-alert" means the body of `ma-cap-first-alert.xml` served with the status 200 and the headers of `ma-cap-first-alert.meta.json`, whose `Date` is "Thu, 03 Dec 2026 21:51:00 GMT" and whose `Expires` is "Thu, 03 Dec 2026 21:58:12 GMT". The body names the alert of the first id. The node does not compare the two, and this issue does not ask it to.

"N bodies are stored" counts the entries of the node's store whose body is kept. An input error is a `NodeOperationError`, and "fails with an input error whose message is" checks its message only. Times in messages are written as in the specification's examples, such as `2026-12-03T21:58:12Z`.

### 1. The entry of a CAP file has no product minimum [R-CA-01, R-CA-03, R-CA-05]

```gherkin
Scenario: The next allowed time of a CAP file follows its Expires
  Given the clock reads 2026-12-03T21:51:00Z
  And a Weather Alert Get node with an empty store
  When it runs with the first id
  And MET answers with the recorded response ma-cap-first-alert
  Then exactly one request is sent
  And the node's workflow static data holds one entry, for the URL "https://api.met.no/weatherapi/metalerts/2.0/current?cap=2.49.0.1.578.0.261203220000.0847_1_0"
  And the entry holds the next allowed time 2026-12-03T21:58:12Z
```

`Expires` minus `Date` is 7 minutes 12 seconds, later than the floor of five minutes. On the code before the change the entry holds the next allowed time 2026-12-03T22:01:00Z.

### 2. A CAP file whose body was removed may be asked for again at that time [R-CA-03, R-CA-05, R-CA-12, R-CA-13]

```gherkin
Scenario: A CAP file is asked for again after its body has left the store
  Given a Weather Alert Get node with an empty store
  When it runs at 2026-12-03T21:51:00Z with the first id
  And MET answers with the recorded response ma-cap-first-alert
  And it runs at 2026-12-03T21:52:00Z with 20 input items, the ids 2.49.0.1.578.0.261203220000.0847_2_0 to 2.49.0.1.578.0.261203220000.0847_2_19
  And MET answers each request with the recorded response ma-cap-first-alert
  Then 21 requests have been sent and 20 bodies are stored
  And the entry of the first id holds no body
  When it runs at 2026-12-03T21:57:00Z with the first id
  Then no request is sent
  And the item fails with an input error whose message is "MET Norway allows this request again at 2026-12-03T21:58:12Z"
  When it runs at 2026-12-03T21:59:00Z with the first id
  And MET answers with the recorded response ma-cap-first-alert
  Then exactly one request is sent, with no If-Modified-Since header
  And the node outputs one item whose source.fromStore is false
```

Every stored body is a CAP file, so the least recently used goes, the body of the first id. Its entry keeps its timing. On the code before the change the run at 21:57:00 fails with "MET Norway allows this request again at 2026-12-03T22:01:00Z", and the run at 21:59:00 sends no request and fails with the same message.

### 3. Each scenario has a test that fails before the change

The change comes with tests that run both scenarios above through the node, with MET's answers served by the test. Each of them fails on the code before the change and passes after it. The acceptance tests of {{h01}}, {{h03}} and {{h04}} pass unchanged, among them the 10 minutes of Get Many in {{h01}} and the CAP file that outlives older Forecast bodies in {{h03}}.

## Recorded responses

- `test/fixtures/metalerts/ma-cap-first-alert.xml`: the CAP file for the alert `2.49.0.1.578.0.261203220000.0847_1_0`, 5,213 bytes uncompressed.
- `test/fixtures/metalerts/ma-cap-first-alert.meta.json`: request `/metalerts/2.0/current?cap=2.49.0.1.578.0.261203220000.0847_1_0`, status 200, `Date` "Thu, 03 Dec 2026 21:51:00 GMT", `Expires` "Thu, 03 Dec 2026 21:58:12 GMT", `Last-Modified` "Thu, 03 Dec 2026 21:40:31 GMT", gzip-compressed.

## Depends on

- {{h01}}: the store and the next allowed time of R-CA-03 to R-CA-05.
- {{h03}}: the limits of the store and the timing kept without a body.
- {{h04}}: Weather Alert Get and its stored CAP files.

## Out of scope

- A stored CAP file is still served whatever its `Expires`, as R-CA-10 asks, and is never asked for with `If-Modified-Since`.
- The 10-minute minimum of Get Many, Get Examples and the alert trigger, the Forecast minimum of R-CA-04 and the hold after a 502, 503 or 504 are not changed.
- The order in which the store removes bodies and timing is not changed.

## References

- `docs/specification.md` section 6 (Stored responses and repeat requests).
- `docs/requirements.md`: R-CA-01, R-CA-03, R-CA-05, R-CA-10, R-CA-12 and R-CA-13.
