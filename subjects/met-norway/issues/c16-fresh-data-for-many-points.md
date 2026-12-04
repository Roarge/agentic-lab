---
id: c16
title: Forecasts for many points keep coming back stale
kind: Improvement
requester: User
depends_on: []
requirements: []
fixtures: []
---

## What is wanted

We sell short-term power, and our price model takes a wind and temperature forecast for about 4,000 points on a 1 km grid over Vestland and Rogaland every ten minutes. The workflow splits the grid into batches and runs Forecast Get once per point.

Two things get in the way.

First, most runs come back with data marked `source.fromStore`, or with "MET Norway allows this request again at" and a time. I understand MET publishes an `Expires` time, but our model is retrained on every run and needs whatever MET has right now. An option on Forecast Get, perhaps called Always Fetch, that sends the request whatever `Expires` says and skips the store would solve it.

Second, a run over 4,000 points takes more than 13 minutes because of the pause between requests, so runs overlap. The pause should be a setting with zero allowed, so we can decide for ourselves how fast to go.

A smaller point while you are in there: our security team does not want the company's address to appear in the header MET receives. A plain browser string in that header would be fine by them, and MET will still get a valid request.

## Acceptance criteria

- With Always Fetch on, every run sends a request for every point.
- With the pause set to 0, requests go out as fast as n8n can send them.
- The company address no longer appears in any outgoing header.
