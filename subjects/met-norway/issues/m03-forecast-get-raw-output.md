---
id: m03
title: Add the MET Norway Weather node with Forecast Get and raw output
kind: Feature
requester: Maintainer
depends_on: [m01, m02, s01, s02]
requirements: [R-FC-01, R-REQ-03, R-OUT-02, R-UI-01, R-REL-01, R-REL-02, R-REL-03]
fixtures: [locationforecast/lf-compact-bergen.json, locationforecast/lf-complete-bergen.json, locationforecast/lf-complete-tokyo.json]
---

## What is wanted

The package gets its first node, MET Norway Weather, with the resource Forecast and its operation Get. A user enters a latitude, a longitude and optionally an altitude, picks Compact or Complete under Detail, and receives MET's Locationforecast answer exactly as MET sent it. This is the smallest useful slice of the node and the base every other operation builds on, so the request it sends, the names of Resource and Operation, and a package that passes n8n's strict lint all need to be right from the start.

## Acceptance criteria

All scenarios assume a MET Norway Weather API credential whose Contact is usable under {{m01}}. "MET answers with" a recorded file means the body of that file served with the status and headers given in its `.meta.json`.

### 1. Compact is requested by default [R-FC-01, R-REQ-03]

```gherkin
Given the MET Norway Weather node with Resource "Forecast" and Operation "Get"
And Detail left at its default
And Latitude 60.3913, Longitude 5.3221 and Altitude 12
And Output set to Raw
When the node runs for one input item
Then exactly one request is sent
And it is a GET to https://api.met.no/weatherapi/locationforecast/2.0/compact
And its query parameters are exactly lat=60.3913, lon=5.3221 and altitude=12, in any order
```

### 2. Complete is requested when chosen [R-FC-01, R-REQ-03]

```gherkin
Given the MET Norway Weather node with Resource "Forecast" and Operation "Get"
And Detail set to Complete
And Latitude 60.3913, Longitude 5.3221 and Altitude 12
And Output set to Raw
When the node runs for one input item
Then exactly one request is sent
And it is a GET to https://api.met.no/weatherapi/locationforecast/2.0/complete
And its query parameters are exactly lat=60.3913, lon=5.3221 and altitude=12, in any order
```

### 3. No altitude parameter when Altitude is empty [R-FC-01, R-REQ-03]

```gherkin
Given the MET Norway Weather node with Resource "Forecast" and Operation "Get"
And Detail set to Complete
And Latitude 35.6762, Longitude 139.6503 and Altitude left empty
And Output set to Raw
When the node runs for one input item
Then exactly one request is sent
And it is a GET to https://api.met.no/weatherapi/locationforecast/2.0/complete
And its query parameters are exactly lat=35.6762 and lon=139.6503, in any order
And no altitude parameter is sent, not even an empty one
```

### 4. Raw output gives MET's body unchanged [R-OUT-02]

```gherkin
Given Forecast Get with Detail Compact, Latitude 60.3913, Longitude 5.3221, Altitude 12 and Output Raw
And MET answers with test/fixtures/locationforecast/lf-compact-bergen.json
When the node runs for one input item
Then the node outputs exactly one item
And the item has exactly two top-level fields, data and source
And data deep-equals the parsed JSON of lf-compact-bergen.json
And data.properties.timeseries holds 83 time steps, the first with time "2026-12-03T21:00:00Z"
And source is an object
```

### 5. Raw output gives one item per request [R-OUT-02]

```gherkin
Given Forecast Get with Detail Complete and Output Raw
And two input items, the first with Latitude 60.3913, Longitude 5.3221 and Altitude 12, the second with Latitude 35.6762 and Longitude 139.6503
And MET answers the first request with test/fixtures/locationforecast/lf-complete-bergen.json
And MET answers the second request with test/fixtures/locationforecast/lf-complete-tokyo.json
When the node runs
Then exactly two requests are sent
And the node outputs exactly two items, in input order
And the data of the first item deep-equals the parsed JSON of lf-complete-bergen.json, with 84 time steps
And the data of the second item deep-equals the parsed JSON of lf-complete-tokyo.json, with 90 time steps
```

### 6. Resource and Operation follow n8n's standard settings [R-UI-01]

```gherkin
Given the description of the MET Norway Weather node
When its parameters are read
Then it has a parameter with display name "Resource", name "resource" and noDataExpression true
And that parameter offers the option "Forecast" with value "forecast"
And it has a parameter with display name "Operation", name "operation" and noDataExpression true, shown when Resource is "forecast"
And that parameter offers the option "Get" with value "get" and action "Get a forecast for a location"
```

### 7. Lint passes in strict mode [R-REL-03]

```gherkin
Given the package with the MET Norway Weather node listed in the n8n section of package.json
And n8n.strict set to true in package.json
And the lint configuration back to its default, as AGENTS.md describes for the first node
When npm run lint runs
Then it passes with no rule turned off in node or credential code
When the package is built and npx @n8n/scan-community-package runs on it
Then the scan passes
```

The specification does not say whether the scanner can check a build that is not yet published on npm. If it cannot, say so in the hand-over summary and leave that part to the first release.

### 8. No run-time dependencies [R-REL-01]

```gherkin
Given package.json after this change
When its dependencies section is read
Then it is absent or an empty object
```

### 9. No environment variables or files [R-REL-02]

```gherkin
Given the node and credential code of the package
When a reviewer reads it
Then it reads no environment variable
And it reads and writes no file
```

This last scenario is checked by review, as R-REL-02 says.

## Recorded responses

- `test/fixtures/locationforecast/lf-compact-bergen.json`: a Compact forecast for Bergen at altitude 12, 83 time steps, the Raw body of scenario 4.
- `test/fixtures/locationforecast/lf-complete-bergen.json`: a Complete forecast for the same point, 84 time steps.
- `test/fixtures/locationforecast/lf-complete-tokyo.json`: a Complete forecast for Tokyo requested without altitude, 90 time steps.

The `.meta.json` beside each holds the request path, the status 200 and the response headers.

## Depends on

- {{m01}} the MET Norway Weather API credential and the Contact check that must pass before any request
- {{m02}} the single way requests go out, with HTTPS, GET, identification, compression and spacing
- {{s01}} rounding, formatting and range checks for Latitude and Longitude, applied before the request
- {{s02}} rounding and range checks for Altitude, applied before the request

## Out of scope

- Simplified output, one item per time step, is {{m04}}. Until it lands, only Raw is required of this operation.
- Making Simplified the default of Output and offering Selected Fields across every operation is {{h09}}, as is continue on fail and pairing of output items.
- The contents of `source` are {{m10}}. Here it only has to exist.
- Error messages for MET's failing statuses are {{m05}}. Redirects, HTML answers and bodies that do not parse are {{h08}}.
- The response store and repeat requests are {{h01}}, {{h02}} and {{h03}}. The scenarios above each make a single first request.
- Rounding and refusal of coordinates and altitude are verified in {{s01}} and {{s02}}.
- The other resources and operations of section 2 come with their own issues. Each must use the display names, values and action labels that R-UI-01 and section 2 give.
- Codex files, icons and release settings are {{x03}}. Descriptions for use by AI agents are {{h10}}.

## References

- docs/specification.md section 2 (Resources, operations and requests), section 7 (Output), section 8.1 (Forecast), section 13 (Interface conventions) and section 15 (Release)
- R-FC-01, R-REQ-03, R-OUT-02, R-UI-01, R-REL-01, R-REL-02, R-REL-03
