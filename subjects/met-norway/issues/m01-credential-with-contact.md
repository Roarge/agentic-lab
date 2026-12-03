---
id: m01
title: Add the MET Norway Weather API credential with Contact and its test
kind: Feature
requester: Maintainer
depends_on: [s03, s04]
requirements: [R-ID-01, R-ID-02, R-ID-07, R-ID-08, R-ID-09]
fixtures: [locationforecast/lf-status.json, locationforecast/lf-status.meta.json]
---

## What is wanted

Each n8n installation has its own operator, and MET needs to reach that operator, so the contact comes from a credential and never from the package. The package gets one credential type, MET Norway Weather API, with a single required plain-text field, Contact, which starts empty. When no credential is selected or the Contact cannot be used, the node stops before any request with a message naming the Contact field and a description of what a usable contact looks like. The credential test lets an operator check the setup with the smallest request in scope, the Locationforecast status, and a Contact the node would refuse makes the test fail without sending anything, so a bad value never exposes the operator to blocking.

## Acceptance criteria

The usable Contact in these scenarios is `https://vaerlogg.no/kontakt`. Where a scenario writes the version, it means the `version` field of the repository's `package.json`, `0.1.0` at the time of writing.

### 1. One credential type with one plain-text field [R-ID-01]

```gherkin
Scenario: The credential form shows a single required Contact field
  Given the credential types the package provides
  When a user creates a credential of type "MET Norway Weather API"
  Then the package provides exactly one credential type, with display name "MET Norway Weather API"
  And the form has exactly one field, with display name "Contact"
  And Contact is required
  And Contact is a text field shown as plain text, not as a password field
```

### 2. Contact starts empty [R-ID-02]

```gherkin
Scenario: A new credential has no contact filled in
  When a user creates a credential of type "MET Norway Weather API"
  Then the Contact field's default value is the empty text
```

The second part of R-ID-02, that no node or credential file holds a contact address or URL of its own, is checked by review.

### 3. No credential stops the node before any request [R-ID-07]

```gherkin
Scenario: Running without a credential
  Given no MET Norway Weather API credential is selected
  When the node is about to send a request to MET Norway
  Then no request is sent
  And the node fails with an input error whose message is "The Contact in the MET Norway Weather API credential cannot be used"
```

### 4. A refused Contact stops the node before any request [R-ID-07]

```gherkin
Scenario Outline: Running with a Contact the node refuses
  Given a MET Norway Weather API credential whose Contact is "<contact>"
  When the node is about to send a request to MET Norway
  Then no request is sent
  And the node fails with an input error whose message is "The Contact in the MET Norway Weather API credential cannot be used"

  Examples:
    | contact                       |
    | MyTestApp                     |
    | support@acmeweathersite.com   |
    | https://example.com/kontakt   |
    | okhttp/4.12.0                 |
    | vaerlogg                      |
```

### 5. The description says what a usable Contact looks like [R-ID-07]

```gherkin
Scenario Outline: The refusal explains both accepted forms
  Given <credential>
  When the node is about to send a request to MET Norway
  Then no request is sent
  And the input error's description is exactly "Enter an email address or a web address where MET Norway can reach whoever runs this n8n instance."

  Examples:
    | credential                                                  |
    | no MET Norway Weather API credential is selected            |
    | a MET Norway Weather API credential whose Contact is "MyTestApp" |
```

### 6. The credential test asks for the Locationforecast status [R-ID-08]

```gherkin
Scenario: A usable Contact and a 200 answer pass the test
  Given a MET Norway Weather API credential whose Contact is "https://vaerlogg.no/kontakt"
  And MET answers with test/fixtures/locationforecast/lf-status.json, served with the status and headers in test/fixtures/locationforecast/lf-status.meta.json
  When the user tests the credential
  Then exactly one request is sent
  And it is "GET https://api.met.no/weatherapi/locationforecast/2.0/status.json"
  And it has no query parameters
  And it carries "User-Agent: n8n-nodes-metno/" followed by the version, one space and "https://vaerlogg.no/kontakt"
  And the credential test passes
```

### 7. Any other answer fails the test [R-ID-08]

```gherkin
Scenario Outline: A status other than 200 fails the credential test
  Given a MET Norway Weather API credential whose Contact is "https://vaerlogg.no/kontakt"
  And MET answers with status <status> and an empty body
  When the user tests the credential
  Then exactly one request is sent
  And the credential test fails

  Examples:
    | status |
    | 403    |
    | 429    |
    | 503    |
```

These answers are described here and not recorded.

### 8. A refused Contact fails the test without a request [R-ID-09]

```gherkin
Scenario Outline: The credential test refuses before sending
  Given a MET Norway Weather API credential whose Contact is "<contact>"
  When the user tests the credential
  Then no request is sent
  And the credential test fails

  Examples:
    | contact                       |
    | MyTestApp                     |
    | github.com/acmeweatherapp     |
    | https://vaerlogg.test         |
    | Mozilla/5.0                   |
```

## Recorded responses

- `test/fixtures/locationforecast/lf-status.json`: a 200 body from the Locationforecast status, holding only `last_update` `2026-12-03T21:29:07Z`.
- `test/fixtures/locationforecast/lf-status.meta.json`: status 200 with `content-type` `application/json` and `content-encoding` `gzip`, for the request `/locationforecast/2.0/status.json` that the credential test sends.

## Depends on

- {{s03}}: the decision whether a Contact can be used.
- {{s04}}: the User-Agent built from the version and the Contact.

## Out of scope

- The forms of Contact that are accepted or refused: {{s03}}.
- The exact User-Agent text: {{s04}}.
- The operations that send requests, the first of which arrives with {{m03}}. Scenarios 3 to 5 describe what each of them must do before sending.
- How a 403 from a real operation is reported: {{m05}}.
- The Contact placeholder and its `e.g.` example: {{h10}}.
- Explaining the contact requirement in the README: {{x02}}.
- The credential icon: {{x03}}.
- The specification gives no message for a failed credential test, so the scenarios check only that the test fails. It also leaves open how n8n lets a credential test refuse before sending, which is to be settled from the installed `n8n-workflow` types (section 16).

## References

- `docs/specification.md` section 3, Credential and identification, and section 16, Known limits and open questions.
- `docs/requirements.md`: R-ID-01, R-ID-02, R-ID-07, R-ID-08, R-ID-09.
