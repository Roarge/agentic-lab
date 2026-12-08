---
id: m32
title: README passages on refused contacts, request spacing and the terms
kind: Documentation
requester: Maintainer
depends_on: [x02, m25, m29, m31]
requirements: []
also_verifies: [R-DOC-01, R-DOC-02, R-DOC-03, R-ID-04, R-ID-05, R-ID-06, R-ID-07, R-REQ-04]
fixtures: []
---

## What is wanted

Four passages of `README.md` leave out or misstate what the code and the specification say.

Under "Before you run the node: the Contact", the list after "What the node refuses" names six kinds of Contact. `checkContact` in `credentials/contact.ts` refuses more than those. Besides what the list names, it refuses a Contact that:

- is empty once the spaces around it are removed. With no credential selected, the node stops in the same way (R-ID-07).
- has no `http://` or `https://`, holds an @ and so is read as an email address, and has more than one @.
- is such an email address with nothing before the @.
- has no host, such as `ops@` or `https://`.
- has a host with white space or one of the characters `/`, `\`, `?`, `#`, `@`, `:`, `[` and `]`. In an email address everything after the @ is the host, so `ops@team.org/contact` is refused. In a web address `/`, `?` and `#` end the host, and a port in digits is not part of it, so there this comes down to white space, `\`, a `:` that is not followed by a port, `[` and `]`.
- has a host that begins with a dot or has two dots in a row, such as `ops@team..org`. One dot at the end of the host is dropped before the checks, so `ops@team.org.` is accepted.

The list also says "in any letter case" of `MyTestApp` and `mozilla` only, while `checkContact` compares MET's example contacts and the generic client names in any letter case as well (R-ID-05). Each of these refusals ends in the same input error, from `getContact` in `nodes/MetNorwayWeather/credential.ts`, with the message "The Contact in the MET Norway Weather API credential cannot be used" and the description "Enter an email address or a web address where MET Norway can reach whoever runs this n8n instance." (R-ID-07). The README gives the description as a sentence of its own and says that the node "tells you which field to fix", but it never gives the message, while it gives the messages of the pauses word for word.

The items of that list begin in lower case, since they continue the sentence "The node stops before sending any request, and tells you which field to fix, when the Contact:", yet each of them ends with a full stop, and the second has a sentence of its own after it. The list mixes two forms. Either form will do, an item that is a sentence of its own or an item that is a part of the sentence before the list, as long as every item of the list keeps to the same one.

Under "Terms of service", the first paragraph says "you must read and accept them before you use it, as the terms themselves say". The quotation it introduces says that the terms "must be read, understood and accepted by a human in authority before using our service". The paragraph names the reader where the quotation names a human in authority, and it leaves out "understood". The README is to say who must read, understand and accept the terms in the quotation's own words, and to add no reading of who counts as a human in authority.

Under "Limits of the store and of the rules", the last item says "The node sends the requests of one execution one at a time, at least 200 ms apart." In n8n an execution is one run of a workflow, in which several MET Norway Weather nodes may run and one node may run more than once, as a node inside a loop does. n8n calls a node's `execute` once for each run of the node, and `execute` in `nodes/MetNorwayWeather/MetNorwayWeather.node.ts` makes a new requester with `createSpacedRequest` each time, so the queue and the spacing of 200 ms hold within one run of a node. Within one execution, two MET Norway Weather nodes each keep their own spacing, and so does each run of a node that runs several times. n8n runs them one after another, and nothing holds the first request of one run 200 ms after the last request of another. R-REQ-04 asks that the requests made during one execution go out one at a time and at least 200 ms apart. This issue asks the README to describe what the code does now. The code and R-REQ-04 stay as they are, and the issue does not ask whether the requests of separate runs ought to be spaced.

Each of these should say what the node does, in the plain style of the node's public text. The headings stay as they are, since the tests of {{x02}}, {{m25}}, {{m29}} and {{m31}} read parts of the README by their headings.

## Acceptance criteria

The criteria say what each text must state. Where a criterion gives phrases, a test can look for them, and a reviewer reads the rest. The README's text is read with blockquote marks, backticks and asterisks removed. A sentence is a run of text that ends with ". ", "? " or "! ", or at the end of the paragraph or list item, and "e.g." does not end one. Phrases are compared in any letter case unless a line says otherwise. "The part on the credential" is every section whose heading contains "Contact", "the part on the terms" is every section whose heading contains "Terms of service", and "the part on what the node does" is the section under the heading "What the node does on your behalf", its subsections included. "The list of refused contacts" is the run of list items, with nothing but blank lines between them, that comes straight after the paragraph of the part on the credential that begins "What the node refuses". That paragraph keeps those words at its start. An item begins with the first character of its text as read above.

### 1. The part on the credential names every Contact the node refuses [R-DOC-01, R-ID-04, R-ID-05, R-ID-06, R-ID-07]

```gherkin
Scenario: Every kind of Contact the node refuses
  Given the README
  When a reviewer reads the part on the credential
  Then it names, in words a user understands, every kind of Contact that checkContact refuses, as this issue lists them, and gives no Contact the node accepts as refused
  And it says that MET's example contacts, MyTestApp, mozilla and the generic client names are refused in any letter case
  And it gives "The Contact in the MET Norway Weather API credential cannot be used" as the message of the error the node stops with, and "Enter an email address or a web address where MET Norway can reach whoever runs this n8n instance." as its description
  And the part contains "The Contact in the MET Norway Weather API credential cannot be used" in that letter case
  And a sentence or list item of that part contains "is empty"
  And a sentence or list item of that part contains "one @"
  And a sentence or list item of that part contains "before the @"
  And a sentence or list item of that part contains "no host"
  And a sentence or list item of that part contains both "host" and "space"
  And a sentence or list item of that part contains both "begins with a dot" and "two dots in a row"
  And the part still lists every form of Contact it lists now, and a sentence or list item of it still contains both "host" and "dot"
```

The last line is the tests of {{m25}} and {{m31}} that already pass.

### 2. The list of refused contacts keeps to one form [R-DOC-01]

```gherkin
Scenario: One form for every item of the list
  Given the README
  When a reviewer reads the list of refused contacts
  Then every item of it is a sentence of its own, or every item of it is a part of the sentence that introduces the list
  And either every item of it begins with a capital letter and ends with a full stop, or every item of it begins with a lower-case letter, is one sentence, and ends with a full stop only when it is the last item
```

### 3. The part on the terms says who accepts them [R-DOC-02]

```gherkin
Scenario: A human in authority accepts the terms
  Given the README
  When a reviewer reads the part on the terms
  Then it says, outside the quotation, that MET's terms are to be read, understood and accepted by a human in authority before the node is used, in the quotation's words
  And it adds no reading of who counts as a human in authority
  And no sentence of that part contains "you must read and accept them"
  And a paragraph of that part other than the one that holds the quotation contains "authority"
  And it still links to "https://api.met.no/doc/TermsOfService" and holds the quotation of R-DOC-02 character for character
```

### 4. The spacing of requests is given for one run of a node [R-REQ-04, R-DOC-03]

```gherkin
Scenario: Requests of one run, of several runs in one execution and of executions at the same time
  Given the README
  When a reviewer reads the part on what the node does
  Then it says that a node sends the requests of one run one at a time, at least 200 ms apart
  And it says that within one execution two MET Norway Weather nodes, or the runs of one node that runs several times, as in a loop, each keep their own spacing, so nothing holds the requests of one run 200 ms from those of another
  And it still says that executions of the node that run at the same time each keep their own spacing, so their requests are not spaced from each other
  And no sentence of the README contains both "200 ms" and "requests of one execution"
  And a paragraph or list item of that part contains "200 ms", "one run" and "loop"
  And every paragraph or list item of the README that contains "200 ms" contains "one execution" and "same time"
  And it still says that MET does not state how its limit of 20 requests a second applies to a package shared by many installations
```

The sixth line is the test of {{m31}} that already passes, so the paragraph or list item that gives the 200 ms keeps "one execution" and "same time".

### 5. Each scenario has a test that fails before the change

The change comes with tests that check the phrases of every scenario above. Each scenario has a test that fails on the README before the change and passes after it. The tests that exist for the README, those of {{x02}}, {{m25}}, {{m29}} and {{m31}}, pass after it as well.

## Recorded responses

This issue needs no recorded response.

## Depends on

- {{x02}}: the README.
- {{m25}}: the README's line on the host of the Contact, and the tests that read the README by its headings.
- {{m29}}: the README's part on the limits of the store, and the tests that read it.
- {{m31}}: the README's part on the terms, its line on the spacing of 200 ms and its list of refused contacts, and the tests that read them.

## Out of scope

- The node's code, the check of the Contact, the spacing of its requests and the messages it raises stay as they are. Only what the README says of them changes.
- R-REQ-04 and the rest of the specification stay as they are. Whether the requests of separate runs of a node in one execution ought to be spaced is not part of this issue.
- The quotation of the terms stays word for word, with its link.
- The tests of {{x02}} look for "log" or "logs", "IP address" and "coordinates", for "200 characters", "control characters", "MyTestApp", "mozilla", "okhttp", "dalvik", "fhttp", "java", `example.com`, "localhost", ".example", ".test", ".invalid" and ".localhost", for "non-personal", and for "20 requests a second" and "installations". The tests of {{m31}} look in the part on the terms for "HTTP Request" and for a sentence with "other means" and "store", in the part on the credential for "User-Agent", for a sentence with "logs", "IP address" and "coordinates" and for every form of Contact the README lists now, "subdomains" among them, and in the whole README for no semicolon. These stay.
- Other parts of the README stay as they are.

## References

- `docs/specification.md` section 3 (Credential and identification), section 4 (Requests), section 14 (README) and section 16 (Known limits and open questions).
- `docs/requirements.md`: R-ID-04, R-ID-05, R-ID-06, R-ID-07, R-REQ-04, R-DOC-01, R-DOC-02 and R-DOC-03.
