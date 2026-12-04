---
id: c14
title: Let several sites share one copy of MET's ocean forecasts
kind: Improvement
requester: User
depends_on: []
requirements: []
fixtures: []
---

## What is wanted

I look after the n8n setup for a group of 38 fish farms along the coast of Nordland. Each site has its own n8n and asks Ocean Forecast for its own pens every hour, and because the sites sit close together, MET gets nearly the same request 38 times. That seems wasteful for MET and it is slow for us when the link out of a site is poor.

We already run a small service in our own data centre, at metproxy.havbruk-data.no, that keeps a copy of whatever MET last answered and passes it on to anyone in the group who asks. It speaks exactly the same paths as MET, so `/weatherapi/oceanforecast/2.0/complete` works there unchanged.

What we need from the node is an optional Base Address field in the credential, empty by default. When it is filled in, the node sends its requests there in place of MET's own address. Everything else, the User-Agent, the spacing and the store, would stay as it is. This would also help anyone who has to go through a company gateway to reach the internet at all.

## Acceptance criteria

- With Base Address empty, nothing changes.
- With Base Address set, every request goes to that host with the same path and query.
