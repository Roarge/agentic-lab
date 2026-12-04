---
id: c02
title: Forecast when the asphalt will freeze for our gritting crew
kind: Improvement
requester: User
depends_on: []
requirements: []
fixtures: []
---

## What is wanted

I work for a small municipality in Trøndelag, and we use n8n to decide when to send out the gritting lorries. The node is already a great help for the general forecast, thank you for it.

The air temperature at two metres is not quite what the crew needs, though. On clear nights the asphalt can be several degrees colder than the air, and the difference between a wet carriageway and one with a thin glaze of frozen rain on it is the whole decision. As far as I know MET runs a model for exactly this, for the state of the carriageway itself rather than the air above it.

Could the node fetch that as well? For a list of points along our municipal routes we would want, hour by hour, the temperature of the asphalt, whether frost or a glaze is expected to form on it, and how slick it is likely to be. Something like a new resource next to Nowcast would suit us, since we only look a few hours ahead.

Happy to share the route points we use if that helps with testing.
