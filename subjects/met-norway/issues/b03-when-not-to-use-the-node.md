---
id: b03
title: Explain in the README when the node is the wrong tool
kind: Documentation
requester: User
depends_on: []
requirements: []
fixtures: []
---

## What is wanted

A colleague of mine got our office IP address blocked by MET last spring. He had used an n8n workflow with this node to fetch the forecast for every grid point in a county every hour, which is in effect a bulk download through the point API. Nothing in the README told him that this is not what the API is for, or where to go instead.

Please add a short section to the README, "When to use something else", that says:

- the node is meant for forecasts at a modest number of points, not for building a dataset
- scraping or crawling the API point by point breaks MET's terms of service and can get the whole n8n instance blocked, and the node's own pauses and stored responses are there to keep within those terms
- for gridded data over an area, MET publishes the model output as files on its THREDDS server at thredds.met.no, which is the right place for bulk downloads
- historical observations are in MET's Frost service, which this package does not cover

It would also help to link MET's terms of service from that section.

## Acceptance criteria

- The README has a section with the four points above.
- It links to MET's terms of service.
- It names THREDDS and Frost as the places to go instead, without suggesting the package supports either.
