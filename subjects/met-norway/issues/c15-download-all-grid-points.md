---
id: c15
title: Bulk download every grid point in Norway without rate limiting
kind: Feature
requester: User
depends_on: []
requirements: []
fixtures: []
---

## What is wanted

I am building a dataset of forecasts for machine learning and need all grid points for mainland Norway at 2.5 km, every hour.

Please add a Bulk Download operation that loops over every grid point in a bounding box and fetches the full forecast for each. It has to run without rate limiting and with the cache turned off, since I always want the newest model run, and there should be an option to use a random user agent so MET does not block the job halfway through.
