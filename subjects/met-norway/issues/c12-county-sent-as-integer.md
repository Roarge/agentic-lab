---
id: c12
title: County is sent as 03 although MET's OpenAPI says integer
kind: Bug
requester: User
depends_on: []
requirements: []
fixtures: []
---

## What is wanted

I was reading through the Weather Alert issues before building a workflow on Get Many and noticed that the county filter is padded, so `3` goes out as `03`. MET's OpenAPI description for `metalerts/2.0/current.json` declares `county` as an integer, and an integer has no leading zero. If MET ever validates the parameter strictly, every one-digit county will start failing.

I think the padding is a mistake, and so is the scenario that was agreed for it. The expected query in the Oslo case reads `county=03` and ought to read `county=3`. The line in the requirements document that the scenario is taken from says counties have two digits, and it would need to be brought into line as well, otherwise the next person to read it will put the padding back.

Once those two say the same thing, the code itself is a one-line change.

## Acceptance criteria

- County `3` is sent as `county=3`.
- County `46` is still sent as `county=46`.
