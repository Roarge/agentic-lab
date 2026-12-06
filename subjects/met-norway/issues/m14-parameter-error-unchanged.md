---
id: m14
title: An error raised while reading a parameter loses its description
kind: Bug
requester: Maintainer
depends_on: [m12]
requirements: []
also_verifies: [R-ER-11]
fixtures: [locationforecast/lf-compact-bergen.json]
---

## What is wanted

With Continue On Fail off, an error that n8n raises while the node reads a parameter no longer reaches n8n as it was raised. An expression that cannot be resolved makes `getNodeParameter` throw n8n's `ExpressionError`, which carries a description and a context that n8n's error panel shows. Since {{m12}}, the parameters of every resource are read inside the part of `execute` that turns a refused value into an error item. Its `catch`, at lines 1092 to 1098 of `nodes/MetNorwayWeather/MetNorwayWeather.node.ts`, passes every error to `refusalOf`, at lines 67 to 72. `refusalOf` keeps a `NodeOperationError` as it is and builds a new `NodeOperationError` from the message of any other error, and with Continue On Fail off that new error is thrown. `ExpressionError` is not a `NodeOperationError`, so only its message survives. Its class, description, context, cause and stack are lost.

Before {{m12}} the error from `getNodeParameter` left `execute` unchanged, and {{m12}} asked that nothing change with Continue On Fail off. With Continue On Fail off the node should throw the error it caught, unchanged. `refusalOf` is then needed only to build the error item under Continue On Fail.

## Acceptance criteria

All scenarios use a usable credential and Output Simplified. "MET answers with" a recorded file means the body of that file served with the status and headers given in its `.meta.json`. "Paired with input item n" means that the output item's paired item points to input index n, counting from 0. "The expression error" is an `ExpressionError` from `n8n-workflow`, made with the message "invalid syntax", the description "The expression for Latitude could not be resolved" and the option `parameter` set to "latitude", which n8n-workflow keeps in the error's context.

### 1. With Continue On Fail off, the error reaches n8n as it was raised [R-ER-11]

```gherkin
Scenario: An expression error from Latitude stops the node unchanged
  Given Continue On Fail off
  And a MET Norway Weather node with Resource "Forecast", Operation "Get" and Detail "Compact"
  And reading Latitude for input item 0 throws the expression error
  When the node runs for one input item
  Then no request is sent
  And the node stops with the very object that reading Latitude threw
  And that error's class is ExpressionError, its description is "The expression for Latitude could not be resolved" and its context's parameter is "latitude"
```

### 2. Under Continue On Fail, the error gives an error item [R-ER-11]

```gherkin
Scenario: The expression error of the first item gives an error item and the second still runs
  Given Continue On Fail on
  And a MET Norway Weather node with Resource "Forecast", Operation "Get" and Detail "Compact"
  And two input items, the first whose Latitude throws the expression error when it is read, and the second with Latitude 60.3913, Longitude 5.3221 and Altitude 12
  And MET answers the request of the second item with test/fixtures/locationforecast/lf-compact-bergen.json
  When the node runs
  Then exactly one request is sent, for the second input item
  And the first output item is exactly {"error": "invalid syntax"}, paired with input item 0
  And the remaining output items are the simplified items of lf-compact-bergen.json, each paired with input item 1
```

### 3. Each scenario has a test

The change comes with tests that run both scenarios above through the node, with MET's answers served by the test. The test of scenario 1 fails on the code before the change and passes after it. The test of scenario 2 passes before the change and after it.

## Recorded responses

- `test/fixtures/locationforecast/lf-compact-bergen.json`: the compact forecast for Bergen, request `lat=60.3913&lon=5.3221&altitude=12`.

## Depends on

- {{m12}}: values refused before a request give an error item under Continue On Fail.

## Out of scope

- The node's own refusals, such as a Latitude of 91, are already thrown unchanged with Continue On Fail off. Their messages and classes stay as they are.
- Errors from MET's answers, after the request, are handled as before.

## References

- docs/specification.md section 9 (Errors).
- docs/requirements.md: R-ER-11.
