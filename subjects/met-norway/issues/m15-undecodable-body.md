---
id: m15
title: A body that cannot be decoded stops the node under Continue On Fail
kind: Bug
requester: Maintainer
depends_on: [m13]
requirements: []
also_verifies: [R-ER-09, R-ER-11]
fixtures: [metalerts/ma-current-en.json, metalerts/ma-current-en-marine.json]
---

## What is wanted

A 200 whose body is not empty but cannot be decoded stops the node, with Continue On Fail on or off. `decode` in `nodes/MetNorwayWeather/transport.ts` hands a gzip or deflate body to `inflate`, and `DecompressionStream` throws a `TypeError` with an empty message when the bytes are corrupt or the stream is cut off part way. A deflate body is tried in the zlib format and then in the raw format, and both attempts fail the same way. Nothing in `request` catches the error, and the request is made outside the part of `execute` that turns a failure into an error item, so the whole execution stops with an empty message.

R-ER-09 asks that a 200 cut off part way fail as an API error with failure cause `temporarily-unavailable` and the message "MET Norway sent a response that could not be read". The node already gives that error, through `unreadableResponseError`, for a body that decodes but is not valid JSON. A body that cannot be decoded is unreadable in the same sense and should give the same error, and under Continue On Fail an error item paired with its input item.

## Acceptance criteria

All scenarios use a usable credential and Output Simplified. "MET answers with" a recorded file means the body of that file served with the status and headers given in its `.meta.json`. A response "described" in a scenario is not recorded. "Paired with input item n" means that the output item's paired item points to input index n, counting from 0. "The unreadable answer" is an API error with failure cause `temporarily-unavailable` and the message "MET Norway sent a response that could not be read".

The bodies of the examples:

- corrupt gzip: the ten bytes `1f 8b 08 00 00 00 00 00 00 03`, a gzip header, followed by 64 bytes of `ff`.
- gzip cut off: `test/fixtures/metalerts/ma-current-en-marine.json` compressed with gzip, of which only the first 500 bytes are sent.
- corrupt deflate: the two bytes `78 9c`, a zlib header, followed by 64 bytes of `ff`.

### 1. With Continue On Fail off, the node stops with the unreadable answer [R-ER-09]

```gherkin
Scenario Outline: A body that cannot be decoded is unreadable
  Given Continue On Fail off
  And a MET Norway Weather node with Resource "Weather Alert", Operation "Get Many", Language "en" and Geographic Domain "marine"
  And MET answers with status 200, content-type "application/json", content-encoding "<encoding>" and the <body> body
  When the node runs for one input item
  Then exactly one request is sent
  And the node stops with the unreadable answer

  Examples:
    | body            | encoding |
    | corrupt gzip    | gzip     |
    | gzip cut off    | gzip     |
    | corrupt deflate | deflate  |
```

The responses are described.

### 2. Under Continue On Fail, the body gives an error item [R-ER-09, R-ER-11]

```gherkin
Scenario Outline: The first item's body cannot be decoded and the second item still runs
  Given Continue On Fail on
  And a MET Norway Weather node with Resource "Weather Alert" and Operation "Get Many"
  And two input items, the first with Language "en" and Geographic Domain "marine", and the second with Language "en" alone
  And MET answers the request of the first item with status 200, content-type "application/json", content-encoding "<encoding>" and the <body> body
  And MET answers the request of the second item with test/fixtures/metalerts/ma-current-en.json
  When the node runs
  Then exactly two requests are sent, one for each input item
  And the first output item is exactly {"error": "MET Norway sent a response that could not be read"}, paired with input item 0
  And the remaining output items are the simplified items of ma-current-en.json, each paired with input item 1

  Examples:
    | body            | encoding |
    | corrupt gzip    | gzip     |
    | gzip cut off    | gzip     |
    | corrupt deflate | deflate  |
```

The answer to the first item is described. `ma-current-en.json` holds 37 alerts.

### 3. Each scenario has a test that fails before the change

The change comes with tests that run every row of both scenarios above through the node, with MET's answers served by the test. Each of them fails on the code before the change and passes after it.

## Recorded responses

- `test/fixtures/metalerts/ma-current-en.json`: 37 alerts in English, request `lang=en`. It answers the second item of scenario 2.
- `test/fixtures/metalerts/ma-current-en-marine.json`: 29 marine alerts in English, request `lang=en&geographicDomain=marine`. Its JSON, compressed with gzip and cut off after 500 bytes, is the body of the "gzip cut off" rows. Node's `gzipSync` with its defaults compresses the whole of it to 5013 bytes, the content-length MET sent with it.

## Depends on

- {{m13}}: an empty body is passed on and never decoded.

## Out of scope

- A body with an encoding the node does not support is not part of this issue.
- A failing status whose body cannot be decoded is not part of this issue.

## References

- docs/specification.md section 9 (Errors).
- docs/requirements.md: R-ER-09 and R-ER-11.
