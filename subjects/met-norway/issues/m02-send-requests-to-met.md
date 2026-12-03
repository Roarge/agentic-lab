---
id: m02
title: Send every request to MET Norway by GET over HTTPS, one at a time
kind: Feature
requester: Maintainer
depends_on: [s04]
requirements: [R-REQ-01, R-REQ-02, R-REQ-04, R-REQ-05]
fixtures: [locationforecast/lf-compact-bergen.json, locationforecast/lf-compact-bergen.meta.json, tidalwater/tw-harbor-oslo.txt, tidalwater/tw-harbor-oslo.meta.json]
---

## What is wanted

MET's terms set the ground rules for every client: HTTPS only, no HEAD, support for gzip, staying well below 20 requests a second and backing off at once when refused. Every request the node makes must go to `https://api.met.no/weatherapi/` by GET, carry `Accept-Encoding: gzip, deflate` and the User-Agent built from the Contact, and its body must be read correctly whether MET compressed it or not, since Tidalwater answers uncompressed. Within one execution the node sends requests one at a time with at least 200 ms between the start of one and the start of the next, which keeps a single node at a quarter of MET's limit. Whatever comes back, a failing status or a broken connection included, the node never sends the same request again on its own. Retrying is left to the n8n settings a user chooses.

## Acceptance criteria

The Contact in these scenarios is `https://vaerlogg.no/kontakt`. Scenarios that involve time run on a clock the test controls, starting at 0 ms.

### 1. A request is one GET over HTTPS with the agreed headers [R-REQ-01, R-REQ-02]

```gherkin
Scenario: The recorded Bergen forecast request goes out as MET expects
  Given a request for "/locationforecast/2.0/compact?lat=60.3913&lon=5.3221&altitude=12"
  And MET answers with the response recorded in test/fixtures/locationforecast/lf-compact-bergen.json and its .meta.json
  When the node sends the request
  Then exactly one request is sent
  And its method is GET
  And its URL is "https://api.met.no/weatherapi/locationforecast/2.0/compact?lat=60.3913&lon=5.3221&altitude=12"
  And it carries "Accept-Encoding: gzip, deflate"
  And it carries the User-Agent built from the Contact
  And no request with method HEAD is sent at any point
```

### 2. Every path goes to the same HTTPS base, byte for byte [R-REQ-01]

```gherkin
Scenario Outline: Paths of other products keep their encoding and go to the HTTPS base
  Given a request for "<path>"
  And MET answers with status 200, "Content-Type: application/json" and the body "{}"
  When the node sends the request
  Then exactly one request is sent, by GET
  And its URL is "https://api.met.no/weatherapi" followed by "<path>" unchanged

  Examples:
    | path                                                                     |
    | /nowcast/2.0/complete?lat=60.3913&lon=5.3221                             |
    | /metalerts/2.0/current.json?lang=en                                      |
    | /sunrise/3.0/sun?lat=60.3913&lon=5.3221&date=2026-12-04&offset=%2B01:00  |
    | /tidalwater/1.1/?harbor=bod%C3%B8                                        |
```

The answers here are described and not recorded. In the last two rows `%2B` and `%C3%B8` must reach MET as written, not encoded a second time.

### 3. A gzip-encoded body is read [R-REQ-02]

```gherkin
Scenario: The compressed Bergen forecast is read as JSON
  Given MET answers with status 200, "Content-Type: application/json", "Content-Encoding: gzip" and a body that is the gzip compression of test/fixtures/locationforecast/lf-compact-bergen.json
  When the node sends the request and reads the body
  Then the body read is the JSON of test/fixtures/locationforecast/lf-compact-bergen.json
  And its "geometry.coordinates" is [5.3221, 60.3913, 12]
  And its "properties.meta.updated_at" is "2026-12-03T20:29:35Z"
  And its "properties.timeseries" holds 83 entries
```

The fixture file holds the bytes after decompression. The test compresses them to build the answer, as MET sent it with `content-encoding` `gzip` according to the `.meta.json`.

### 4. An unencoded body is read [R-REQ-02]

```gherkin
Scenario: The uncompressed Oslo tide table is read as text
  Given MET answers with status 200, the content-type recorded in test/fixtures/tidalwater/tw-harbor-oslo.meta.json, no Content-Encoding and the body of test/fixtures/tidalwater/tw-harbor-oslo.txt
  When the node sends the request and reads the body
  Then the text read is identical to the fixture file, 57936 bytes long
  And its first line is " MET - PROGNOSER" with the leading space kept
```

### 5. Requests in one execution start at least 200 ms apart [R-REQ-04]

```gherkin
Scenario: Three quick answers still leave the spacing in place
  Given one execution asks for three different requests at 0 ms
  And MET answers each request 10 ms after it starts
  When the node sends the requests
  Then the first request starts at 0 ms
  And the second starts no earlier than 200 ms
  And the third starts no earlier than 200 ms after the second
```

### 6. A slow answer holds the next request back [R-REQ-04]

```gherkin
Scenario: Requests never overlap
  Given one execution asks for two different requests at 0 ms
  And MET answers the first 700 ms after it starts
  When the node sends the requests
  Then the second request starts no earlier than 700 ms
  And at no moment are two requests waiting for an answer
```

### 7. Spacing holds after a broken connection [R-REQ-04]

```gherkin
Scenario: A request that ends in a network fault still counts for the spacing
  Given one execution asks for two different requests at 0 ms
  And the connection for the first is reset 30 ms after it starts, before any answer
  When the node sends the requests
  Then the second request starts no earlier than 200 ms
```

### 8. Nothing is sent again on the node's own account [R-REQ-05]

```gherkin
Scenario Outline: Whatever the outcome, a request is sent once
  Given a request for "/locationforecast/2.0/compact?lat=60.3913&lon=5.3221"
  And the outcome of sending it is <outcome>
  When the node sends the request
  And the clock then moves on by 5 minutes
  Then exactly one request has been sent for that URL

  Examples:
    | outcome                                                                    |
    | status 403 with an empty body                                              |
    | status 429 with an empty body                                              |
    | status 500 with an empty body                                              |
    | status 503 with an empty body                                              |
    | status 504 with an empty body                                              |
    | status 200, a JSON content type and the first 100 bytes of the Bergen body |
    | a connection reset before any answer                                       |
    | a connection refused                                                       |
```

These outcomes are described and not recorded. In the 200 row the body is the first 100 bytes of `test/fixtures/locationforecast/lf-compact-bergen.json`, a body cut short.

## Recorded responses

- `test/fixtures/locationforecast/lf-compact-bergen.json` and `.meta.json`: a 200 that MET sent gzip-compressed, with the request path and the `Accept-Encoding: gzip, deflate` header it was sent with.
- `test/fixtures/tidalwater/tw-harbor-oslo.txt` and `.meta.json`: a 200 that MET sent without `content-encoding` although gzip was offered.

## Depends on

- {{s04}}: the User-Agent built from the package version and the Contact.

## Out of scope

- The exact text of the User-Agent: {{s04}}.
- Stopping before any request when the Contact is missing or refused: {{m01}}.
- The path and query each operation sends: {{m03}} and the issue of each operation.
- Following or refusing redirects, HTML answers and bodies that do not parse: {{h08}}.
- How each failing status is reported, and sending nothing more in the execution after a 403 or 429: {{m05}}.
- Serving repeats from the store, conditional requests and one request per URL in an execution: {{h01}}, {{h02}} and {{h03}}.
- Quiet periods after a 429 or a server fault: {{h03}}.
- Spacing between executions or between two nodes. The specification asks for none, and section 16 notes that MET is silent on shared packages.
- The specification says nothing about how long to wait for an answer or how a network fault is reported to the user. No scenario decides these.

## References

- `docs/specification.md` section 4, Requests.
- `docs/requirements.md`: R-REQ-01, R-REQ-02, R-REQ-04, R-REQ-05.
