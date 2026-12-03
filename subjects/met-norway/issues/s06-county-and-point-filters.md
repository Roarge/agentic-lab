---
id: s06
title: Pad one-digit counties and refuse a latitude without a longitude
kind: Bug
requester: User
depends_on: [m06]
requirements: [R-AL-02, R-AL-03]
fixtures: [metalerts/ma-current-en-county46.json, metalerts/ma-current-en-bergen.json]
---

## What is wanted

I set up Weather Alert Get Many for Oslo and typed `3` into County, since that is how I think of the county number. The node ran without complaint and gave me no alerts, and only later did I see that MET writes county codes with two digits, so Oslo is `03`. I expected the node to send `03` for me, or at least tell me the value was wrong. In another workflow I filled in Latitude and forgot Longitude, and the node went ahead and sent a request with `lat` and no `lon` instead of stopping and telling me that both are needed.

## Acceptance criteria

### 1. A one-digit county is sent with two digits [R-AL-02]

```gherkin
Scenario Outline: County padded to two digits
  Given the Weather Alert resource with operation Get Many
  And Language "en" and County "<county>"
  And MET answers with status 200, content type application/json and the body {"features":[],"lang":"en","lastChange":"2026-12-03T21:19:47+00:00","type":"FeatureCollection"}
  When the node runs for one input item
  Then it sends one GET request to "https://api.met.no/weatherapi/metalerts/2.0/current.json"
  And the query holds exactly lang=en and county=<sent>

  Examples:
    | county | sent |
    | 3      | 03   |
    | 03     | 03   |
    | 9      | 09   |
```

The response is described and not recorded. It is the body of `test/fixtures/metalerts/ma-current-en-county46.json`.

### 2. A two-digit county is sent unchanged [R-AL-02]

```gherkin
Scenario: County 46
  Given the Weather Alert resource with operation Get Many
  And Language "en" and County "46"
  And MET answers with the recorded response test/fixtures/metalerts/ma-current-en-county46.json (status 200, empty features)
  When the node runs for one input item
  Then the query holds exactly lang=en and county=46, as in the recorded request
  And the item does not fail
```

### 3. Any other County value is refused before a request [R-AL-02]

```gherkin
Scenario Outline: County refused
  Given the Weather Alert resource with operation Get Many
  And County "<county>"
  When the node runs for one input item
  Then no request is sent
  And the item fails with an input error

  Examples:
    | county | why                      |
    | 123    | three digits             |
    | 4a     | a letter                 |
    | -3     | a sign                   |
    | 3.0    | a decimal point          |
    | 03,46  | two codes in one value   |
```

### 4. County left empty is not refused [R-AL-02]

```gherkin
Scenario: No county
  Given the Weather Alert resource with operation Get Many
  And Language "en" and County left empty
  And MET answers with status 200, content type application/json and the body {"features":[],"lang":"en","lastChange":"2026-12-03T21:19:47+00:00","type":"FeatureCollection"}
  When the node runs for one input item
  Then the query holds exactly lang=en
  And the item does not fail
```

The response is described and not recorded.

### 5. Latitude and Longitude together are sent [R-AL-03]

```gherkin
Scenario: Point filter for Bergen
  Given the Weather Alert resource with operation Get Many
  And Language "en", Latitude 60.3913 and Longitude 5.3221
  And MET answers with the recorded response test/fixtures/metalerts/ma-current-en-bergen.json (status 200, empty features)
  When the node runs for one input item
  Then the query holds exactly lat=60.3913, lon=5.3221 and lang=en, in any order
  And the item does not fail
```

### 6. One coordinate without the other is refused before a request [R-AL-03]

```gherkin
Scenario Outline: Half a point
  Given the Weather Alert resource with operation Get Many
  And Latitude <latitude> and Longitude <longitude>
  When the node runs for one input item
  Then no request is sent
  And the item fails with an input error

  Examples:
    | latitude | longitude |
    | 60.3913  | empty     |
    | empty    | 5.3221    |
```

"empty" means the parameter is left empty.

## Recorded responses

- `test/fixtures/metalerts/ma-current-en-county46.json`: MET's answer to `lang=en&county=46`, status 200 with empty `features`.
- `test/fixtures/metalerts/ma-current-en-bergen.json`: MET's answer to `lat=60.3913&lon=5.3221&lang=en`, status 200 with empty `features`.

Each has a `.meta.json` beside it with the request path and the response headers.

## Depends on

- {{m06}}: Weather Alert Get Many with its filters and simplified output.

## Out of scope

- The other filters, and what MET answers for a county code it does not know, belong to {{m06}}.
- Rounding and range checks of Latitude and Longitude belong to {{s01}}.
- Continue On Fail and the error output it gives belong to {{h09}}.
- The specification fixes no message text for a refused County or for half a point. The scenarios check only that the item fails as an input error without a request. The message must follow R-UI-03, which {{h10}} checks.
- MET's own documentation says counties have two digits while its OpenAPI file says integer. The specification follows the text, so `03` is sent and not `3`.
- The specification does not say whether County is trimmed of surrounding spaces, or whether a value such as `0` (sent as `00`) needs special handling. Neither is required here.

## References

- docs/specification.md section 8.3 (Weather Alert).
- docs/requirements.md: R-AL-02, R-AL-03.
