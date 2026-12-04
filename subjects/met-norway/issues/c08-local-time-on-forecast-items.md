---
id: c08
title: Give each forecast step its local time in Norway
kind: Improvement
requester: User
depends_on: []
requirements: []
fixtures: []
---

## What is wanted

I post a morning summary of the forecast for our sailing club to a chat channel. Forecast items carry `time` in UTC, which is correct, but every member reads the summary in Norwegian time, so each of my workflows has a Code node that turns `2026-12-04T06:00:00Z` into `07:00`. In the last week of March and October it goes wrong, because I add one hour by hand and forget the switch to summer time.

I would like each Simplified forecast item to carry a second field, `timeLocal`, with the same moment in the `Europe/Oslo` time zone, for example `2026-12-04T07:00:00+01:00`. A Time Zone parameter that defaults to `Europe/Oslo` would make it useful outside Norway too.

Time zone rules are notoriously easy to get wrong, so please do not write the conversion from scratch. Luxon gets daylight saving right for every zone and is what n8n itself uses in expressions, so the node can simply rely on it and stay small.

## Acceptance criteria

- `2026-12-04T06:00:00Z` gives `timeLocal` `2026-12-04T07:00:00+01:00` with the default time zone.
- `2026-07-01T06:00:00Z` gives `2026-07-01T08:00:00+02:00`.
- The hour on either side of the change at the end of March and the end of October is right.
