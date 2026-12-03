---
id: s04
title: Build the User-Agent from the package version and the Contact
kind: Feature
requester: Maintainer
depends_on: [s03]
requirements: [R-ID-03]
fixtures: []
---

## What is wanted

MET identifies clients by the User-Agent header and needs both the software and a way to reach the person running it. Every request from the node must carry `User-Agent: n8n-nodes-metno/<version> <contact>`, where the version is the one in the package's `package.json` and the contact is the operator's Contact with surrounding whitespace removed. Nothing else is added or changed: no scheme is put in front of a bare host and letter case is kept. Tying the version to `package.json` means MET always sees which release sent a request, with nothing to remember at release time.

## Acceptance criteria

Where a scenario writes the version, it means the `version` field of the repository's `package.json` as the test reads it, which is `0.1.0` at the time of writing. An email address is given as its local part and host, which the test joins with a single `@`.

### 1. Product, version and contact make the header [R-ID-03]

```gherkin
Scenario: A web address Contact gives the full User-Agent
  Given the Contact is "https://vaerlogg.no/kontakt"
  And the version in package.json is read by the test
  When the node builds the User-Agent
  Then the value is "n8n-nodes-metno/" followed by that version, one space and "https://vaerlogg.no/kontakt"
  And with version 0.1.0 the value is exactly "n8n-nodes-metno/0.1.0 https://vaerlogg.no/kontakt"
```

### 2. Surrounding whitespace is removed [R-ID-03]

```gherkin
Scenario: Spaces, a tab and a line break around the Contact do not reach the header
  Given the Contact is a line feed, two spaces, "https://vaerlogg.no/kontakt", a tab and a space
  When the node builds the User-Agent
  Then the value is "n8n-nodes-metno/" followed by the version, one space and "https://vaerlogg.no/kontakt"
  And the value contains no tab, no line feed and no trailing space
```

### 3. The Contact is otherwise kept exactly as typed [R-ID-03]

```gherkin
Scenario Outline: No scheme is added and letter case is kept
  Given the Contact is "<contact>"
  When the node builds the User-Agent
  Then the value is "n8n-nodes-metno/" followed by the version, one space and "<contact>"

  Examples:
    | contact                      |
    | vaerlogg.no                  |
    | https://VaerLogg.no/Kontakt  |
```

### 4. An email address goes in unchanged [R-ID-03]

```gherkin
Scenario: An email Contact appears as typed after the version
  Given the Contact is made of the local part "Drift" and the host "VaerLogg.no"
  When the node builds the User-Agent
  Then the value is "n8n-nodes-metno/" followed by the version, one space, "Drift", "@" and "VaerLogg.no"
```

## Recorded responses

This issue needs no recorded response, and the `.meta.json` files under `test/fixtures/` do not record a User-Agent.

## Depends on

- {{s03}}: the decision that a Contact can be used, so a header is only ever built from a usable one.

## Out of scope

- Refusing an unusable Contact and the message for it: {{m01}}.
- Attaching the header to each request and to the credential test: {{m02}} and {{m01}}.

## References

- `docs/specification.md` section 3, Credential and identification.
- `docs/requirements.md`: R-ID-03.
