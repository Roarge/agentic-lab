---
id: s03
title: Decide whether a Contact value can be used
kind: Feature
requester: Maintainer
depends_on: []
requirements: [R-ID-04, R-ID-05, R-ID-06]
fixtures: []
---

## What is wanted

MET's terms ask every client for a way to reach its operator, and warn that a client MET cannot contact risks being blocked without warning. The Contact an operator types into the credential goes into every request, so the node must judge it first. A usable Contact, once trimmed, is at most 200 characters on one line and is either an email address or a web address whose host contains a dot. MET's own example contacts, `MyTestApp`, anything imitating a browser and the generic client names MET bans are refused, as are hosts reserved for examples, where no person can be reached. This issue gives the yes or no answer that the credential and every request rely on.

## Acceptance criteria

In these scenarios an email address is given as a table of its local part and host, which the test joins with a single `@` and nothing else.

### 1. Web addresses with a dotted host are usable [R-ID-04]

```gherkin
Scenario Outline: A web address is accepted with or without a scheme
  Given the Contact is "<contact>"
  When the node decides whether the Contact can be used
  Then the Contact is accepted

  Examples:
    | contact                      |
    | https://vaerlogg.no/kontakt  |
    | http://vaerlogg.no           |
    | vaerlogg.no                  |
    | vaerlogg.no/om-oss           |
```

### 2. Email addresses are judged by their parts and their host [R-ID-04, R-ID-06]

```gherkin
Scenario: An email address needs a local part and a dotted host that reaches someone
  Given these Contacts, each made of a local part, "@" and a host
    | local part | host              | outcome  |
    | drift      | vaerlogg.no       | accepted |
    | drift      | vaerlogg          | refused  |
    | drift      | mail.example.com  | refused  |
    | drift      | vaerlogg.test     | refused  |
  When the node decides whether each Contact can be used
  Then each Contact gets the outcome in its row
```

### 3. Length is counted after trimming, up to 200 characters [R-ID-04]

```gherkin
Scenario Outline: The trimmed Contact may hold at most 200 characters
  Given the Contact is "https://vaerlogg.no/" followed by <count> letters "a", with <pad> spaces before and after it
  When the node decides whether the Contact can be used
  Then the Contact is <outcome>

  Examples:
    | count | pad | outcome  |
    | 180   | 0   | accepted |
    | 180   | 2   | accepted |
    | 181   | 0   | refused  |
```

The first row is exactly 200 characters and the third 201.

### 4. Control characters and line breaks are refused [R-ID-04]

```gherkin
Scenario Outline: A Contact that would not stay on one header line is refused
  Given the Contact is "https://vaerlogg.no" then <inserted> then "/kontakt"
  When the node decides whether the Contact can be used
  Then the Contact is refused

  Examples:
    | inserted                                   |
    | a tab character (U+0009)                   |
    | a line feed (U+000A)                       |
    | a carriage return and a line feed          |
    | the character U+0000                       |
```

### 5. Values that are neither form are refused [R-ID-04]

```gherkin
Scenario Outline: A Contact without a dotted host is refused
  Given the Contact is "<contact>"
  When the node decides whether the Contact can be used
  Then the Contact is refused

  Examples:
    | contact               |
    | vaerlogg              |
    | https://vaerlogg      |
    | n8n weather workflow  |
```

```gherkin
Scenario Outline: An empty Contact is refused
  Given the Contact is <value>
  When the node decides whether the Contact can be used
  Then the Contact is refused

  Examples:
    | value                 |
    | the empty text        |
    | three spaces          |
```

### 6. MET's example contacts and look-alikes of a browser are refused, ignoring case [R-ID-05]

```gherkin
Scenario Outline: MET's examples and anything containing mytestapp or mozilla are refused
  Given the Contact is "<contact>"
  When the node decides whether the Contact can be used
  Then the Contact is refused

  Examples:
    | contact                              |
    | acmeweathersite.com                  |
    | AcmeWeatherSite.COM                  |
    | support@acmeweathersite.com          |
    | github.com/acmeweatherapp            |
    | https://mytestapp.no                 |
    | https://vaerlogg.no/MyTestApp        |
    | https://mozilla.org                  |
    | https://vaerlogg.no/mozilla-firefox  |
```

### 7. Generic client names MET bans are refused [R-ID-05]

```gherkin
Scenario Outline: A Contact equal to or starting with a banned client name and "/" is refused
  Given the Contact is "<contact>"
  When the node decides whether the Contact can be used
  Then the Contact is refused

  Examples:
    | contact         |
    | okhttp          |
    | okhttp/4.12.0   |
    | OkHttp/4.12.0   |
    | Dalvik/2.1.0    |
    | fhttp           |
    | Java/17.0.2     |
    | JAVA            |
```

Every value above also lacks a dotted host, so R-ID-04 alone would refuse it. The next scenario holds values that pass R-ID-04 and R-ID-06 and are refused only because of the banned name.

```gherkin
Scenario: An email address that starts with a banned name and "/" is refused
  Given these Contacts, each made of a local part, "@" and a host
    | local part     | host         | outcome  |
    | okhttp/drift   | vaerlogg.no  | refused  |
    | Dalvik/drift   | vaerlogg.no  | refused  |
    | java/drift     | vaerlogg.no  | refused  |
    | java           | vaerlogg.no  | accepted |
  When the node decides whether each Contact can be used
  Then each Contact gets the outcome in its row
```

In the last row `java` is followed by `@`, neither the end of the value nor `/`, so R-ID-05 does not refuse it.

### 8. Names that merely begin like a banned client are usable [R-ID-05]

```gherkin
Scenario Outline: A banned name followed by anything other than the end or "/" does not refuse the Contact
  Given the Contact is "<contact>"
  When the node decides whether the Contact can be used
  Then the Contact is accepted

  Examples:
    | contact                   |
    | okhttp.vaerlogg.no        |
    | javavaer.no               |
    | https://vaerlogg.no/java  |
```

### 9. Hosts reserved for examples are refused [R-ID-06]

```gherkin
Scenario Outline: A web address whose host reaches no person is refused
  Given the Contact is "<contact>"
  When the node decides whether the Contact can be used
  Then the Contact is refused

  Examples:
    | contact                        |
    | https://example.com/kontakt    |
    | example.net                    |
    | www.example.org                |
    | http://localhost/kontakt       |
    | vaerlogg.example               |
    | https://vaerlogg.test          |
    | vaerlogg.invalid               |
    | app.localhost                  |
```

### 10. Hosts that only resemble reserved ones are usable [R-ID-06]

```gherkin
Scenario Outline: A host that is not a reserved name or one of its subdomains is accepted
  Given the Contact is "<contact>"
  When the node decides whether the Contact can be used
  Then the Contact is accepted

  Examples:
    | contact                           |
    | notexample.com                    |
    | example.com.vaerlogg.no           |
    | test.vaerlogg.no                  |
    | https://vaerlogg.no/example.com   |
```

## Recorded responses

This issue needs no recorded response, since every scenario is a pure input and its answer.

## Out of scope

- The User-Agent built from an accepted Contact: {{s04}}.
- The message, its description and stopping before any request when the Contact is refused, and the credential test refusing without a request: {{m01}}.
- What MET does with a refused or banned value, a 403: {{m05}}.
- Explaining the accepted and refused forms to users: {{x02}}.
- The requirements do not say whether the host checks of R-ID-06 ignore case, as in `EXAMPLE.COM`, or how a port such as `vaerlogg.no:8080` or a user part before `@` in a web address affects the host. No scenario decides these.

## References

- `docs/specification.md` section 3, Credential and identification.
- `docs/requirements.md`: R-ID-04, R-ID-05, R-ID-06.
