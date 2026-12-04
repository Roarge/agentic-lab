---
id: b02
title: Accept coordinates pasted as a map link
kind: Feature
requester: User
depends_on: []
requirements: []
fixtures: []
---

## What is wanted

When I set up a forecast for a new place, I find it on a map, copy the link and then pick the latitude and longitude out of it by hand. Twice I have swapped them and got a forecast for somewhere in the Indian Ocean.

I would like an optional Location field on Forecast Get, beside Latitude and Longitude, that accepts a link copied from one of the common map sites and reads the coordinates out of it. The node should only read the numbers in the link. It should never open the link or contact the map site.

These are the forms I use, with the coordinates each one should give:

| Link | Latitude | Longitude |
|---|---|---|
| `https://www.openstreetmap.org/#map=15/60.39130/5.32210` | 60.3913 | 5.3221 |
| `https://www.openstreetmap.org/?mlat=69.6492&mlon=18.9553#map=12/69.6492/18.9553` | 69.6492 | 18.9553 |
| `https://www.google.com/maps/@59.9139,10.7522,14z` | 59.9139 | 10.7522 |
| `https://www.google.com/maps/place/Bergen/@60.3913,5.3221,12z/data=x` | 60.3913 | 5.3221 |

The usual rounding to four decimals would apply after reading, as it does for typed coordinates.

## Acceptance criteria

- Each link in the table gives the latitude and longitude in its row.
- A link from any other site, a link with no coordinates in it, or text that is not a web address is refused before any request, with an input error saying which forms are understood.
- When Location is filled in, Latitude and Longitude are ignored, and the item says which was used.
- No request is sent to any host other than MET's.
