---
id: h08
title: Handle documentation redirects, HTML, unreadable bodies and 203
kind: Bug
requester: User
depends_on: [m02, m05]
requirements: [R-REQ-06, R-ER-08, R-ER-09, R-ER-10]
fixtures: [locationforecast/lf-unknown-endpoint.body, locationforecast/lf-compact-bergen.json]
---

## What is wanted

I fetch a forecast with the MET Norway Weather node every half hour and pass it on to a dashboard. During MET's service disruption in November 2026 one run stopped with a bare JSON parsing message that said nothing about MET, and I lost time looking for the fault in my own workflow. Another time MET answered with a redirect to its documentation page and the node handed me HTML where I expected a forecast. I expected the node to tell me in plain words when MET's answer cannot be read or when MET does not recognise the request, to follow only redirects that stay inside MET's weather API, and to warn me when MET marks a product version as deprecated or in beta.

## Acceptance criteria

All scenarios use Forecast Get with Detail Compact, Latitude 60.3913, Longitude 5.3221, Altitude 12, Output Raw and a usable credential, for one input item. The first request therefore goes to `https://api.met.no/weatherapi/locationforecast/2.0/compact` with that query. "MET answers with" a recorded file means the body of that file served with the status and headers given in its `.meta.json`. A response "described" in a scenario is not recorded.

### 1. A redirect to MET's documentation is not followed [R-REQ-06, R-ER-08]

```gherkin
Given MET answers the first request with test/fixtures/locationforecast/lf-unknown-endpoint.body
And that response has status 302, an empty body and Location "https://api.met.no/weatherapi/locationforecast/2.0/documentation"
When the node runs
Then exactly one request is sent
And the item fails with an input error
And the failure cause is configuration-invalid
And the message is "MET Norway does not recognise the request path"
And the description advises updating the package
```

The wording of the description is not fixed by the specification and is checked by review.

### 2. Redirects that leave the weather API or point at documentation are not followed [R-REQ-06, R-ER-08]

Described response: status 302, empty body, `Location` as in the table.

```gherkin
Given MET answers the first request with a 302 whose Location is "<location>"
When the node runs
Then exactly one request is sent
And the item fails with an input error
And the failure cause is configuration-invalid
And the message is "MET Norway does not recognise the request path"

Examples:
  | location                                                                  |
  | https://api.met.no/weatherapi/nowcast/2.0/documentation                   |
  | https://docs.api.met.no/doc/locationforecast/datamodel.html               |
  | https://api.met.no/doc/TermsOfService                                     |
  | http://api.met.no/weatherapi/locationforecast/2.0/compact?lat=60.3913&lon=5.3221&altitude=12 |
```

### 3. A redirect inside the weather API is followed [R-REQ-06]

Described first response: status 302, empty body, `Location: https://api.met.no/weatherapi/locationforecast/2.0/compact?altitude=12&lat=60.3913&lon=5.3221`.

```gherkin
Given MET answers the first request with the 302 described above
And MET answers a GET to the Location address with test/fixtures/locationforecast/lf-compact-bergen.json
When the node runs
Then exactly two requests are sent, both with the GET method
And the second goes to https://api.met.no/weatherapi/locationforecast/2.0/compact?altitude=12&lat=60.3913&lon=5.3221
And the node outputs one item whose data deep-equals the parsed JSON of lf-compact-bergen.json
```

### 4. At most three redirects are followed for one request [R-REQ-06]

Described responses: every request is answered with status 302 and an empty body. The `Location` of the answer to request k is `https://api.met.no/weatherapi/locationforecast/2.0/compact?lat=60.3913&lon=5.3221&altitude=12&step=k`, an address under the weather API that is not documentation.

```gherkin
Given MET answers every request with a 302 as described above
When the node runs
Then exactly four requests are sent, the first request and three followed redirects
And no fifth request is sent
And the item fails with an input error
And the failure cause is configuration-invalid
And the message is "MET Norway does not recognise the request path"
```

A redirect beyond the third is reported exactly as a refused redirect is, although its target here is an address the node would otherwise follow.

### 5. An HTML answer is not accepted as data [R-ER-08]

Described response: status 200, `Content-Type: text/html; charset=utf-8`, body `<!DOCTYPE html><html><head><title>Locationforecast</title></head><body></body></html>`.

```gherkin
Given MET answers the first request with the HTML response described above
When the node runs
Then exactly one request is sent
And the item fails with an input error
And the failure cause is configuration-invalid
And the message is "MET Norway does not recognise the request path"
```

The HTML rule applies only to a response with a successful status. A failing status with an HTML body is reported by the status mapping.

Described response: status 503, `Content-Type: text/html; charset=utf-8`, body `<!DOCTYPE html><html><head><title>503 Service Unavailable</title></head><body></body></html>`.

```gherkin
Given MET answers the first request with the 503 HTML response described above
When the node runs
Then exactly one request is sent
And the item fails with an API error
And the failure cause is temporarily-unavailable
And the message is "MET Norway is temporarily unavailable"
```

### 6. A truncated body fails as unreadable [R-ER-09]

Described response: status as in the table, `Content-Type: application/json`, and as body the first 4096 bytes of `test/fixtures/locationforecast/lf-compact-bergen.json`, which cut the JSON off part way.

```gherkin
Given MET answers the first request with status <status> and the truncated body described above
When the node runs
Then exactly one request is sent
And the item fails with an API error
And the failure cause is temporarily-unavailable
And the message is "MET Norway sent a response that could not be read"

Examples:
  | status |
  | 200    |
  | 203    |
```

### 7. A 203 gives its data with a warning [R-ER-10]

Described response: status 203 with the body and the other headers of `test/fixtures/locationforecast/lf-compact-bergen.json` and its `.meta.json`.

```gherkin
Given MET answers the first request with the 203 response described above
When the node runs
Then the node outputs one item and does not fail
And its data deep-equals the parsed JSON of lf-compact-bergen.json
And its source.warning is "MET Norway marks this product version as deprecated or in beta."
```

## Recorded responses

- `test/fixtures/locationforecast/lf-unknown-endpoint.body`: MET's real answer to an unknown Locationforecast path, an empty body whose `.meta.json` gives status 302 and `location: https://api.met.no/weatherapi/locationforecast/2.0/documentation`.
- `test/fixtures/locationforecast/lf-compact-bergen.json`: a complete Compact forecast, used as the followed target in scenario 3, cut short in scenario 6 and served as a 203 in scenario 7.

The other responses are described in their scenarios. No 203 and no truncated body has been recorded.

## Depends on

- {{m02}} the single way requests go out, which decides whether a redirect is followed
- {{m05}} the mapping of MET's failing statuses, including the status message that other unfollowed responses get

## Out of scope

- An empty 200 or 203 body, or a 204, is not unreadable. It gives no items, which is {{h09}}.
- A CAP body with no `alert` element fails under R-ER-09 once Weather Alert Get exists ({{h04}}). A Tide body without its heading or data rows counts as unreadable under R-TD-05 ({{h05}}).
- An unreadable or 203 body and the store: only a 200 or 203 that parses replaces a stored entry, and no `If-Modified-Since` is sent for a URL stored with status 203. Both are {{h01}} and {{h02}}.
- `source.warning` on simplified items follows the same rule. It is checked here on Raw output because simplified output is not a prerequisite of this issue.
- The rest of `source` is {{m10}}.
- The status messages for failing statuses, which a failing answer with an HTML body receives, are verified in {{m05}}.

## References

- docs/specification.md section 4 (Requests, redirects) and section 9 (Errors)
- R-REQ-06, R-ER-08, R-ER-09, R-ER-10
