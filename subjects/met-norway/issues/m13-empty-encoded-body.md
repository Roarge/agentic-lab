---
id: m13
title: A 304 or an empty body sent with gzip encoding stops the node
kind: Bug
requester: Maintainer
depends_on: [h02, h08, x01]
requirements: []
also_verifies: [R-REQ-02, R-CA-07, R-CA-08]
fixtures: [textforecast/tf-landoverview.json, textforecast/tf-landoverview.meta.json, textforecast/tf-landoverview-ims.json, textforecast/tf-landoverview-ims.meta.json]
---

## What is wanted

MET answers a conditional request with a 304 whose body is empty and whose headers still say `content-encoding: gzip`. The recorded 304 for Land Overview has exactly these headers. `decode` in `nodes/MetNorwayWeather/transport.ts` passes those 0 bytes to `inflate`, and `DecompressionStream` throws a `TypeError` with an empty message. The request is made outside the part of `execute` that turns a failure into an error item, so the whole execution stops, with Continue On Fail on or off. Revalidation therefore fails on every repeat that MET answers with 304, which is the case the store and `If-Modified-Since` exist for. A 200 with an empty body and the same header stops the node in the same way. An empty body has nothing to decode and should be passed on as empty, whatever its `content-encoding` says.

## Acceptance criteria

"MET answers with" a recorded file means the body of that file served with the status and headers given in its `.meta.json`. A response "described" in a scenario is not recorded.

### 1. MET's real 304 revalidates the stored body [R-REQ-02, R-CA-07, R-CA-08]

```gherkin
Scenario: The recorded 304 for Land Overview
  Given a MET Norway Weather node with Resource "Text Forecast", Forecast Type "Land Overview" and Output "Raw"
  And the node ran at 2026-12-03T21:51:27Z with an empty store
  And MET answered that request with test/fixtures/textforecast/tf-landoverview.json
  And the clock reads 2026-12-03T22:40:58Z
  When the node runs again with the same parameters
  Then one request is sent, with the header If-Modified-Since "Thu, 03 Dec 2026 21:09:08 GMT"
  When MET answers with status 304, an empty body and the response headers of test/fixtures/textforecast/tf-landoverview-ims.meta.json, content-encoding "gzip" included
  Then the node outputs one item and does not fail
  And the item's data has the same content as tf-landoverview.json
  And the item's source.fromStore is true
  And the item's source.fetchedAt is "2026-12-03T21:51:27Z"
  And the item's source.revalidatedAt is "2026-12-03T22:40:58Z"
  And the item's source.lastModified is "2026-12-03T21:09:08Z"
  And the store entry for the URL holds the next allowed time 2026-12-03T22:46:42Z
```

The first answer was received at 21:51:27 with `Date` 21:51:26 and `Expires` 21:57:12, so its next allowed time is 21:57:13 and the repeat at 22:40:58 is conditional. The 304 carries `Date` 22:40:58 and `Expires` 22:46:42, which give the new next allowed time. The test serves the 304 with its recorded headers unchanged and with no bytes of body.

### 2. An empty body is never decoded [R-REQ-02]

```gherkin
Scenario Outline: An empty encoded body gives no items
  Given a MET Norway Weather node with Resource "Weather Alert", Operation "Get Many", Language "en", Geographic Domain "marine" and Output "Simplified"
  And MET answers with status 200, content-type "application/json", content-encoding "<encoding>" and an empty body
  When the node runs for one input item
  Then the node outputs no items
  And the item does not fail

  Examples:
    | encoding |
    | gzip     |
    | deflate  |
```

The response is described. An empty body already gives no items for Weather Alert Get Many when it carries no `content-encoding`.

### 3. Each scenario has a test that fails before the change

The change comes with tests that run each scenario above through the node, with MET's answers served by the test. Each of them fails on the code before the change and passes after it.

## Recorded responses

- `test/fixtures/textforecast/tf-landoverview.json`: MET's Land Overview, 200, received at 21:51:27 UTC with `Last-Modified` "Thu, 03 Dec 2026 21:09:08 GMT", `Expires` 21:57:12 and `Date` 21:51:26, as its `.meta.json` gives them.
- `test/fixtures/textforecast/tf-landoverview-ims.json`: MET's 304 to the repeat of that request sent with `If-Modified-Since: Thu, 03 Dec 2026 21:09:08 GMT` at 22:40:58 UTC. The body is empty. Its `.meta.json` gives the headers, among them `content-encoding: gzip`, `Expires` "Thu, 03 Dec 2026 22:46:42 GMT" and `Date` "Thu, 03 Dec 2026 22:40:58 GMT".

## Depends on

- {{h02}}: serving repeats from the store and revalidating with `If-Modified-Since`.
- {{h08}}: the reading of bodies that do not parse, which `decode` sits before.
- {{x01}}: the Text Forecast operation.

## Out of scope

- A body with bytes that do not inflate is not part of this issue. Such a body counts as unreadable under R-ER-09.
- Continue On Fail for answers from MET on every operation, and 204 answers, belong to {{h09}}.

## References

- docs/specification.md section 6 (Stored responses and repeat requests).
- docs/requirements.md: R-REQ-02, R-CA-07 and R-CA-08.
