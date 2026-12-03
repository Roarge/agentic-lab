# n8n-nodes-metno specification

Each rule carries the id of its entry in `requirements.md`, which gives the source, the exact texts and, where tests need them, recorded responses under `fixtures/`.

## 1. Scope

`n8n-nodes-metno` brings data from the MET Norway Weather API (https://api.met.no) into n8n. It holds an action node, MET Norway Weather, a polling trigger, MET Norway Weather Alert Trigger, and one credential type. Both nodes use n8n's programmatic style, because identification, coordinate handling, the response store and error mapping need code, and n8n accepts triggers only in that style.

The package leaves out forecasts of road ground conditions and of icing, images (sea-ice maps included), GRIB files, aviation and defence products, Frost, Locationforecast's legacy `classic` XML, Oceanforecast's deprecated `mox` XML, the MetAlerts archive, `all` and `test` feeds, and any place-name lookup.

## 2. Resources, operations and requests

Each operation must send exactly the request below, relative to `https://api.met.no/weatherapi` (R-REQ-03).

| Resource | Operation | Action label | Request path |
|---|---|---|---|
| Forecast | Get | Get a forecast for a location | `/locationforecast/2.0/compact` or `/complete` |
| Nowcast | Get | Get a nowcast for a location | `/nowcast/2.0/complete` |
| Weather Alert | Get Many | Get many current weather alerts | `/metalerts/2.0/current.json` |
| Weather Alert | Get | Get a weather alert by ID | `/metalerts/2.0/current?cap=<id>` |
| Weather Alert | Get Examples | Get example weather alerts | `/metalerts/2.0/example.json` |
| Sun and Moon | Get Sun Events | Get sun events for a location and date | `/sunrise/3.0/sun` |
| Sun and Moon | Get Moon Events | Get moon events for a location and date | `/sunrise/3.0/moon` |
| Ocean Forecast | Get | Get an ocean forecast for a point at sea | `/oceanforecast/2.0/complete` |
| Text Forecast | Get | Get a text forecast for Norwegian areas | `/textforecast/3.0/<type>.json` |
| Tide | Get | Get a tide forecast for a harbour | `/tidalwater/1.1/?harbor=<name>` |
| Air Quality | Get | Get an air quality forecast for a location | `/airqualityforecast/0.1/` |
| Subseasonal Forecast | Get | Get a subseasonal forecast for a location | `/subseasonal/1.0/complete` |

The bare MetAlerts path returns RSS, hence `.json`.

## 3. Credential and identification

MET's terms ask each client for a contact, or risk being blocked without warning. Every n8n installation has its own operator, so the contact comes from the operator's credential.

The credential type, MET Norway Weather API, must hold one required plain-text field, Contact (R-ID-01). Contact's default must be the empty text, and the package must contain no contact of its own (R-ID-02). Every request must carry `User-Agent: n8n-nodes-metno/<version> <contact>`, with the installed package version and the trimmed Contact (R-ID-03).

Contact must be an email address or a web address whose host contains a dot, at most 200 characters, with no control characters (R-ID-04). The node must refuse MET's own example contacts, `MyTestApp`, the generic client names MET bans and anything imitating a browser (R-ID-05). It must also refuse reserved example hosts such as `example.com` and `.test` names, where no person can be reached (R-ID-06). When the credential is missing or refused, the node must stop before any request with a message naming the Contact field and the description "Enter an email address or a web address where MET Norway can reach whoever runs this n8n instance." (R-ID-07).

MET names no endpoint for checking identity. The credential test must send `GET https://api.met.no/weatherapi/locationforecast/2.0/status.json`, the smallest response in scope, and pass on 200 (R-ID-08). A refused Contact must make the credential test fail without any request (R-ID-09).

## 4. Requests

The node must use HTTPS to `https://api.met.no/weatherapi/` with GET only, never HEAD (R-REQ-01). It must offer `Accept-Encoding: gzip, deflate` and read compressed and plain bodies alike, since Tidalwater answers uncompressed (R-REQ-02). Requests in one execution must go out one at a time, at least 200 ms apart, which keeps one node at a quarter of MET's limit of 20 a second (R-REQ-04). The node must never repeat a request on its own (R-REQ-05).

MET requires redirect support but answers an unknown path with `302 Found` and `Location: https://api.met.no/weatherapi/locationforecast/2.0/documentation`. The node must follow a redirect only to a non-documentation address under `https://api.met.no/weatherapi/`, for at most three steps, and must report a fourth redirect as R-ER-08 reports a refused one, whatever its target (R-REQ-06).

## 5. Coordinates and other inputs

MET's terms say to "truncate all coordinates to max 4 decimals", while its Getting Started page says to round them off. Both meet the limit, and rounding moves a point half as far at most. The node must round latitude and longitude to four decimals, halves away from zero, on the shortest decimal form of the value (R-CO-01). It must send the shortest decimal form, without trailing zeros or exponent, and -0 as 0, so 60.10004 goes out as `60.1` (R-CO-02). The terms promise 403 for five decimals and Getting Started 400. The node never sends them.

After rounding, the node must refuse latitudes outside -90 to 90, longitudes outside -180 to 180 and values that are not dot-decimal finite numbers, naming the parameter, before any request (R-CO-03). For the optional Altitude, which MET wants in whole metres, the node must round to the nearest metre and refuse values outside -500 to 9000 (R-CO-04). MET states no range.

## 6. Stored responses and repeat requests

MET's terms require caching, waiting for `Expires` and conditional requests. A node has no HTTP cache between executions and may not use files, so the store lives in workflow static data.

Each workflow node must keep in its static data, per normalised request URL, the stored body, its status, `Last-Modified` and `fetchedAt`, and the timing fields `Expires`, `Date`, receipt time, `revalidatedAt` and next allowed time (R-CA-01). The normalised URL must be scheme, host and path with query parameters sorted by name, rounded coordinates and no empty parameters, so settings like Output never cause a new request (R-CA-02).

The next allowed time must be the latest of `Expires` moved to the local clock (receipt time plus `Expires` minus `Date`), receipt time plus the product minimum, and receipt time plus five minutes, with a missing minimum counting as zero and a missing `Expires` or `Date` as the receipt time (R-CA-03). The floor is the package's own, because MET has sent a 304, and the `status` endpoint a 200, whose `Expires` was already past.

Locationforecast asks for 30 minutes between identical requests in the Nordic region and 3 hours elsewhere. Forecast's minimum must be 30 minutes inside latitude 55.0 to 71.5 with longitude 4.0 to 20.0, or latitude 60.0 to 71.5 with longitude 20.0 to 31.5, and 3 hours elsewhere (R-CA-04). The terms allow polling MetAlerts once every 10 minutes, so Get Many and Get Examples must have a 10-minute minimum (R-CA-05).

A repeat before the allowed time must return the stored body marked `source.fromStore` and send nothing (R-CA-06). After it, the node must send `If-Modified-Since` equal byte for byte to the stored `Last-Modified` (R-CA-07). A 304 must keep the stored body and `Last-Modified`, take its own `Expires`, `Date` and receipt time into the timing fields, set `revalidatedAt`, recompute the next allowed time and return the stored body marked as from the store (R-CA-08). `If-Modified-Since` does not work for beta or deprecated versions, which answer 203, and the node must not send it for a URL stored with status 203 (R-CA-09). CAP files never change once issued, and MET asks for each to be fetched once. A stored CAP file must be reused without any request (R-CA-10).

Only a 200 or 203 whose body parses must replace an entry, a 304 must change only what R-CA-08 names, and any other response must leave the entry as it was apart from the next allowed time set by R-ER-13 and R-ER-14 (R-CA-11). Bodies over 512 kB must not be stored, and a node must hold at most 20 bodies and 1 MB in total, removing the least recently used first and CAP files last (R-CA-12). The node must keep timing data for up to 200 URLs even without a body, and stop a too-early repeat with no stored body with a message giving when it is allowed (R-CA-13). Within one execution, items with the same normalised URL must cause at most one request (R-CA-14).

## 7. Output

Every operation must offer Output with Simplified (default), Raw and Selected Fields (R-OUT-01). In every operation, Raw must give one item per request holding `data`, MET's body unchanged as parsed JSON or a string, and `source` (R-OUT-02). What sections 8.1 to 8.9 add or change applies to Simplified and Selected Fields only. Selected Fields must keep only the simplified fields named in Fields, plus `source` (R-OUT-03).

Every item must carry `source` with `fetchedAt` (receipt of the 200 or 203), `revalidatedAt`, `expires` and `lastModified` as ISO 8601 UTC or null, `fromStore` and `product` (R-OUT-04). `source` must also hold `attribution`, `Data from MET Norway`, and `licenceUrl`, `https://api.met.no/license_data.html` (R-OUT-05). The only derived fields are `timeUtc` and `snapped`, and an item holding one must list it in `source.derived` with a `source.derivedNote` (R-OUT-06).

For Forecast, Nowcast, Ocean Forecast and Subseasonal Forecast, a simplified item must name each value by its path inside the time step with the segments `data`, `instant`, `details` and `summary` dropped and the rest joined with `_`, keep arrays unchanged, and name fields the node adds in camelCase (R-OUT-07). So `data.instant.details.air_temperature` becomes `air_temperature` and `data.next_6_hours.details.precipitation_amount` becomes `next_6_hours_precipitation_amount`. Each item must carry `units`, keyed by flattened name, for the fields it holds that have a unit in that response's `meta.units`, a period field taking the unit of its variable (R-OUT-08). The first step of `fixtures/locationforecast/lf-compact-bergen.json` gives this item, with `fetchedAt` the receipt time:

```json
{
  "time": "2026-12-03T21:00:00Z", "latitude": 60.3913, "longitude": 5.3221, "altitude": 12,
  "updated_at": "2026-12-03T20:29:35Z",
  "air_pressure_at_sea_level": 1037, "air_temperature": 8.4, "cloud_area_fraction": 100,
  "relative_humidity": 99.6, "wind_from_direction": 157, "wind_speed": 1.5,
  "next_12_hours_symbol_code": "cloudy",
  "next_1_hours_symbol_code": "cloudy", "next_1_hours_precipitation_amount": 0,
  "next_6_hours_symbol_code": "cloudy", "next_6_hours_precipitation_amount": 0,
  "units": {
    "air_pressure_at_sea_level": "hPa", "air_temperature": "celsius", "cloud_area_fraction": "%",
    "relative_humidity": "%", "wind_from_direction": "degrees", "wind_speed": "m/s",
    "next_1_hours_precipitation_amount": "mm", "next_6_hours_precipitation_amount": "mm"
  },
  "source": {
    "fetchedAt": "<receipt time>", "revalidatedAt": null,
    "expires": "2026-12-03T21:48:52Z", "lastModified": "2026-12-03T21:18:28Z",
    "fromStore": false, "product": "locationforecast/2.0",
    "attribution": "Data from MET Norway", "licenceUrl": "https://api.met.no/license_data.html"
  }
}
```

A variable MET does not send must be absent from the item, never null or zero, except in the Sun and Moon items of 8.4 (R-OUT-09). A 204 or an empty body must give no items in any mode, and in Simplified and Selected Fields so must a response with no features or time steps, except under R-OC-02 (R-OUT-10). Weather Alert and Text Forecast must offer Include Geometry, off by default (R-OUT-11). Every item must be paired with its input item (R-OUT-12).

## 8. Product behaviour

### 8.1 Forecast

Forecast must request `compact` (default) or `complete` with `lat`, `lon` and optional `altitude` (R-FC-01). Simplified output must be one item per time step in the response, in MET's order, with `time`, `latitude`, `longitude`, `altitude`, `updated_at` and flattened values, matching the worked item of section 7 (R-FC-02). `next_1_hours` exists only in the short range, the last step has `instant` alone, and `next_12_hours.details` is often `{}`. Each item must hold only the period fields MET sent for its step (R-FC-03). MET misspells `lightssleetshowersandthunder` and `lightssnowshowersandthunder`, as do the icon file names. Symbol codes must pass through unchanged (R-FC-04). Fields the data model omits, such as `apparent_air_temperature` and `symbol_confidence`, must appear flattened (R-FC-05). A Complete forecast for Tokyo lacks percentiles, probabilities and gusts, which R-OUT-09 covers.

### 8.2 Nowcast

Nowcast must request `complete` with `lat`, `lon` and optional `altitude`, one item per time step in the response (R-NC-01). `data.instant.details.precipitation_rate` becomes `precipitation_rate`, unit `mm/h`. MET puts `radar_coverage` (`ok`, `temporarily unavailable`, `no coverage`) in `properties.meta`, and every simplified item must carry it (R-NC-02). `precipitation_rate` appears only with good radar coverage, and steps after the first hold nothing else. Such steps, or steps lacking it, must succeed (R-NC-03).

### 8.3 Weather Alert

Get Many must request `current.json` with Language (`en` default, or `no`) and optional Event, Incident Name, Geographic Domain, County, Latitude with Longitude, and Risk Matrix Colour in lower case (R-AL-01). Risk Matrix Colour is in MET's OpenAPI file only, and `sort` orders RSS items only, so it is not offered. MET's text says counties have two digits, its OpenAPI file says integer, and the node follows the text. County must accept one or two digits and send two, so `3` becomes `03` (R-AL-02). MET answered county `99` with 200 and no alerts, so the County description must say an unknown code gives no alerts (R-AL-11). Latitude and Longitude must come together or not at all (R-AL-03).

Simplified output must be one item per feature with MET's properties except `resources`, `altitude_above_sea_level` and `ceiling_above_sea_level`, arrays such as `county` unchanged, plus `lang`, `intervalStart` and `intervalEnd` copied unchanged from `when.interval`, and `capUrl` from the `application/xml` resource (R-AL-04). From `awareness_level` such as `"2; yellow; Moderate"` and `awareness_type` such as `"10; rain"`, the node must add `awarenessLevel`, `awarenessColour`, `awarenessLevelName`, `awarenessTypeId` and `awarenessTypeName`, text unchanged (R-AL-05). For one recorded alert, CAP gave a ceiling of 900 (feet in CAP), the GeoJSON 2743, and MET's page says metres. Until that is resolved, altitude and ceiling must be left out of simplified output (R-AL-06).

Get takes an alert id or a CAP URL. It must request `current?cap=<id>` and refuse ids with characters other than letters, digits, `.`, `-` and `_` (R-AL-07). No XML parser is allowed, so a small reader written for CAP extracts a fixed set of fields. Simplified output must hold `identifier`, `sent`, `status`, `msgType`, an `info` list with `language`, `event`, `severity`, `certainty`, `onset`, `expires`, `headline` and `areaDesc` per block, and `xml` with the whole body (R-AL-08). Everything else is only in `xml`. The reader must ignore namespaces, decode predefined and numeric entities, keep CDATA literal and trim each element's text (R-AL-09). A recorded file had `info` blocks in `no` and `en-GB` and headlines with trailing spaces. Get Examples must request `example.json` with Language and give Get Many's item shape (R-AL-10).

### 8.4 Sun and Moon

Both operations must request `sun` or `moon` with `lat`, `lon`, Date when given and Offset, refusing a Date that is not `YYYY-MM-DD` (R-SM-01). MET does not check Offset, and `+25:00` returned 200. The node must accept only `+HH:MM` or `-HH:MM` from `-12:00` to `+15:00`, refuse `-00:00`, and send `+` as `%2B` (R-SM-02).

Simplified output must be four items in a fixed order, `sunrise`, `sunset`, `solarnoon`, `solarmidnight` or `moonrise`, `moonset`, `high_moon`, `low_moon`, each with `body`, `event`, `latitude`, `longitude`, `intervalStart` and `intervalEnd` copied from `when.interval`, and MET's fields for that event (R-SM-03). In polar night MET keeps `sunrise` with null `time` and `azimuth`. An event with null values or no object must still give its item, with `time`, `timeUtc` and its event fields null (R-SM-04). Event times lack seconds. Each simplified item must keep `time` and add a derived `timeUtc`, so `2026-12-04T09:22+01:00` gives `2026-12-04T08:22:00Z` (R-SM-05). MET documents the moon phase as `{"value": 288.54}` but sends a bare number. `moonphase` must be a number of degrees read from either form (R-SM-06).

### 8.5 Ocean Forecast

Ocean Forecast must request `complete` with `lat` and `lon` and give one simplified item per time step in the response, so `data.instant.details.sea_water_temperature` becomes `sea_water_temperature` (R-OC-01). On land away from the coast MET answers 200 with `meta.error` `no data at the given location` and empty `timeseries`. In Simplified and Selected Fields the item must fail with an error advising a point at sea (R-OC-02). Near the coast MET moves the point, and `lat=60.4&lon=4.5` came back as `[4.5142, 60.393]`. Simplified items must carry the returned and requested coordinates and a derived `snapped` flag (R-OC-03).

### 8.6 Text Forecast

Forecast Type offers Land Overview, Coast, Sea, Sea in WMO Terms and Severe Weather Outlook, with Language for Coast and Sea. The request must be `/<type>.json` for `landoverview`, `coast_en`, `coast_no`, `sea_en`, `sea_no`, `sea_wmo` or `severe-weather-outlook` (R-TX-01). MET's format page lists `name`, `forecasttype` and `text`, but responses carry `area`, `title` and `text`, and `sea_en` adds warning fields that are often empty strings. Simplified items must be one per feature with every property as sent, plus `intervalStart` and `intervalEnd` copied from `when.interval` and the collection's other top-level fields, such as `lang`, `lastChange` and the `synoptic` text of `sea_en` (R-TX-02).

### 8.7 Tide

MET's harbour list changes without notice, so Harbour is free text. The node must send it trimmed, in lower case and UTF-8 encoded, as in `bod%C3%B8` (R-TD-01). An unknown name gets 400 listing every current harbour, and the description must include that list (R-TD-02).

The body is fixed-column text with Norwegian headings, rows indented by a space and columns separated by runs of spaces. Simplified output must be one item per data row, a row being a line of 13 whitespace-separated numbers, with `time` in ISO 8601 UTC and `surge`, `tide`, `total` and five `surgePercentile` values, `-0.00` read as 0 (R-TD-03). Simplified items must carry `harbour` and `lastUpdated` from the heading lines, trimmed, and `units` of `m` (R-TD-04). A body with no line whose tokens are the column names, or with no data rows, must count as unreadable (R-TD-05).

### 8.8 Air Quality

The request must send `lat`, `lon` and `areaclass` (default `grunnkrets`), or `station` alone, plus optional `filter_vars` (R-AQ-01). `reftime` is "not deterministic" and `show=metadata` has no documented shape, so neither is offered. The operation description must say MET may change this product without notice (R-AQ-02). Most entries are hourly, with `from` equal to `to`, 37 variables and an empty `reason`. The last entries span about a day, from 23:00 to 22:00 UTC, with 9 variables and `reason` null. Simplified output must be one item per `data.time` entry with `from`, `to`, `reftime`, each variable's value, `units`, and `reasonVariables` and `reasonSources` only when MET sends `reason` (R-AQ-03). MET sends location coordinates as strings like `"5.32210"`, and simplified items must carry location fields with numeric coordinates (R-AQ-04). Outside Norway MET answers 400 with JSON `{"detail":"unknown location: ..."}`. That answer must be reported as outside Norway under R-ER-04, and other `detail` texts passed into the description (R-AQ-05).

### 8.9 Subseasonal Forecast

Subseasonal Forecast must request `complete` with `lat`, `lon` and optional `altitude` and give one simplified item per time step in the response, with `next_24_hours` and, where present, `next_7_days` values, so `data.next_7_days.details.precipitation_amount` becomes `next_7_days_precipitation_amount` (R-SS-01).

## 9. Errors

The node must answer statuses as this table shows, with the exact messages given (R-ER-01 to R-ER-07). An API error reports a response from MET. An input error reports something the node found itself.

| Id | Response | Kind | Failure cause | Message |
|---|---|---|---|---|
| R-ER-01 | 400 | API | `configuration-invalid` | MET Norway did not accept the request parameters |
| R-ER-02 | 403 | API | `credential-invalid` | MET Norway refused the request |
| R-ER-03 | 404 | API | none | MET Norway has no data for this request |
| R-ER-04 | 422 | API | `configuration-invalid` | The location is outside the area covered by `<resource>` |
| R-ER-05 | 429 | API | `rate-limited` | MET Norway is limiting requests from this n8n instance |
| R-ER-06 | 502, 503, 504 | API | `temporarily-unavailable` | MET Norway is temporarily unavailable |
| R-ER-07 | Other failing status | API | none | MET Norway answered with status `<n>` |

Coverage for 422: Forecast covers the whole globe, so a 422 there is not expected and its description carries MET's own line in place of a coverage. Nowcast and Subseasonal Forecast cover Norway, Sweden, Finland and Denmark (MET's own text says "the Nordic area"), Ocean Forecast the seas of Northern and Western Europe, Air Quality Norway. No rate-limit headers have been seen, so 429 carries no retry time.

A redirect refused by R-REQ-06, including a fourth redirect whatever its target, and a 200, 203 or 204 response with an HTML content type must fail as an input error with cause `configuration-invalid` and the message "MET Norway does not recognise the request path" (R-ER-08). A failing status goes to R-ER-01 to R-ER-07 whatever its content type. In November 2026 MET served truncated 200 bodies that its caches kept. A non-empty 200 or 203 body that does not parse must fail as an API error with cause `temporarily-unavailable` (R-ER-09). A 203 marks a deprecated or beta version, and its items must succeed with `source.warning` saying so (R-ER-10). With Continue On Fail, every operation must output `{ "error": <message> }` paired with the failing input and go on (R-ER-11).

MET asks clients to limit traffic at once when refused. After a 403 or 429 the node must send no further request in that execution, and with Continue On Fail each remaining item must get the same error without a request (R-ER-12). After a 429 the node must record a 10-minute quiet period in its static data, sending nothing during it and returning stored bodies where it has them, otherwise stopping with a message giving the end time (R-ER-13). After a 502, 503 or 504 the node must not request the same URL for 60 seconds (R-ER-14). A 403 must set no quiet period, because the operator may correct the Contact and try again (R-ER-15).

## 10. Weather alert trigger

The trigger must be a polling node with the credential, Get Many's filters, Include Geometry and Include Alerts Active at Start, emitting items as in R-AL-04 and R-AL-05 (R-TR-01). n8n's documentation describes no way for a node to enforce a poll interval, so the trigger must record each request time in its static data and stay silent when polled within 10 minutes of the last (R-TR-02).

MetAlerts' `lastChange` and `Last-Modified` change when no alert has. The trigger must detect change only by comparing feature ids with those stored, emit unseen ids, and forget an id 7 days after it was last present (R-TR-03). An update is a new CAP message with its own id and `type` `Update`, so new and updated alerts are both caught. MET is silent on whether cancellations reach the GeoJSON feed.

On its first poll the trigger must store the current ids and emit nothing unless Include Alerts Active at Start is on (R-TR-04). It must keep a store entry for its feed URL, send `If-Modified-Since` by R-CA-07 and treat 304 as nothing new (R-TR-05). A failed poll must raise the error of section 9 with ids unchanged, so n8n can back off on the failure cause (R-TR-06). In manual mode it must return the first alert of `example.json` with `sample: true`, without touching stored ids or request time (R-TR-07). That manual request must follow the store rules of section 6, and the 10-minute minimum of R-CA-05 must apply to the trigger's requests to the alert feed and to this request to the example endpoint (R-TR-08).

## 11. Use as a tool for AI agents

The action node must be usable as a tool for AI agents in n8n, and the trigger must not (R-AG-01). The node description and the coordinate descriptions must say the node takes decimal-degree coordinates and cannot look up place names (R-AG-02). Each parameter description must give meaning, unit or format and an `e.g.` example, including direction conventions (wind and waves "coming from", currents "moving towards") and the Nowcast radar note (R-AG-03).

## 12. Language

The interface, messages and documentation must be in English (R-LG-01). Alert Language must default to English and say that English text transliterates names, so Frøya becomes Froeya (R-LG-02). Text Forecast must default to English for Coast and Sea, say Land Overview is Norwegian only, and say MET does not state the outlook's language (R-LG-03). Norwegian text from MET must pass through untranslated, and the descriptions of Alert Language, the Land Overview option of Forecast Type, the Norwegian option of Text Forecast Language for Coast and Sea, and the Air Quality operation must say where it occurs (R-LG-04).

## 13. Interface conventions

Resource and Operation must follow n8n's standard parameter settings and the names in section 2 (R-UI-01). Boolean descriptions must start with "Whether" and placeholders with "e.g." (R-UI-02). Messages and descriptions must avoid the words error, problem, failure and mistake, and the item concerned must go to n8n as the error's item index, not into the message (R-UI-03).

## 14. README

The README must explain the contact requirement, the accepted and refused forms, and that MET logs the server's IP address and coordinates (R-DOC-01). It must link to https://api.met.no/doc/TermsOfService and quote exactly that "The Terms of Service constitute a legally binding agreement which must be read, understood and accepted by a human in authority before using our service." (R-DOC-02). It must describe the store, minimum intervals, quiet periods, size limits, the `fromStore` marker and the limits of section 16 (R-DOC-03), the attribution, the NLOD 2.0 and CC BY 4.0 licences and derived fields (R-DOC-04), and that the package is not made by or endorsed by MET Norway, Yr or NRK (R-DOC-05). It must advise against schedules on the hour and Retry On Fail with short waits, explain the trigger's 10-minute floor and ask users to filter alerts, which MET calls costly to produce (R-DOC-06). It must give usage examples and mention Always Output Data for empty results (R-DOC-07).

## 15. Release

The package must have no run-time dependencies (R-REL-01). Node and credential code must not use environment variables or files (R-REL-02). Lint must pass in strict mode, as must `npx @n8n/scan-community-package` (R-REL-03). Releases must be published from GitHub Actions with provenance (R-REL-04). Each node must have a codex file with categories Miscellaneous and Utility (R-REL-05). Icons must be SVG with light and dark variants and must not imitate MET Norway or Yr branding (R-REL-06). `package.json` must meet n8n's submission rules (R-REL-07). No name in the package may contain Yr or suggest it comes from MET Norway (R-REL-08).

## 16. Known limits and open questions

The store belongs to one workflow node, so two nodes asking for the same data each send a request.

The n8n pages cited here do not say when static data is saved. If only production executions save it, manual runs start with an empty store. To be confirmed.

MET publishes the Nordic region only as a map. The boxes of R-CA-04 give the longer interval to the southernmost part of Denmark, the Faroe Islands, Iceland and Svalbard, and the shorter one to part of Russian Karelia.

MET's limit of 20 requests a second covers all installations of a mobile app. MET is silent on shared packages.

The sources show n8n's error classes and failure causes but not which classes accept a failure cause, nor whether a credential test can check a field before sending. The class for each error, and the way R-ID-09 is met, are to be chosen from the installed `n8n-workflow` types. Failure declarations exist from n8n 3.37.
