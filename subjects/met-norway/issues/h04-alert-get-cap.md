---
id: h04
title: Get one weather alert as CAP with a purpose-written reader
kind: Feature
requester: User
depends_on: [m06, h01]
requirements: [R-AL-07, R-AL-08, R-AL-09, R-CA-10]
also_verifies: [R-UI-01, R-ER-09, R-ER-11, R-CA-11]
fixtures: [metalerts/ma-cap-first-alert.xml, metalerts/ma-cap-first-alert.meta.json, metalerts/ma-current-en.json]
---

## What is wanted

My workflow lists current alerts with Get Many and then wants the full alert for each one, the CAP file that Get Many links to in `capUrl`. I would like a Get operation that takes either the alert id or that link, fetches the CAP file and gives me the fields I need without an XML step of my own: the identifier, when it was sent, its status and message type, and for each language block the event, severity, certainty, onset, expiry, headline and area names. The whole XML should come along too, for anything else. MET says a CAP file never changes once issued and asks for each to be fetched once, so when I ask for the same alert again I expect the node to give me what it already has without asking MET. If an answer comes back damaged, or is not a CAP file at all, I would rather get an error straight away than a broken item, and the node should ask MET again next time instead of keeping the broken answer. A CAP file is a few kilobytes, so a damaged one should never keep my workflow waiting.

## Acceptance criteria

### 1. An alert id gives one CAP request [R-AL-07]

```gherkin
Scenario: Get by id
  Given the Weather Alert resource with operation Get
  And the alert is given as "2.49.0.1.578.0.261203220000.0847_1_0"
  When the node runs for one input item
  Then it sends one GET request to "https://api.met.no/weatherapi/metalerts/2.0/current"
  And the query holds exactly cap=2.49.0.1.578.0.261203220000.0847_1_0
```

The recorded request in `test/fixtures/metalerts/ma-cap-first-alert.meta.json` has this path and query.

### 2. A CAP URL is read for its cap value [R-AL-07]

```gherkin
Scenario Outline: Get by URL
  Given the Weather Alert resource with operation Get
  And the alert is given as "<url>"
  When the node runs for one input item
  Then it sends one GET request to "https://api.met.no/weatherapi/metalerts/2.0/current"
  And the query holds exactly cap=2.49.0.1.578.0.261203220000.0847_1_0

  Examples:
    | url                                                                                                  |
    | https://api.met.no/weatherapi/metalerts/2.0/current?cap=2.49.0.1.578.0.261203220000.0847_1_0         |
    | https://api.met.no/weatherapi/metalerts/2.0/current?lang=en&cap=2.49.0.1.578.0.261203220000.0847_1_0 |
```

The first URL is the `capUrl` of this alert in `test/fixtures/metalerts/ma-current-en.json`. Only `cap` is taken from a URL. Other query values in it are not sent.

### 3. An id with other characters is refused before a request [R-AL-07]

```gherkin
Scenario Outline: Alert id refused
  Given the Weather Alert resource with operation Get
  And the alert is given as "<id>"
  When the node runs for one input item
  Then no request is sent
  And the item fails with an input error

  Examples:
    | id                                              | why                    |
    | 2.49.0.1.578.0.261203220000.0847_1_0&lang=no    | ampersand and equals   |
    | 2.49.0.1.578.0.261203220000.0847 1 0            | spaces                 |
    | ../current.json                                 | slash                  |
    | 2.49.0.1.578.0.261203220000.0847_1_0#x          | hash                   |
```

### 4. The recorded CAP file gives one simplified item [R-AL-08, R-AL-09]

```gherkin
Scenario: Simplified CAP for the first English alert
  Given the Weather Alert resource with operation Get and Output Simplified
  And the alert is given as "2.49.0.1.578.0.261203220000.0847_1_0"
  And MET answers with the recorded response test/fixtures/metalerts/ma-cap-first-alert.xml (status 200, content type application/xml)
  When the node runs for one input item
  Then it outputs 1 item
  And the item's fields are exactly identifier, sent, status, msgType, info, xml and source
  And the item holds identifier "2.49.0.1.578.0.261203220000.0847_1_0", sent "2026-12-03T21:40:31+00:00", status "Actual" and msgType "Alert"
  And info is a list of 2 entries, in this order:
    | language | event  | severity | certainty | onset                     | expires                   | headline                                                          | areaDesc |
    | no       | Kuling | Moderate | Likely    | 2026-12-04T18:00:00+00:00 | 2026-12-04T22:00:00+00:00 | Kuling, C4, 04 desember 18:00 UTC til 04 desember 22:00 UTC.      | ["C4"]   |
    | en-GB    | Gale   | Moderate | Likely    | 2026-12-04T18:00:00+00:00 | 2026-12-04T22:00:00+00:00 | Gale Force, C4, 04 December 18:00 UTC to 04 December 22:00 UTC.   | ["C4"]   |
  And each info entry holds exactly the fields language, event, severity, certainty, onset, expires, headline and areaDesc
  And xml is the whole recorded body as a string, byte for byte
```

In the recorded file the Norwegian headline ends with a space before `</headline>`. The item has it trimmed. Elements such as `sender`, `scope`, `urgency`, `description`, `polygon`, `altitude` and `ceiling` are only in `xml`.

### 5. Namespace prefixes are ignored and missing elements are absent [R-AL-08, R-AL-09]

```gherkin
Scenario: Prefixed CAP with two areas and no onset
  Given the Weather Alert resource with operation Get and Output Simplified
  And the alert is given as "2.49.0.1.578.0.1"
  And MET answers with status 200, content type application/xml and this body:
    """
    <?xml version="1.0" encoding="UTF-8"?>
    <cap:alert xmlns:cap="urn:oasis:names:tc:emergency:cap:1.2">
      <cap:identifier>2.49.0.1.578.0.1</cap:identifier>
      <cap:sent>2026-12-03T10:00:00+00:00</cap:sent>
      <cap:status>Actual</cap:status>
      <cap:msgType>Alert</cap:msgType>
      <cap:info>
        <cap:language>en-GB</cap:language>
        <cap:event>Gale</cap:event>
        <cap:severity>Moderate</cap:severity>
        <cap:certainty>Likely</cap:certainty>
        <cap:expires>2026-12-04T22:00:00+00:00</cap:expires>
        <cap:area><cap:areaDesc>C4</cap:areaDesc></cap:area>
        <cap:area><cap:areaDesc>D2</cap:areaDesc></cap:area>
      </cap:info>
    </cap:alert>
    """
  When the node runs for one input item
  Then the item holds identifier "2.49.0.1.578.0.1", sent "2026-12-03T10:00:00+00:00", status "Actual" and msgType "Alert"
  And info is a list of 1 entry holding language "en-GB", event "Gale", severity "Moderate", certainty "Likely", expires "2026-12-04T22:00:00+00:00" and areaDesc ["C4", "D2"]
  And that entry has no field named onset or headline
```

The response is described and not recorded.

### 6. Entities are decoded, CDATA is kept literally and text is trimmed [R-AL-09]

```gherkin
Scenario: Entities, CDATA and whitespace in the default namespace
  Given the Weather Alert resource with operation Get and Output Simplified
  And the alert is given as "2.49.0.1.578.0.2"
  And MET answers with status 200, content type application/xml and this body:
    """
    <?xml version="1.0" encoding="UTF-8"?>
    <alert xmlns="urn:oasis:names:tc:emergency:cap:1.2">
      <identifier>2.49.0.1.578.0.2</identifier>
      <sent>2026-12-03T10:00:00+00:00</sent>
      <status>Actual</status>
      <msgType>Update</msgType>
      <info>
        <language>en-GB</language>
        <event>Wind &amp; rain</event>
        <severity>Moderate</severity>
        <certainty>Likely</certainty>
        <headline><![CDATA[Gale &amp; <rain>]]></headline>
        <area>
          <areaDesc>
            Fr&#248;ya &lt;coast&gt; &quot;north&quot; &apos;x&apos; Hitra &#xF8;
          </areaDesc>
        </area>
      </info>
    </alert>
    """
  When the node runs for one input item
  Then the item holds msgType "Update"
  And the info entry holds event "Wind & rain"
  And the info entry holds headline "Gale &amp; <rain>"
  And the info entry holds areaDesc with one text: Frøya <coast> "north" 'x' Hitra ø
```

The response is described and not recorded. The areaDesc text has no leading or trailing whitespace.

### 7. A stored CAP file is reused without a request, whatever its Expires [R-CA-10]

```gherkin
Scenario: Same alert asked for the next morning
  Given the Weather Alert resource with operation Get and Output Simplified
  And the alert is given as "2.49.0.1.578.0.261203220000.0847_1_0"
  And the clock reads 2026-12-03T21:51:00Z
  And MET answers with the recorded response test/fixtures/metalerts/ma-cap-first-alert.xml and the headers of its .meta.json (Expires "Thu, 03 Dec 2026 21:58:12 GMT", Last-Modified "Thu, 03 Dec 2026 21:40:31 GMT")
  And the node has run once and its static data was kept
  When the clock reads 2026-12-04T09:00:00Z and the node runs again in a new execution for the same alert
  Then no request is sent
  And it outputs 1 item with identifier "2.49.0.1.578.0.261203220000.0847_1_0" and two info entries, as in scenario 4
```

### 8. The URL form of the same alert also uses the stored file [R-CA-10, R-AL-07]

```gherkin
Scenario: Stored by id, asked for by URL
  Given the node has stored the CAP file of "2.49.0.1.578.0.261203220000.0847_1_0" as in scenario 7
  When the clock reads 2026-12-04T09:00:00Z and the node runs in a new execution with the alert given as "https://api.met.no/weatherapi/metalerts/2.0/current?cap=2.49.0.1.578.0.261203220000.0847_1_0"
  Then no request is sent
  And it outputs 1 item with identifier "2.49.0.1.578.0.261203220000.0847_1_0"
```

### 9. Another alert id is still requested [R-CA-10]

```gherkin
Scenario: Different alert after a stored one
  Given the node has stored the CAP file of "2.49.0.1.578.0.261203220000.0847_1_0" as in scenario 7
  When the node runs in a new execution with the alert given as "2.49.0.1.578.0.261203220000.0848_1_0"
  Then it sends one GET request whose query holds exactly cap=2.49.0.1.578.0.261203220000.0848_1_0
```

What MET answers to that request is not checked here.

### 10. Get has the action label of section 2 [R-UI-01]

```gherkin
Scenario: The Get option of Weather Alert
  Given a MET Norway Weather node with Resource "Weather Alert"
  When the options of its Operation parameter are read
  Then it offers the option "Get" with value "get" and action "Get a weather alert by ID"
```

### 11. An answer with no alert element is unreadable [R-ER-09]

"The unreadable answer" in scenarios 11 to 14 is an API error with failure cause `temporarily-unavailable` and the message "MET Norway sent a response that could not be read". Continue On Fail is off unless a scenario sets it. Their answers to the first request are described and not recorded: status 200, only the headers `content-type` and `content-length`, and the body as plain UTF-8 bytes, uncompressed.

```gherkin
Scenario Outline: A 200 answer that is not a CAP file
  Given the Weather Alert resource with operation Get and Output <output>
  And the alert is given as "2.49.0.1.578.0.261203220000.0847_1_0"
  And MET answers with status 200, content type <content type> and the body <body>
  When the node runs for one input item
  Then exactly one request is sent
  And the item fails with an API error
  And the failure cause is "temporarily-unavailable"
  And the message is "MET Norway sent a response that could not be read"

  Examples:
    | output     | content type     | body                  |
    | Simplified | application/xml  | not xml at all        |
    | Simplified | application/xml  | <rss><channel/></rss> |
    | Simplified | application/json | {"a":1}               |
    | Raw        | application/xml  | not xml at all        |
    | Raw        | application/xml  | <rss><channel/></rss> |
    | Raw        | application/json | {"a":1}               |
```

None of the three bodies holds an `alert` element, so Raw output fails as Simplified does and gives no item with the body as `data`.

### 12. Under Continue On Fail the unreadable answer gives an error item [R-ER-11]

```gherkin
Scenario Outline: An error item instead of a stop
  Given Continue On Fail on
  And the Weather Alert resource with operation Get and Output <output>
  And the alert is given as "2.49.0.1.578.0.261203220000.0847_1_0"
  And MET answers with status 200, content type <content type> and the body <body>
  When the node runs for one input item
  Then exactly one request is sent
  And the node outputs exactly one item, {"error": "MET Norway sent a response that could not be read"}, paired with input item 0

  Examples:
    | output     | content type     | body                  |
    | Simplified | application/xml  | not xml at all        |
    | Simplified | application/xml  | <rss><channel/></rss> |
    | Simplified | application/json | {"a":1}               |
    | Raw        | application/xml  | not xml at all        |
    | Raw        | application/xml  | <rss><channel/></rss> |
    | Raw        | application/json | {"a":1}               |
```

"Paired with input item 0" means that the output item's paired item points to input index 0.

### 13. An unreadable answer is not stored [R-CA-11, R-CA-10]

```gherkin
Scenario Outline: The next execution asks MET again
  Given the Weather Alert resource with operation Get and Output Simplified
  And the alert is given as "2.49.0.1.578.0.261203220000.0847_1_0"
  And the clock reads 2026-12-03T21:51:00Z
  And MET answers with status 200, content type <content type> and the body <body>
  And the node has run once, failed with the unreadable answer, and its static data was kept
  When the clock reads 2026-12-04T09:00:00Z and the node runs again in a new execution for the same alert
  And MET answers that request with the recorded response test/fixtures/metalerts/ma-cap-first-alert.xml and the headers of its .meta.json
  Then exactly one request is sent, whose query holds exactly cap=2.49.0.1.578.0.261203220000.0847_1_0
  And it outputs 1 item with identifier "2.49.0.1.578.0.261203220000.0847_1_0" and two info entries, as in scenario 4

  Examples:
    | content type     | body                  |
    | application/xml  | not xml at all        |
    | application/xml  | <rss><channel/></rss> |
    | application/json | {"a":1}               |
```

Only a 200 or 203 answer whose body can be read takes a place in the store. A stored CAP file is reused without a request, as scenario 7 shows, so an unreadable answer that was stored would be given back for that alert every time.

### 14. A malformed answer does not hold up the workflow [R-ER-09, R-AL-09]

```gherkin
Scenario Outline: A body built to slow the reader down
  Given the Weather Alert resource with operation Get and Output Simplified
  And the alert is given as "2.49.0.1.578.0.261203220000.0847_1_0"
  And MET answers at once with status 200, content type application/xml and a body of <text> repeated <times> times, <size> bytes in all
  When the node runs for one input item
  Then the item fails with the unreadable answer
  And the run ends within one second of its start

  Examples:
    | text        | times | size |
    | <![CDATA[   | 1000  | 9000 |
    | <!--        | 2000  | 8000 |
```

Neither body has an `alert` element. Each opens a CDATA section or a comment again and again and never closes one. The time is measured on the real clock, from the call of the node to the end of its run, with the answer served without delay. The recorded CAP file of scenario 4 is 5,213 bytes and is read in a small part of that time. A damaged answer of a similar size has to be reported as quickly, so that a workflow that fetches many alerts is not held up by one of them.

## Recorded responses

- `test/fixtures/metalerts/ma-cap-first-alert.xml`: the CAP file of alert `2.49.0.1.578.0.261203220000.0847_1_0`, default namespace `urn:oasis:names:tc:emergency:cap:1.2`, two `info` blocks in `no` and `en-GB`, a Norwegian headline with a trailing space, `<ceiling>900</ceiling>`, no entities or CDATA. Its `.meta.json` gives the request and headers, including `Expires` 21:58:12 and `Last-Modified` 21:40:31.
- `test/fixtures/metalerts/ma-current-en.json`: the English feed whose first feature has this id and the `capUrl` used in scenario 2.

Namespace prefixes, missing elements, several areas, entities and CDATA are not in any recording, so scenarios 5 and 6 describe their bodies in full. The answers of scenarios 11 to 14 are described as well.

## Depends on

- {{m06}}: the Weather Alert resource and Get Many, whose `capUrl` feeds this operation.
- {{h01}}: the store of last responses in workflow static data, which keeps the CAP file between executions.

## Out of scope

- Raw output gives MET's XML as a string in `data`, as {{m03}} requires, unless the answer is unreadable as in scenario 11. Selected Fields belongs to {{h09}}, and so does Continue On Fail for failures other than the unreadable answer of scenario 12.
- An unreadable JSON body of another operation belongs to {{h08}}. Error statuses belong to {{m05}}.
- Removing CAP files from the store last when room is needed belongs to {{h03}}. Repeats, conditional requests and 304 for other operations belong to {{h02}}.
- The `source` block belongs to {{m10}}.
- The specification does not name the parameter that takes the id or URL. Choose a name and description and record the choice in this issue's file under `docs/decisions/`. Its description and example belong with the other descriptions in {{h10}}.
- The specification fixes no message text for a refused id. Scenario 3 checks only that the item fails as an input error without a request. It also does not say what to do with a URL that has no `cap` value, or with an empty id.
- The example feed links its CAP files as `example?cap=<id>`. The specification has Get read only the `cap` value and always request `current?cap=<id>`, and what MET answers for an example id there was not recorded.
- R-OUT-11 asks for Include Geometry on Weather Alert operations, but a CAP file has no GeoJSON geometry, and the specification does not say whether Get offers the option.
- The CAP fields that hold altitude and ceiling are left in `xml` only, as the unit question of R-AL-06 is unresolved.

## References

- docs/specification.md section 2 (the Weather Alert Get row), section 6 (stored responses, CAP files), section 8.3 (Weather Alert) and section 9 (Errors).
- docs/requirements.md: R-AL-07, R-AL-08, R-AL-09, R-CA-10, R-CA-11, R-UI-01, R-ER-09 and R-ER-11.
