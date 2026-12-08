---
id: m31
title: README passages on the terms, the Contact and the spacing of requests
kind: Documentation
requester: Maintainer
depends_on: [x02, m25, m29]
requirements: []
also_verifies: [R-DOC-01, R-DOC-02, R-DOC-03, R-REQ-04]
fixtures: []
---

## What is wanted

Three passages of `README.md` contradict themselves or misstate what the node does, and one of its lists breaks the plain style of the node's public text.

Under "Terms of service", the paragraph after the quotation ends "Do not use the node to send requests to MET Norway by other means." A request sent by other means is not sent with the node, so the sentence forbids something that cannot happen, and a reader cannot tell what it asks. The sentence before it says what holds: the node follows MET's rules for the requests it sends and cannot make the user follow them elsewhere. The store, the minimum intervals, the pauses and the spacing of requests belong to the node, in each node's workflow static data and in `nodes/MetNorwayWeather/transport.ts`. A request sent to MET Norway by other means, such as n8n's HTTP Request node, goes through none of them, and MET's terms apply to it all the same. The paragraph before the quotation also says that the user accepts the terms "when you use it", while the quotation it introduces says that they "must be read, understood and accepted by a human in authority before using our service".

Under "Before you run the node: the Contact", the second paragraph says "MET logs the IP address of your n8n server and the coordinates you request, so MET can reach you through the Contact and see what your installation asks for." The "so" gives the logging as the reason MET can reach the operator, and it is not. MET reaches the operator through the Contact, which `buildUserAgent` in `credentials/userAgent.ts` puts in the User-Agent header of every request, as the sentence before says. That MET logs the server's IP address and the coordinates requested is a fact of its own, which R-DOC-01 asks the README to state.

Under "Limits of the store and of the rules", the last item says "The node sends its requests one at a time, at least 200 ms apart, which keeps one node well below that limit." That holds within one execution only. R-REQ-04 asks it of the requests of one execution, and `execute` in `nodes/MetNorwayWeather/MetNorwayWeather.node.ts` makes a new requester with `createSpacedRequest` for each execution, so its queue and its spacing start afresh each time. Two executions of the node that run at the same time each send their requests with their own spacing, and nothing spaces the requests of one from those of the other. The README reads as if the spacing held across executions.

The list under "What the node refuses" ends five of its six items with a semicolon. The node's public text is plain UK English with no semicolons, and no other part of the README has one.

Each of these should say what the node does, in that plain style. The headings stay as they are, since the tests of {{x02}}, {{m25}} and {{m29}} read parts of the README by their headings.

## Acceptance criteria

The criteria say what each text must state. Where a criterion gives phrases, a test can look for them, and a reviewer reads the rest. The README's text is read with blockquote marks, backticks and asterisks removed. A sentence is a run of text that ends with ". ", "? " or "! ", or at the end of the paragraph or list item, and "e.g." does not end one. Phrases are compared in any letter case. "The part on the terms" is every section whose heading contains "Terms of service", "the part on the credential" is every section whose heading contains "Contact", and "the part on what the node does" is the section under the heading "What the node does on your behalf", its subsections included.

### 1. The part on the terms says what holds outside the node [R-DOC-02]

```gherkin
Scenario: Requests sent by other means
  Given the README
  When a reviewer reads the part on the terms
  Then it says that MET's terms are to be read and accepted before the node is used, as the quotation says
  And it does not contain "accept them when you use"
  And it says that a request sent to MET Norway by other means, such as n8n's HTTP Request node, goes through none of the node's store, minimum intervals, pauses or spacing, and that MET's terms apply to it as well
  And a sentence of that part contains both "other means" and "store"
  And no sentence of the README contains both "use the node" and "other means"
  And it still links to "https://api.met.no/doc/TermsOfService" and holds the quotation of R-DOC-02 character for character
```

### 2. The logging is stated as a fact of its own [R-DOC-01]

```gherkin
Scenario: What MET logs and how it reaches the operator
  Given the README
  When a reviewer reads the part on the credential
  Then it says that MET logs the IP address of the n8n server and the coordinates requested
  And it says that MET reaches the operator through the Contact that the node sends in the User-Agent header, and does not give the logging as the reason
  And a sentence of that part contains "logs", "IP address" and "coordinates"
  And no sentence of that part contains both "logs" and "reach"
```

### 3. The spacing of requests is given for one execution [R-REQ-04, R-DOC-03]

```gherkin
Scenario: Requests of one execution and of executions at the same time
  Given the README
  When a reviewer reads the part on what the node does
  Then it says that the node sends the requests of one execution one at a time, at least 200 ms apart
  And it says that executions of the node that run at the same time each keep their own spacing, so their requests are not spaced from each other
  And a paragraph or list item of that part contains "200 ms"
  And every paragraph or list item of the README that contains "200 ms" contains "one execution" and "same time"
  And it still says that MET does not state how its limit of 20 requests a second applies to a package shared by many installations
```

### 4. The list of refused contacts has no semicolons [R-DOC-01]

```gherkin
Scenario: No semicolon in the README
  Given the README
  When a reviewer reads the part on the credential
  Then the README holds no semicolon anywhere
  And the part still lists every form of Contact the node refuses, as it does now
  And a sentence or list item of that part contains both "host" and "dot"
```

The last line is the test of {{m25}} that already passes.

### 5. Each scenario has a test that fails before the change

The change comes with tests that check the phrases of every scenario above. Each scenario has a test that fails on the README before the change and passes after it. The tests that exist for the README, those of {{x02}}, {{m25}} and {{m29}}, pass after it as well.

## Recorded responses

This issue needs no recorded response.

## Depends on

- {{x02}}: the README.
- {{m25}}: the README's line on the host of the Contact, and the tests that read the README by its headings.
- {{m29}}: the README's part on the limits of the store, which holds the line on 200 ms, and the tests that read it.

## Out of scope

- The node's code, the spacing of its requests and the messages it raises stay as they are. Only what the README says of them changes.
- The quotation of the terms stays word for word, with its link.
- The tests of {{x02}} look for "log" or "logs", "IP address" and "coordinates", for "200 characters", "control characters", "MyTestApp", "mozilla", "okhttp", "dalvik", "fhttp", "java", `example.com`, "localhost", ".example", ".test", ".invalid" and ".localhost", for "non-personal", and for "20 requests a second" and "installations", so these stay in the README.
- Other parts of the README stay as they are.

## References

- `docs/specification.md` section 3 (Credential and identification), section 4 (Requests), section 14 (README) and section 16 (Known limits and open questions).
- `docs/requirements.md`: R-ID-03, R-REQ-04, R-DOC-01, R-DOC-02 and R-DOC-03.
