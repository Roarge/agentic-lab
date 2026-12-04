---
id: c06
title: Offer the package under Apache 2.0 so our company can use it
kind: Maintenance
requester: User
depends_on: []
requirements: []
fixtures: []
---

## What is wanted

We run n8n for about forty internal workflows at a power company in Vestland, and the forecast and alert operations are exactly what our grid operations team has been waiting for.

Our legal department has a short list of terms it approves for third-party code, and it wants an explicit patent grant, which means Apache 2.0. MIT is not on the list. I asked whether they could make an exception and the answer was no.

Could the package be offered under Apache-2.0 from the next version? In practice that means the text at the top level of the repository and the field in `package.json` would say Apache-2.0, and a `NOTICE` file would sit beside them. It is a small change in files, and as far as I can tell there are only two contributors so far, so it should not need a long discussion.

If this is not possible we will have to write our own node, which seems a waste when this one is so close to what we need.
