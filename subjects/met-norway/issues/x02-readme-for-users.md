---
id: x02
title: Write the README for users of the package
kind: Documentation
requester: Maintainer
depends_on: [h10]
requirements: [R-DOC-01, R-DOC-02, R-DOC-03, R-DOC-04, R-DOC-05, R-DOC-06, R-DOC-07]
fixtures: []
---

## What is wanted

The README still describes a package under construction. An operator installing the node needs to know before the first run what MET Norway expects of them, what the node does on their behalf and where its limits lie. MET can block a client without warning, and the terms are a binding agreement the operator accepts, so the README must make the contact requirement, the traffic rules and the licence plain. It should also show how to use the main operations and the alert trigger, and explain why a run sometimes returns stored data or no items at all.

## Acceptance criteria

Most of these requirements are checked by review. Where a scenario names an exact text, a test can check for it.

### 1. The contact requirement [R-DOC-01]

```gherkin
Scenario: A reader learns what to put in Contact and why
  Given the README
  When a reviewer reads the part on the credential
  Then it explains that MET Norway needs a way to reach the operator and may block a client it cannot contact
  And it says MET accepts an email address, or a web address with contact details such as a website or a repository link
  And it says a non-personal address is preferred
  And it lists what the node refuses: values over 200 characters or with control characters, MET's own example contacts, any value containing MyTestApp or mozilla, the generic client names okhttp, dalvik, fhttp and java, and reserved hosts such as example.com, localhost and names ending in .example, .test, .invalid or .localhost
  And it says MET logs the IP address of the n8n server and the coordinates requested
```

### 2. The terms of service [R-DOC-02]

```gherkin
Scenario: Link and exact quotation
  Given the README
  Then it contains a link to "https://api.met.no/doc/TermsOfService"
  And it contains, character for character, the quotation "The Terms of Service constitute a legally binding agreement which must be read, understood and accepted by a human in authority before using our service."
```

### 3. The store, intervals, pauses and limits [R-DOC-03]

```gherkin
Scenario: A reader can predict when the node asks MET and when it does not
  Given the README
  When a reviewer reads the part on stored responses
  Then it explains that each node keeps the last responses in its workflow static data and returns a stored response instead of asking MET too early
  And it explains the marker source.fromStore on items that come from the store
  And it gives the minimum intervals: never before MET's Expires, at least 5 minutes for any request, 30 minutes for Forecast in the Nordic area and 3 hours elsewhere, and 10 minutes for Weather Alert Get Many and Get Examples
  And it says that a stored CAP alert file is reused without asking MET again
  And it gives the pauses: 10 minutes for every request of the node after a 429, at least 60 seconds for the same request after a 502, 503 or 504, and none after a 403
  And it gives the size limits: no body over 512 kB is stored, at most 20 bodies and 1 MB per node, and timing kept for up to 200 requests
  And it gives the messages a user sees when a request is held back, "MET Norway allows this request again at <time>" and "Requests to MET Norway are paused until <time>"
```

```gherkin
Scenario: The known limits are stated
  Given the README
  When a reviewer reads the part on stored responses
  Then it says two nodes asking for the same data each send their own request
  And it says that it is not yet confirmed whether manual runs save static data, so a manual run may start with an empty store
  And it says the Nordic area is approximated by two boxes, which give the 3-hour interval to the southernmost part of Denmark, the Faroe Islands, Iceland and Svalbard and the 30-minute interval to part of Russian Karelia
  And it says MET does not state how its limit of 20 requests a second applies to a package shared by many installations
```

### 4. Attribution, licences and derived fields [R-DOC-04]

```gherkin
Scenario: Credit and licence
  Given the README
  Then it contains "Data from MET Norway"
  And it links to the NLOD 2.0 licence and the CC BY 4.0 licence
  And a reviewer finds that it explains the source.attribution and source.licenceUrl fields of every item
  And a reviewer finds that it explains that timeUtc (Sun and Moon) and snapped (Ocean Forecast) are derived fields computed by the package, listed in source.derived, and not the responsibility of MET Norway
```

### 5. Not made by MET Norway [R-DOC-05]

```gherkin
Scenario: Independence statement
  Given the README
  When a reviewer reads it
  Then it states that the package is not made by or endorsed by MET Norway, Yr or NRK
  And nothing else in it suggests otherwise
```

### 6. Advice on traffic [R-DOC-06]

```gherkin
Scenario: Scheduling and retries
  Given the README
  When a reviewer reads the advice on schedules
  Then it advises against schedules that run on the hour and recommends adding a few random minutes
  And it warns against n8n's Retry On Fail with short waits
  And it explains that the alert trigger sends at most one request every 10 minutes, whatever poll interval is set
  And it asks users to filter alert requests, by county, point or geographic domain for example, because MET calls the alert feed costly to produce
```

### 7. Usage examples and empty results [R-DOC-07]

```gherkin
Scenario: Worked examples
  Given the README
  When a reviewer reads the usage part
  Then it holds an example for a forecast, an example for the weather alert trigger and an example for sun events
  And each example names the parameters to set, using the names the node shows
  And it mentions n8n's "Always Output Data" setting for operations that may return no items, such as alerts when none are active
```

## Recorded responses

This issue needs no recorded responses.

## Depends on

- {{h10}}: the final wording of parameters and descriptions, which the examples must match.

## Out of scope

- The developer instructions at the end of the README may stay as they are. `AGENTS.md`, `CONTRIBUTING.md` and the change log are not part of this issue, apart from a change log entry for the new README.
- The example for the weather alert trigger depends on the trigger from {{h06}}, and the store behaviour it describes comes from {{h01}}, {{h02}} and {{h03}}. If any of these is not merged when this issue is taken up, describe the behaviour the specification sets out and say so in the hand-over summary.
- Codex files, icons and release settings are {{x03}}.

## References

- `docs/specification.md` section 3 (Credential and identification), section 6 (Stored responses and repeat requests), section 7 (Output), section 9 (Errors), section 10 (Weather alert trigger), section 14 (README) and section 16 (Known limits and open questions).
- Requirements R-DOC-01, R-DOC-02, R-DOC-03, R-DOC-04, R-DOC-05, R-DOC-06 and R-DOC-07 in `docs/requirements.md`.
