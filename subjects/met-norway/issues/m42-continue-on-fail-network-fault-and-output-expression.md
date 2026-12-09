---
id: m42
title: Continue On Fail misses network faults and Output or Fields errors
kind: Bug
requester: Maintainer
depends_on: [m38, m14, h03]
requirements: []
also_verifies: [R-ER-11, R-OUT-12, R-CA-14, R-REQ-05]
fixtures: [locationforecast/lf-compact-bergen.json, nowcast/nc-complete-bergen.json, sunrise/sr-sun-bergen-winter.json, metalerts/ma-current-en-marine.json]
---

## What is wanted

R-ER-11 says that with Continue On Fail set, every operation outputs an item `{ "error": <message> }` paired with the failing input item and continues with the next input item. R-OUT-12 pairs every output item, error items included, with the input item it came from. Since {{m14}} and {{m38}}, the MET Norway Weather node gives that item for a value refused before a request, for an expression that fails while the parameters that build the request are read, for every failing status and for an answer it cannot read. Two failures still leave `execute` in `nodes/MetNorwayWeather/MetNorwayWeather.node.ts` with Continue On Fail on, so the input items after them never run.

- A request that fails on the network, with no answer from MET, such as a connection reset. The request rejects, and `execute` throws the failure at line 1328 whatever Continue On Fail says.
- An expression in Output or in Fields that n8n cannot resolve. Both are read at lines 1029 to 1031, before the `try` statement that turns a failure of the other parameters into an error item, so the `ExpressionError` that `getNodeParameter` raises leaves `execute` as it was raised.

With Continue On Fail on and two Forecast input items for different points, a connection reset on the first request ended the run with "socket hang up" after one request, and the second point was never asked for. An `ExpressionError` from Fields on the first input item ended the run with no request at all.

The node should cover both failures as it covers the others:

- With Continue On Fail on, a request that fails on the network gives exactly one item `{ "error": <message> }` for its input item, paired with that item, where `<message>` is the message the same input item fails with when Continue On Fail is off. The node then goes on with the next input item.
- A later input item of the same run whose normalised URL is that of a request that failed on the network sends no request (R-CA-14, R-REQ-05). It gives exactly one item of the form `{ "error": <message> }`, paired with it.
- With Continue On Fail on, an `ExpressionError` raised while Output or Fields is read gives exactly one item `{ "error": <message> }` for its input item, with the message of that error, paired with that item, and no request is sent for it. The node then goes on with the next input item.
- With Continue On Fail off, both failures still stop the run as they do now, with the error raised and no further request.

## Acceptance criteria

All scenarios use a usable credential and two input items. "MET answers with" a recorded file means the body of that file served with the status and headers given in its `.meta.json`. MET's answers are given to the requests in the order they are sent. "Paired with input item N" means that the output item's paired item points to input index N, counting from 0.

"Fails on the network" means that the HTTP helper n8n gives the node rejects that request with an `Error` whose message is "socket hang up" and whose `code` is "ECONNRESET", before any answer.

"What the first input item alone gives with Continue On Fail off" is the result of a separate run of the node, with fresh static data, the same settings, only the first input item and Continue On Fail off, in which its request fails on the network. "The output for input item 0 is what the first input item alone gives with Continue On Fail off" checks the output items paired with input item 0 against that run. When that run fails, they must be exactly one item `{"error": <message>}`, with the message of that failure. When it does not fail, they must be the items it outputs.

"The expression error" is an `ExpressionError` from `n8n-workflow`, made with the message "invalid syntax", the description "The expression could not be resolved" and the option `parameter` set to the name of the parameter being read, `output` or `fields`.

### 1. A request that fails on the network [R-ER-11, R-OUT-12]

```gherkin
Scenario Outline: The second input item runs after the first request fails on the network
  Given a MET Norway Weather node with Resource "<resource>", Operation "<operation>", Output "Simplified" and Continue On Fail set
  When the node runs with two input items, the first with <first input> and the second with <second input>
  And the first request fails on the network and MET answers the second with the recorded response <good answer>
  Then exactly 2 requests are sent
  And the output for input item 0 is what the first input item alone gives with Continue On Fail off
  And <count> output items follow, the simplified items of <good answer>, each paired with input item 1

  Examples:
    | resource      | operation      | first input                                                            | second input                                                           | good answer          | count |
    | Forecast      | Get            | Latitude 59.9139, Longitude 10.7522                                    | Latitude 60.3913, Longitude 5.3221, Altitude 12                        | lf-compact-bergen    | 83    |
    | Nowcast       | Get            | Latitude 59.9139, Longitude 10.7522                                    | Latitude 60.3913, Longitude 5.3221                                     | nc-complete-bergen   | 23    |
    | Sun and Moon  | Get Sun Events | Latitude 60.3913, Longitude 5.3221, Date "2026-12-05", Offset "+01:00" | Latitude 60.3913, Longitude 5.3221, Date "2026-12-04", Offset "+01:00" | sr-sun-bergen-winter | 4     |
    | Weather Alert | Get Many       | Language "en", County "46"                                             | Language "en", Geographic Domain "marine"                              | ma-current-en-marine | 29    |
```

The two input items of each row ask for different URLs, so the second sends a request of its own. On the code before the change, every row sends one request and the run fails with "socket hang up".

### 2. A second input item for the same URL sends no request [R-ER-11, R-CA-14, R-REQ-05]

```gherkin
Scenario: No request is sent again for the URL whose request failed on the network
  Given a MET Norway Weather node with Resource "Forecast", Operation "Get", Output "Simplified" and Continue On Fail set
  When the node runs with two input items, the first with Latitude 60.3913, Longitude 5.3221, Altitude 12 and the second with Latitude 60.3913, Longitude 5.3221, Altitude 12
  And the first request fails on the network and MET answers the second with the recorded response lf-compact-bergen
  Then exactly 1 request is sent
  And the output for input item 0 is what the first input item alone gives with Continue On Fail off
  And exactly 1 output item follows, holding only the key "error" with a text value, paired with input item 1
```

MET would answer a second request with `lf-compact-bergen.json`, so the step that counts the requests fails by its count and not for want of an answer. The message of the second item is not fixed here. On the code before the change, the run fails with "socket hang up" after one request.

### 3. An expression in Fields that cannot be resolved [R-ER-11, R-OUT-12]

```gherkin
Scenario: The expression error from Fields gives an error item and the second input item still runs
  Given Continue On Fail on
  And a MET Norway Weather node with Resource "Forecast", Operation "Get", Detail "Compact" and Output "Selected Fields"
  And two input items, the first with Latitude 59.9139 and Longitude 10.7522 and a Fields that throws the expression error when it is read, and the second with Latitude 60.3913, Longitude 5.3221, Altitude 12 and Fields "air_temperature"
  And MET answers the request of the second item with test/fixtures/locationforecast/lf-compact-bergen.json
  When the node runs
  Then exactly one request is sent, for the second input item
  And the first output item is exactly {"error": "invalid syntax"}, paired with input item 0
  And 83 output items follow, each with exactly the keys "air_temperature" and "source", each paired with input item 1
```

On the code before the change, the run fails with the expression error and sends no request.

### 4. An expression in Output that cannot be resolved [R-ER-11, R-OUT-12]

```gherkin
Scenario: The expression error from Output gives an error item and the second input item still runs
  Given Continue On Fail on
  And a MET Norway Weather node with Resource "Forecast", Operation "Get" and Detail "Compact"
  And two input items, the first with Latitude 59.9139 and Longitude 10.7522 and an Output that throws the expression error when it is read, and the second with Latitude 60.3913, Longitude 5.3221, Altitude 12 and Output "Simplified"
  And MET answers the request of the second item with test/fixtures/locationforecast/lf-compact-bergen.json
  When the node runs
  Then exactly one request is sent, for the second input item
  And the first output item is exactly {"error": "invalid syntax"}, paired with input item 0
  And the remaining output items are the simplified items of lf-compact-bergen.json, each paired with input item 1
```

On the code before the change, the run fails with the expression error and sends no request.

### 5. Each scenario has a test that fails before the change

The change comes with tests that run every row of the scenarios above through the node, with MET's answers and the network fault served by the test. Each of them fails on the code before the change and passes after it. The acceptance tests of {{m14}} and {{m38}} pass unchanged, and so do those of {{m02}} on a request that is sent once whatever its outcome.

## Recorded responses

- `test/fixtures/locationforecast/lf-compact-bergen.json`: request `/locationforecast/2.0/compact?lat=60.3913&lon=5.3221&altitude=12`, 83 time steps.
- `test/fixtures/nowcast/nc-complete-bergen.json`: request `/nowcast/2.0/complete?lat=60.3913&lon=5.3221`, 23 time steps.
- `test/fixtures/sunrise/sr-sun-bergen-winter.json`: request `/sunrise/3.0/sun?lat=60.3913&lon=5.3221&date=2026-12-04&offset=%2B01:00`, four events.
- `test/fixtures/metalerts/ma-current-en-marine.json`: request `/metalerts/2.0/current.json?lang=en&geographicDomain=marine`, 29 alerts.

## Depends on

- {{m38}}: Continue On Fail for the failures that come after an answer has arrived, and the comparison with a run of the first input item alone.
- {{m14}}: an error raised while a parameter is read, thrown unchanged with Continue On Fail off and turned into an error item with it on.
- {{h03}}: one request at most for input items of one run that share a normalised URL (R-CA-14).

## Out of scope

- Which message a failure on the network gives is not decided here. The scenarios take the message the node raises for it now.
- The check of the Contact before a request, which {{m12}} left outside Continue On Fail, is not part of this issue.
- What a later execution does after a request that failed on the network is not changed. No answer came, so nothing is stored for its URL.
- The alert trigger sends one request in a run and has no Continue On Fail, so it is not part of this issue.

## References

- `docs/specification.md` section 4 (Requests), section 7 (Output) and section 9 (Errors).
- `docs/requirements.md`: R-ER-11, R-OUT-12, R-CA-14 and R-REQ-05.
