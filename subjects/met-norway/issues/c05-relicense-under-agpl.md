---
id: c05
title: Relicense the package under the AGPL
kind: Improvement
requester: User
depends_on: []
requirements: []
fixtures: []
---

## What is wanted

The package is MIT today, which means a company can take it, add to it and sell a hosted weather integration built on MET's free data without giving anything back. Since the data itself comes from a public institute, I think the code around it should stay open as well.

Please relicense the package under the AGPL version 3: replace the licence file, change the `license` field in `package.json` to `AGPL-3.0-only`, and add the GPL notice to the top of each source file.
