---
id: b05
title: Explain in CONTRIBUTING.md how to work without a Contact of your own
kind: Documentation
requester: Maintainer
depends_on: []
requirements: []
fixtures: []
---

## What is wanted

Two recent pull requests from new contributors included a `.env` file with the contributor's own email address as the Contact, and one asked in a comment where to get an API key. Neither is needed, and the first should never be committed. `CONTRIBUTING.md` says nothing about either.

Add a section to `CONTRIBUTING.md` that explains:

- MET Norway's API needs no API key, token or secret of any kind. The only thing it asks for is a Contact in the User-Agent.
- The tests never contact MET. They use the recorded responses, so no Contact of your own is needed to run them.
- To try the node against the live API in a local n8n, put your Contact in an n8n credential, never in a file in the repository. An env file with a personal address in it must not be committed.

## Acceptance criteria

- `CONTRIBUTING.md` has the section with the three points above.
- Nothing else in the repository changes.
