---
id: s11
title: Keep the requests for several input items at least 200 ms apart
kind: Bug
requester: User
depends_on: [m02, m03]
requirements: []
also_verifies: [R-REQ-04]
fixtures: [locationforecast/lf-complete-bergen.json, locationforecast/lf-complete-tokyo.json, locationforecast/lf-compact-bergen.json]
---

## What is wanted

I run Forecast Get for a list of places, one input item for each. The specification says that the requests of one execution go out one at a time, with at least 200 ms between the start of one and the start of the next, which keeps one node at a quarter of MET's limit of 20 requests a second. With several input items that is not what happens. Each request still waits for the answer to the one before it, but it starts as soon as that answer is in, so when MET answers quickly the requests for my places follow one another with next to no gap. I expected the 200 ms to hold between every two requests of the execution, whichever input item each belongs to, and a single item to be sent without any wait.

## Acceptance criteria

All scenarios assume a MET Norway Weather API credential whose Contact is usable. They run on a clock the test controls, starting at 0 ms. "MET answers with" a recorded file means the body of that file served with the status and headers given in its `.meta.json`.

### 1. The second item's request waits for the spacing when the first answer comes at once [R-REQ-04]

```gherkin
Scenario: Two input items and a quick first answer
  Given the MET Norway Weather node with Resource "Forecast" and Operation "Get"
  And Detail set to Complete and Output set to Raw
  And two input items, the first with Latitude 60.3913, Longitude 5.3221 and Altitude 12, the second with Latitude 35.6762 and Longitude 139.6503
  And MET answers the first request with test/fixtures/locationforecast/lf-complete-bergen.json 0 ms after it starts
  And MET answers the second request with test/fixtures/locationforecast/lf-complete-tokyo.json 0 ms after it starts
  When the node runs
  Then exactly two requests are sent
  And the first request starts at 0 ms
  And the second request starts no earlier than 200 ms after the first started
  And the node outputs exactly two items, in input order
  And the data of the first item deep-equals the parsed JSON of lf-complete-bergen.json
  And the data of the second item deep-equals the parsed JSON of lf-complete-tokyo.json
```

### 2. The requests of two input items never overlap [R-REQ-04]

```gherkin
Scenario: A slow first answer holds the second request back
  Given the MET Norway Weather node with Resource "Forecast" and Operation "Get"
  And Detail set to Complete and Output set to Raw
  And two input items, the first with Latitude 60.3913, Longitude 5.3221 and Altitude 12, the second with Latitude 35.6762 and Longitude 139.6503
  And MET answers the first request with test/fixtures/locationforecast/lf-complete-bergen.json 700 ms after it starts
  And MET answers the second request with test/fixtures/locationforecast/lf-complete-tokyo.json 0 ms after it starts
  When the node runs
  Then exactly two requests are sent
  And the second request starts no earlier than 700 ms
  And at no moment are two requests waiting for an answer
```

### 3. One input item still sends exactly one request, at once [R-REQ-04]

```gherkin
Scenario: A single item is not held back
  Given the MET Norway Weather node with Resource "Forecast" and Operation "Get"
  And Detail left at its default and Output set to Raw
  And one input item with Latitude 60.3913, Longitude 5.3221 and Altitude 12
  And MET answers with test/fixtures/locationforecast/lf-compact-bergen.json 0 ms after the request starts
  When the node runs
  Then exactly one request is sent
  And it starts at 0 ms
  And the node outputs exactly one item, whose data deep-equals the parsed JSON of lf-compact-bergen.json
```

## Recorded responses

- `test/fixtures/locationforecast/lf-complete-bergen.json`: a Complete forecast for Bergen at altitude 12, 84 time steps.
- `test/fixtures/locationforecast/lf-complete-tokyo.json`: a Complete forecast for Tokyo requested without altitude, 90 time steps.
- `test/fixtures/locationforecast/lf-compact-bergen.json`: a Compact forecast for Bergen at altitude 12, 83 time steps.

The `.meta.json` beside each holds the request path, the status 200 and the response headers. The times at which MET answers are part of each scenario and not of the recordings.

## Depends on

- {{m02}}: the single way requests go out, which keeps them one at a time and at least 200 ms apart.
- {{m03}}: the MET Norway Weather node with Forecast Get, which sends one request for each input item.

## Out of scope

- Retries. The node never sends a request again on its own, as {{m02}} provides, and nothing here touches that.
- The response store, repeat requests and one request per URL in an execution belong to {{h01}}, {{h02}} and {{h03}}. The two items in these scenarios ask for different URLs.
- What the node does with a failing status for an earlier item belongs to {{m05}}.
- Spacing between executions or between two nodes. The specification asks for none.

## References

- docs/specification.md section 4, Requests.
- docs/requirements.md: R-REQ-04.
