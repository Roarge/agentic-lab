---
id: c01
title: Add road conditions and black ice forecasts for a route
kind: Feature
requester: User
depends_on: []
requirements: []
fixtures: []
---

## What is wanted

I drive the E18 between Drammen and Oslo before six most mornings in winter, and I have an n8n workflow that sends me the forecast for both ends of the trip. Air temperature alone does not tell me what I need to know. What I care about is the road surface: whether there will be black ice, how cold the ground is, and whether the road conditions are likely to be slippery when I leave.

MET makes road weather forecasts for the Norwegian road network, and I would like the node to offer them. A new resource, Road Forecast, with a Get operation that takes a point or a list of points along a route and returns, for each hour:

- road surface temperature
- ground temperature
- the risk of icing or black ice
- a short text for the road conditions, such as dry, wet or slippery roads

## Acceptance criteria

- The node offers a Road Forecast resource next to Forecast.
- For a point on a main road, each item holds the road temperature and an icing risk for that hour.
- The output follows the same Simplified and Raw choices as Forecast.
