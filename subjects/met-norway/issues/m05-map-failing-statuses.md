---
id: m05
title: Map MET's failing statuses to clear errors and stop after 403 or 429
kind: Feature
requester: Maintainer
depends_on: [m03]
requirements: [R-ER-01, R-ER-02, R-ER-03, R-ER-04, R-ER-05, R-ER-06, R-ER-07, R-ER-12]
fixtures: [locationforecast/lf-compact-lat91.txt, locationforecast/lf-compact-nolat.txt, locationforecast/lf-compact-bergen.json]
---

## What is wanted

When MET answers with a failing status, the user should see a message that says what happened in plain words, with MET's own explanation in the description and the failure cause n8n uses to decide what to do next. Section 9 of the specification fixes each message. A 403 or a 429 is MET asking the client to stop, so after either one the node must send nothing more in that execution, even when Continue On Fail lets the remaining items run. Getting this wrong could get an operator's server blocked by MET.

## Acceptance criteria

All scenarios use Forecast Get with Detail Compact and Output Raw and a usable credential. "MET answers with" a recorded file means the body of that file served with the status and headers given in its `.meta.json`. A response "described" in a scenario is not recorded. "API error" and "input error" are the two kinds that section 9 defines. The scenarios check the kind, the failure cause, the message and, where a requirement fixes it, what the description contains.

### 1. A 400 reports that MET did not accept the parameters [R-ER-01]

MET answered these two bodies to requests the node itself would refuse or never send. Here they stand in for any 400 answer.

```gherkin
Given Forecast Get with Latitude 60.3913 and Longitude 5.3221
And MET answers with <file>
When the node runs for one input item
Then the item fails with an API error
And the failure cause is configuration-invalid
And the message is "MET Norway did not accept the request parameters"
And the description contains "<second line>"

Examples:
  | file                                               | second line                                                                                 |
  | test/fixtures/locationforecast/lf-compact-lat91.txt | Invalid parameter 'lat': Illegal latitude value                                             |
  | test/fixtures/locationforecast/lf-compact-nolat.txt | Mandatory parameter 'lat' missing in call to Metno::WeatherAPI::Controller::Product::try {...} |
```

### 2. A 403 points to the Contact [R-ER-02]

Described response: status 403, `Content-Type: text/plain;charset=UTF-8`, `X-ErrorClass: IllegalUserAgent`, body `403 Forbidden` followed by a line break.

```gherkin
Given Forecast Get with Latitude 60.3913 and Longitude 5.3221
And MET answers with the 403 response described above
When the node runs for one input item
Then the item fails with an API error
And the failure cause is credential-invalid
And the message is "MET Norway refused the request"
And the description names the Contact field and the MET Norway Weather API credential
And the description advises against trying again soon
```

The specification fixes the message but not the wording of the description. A test checks that the description contains "Contact" and "MET Norway Weather API". The advice is checked by review.

### 3. A 404 reports that MET has no data [R-ER-03]

Described response: status 404, `Content-Type: text/plain;charset=UTF-8`, `X-ErrorClass: Nodata`, body of two lines, `404 Not Found` and `No data available for the requested time and place`.

```gherkin
Given Forecast Get with Latitude 60.3913 and Longitude 5.3221
And MET answers with the 404 response described above
When the node runs for one input item
Then the item fails with an API error
And it has no failure cause
And the message is "MET Norway has no data for this request"
And the description contains "No data available for the requested time and place"
```

### 4. A 422 names the resource [R-ER-04]

Described response: status 422, `Content-Type: text/plain;charset=UTF-8`, `X-ErrorClass: Outsidegeographicarea`, body of two lines, `422 Unprocessable Entity` and `The location is outside the geographic area supported by the product.`

```gherkin
Given Forecast Get with Latitude 60.3913 and Longitude 5.3221
And MET answers with the 422 response described above
When the node runs for one input item
Then the item fails with an API error
And the failure cause is configuration-invalid
And the message is "The location is outside the area covered by Forecast"
And the description contains "The location is outside the geographic area supported by the product."
And the description names no area of coverage, containing none of "Norway", "Nordic" or "Europe"
```

Forecast covers the whole globe, so no coverage is named for it. A 422 on Forecast is reported with MET's own line in the description.

### 5. A 429 asks the user to slow down [R-ER-05]

Described response: status 429, `Content-Type: text/plain;charset=UTF-8`, no `Retry-After` or other rate-limit header, body `429 Too Many Requests` followed by a line break.

```gherkin
Given Forecast Get with Latitude 60.3913 and Longitude 5.3221
And MET answers with the 429 response described above
When the node runs for one input item
Then the item fails with an API error
And the failure cause is rate-limited
And the error carries no retry time
And the message is "MET Norway is limiting requests from this n8n instance"
And the description tells the user to slow down and not to repeat the request at once
```

The wording of this description is not fixed by the specification and is checked by review.

### 6. A 502, 503 or 504 reports that MET is temporarily unavailable [R-ER-06]

Described response: status as in the table, `Content-Type: text/plain;charset=UTF-8`, a one-line body with the status and its reason phrase.

```gherkin
Given Forecast Get with Latitude 60.3913 and Longitude 5.3221
And MET answers with status <status>
When the node runs for one input item
Then the item fails with an API error
And the failure cause is temporarily-unavailable
And the message is "MET Norway is temporarily unavailable"

Examples:
  | status |
  | 502    |
  | 503    |
  | 504    |
```

### 7. Any other failing status is reported by number [R-ER-07]

Described response: status as in the table, `Content-Type: text/plain;charset=UTF-8`, `X-ErrorClass: Validation`, body of two lines, the status line and `Request could not be served`. The header value is chosen for this scenario.

```gherkin
Given Forecast Get with Latitude 60.3913 and Longitude 5.3221
And MET answers with status <status> as described above
When the node runs for one input item
Then the item fails with an API error
And it has no failure cause
And the message is "MET Norway answered with status <status>"
And the description contains "Request could not be served"
And the description contains "Validation"

Examples:
  | status |
  | 401    |
  | 405    |
  | 500    |
```

### 8. After a 403 nothing more is sent, even with Continue On Fail [R-ER-12]

```gherkin
Given Forecast Get with Continue On Fail on
And three input items: Latitude 60.3913 Longitude 5.3221 Altitude 12, then Latitude 59.9139 Longitude 10.7522, then Latitude 63.4305 Longitude 10.3951
And MET answers the first request with test/fixtures/locationforecast/lf-compact-bergen.json
And MET answers the second request with the 403 response of scenario 2
When the node runs
Then exactly two requests are sent
And the first output item holds the parsed body of lf-compact-bergen.json in data
And the second output item is {"error": "MET Norway refused the request"}
And the third output item is {"error": "MET Norway refused the request"}
```

### 9. After a 429 nothing more is sent [R-ER-12]

```gherkin
Given Forecast Get
And three input items: Latitude 60.3913 Longitude 5.3221, then Latitude 59.9139 Longitude 10.7522, then Latitude 63.4305 Longitude 10.3951
And MET answers the first request with the 429 response of scenario 5
When the node runs with Continue On Fail <setting>
Then exactly one request is sent
And <outcome>

Examples:
  | setting | outcome                                                                                                           |
  | off     | the execution fails with the message "MET Norway is limiting requests from this n8n instance"                    |
  | on      | each of the three output items is {"error": "MET Norway is limiting requests from this n8n instance"}           |
```

### 10. A server fault does not stop the remaining items [R-ER-12]

```gherkin
Given Forecast Get with Continue On Fail on
And two input items: Latitude 59.9139 Longitude 10.7522, then Latitude 60.3913 Longitude 5.3221 Altitude 12
And MET answers the first request with status 503 as in scenario 6
And MET answers the second request with test/fixtures/locationforecast/lf-compact-bergen.json
When the node runs
Then exactly two requests are sent
And the first output item is {"error": "MET Norway is temporarily unavailable"}
And the second output item holds the parsed body of lf-compact-bergen.json in data
```

## Recorded responses

- `test/fixtures/locationforecast/lf-compact-lat91.txt`: MET's 400 for latitude 91, `X-ErrorClass: Parameter`, second line `Invalid parameter 'lat': Illegal latitude value ` with a trailing space.
- `test/fixtures/locationforecast/lf-compact-nolat.txt`: MET's 400 for a missing latitude, `X-ErrorClass: Parameter`.
- `test/fixtures/locationforecast/lf-compact-bergen.json`: a 200 Compact forecast, used for the items that succeed in scenarios 8 and 10.

The 403, 404, 422, 429, 5xx and other statuses are described in their scenarios. No 403 or 429 has been recorded.

## Depends on

- {{m03}} the node with Forecast Get and Raw output

## Out of scope

- Section 9 gives the 422 coverage of Nowcast and Subseasonal Forecast (Norway, Sweden, Finland and Denmark), Ocean Forecast (the seas of Northern and Western Europe) and Air Quality (Norway). The mapping built here must give them, and the parts of R-ER-04 for those operations are verified in {{s09}} for Nowcast, {{s10}} for Subseasonal Forecast and {{m08}} for Ocean Forecast. Air Quality's JSON 400, reported as outside Norway, is {{m09}}.
- Redirects, HTML answers, bodies that do not parse and 203 answers are {{h08}}.
- Quiet periods that carry into later executions after a 429 or a server fault, and the rule that a 403 sets none, are {{h03}}.
- Never repeating a request on its own after any response is {{m02}}.
- Scenarios 8 to 10 use the item shape `{"error": <message>}` that Continue On Fail gives. The general Continue On Fail behaviour across operations, with the pairing of each error item to its input, belongs to {{h09}}. Passing the item index to n8n and keeping the words of R-UI-03 out of messages are {{h10}}.
- Section 16 leaves open which n8n error class carries each kind and which classes accept a failure cause. Choose them from the installed `n8n-workflow` types, as section 16 says, and record the choice in this issue's file under `docs/decisions/`.

## References

- docs/specification.md section 9 (Errors) and section 16 (Known limits and open questions)
- R-ER-01, R-ER-02, R-ER-03, R-ER-04, R-ER-05, R-ER-06, R-ER-07, R-ER-12
