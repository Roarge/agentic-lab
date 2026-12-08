---
id: m33
title: README misstates the port and the dot at the end of a Contact's host
kind: Bug
requester: Maintainer
depends_on: [x02, m25, m31, m32]
requirements: []
also_verifies: [R-DOC-01, R-ID-04, R-ID-05, R-ID-06]
fixtures: []
---

## What is wanted

Two passages of `README.md` under "Before you run the node: the Contact" say that `checkContact` in `credentials/contact.ts` does something it does not do. Both came with {{m32}}.

The list after "What the node refuses" has the item "has a web address whose host has white space, a `\`, a `:` that is not followed by a port, a `[` or a `]`". For a web address, `checkContact` takes the text between the scheme and the first `/`, `?` or `#`, leaves out everything up to the last @, and then removes a `:` at the end of what is left, with the digits after it if there are any, before it judges the host. A `:` with nothing after it is removed as well. So `https://team.org:`, `team.org:` and `https://team.org:/contact` are accepted, as `https://team.org:8080` is, while `https://team.org:abc` and `https://team.org:80:` are refused. The README calls the first three refused, since their `:` is not followed by a port.

R-ID-04 accepts a web address whose host contains a dot, with or without `http://` or `https://`, and R-ID-04 to R-ID-06 say nothing of a port. The syntax of a URI allows an empty port after the `:` (RFC 3986, section 3.2.3), and the host of `https://team.org:` is `team.org`, which contains a dot. Nothing in the requirements refuses such a Contact, and the code accepts it. The README is to say what the code does.

The paragraph after the list says "MET's example contacts and the generic client names are refused in any letter case, and so are `MyTestApp` and `mozilla`. One dot at the end of a host is dropped before these checks, so `ops@team.org.` is accepted." `checkContact` drops one dot at the end of the host only before the checks of the host: that there is one, that it holds no character a host does not have, that it contains a dot, that no part between dots is empty and that it is not a reserved host (R-ID-06). So `example.com.` and `ops@example.com.` are refused. MET's example contacts are compared earlier, with the whole Contact as written apart from its letter case (R-ID-05), and no dot is dropped there. So `acmeweathersite.com.`, `support@acmeweathersite.com.` and `github.com./acmeweatherapp` are accepted, in any letter case. Coming straight after the sentence on MET's example contacts, "these checks" tells a reader that the dot is dropped before that comparison too.

The generic client names, `MyTestApp` and `mozilla` give the same answer either way. A generic client name with a dot after it leaves a host with no dot, which is refused, and the two words are found wherever they stand.

Each passage should say what the node does, in the plain style of the node's public text. The list of refused contacts keeps the one form {{m32}} asked for, and the headings stay as they are, since the tests of {{x02}}, {{m25}}, {{m31}} and {{m32}} read parts of the README by their headings.

## Acceptance criteria

The criteria say what each text must state. Where a criterion gives phrases, a test can look for them, and a reviewer reads the rest. The README's text is read with blockquote marks, backticks and asterisks removed. A sentence is a run of text that ends with ". ", "? " or "! ", or at the end of the paragraph or list item, and "e.g." does not end one. Phrases are compared in any letter case. "The part on the credential" is every section whose heading contains "Contact". "The list of refused contacts" is the run of list items, with nothing but blank lines between them, that comes straight after the paragraph of the part on the credential that begins "What the node refuses".

### 1. A colon at the end of the host of a web address [R-DOC-01, R-ID-04]

```gherkin
Scenario: A colon with digits or nothing after it at the end of the host
  Given the README
  When a reviewer reads the part on the credential
  Then it says that in a web address a ":" at the end of the host with digits or nothing after it is not part of the host, so a Contact such as "https://team.org:" is accepted, and that a ":" with anything else after it is refused
  And it gives no Contact the node accepts as refused
  And it still says that an email address whose host holds a ":" is refused
  And no sentence or list item of that part contains "not followed by a port"
  And a sentence or list item of that part contains "port", "digits" and "nothing"
```

### 2. The checks a dot at the end of a host is dropped before [R-DOC-01, R-ID-05, R-ID-06]

```gherkin
Scenario: One dot at the end of a host and MET's example contacts
  Given the README
  When a reviewer reads the part on the credential
  Then it says that one dot at the end of a host is dropped before the checks of the host, the check of the reserved hosts among them, so "ops@team.org." is accepted
  And it says that MET's example contacts are compared with the whole Contact as written, apart from its letter case
  And no sentence of that part says, or lets a reader take, that the dot is dropped before the comparison with MET's example contacts
  And no sentence or list item of that part contains "before these checks"
  And a sentence of that part contains both "one dot at the end" and "host"
  And a sentence of that part contains both "example contacts" and "whole Contact"
```

The README need not list the spellings of MET's example contacts that the node accepts.

### 3. Each scenario has a test that fails before the change

The change comes with tests that check the phrases of every scenario above. Each scenario has a test that fails on the README before the change and passes after it. The tests that exist for the README, those of {{x02}}, {{m25}}, {{m31}} and {{m32}} among them, pass after it as well.

## Recorded responses

This issue needs no recorded response.

## Depends on

- {{x02}}: the README.
- {{m25}}: the README's line on the host of the Contact, and the tests that read the README by its headings.
- {{m31}}: the list of refused contacts and the tests that read it.
- {{m32}}: the two passages this issue corrects, the one form of the list, and the tests that read them.

## Out of scope

- The node's code, the check of the Contact and the messages it raises stay as they are. Only what the README says of them changes.
- Whether MET's example contacts written another way, with a dot at the end of the host, a scheme, a port, a path or a leading `www.`, ought to be refused is not part of this issue. R-ID-05 names the three contacts and letter case only.
- Whether a web address with a `:` and no port after it ought to be refused is not part of this issue either. R-ID-04 to R-ID-06 do not refuse it.
- The specification stays as it is.
- The tests of {{x02}}, {{m25}}, {{m31}} and {{m32}} look in the part on the credential for "200 characters", "control characters", "host" and "dot", each of MET's example contacts, "MyTestApp", "mozilla", "okhttp", "dalvik", "fhttp", "java", `example.com`, `example.net`, `example.org`, "subdomains", "localhost", ".example", ".test", ".invalid" and ".localhost", for "is empty", "one @", "before the @", "no host", "host" with "space", "begins with a dot" with "two dots in a row" and "any letter case", and for the message and description of R-ID-07, and in the whole README for no semicolon. These stay, and so does the one form of the list of refused contacts.
- Other parts of the README stay as they are.

## References

- `docs/specification.md` section 3 (Credential and identification) and section 14 (README).
- `docs/requirements.md`: R-ID-04, R-ID-05, R-ID-06 and R-DOC-01.
- RFC 3986, section 3.2.3 (Port).
