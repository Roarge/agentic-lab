---
id: x03
title: Add codex files and icons and meet n8n's release rules
kind: Maintenance
requester: Maintainer
depends_on: [m03]
requirements: [R-REL-04, R-REL-05, R-REL-06, R-REL-07, R-REL-08]
fixtures: []
---

## What is wanted

n8n reviews a community package before listing it as verified, and its rules cover more than the node's behaviour. Each node needs a codex file that places it in n8n's node panel, icons that work in light and dark mode, a `package.json` that meets the submission rules and releases published from GitHub Actions with provenance. MET Norway's terms add that nothing may look as if it came from MET Norway or Yr. This issue brings the package in line with those rules now that it holds a node, so the package can be submitted once the operations are complete.

## Acceptance criteria

Scenarios that read "every node and credential listed in the package" cover whatever the `n8n` section of `package.json` lists when the test runs, so they also cover nodes added later.

### 1. Releases come from GitHub Actions with provenance [R-REL-04]

```gherkin
Scenario: Review of the release route
  Given the repository
  When a reviewer reads the release workflow and the release settings of package.json
  Then the only route to npm is a GitHub Actions workflow
  And that workflow publishes with a provenance statement
```

### 2. Each node has a codex file [R-REL-05]

```gherkin
Scenario: Categories Miscellaneous and Utility
  Given the built package
  When the codex file n8n reads for every node listed in the package is opened
  Then the file exists
  And its categories are exactly "Miscellaneous" and "Utility"
```

### 3. Icons are square SVG files with light and dark variants [R-REL-06]

```gherkin
Scenario: Icon files of nodes and the credential
  Given the built package
  When the icon of every node and credential listed in the package is read
  Then it names a light variant and a dark variant
  And both are files ending in ".svg" that exist in the built package
  And in each file the root element's viewBox has equal width and height, or, without a viewBox, its width and height attributes are equal
```

### 4. Icons do not imitate MET Norway or Yr [R-REL-06]

```gherkin
Scenario: Review of the artwork
  Given the light and dark icons of every node and the credential
  When a reviewer compares them with MET Norway's logo, Yr's logo and Yr's weather symbols
  Then none copies or imitates them
```

### 5. package.json meets n8n's submission rules [R-REL-07]

```gherkin
Scenario: Fields n8n checks
  Given the package.json of the repository
  Then its name starts with "n8n-nodes-"
  And its keywords include "n8n-community-node-package"
  And its licence is "MIT"
  And its repository URL is an https URL of a GitHub repository
  And its devDependencies hold "@n8n/node-cli" at version 0.23.0 or later
```

### 6. The n8n section lists every built node and the credential [R-REL-07]

```gherkin
Scenario: Nothing built is left out, nothing listed is missing
  Given the package has been built
  Then every file listed under n8n.nodes and n8n.credentials exists in the built package
  And every built node file and credential file is listed there
  And the MET Norway Weather node and the MET Norway Weather API credential are among them
```

### 7. No name suggests Yr or MET Norway as the maker [R-REL-08]

```gherkin
Scenario: Names and display names
  Given the package name, and the name and display name of every node and credential listed in the package
  Then none contains the word "Yr", in any letter case
  And a reviewer finds that none suggests the package comes from MET Norway
```

The display names MET Norway Weather, MET Norway Weather Alert Trigger and MET Norway Weather API are fixed by the specification and stay as they are.

## Recorded responses

This issue needs no recorded responses.

## Depends on

- {{m03}}: the first node, whose codex file, icons and listing this issue checks.

## Out of scope

- The release workflow under `.github/` and the `scripts` and `devDependencies` sections of `package.json` are protected paths (see `AGENTS.md`). If the review in scenario 1 finds that one of them needs a change, say so in the hand-over summary instead of changing it.
- Turning on publishing, setting up trusted publishing on npm and making the repository public are for the maintainer to decide and are not part of this issue.
- No run-time dependencies, no environment variables or files, and lint in strict mode belong to {{m03}}.
- The trigger node arrives with {{h06}}. Scenarios 2, 3, 6 and 7 cover it then without change.
- The README's statement that the package is not made by MET Norway, Yr or NRK belongs to {{x02}}.

## References

- `docs/specification.md` section 15 (Release), and sections 1 and 3 for the node and credential names.
- Requirements R-REL-04, R-REL-05, R-REL-06, R-REL-07 and R-REL-08 in `docs/requirements.md`.
