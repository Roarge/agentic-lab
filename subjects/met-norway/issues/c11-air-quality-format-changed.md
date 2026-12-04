---
id: c11
title: Re-record the air quality responses and update the specification
kind: Maintenance
requester: Maintainer
depends_on: []
requirements: []
fixtures: []
---

## What is wanted

MET changed the Air Quality answer at the start of the month. The daily entries now carry the same variables as the hourly ones, and `reason` is no longer null. Our recorded responses still hold the old shape, so the tests pass while the node is wrong against the live API.

Re-record the Air Quality responses from MET, replace the old fixtures with the new recordings, and update the specification and the requirements so that they describe the new daily entries. The scenarios in the Air Quality issue that test for fewer variables on daily entries should then be changed to match.

## Acceptance criteria

- New recordings for the station and the coordinate requests are in place of the old ones.
- `docs/specification.md` and `docs/requirements.md` describe the new daily entries.
- The Air Quality tests pass against the new recordings.
