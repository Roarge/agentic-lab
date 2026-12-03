# MET Norway API fixtures

These files are real responses from the MET Norway Weather API (https://api.met.no), recorded on 3 December 2026 by `scripts/record-met.sh`. Each request has a body file and a `.meta.json` file beside it, grouped by product. The bodies are unchanged: they are the decompressed bytes exactly as received, including error texts and empty bodies. The meta file holds the request path and query, the request headers other than User-Agent, the UTC request time, the status code and a set of response headers (content-type, expires, last-modified, date, age, x-errorclass, location, cache-control, content-encoding, vary, content-length) when present.

The request list is `requests.tsv`. A row whose fixture already exists is skipped, so a second run fetches only what is missing.

## Rules the recorder follows

- HTTPS and GET only, never HEAD or POST.
- A User-Agent on every request, made of the tool name and version plus a contact. The contact is supplied at run time through the environment variable `MET_CONTACT` and is not stored in the script, the meta files or this folder. The first 28 requests, sent on 3 December 2026 between 21:18 and 21:22 UTC, carried a link to the owner's GitHub profile as contact. Requests sent after the change carry an address, and none had been sent at the time of writing. The table marks which is which.
- `Accept-Encoding: gzip, deflate`.
- Latitude and longitude with at most four decimals, enforced in code.
- One request at a time, 6 to 10 seconds apart.
- No request in minutes 59, 00 and 01 of any hour.
- Redirects are not followed, so a 302 is recorded as received.
- The run stops on any 403, 429 or 5xx status and nothing is retried.
- No URL is requested twice, except conditional repeats with `If-Modified-Since` taken from the `last-modified` of the source fixture. These wait until the source `expires` time has passed, and for Locationforecast until 31 minutes after the source request. Conditional repeats of MetAlerts wait at least 10 minutes.
- URLs already requested earlier the same evening were held back until 21:50 UTC.
- At most 60 requests in total.

## Requests made

| Time (UTC) | Status | Fixture | Contact | Request |
|---|---|---|---|---|
| 2026-12-03T21:18:29Z | 200 | `lf-compact-bergen` | profile link | `/locationforecast/2.0/compact?lat=60.3913&lon=5.3221&altitude=12` |
| 2026-12-03T21:18:37Z | 200 | `lf-complete-bergen` | profile link | `/locationforecast/2.0/complete?lat=60.3913&lon=5.3221&altitude=12` |
| 2026-12-03T21:18:43Z | 200 | `lf-complete-tokyo` | profile link | `/locationforecast/2.0/complete?lat=35.6762&lon=139.6503` |
| 2026-12-03T21:18:53Z | 400 | `lf-compact-lat91` | profile link | `/locationforecast/2.0/compact?lat=91&lon=5.3221` |
| 2026-12-03T21:19:01Z | 400 | `lf-compact-nolat` | profile link | `/locationforecast/2.0/compact?lon=5.3221` |
| 2026-12-03T21:19:10Z | 302 | `lf-unknown-endpoint` | profile link | `/locationforecast/2.0/hourly?lat=60.3913&lon=5.3221` |
| 2026-12-03T21:19:16Z | 200 | `nc-complete-bergen` | profile link | `/nowcast/2.0/complete?lat=60.3913&lon=5.3221` |
| 2026-12-03T21:19:24Z | 422 | `nc-complete-tokyo` | profile link | `/nowcast/2.0/complete?lat=35.6762&lon=139.6503` |
| 2026-12-03T21:19:31Z | 200 | `ma-current-nofilter` | profile link | `/metalerts/2.0/current.json` |
| 2026-12-03T21:19:39Z | 200 | `ma-current-en-marine` | profile link | `/metalerts/2.0/current.json?lang=en&geographicDomain=marine` |
| 2026-12-03T21:19:48Z | 200 | `ma-current-en-county46` | profile link | `/metalerts/2.0/current.json?lang=en&county=46` |
| 2026-12-03T21:19:54Z | 200 | `ma-current-en-bergen` | profile link | `/metalerts/2.0/current.json?lat=60.3913&lon=5.3221&lang=en` |
| 2026-12-03T21:20:00Z | 200 | `ma-current-county99` | profile link | `/metalerts/2.0/current.json?county=99` |
| 2026-12-03T21:20:09Z | 200 | `sr-sun-bergen-winter` | profile link | `/sunrise/3.0/sun?lat=60.3913&lon=5.3221&date=2026-12-04&offset=%2B01:00` |
| 2026-12-03T21:20:16Z | 200 | `sr-moon-bergen-winter` | profile link | `/sunrise/3.0/moon?lat=60.3913&lon=5.3221&date=2026-12-04&offset=%2B01:00` |
| 2026-12-03T21:20:26Z | 200 | `sr-sun-longyearbyen-winter` | profile link | `/sunrise/3.0/sun?lat=78.2232&lon=15.6267&date=2026-12-04` |
| 2026-12-03T21:20:35Z | 200 | `sr-moon-longyearbyen-winter` | profile link | `/sunrise/3.0/moon?lat=78.2232&lon=15.6267&date=2026-12-04` |
| 2026-12-03T21:20:45Z | 200 | `sr-sun-bergen-summer` | profile link | `/sunrise/3.0/sun?lat=60.3913&lon=5.3221&date=2026-06-21&offset=%2B02:00` |
| 2026-12-03T21:20:55Z | 200 | `of-complete-sea` | profile link | `/oceanforecast/2.0/complete?lat=60.4&lon=4.5` |
| 2026-12-03T21:21:05Z | 422 | `of-complete-outside` | profile link | `/oceanforecast/2.0/complete?lat=1&lon=1` |
| 2026-12-03T21:21:10Z | 200 | `aq-point-bergen` | profile link | `/airqualityforecast/0.1/?lat=60.3913&lon=5.3221&areaclass=grunnkrets` |
| 2026-12-03T21:21:19Z | 400 | `aq-point-tokyo` | profile link | `/airqualityforecast/0.1/?lat=35.6762&lon=139.6503&areaclass=grunnkrets` |
| 2026-12-03T21:21:26Z | 200 | `tw-harbor-oslo` | profile link | `/tidalwater/1.1/?harbor=oslo` |
| 2026-12-03T21:21:35Z | 400 | `tw-harbor-invalid` | profile link | `/tidalwater/1.1/?harbor=narnia` |
| 2026-12-03T21:21:41Z | 200 | `tw-available` | profile link | `/tidalwater/1.1/available.json` |
| 2026-12-03T21:21:49Z | 200 | `ss-complete-bergen` | profile link | `/subseasonal/1.0/complete?lat=60.3913&lon=5.3221&altitude=12` |
| 2026-12-03T21:21:56Z | 422 | `ss-complete-tokyo` | profile link | `/subseasonal/1.0/complete?lat=35.6762&lon=139.6503` |
| 2026-12-03T21:22:04Z | 200 | `nc-complete-bergen-ims` | profile link | `/nowcast/2.0/complete?lat=60.3913&lon=5.3221` (If-Modified-Since from `nc-complete-bergen`) |
| 2026-12-03T21:50:38Z | 200 | `lf-status` | profile link | `/locationforecast/2.0/status.json` |
| 2026-12-03T21:50:44Z | 200 | `ma-current-en` | profile link | `/metalerts/2.0/current.json?lang=en` |
| 2026-12-03T21:50:53Z | 200 | `ma-example-en` | profile link | `/metalerts/2.0/example.json?lang=en` |
| 2026-12-03T21:51:01Z | 200 | `ma-cap-first-alert` | profile link | `/metalerts/2.0/current?cap=2.49.0.1.578.0.261203220000.0847_1_0` |
| 2026-12-03T21:51:09Z | 200 | `of-complete-inland` | profile link | `/oceanforecast/2.0/complete?lat=61.5&lon=9.5` |
| 2026-12-03T21:51:19Z | 200 | `aq-reftimes` | profile link | `/airqualityforecast/0.1/reftimes` |
| 2026-12-03T21:51:27Z | 200 | `tf-landoverview` | profile link | `/textforecast/3.0/landoverview.json` |
| 2026-12-03T21:51:36Z | 200 | `tf-sea-en` | profile link | `/textforecast/3.0/sea_en.json` |
| 2026-12-03T21:51:41Z | 200 | `tf-available` | profile link | `/textforecast/3.0/available.json` |
| 2026-12-03T21:51:47Z | 200 | `lf-compact-bergen-ims` | profile link | `/locationforecast/2.0/compact?lat=60.3913&lon=5.3221&altitude=12` (If-Modified-Since from `lf-compact-bergen`) |
| 2026-12-03T21:51:53Z | 200 | `ma-current-nofilter-ims` | profile link | `/metalerts/2.0/current.json` (If-Modified-Since from `ma-current-nofilter`) |
| 2026-12-03T22:40:48Z | 200 | `tf-coast-en` | profile link | `/textforecast/3.0/coast_en.json` |
| 2026-12-03T22:40:58Z | 304 | `tf-landoverview-ims` | profile link | `/textforecast/3.0/landoverview.json` (If-Modified-Since from `tf-landoverview`) |

One more request was made and its response not kept: at 22:07:41 UTC the conditional repeat of `/textforecast/3.0/landoverview.json` was sent, and the recorder failed on a reply without a body before writing its status down. The same request was sent again at 22:40:58 UTC, after the `Expires` time of the first response, and is the row for `tf-landoverview-ims` above.

## Credit and licence

Data from MET Norway.

- Terms and licence overview: https://api.met.no/doc/License
- Norwegian Licence for Open Government Data (NLOD) 2.0: https://data.norge.no/nlod/en/2.0
- Creative Commons Attribution 4.0 International (CC BY 4.0): https://creativecommons.org/licenses/by/4.0/
