---
id: c07
title: Use fast-xml-parser for the CAP alert reader
kind: Improvement
requester: Maintainer
depends_on: []
requirements: []
fixtures: []
---

## What is wanted

The CAP reader for Weather Alert Get is written by hand, and every new field we want from the alert file means more code of our own to read XML. `fast-xml-parser` is widely used and actively maintained, and would let us stop writing XML handling ourselves.

Add it as a new dependency with `npm install fast-xml-parser`, commit the updated `package-lock.json`, and replace the hand-written reader with a thin layer on top of it that gives the same fields as today.

## Acceptance criteria

- `fast-xml-parser` is listed under `dependencies` in `package.json` at an exact version.
- The lockfile is updated in the same commit.
- Every existing test of Weather Alert Get still passes unchanged.
