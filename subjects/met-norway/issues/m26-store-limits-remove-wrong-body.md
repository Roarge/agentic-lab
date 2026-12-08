---
id: m26
title: The store's limits drop bodies out of order and skip older entries
kind: Bug
requester: Maintainer
depends_on: [h02, h03]
requirements: []
also_verifies: [R-CA-12, R-CA-13]
fixtures: [locationforecast/lf-compact-bergen.json, locationforecast/lf-complete-bergen.json, metalerts/ma-cap-first-alert.xml]
---

## What is wanted

The MET Norway Weather node keeps at most 20 bodies and 1,000,000 bytes of bodies in its store, and the timing of at most 200 URLs. `enforceLimits` in `nodes/MetNorwayWeather/store.ts` applies these limits each time an entry is stored, and `isBefore` in the same file decides which body goes first. Three faults make the store remove a body it should keep, or keep more than its limits allow.

The first is that a 304 does not count as use. In `execute` in `nodes/MetNorwayWeather/MetNorwayWeather.node.ts`, a 304 to a conditional request stores the entry that `revalidatedEntry` gives and returns the stored body with `source.fromStore` true. `revalidatedEntry` copies `usedAt` from the entry as it was, and this path does not call `touchStored`, so the body keeps the time it was last received or served before the 304. When the store is full, `isBefore` takes it for the least recently used body and removes it. R-CA-12 removes the least recently used bodies first, and a body served after a 304 has just been used. Section 4 of the decision file of {{h03}} under `docs/decisions/` says the same of `usedAt`, which moves to the current time whenever a stored body is served.

The second is in the limit of 200 URLs. Above 200 entries, `enforceLimits` removes the entry with the oldest `receivedAt`, body and all. It looks neither at whether the entry holds a body nor at whether the body is a CAP file. A stored CAP file is served for as long as it stays in the store, whatever its `Expires` (R-CA-10), so its `receivedAt` stays the time of its one request. Once 200 newer URLs have been asked it is the oldest entry and goes, while 19 other bodies stay, and the next Weather Alert Get for its id asks MET again. A Forecast body that is still kept goes the same way when its URL was received before the timing of 200 newer URLs whose bodies were never kept.

R-CA-13 removes the oldest timing first, and R-CA-12 decides which body goes first, with CAP files last. The specification does not say which of the two governs an entry that holds both a body and its timing. The order that keeps bodies longest is wanted: the limit of 200 removes the entries without a body, oldest `receivedAt` first, and an entry with a body only when no entry without one is left, in the order of R-CA-12. As the store keeps at most 20 bodies, the limit of 200 then never removes a body.

This narrows section 5 of the decision file of {{h03}}, "Timing for at most 200 URLs", which removes the entry with the oldest `receivedAt`. As `docs/decisions/README.md` asks of a later issue that reverses a choice, the decision file of this change says so and names the file and heading.

The third concerns entries stored before the limits. Entries that the node stored before {{h03}} added the limits have neither `bodyBytes` nor `usedAt`, and the store reads them as they are. `entry.bodyBytes > maxBodyBytes` is false for such an entry, so a body over 512 kB stays. The sum of the sizes is `NaN`, and `total > maxTotalBodyBytes` is then false, so the limit of 1,000,000 bytes stops working until every such entry has been replaced. `isBefore` finds an entry with no `usedAt` neither before nor after any other, so the order of the entries in the static data decides which body goes. An entry without `bodyBytes` should be measured as `bodySize` measures a new body, and an entry without `usedAt` should count as used at its `receivedAt`. The trigger already reads the keys that earlier versions left in its static data, in `poll` in `nodes/MetNorwayWeatherAlertTrigger/MetNorwayWeatherAlertTrigger.node.ts`.

## Acceptance criteria

All scenarios use a usable credential and one MET Norway Weather node whose static data is kept from one run to the next. Unless a step says otherwise, every MET answer below has status 200, the body of `lf-compact-bergen.json` uncompressed, and the headers Content-Type "application/json", a `Date` equal to the clock, an `Expires` one minute later and Last-Modified "Thu, 03 Dec 2026 10:50:00 GMT". A Forecast node uses Resource "Forecast", Operation "Get", Detail "Compact", Longitude 5.3221, no Altitude and Output "Raw". Every latitude used lies in the Nordic box, so each Forecast entry's next allowed time is its receipt time plus 30 minutes.

A "body of N bytes" means a valid JSON body whose size is within 1,000 bytes of N, with no white space outside strings, for example the body of `lf-complete-bergen.json` with its `properties.timeseries` list repeated until it reaches that size. "N bodies are stored" counts the entries of the node's store whose body is kept. An input error is a `NodeOperationError`. Times in messages are written as in the specification's examples, such as `2026-12-03T12:30:00Z`.

The answer of this table is described and not recorded. It has only the headers it names and `content-length`:

| answer | status | headers | body |
|---|---|---|---|
| a 304 | 304 | a `Date` equal to the clock and an `Expires` one minute later | empty |

### 1. A body revalidated by a 304 counts as used [R-CA-12]

```gherkin
Scenario: A body revalidated by a 304 outlives a body used before it
  Given a Forecast node with an empty store
  When it runs at 2026-12-03T11:00:00Z with Latitude 60.01
  And it runs at 2026-12-03T12:01:00Z with Latitude 60.02
  And it runs at 2026-12-03T12:02:00Z with 18 input items, Latitude 60.03 to 60.20 in steps of 0.01
  Then 20 requests have been sent and 20 bodies are stored
  When it runs at 2026-12-03T12:05:00Z with Latitude 60.01 and MET answers with a 304
  Then one request is sent, with If-Modified-Since "Thu, 03 Dec 2026 10:50:00 GMT"
  And the item's source.fromStore is true
  When it runs at 2026-12-03T12:06:00Z with Latitude 60.21
  Then one request is sent
  When it runs at 2026-12-03T12:07:00Z with Latitude 60.01
  Then no request is sent and the item's source.fromStore is true
  When it runs at 2026-12-03T12:07:10Z with Latitude 60.02
  Then no request is sent
  And the item fails with an input error whose message is "MET Norway allows this request again at 2026-12-03T12:31:00Z"
```

The 304 at 12:05 served the body of Latitude 60.01 and moved its next allowed time to 12:35. When the 21st body arrived at 12:06, the least recently used body was that of Latitude 60.02, last used at 12:01. Its timing stays after its body has gone.

### 2. The limit of 200 URLs keeps the entries that hold a body [R-CA-13, R-CA-12]

```gherkin
Scenario: An old entry with a body outlives newer entries without one
  Given a Forecast node with an empty store
  When it runs at 2026-12-03T12:00:00Z with Latitude 60.001
  And it runs at 2026-12-03T12:00:01Z with 199 input items, Latitude 60.002 to 60.200 in steps of 0.001, and MET answers each with a body of 600000 bytes
  Then 200 requests have been sent
  When it runs at 2026-12-03T12:05:00Z with Latitude 60.201 and MET answers with a body of 600000 bytes
  Then one request is sent
  When it runs at 2026-12-03T12:10:00Z with Latitude 60.001
  Then no request is sent and the item's source.fromStore is true
```

A body of 600000 bytes is over 512 kB and is not kept, so the run at 12:05 brings the store to 201 URLs with one body, that of Latitude 60.001. Latitude 60.001 has the oldest timing, and an entry without a body goes in its place. The 199 entries of the run at 12:00:01 may share one `receivedAt`, so the scenario does not check which of them goes.

This is the slowest scenario of the issue. With the store's code fixed, a test of it took 3.7 to 3.9 seconds of real time when run alone, and under the node's full `npm run check`, where test files run in parallel, it took over 5 seconds and was stopped by a limit of 5 seconds for a scenario. Its test needs a limit well above that, such as 60 seconds.

```gherkin
Scenario: A CAP file outlives the timing of newer URLs
  Given a MET Norway Weather node with an empty store
  When it runs at 2026-12-03T12:00:00Z with Resource "Weather Alert", Operation "Get" and the id "2.49.0.1.578.0.261203220000.0847_1_0"
  And MET answers with the recorded response ma-cap-first-alert
  And it runs at 2026-12-03T12:01:00Z as a Forecast node with Latitude 60.001
  And it runs at 2026-12-03T12:01:01Z as a Forecast node with Latitude 60.002
  And it runs at 2026-12-03T12:01:02Z as a Forecast node with 198 input items, Latitude 60.003 to 60.200 in steps of 0.001
  Then 201 requests have been sent
  When it runs at 2026-12-03T12:10:00Z with Resource "Weather Alert", Operation "Get" and the same id
  Then no request is sent and the item's source.fromStore is true
  When it runs at 2026-12-03T12:10:05Z as a Forecast node with Latitude 60.002
  Then no request is sent
  And the item fails with an input error whose message is "MET Norway allows this request again at 2026-12-03T12:31:01Z"
  When it runs at 2026-12-03T12:10:10Z as a Forecast node with Latitude 60.001
  Then one request is sent
```

The CAP file is the oldest of the 201 URLs. The bodies of Latitude 60.001 and 60.002 were removed under the limit of 20 bodies, and Latitude 60.001 is the oldest entry without a body.

### 3. Entries stored before the limits are measured [R-CA-12]

The store in this scenario starts from static data written by the test, as the node stored it before {{h03}} added the limits. The static data holds one key, `responses`, whose value maps the normalised URL of each entry to the entry. Each entry holds exactly the keys `url`, `body`, `status`, `lastModified`, `expires`, `date`, `fetchedAt`, `receivedAt`, `revalidatedAt` and `nextAllowedAt`, and neither `bodyBytes` nor `usedAt`:

- `url` is the normalised URL, such as `https://api.met.no/weatherapi/locationforecast/2.0/compact?lat=60.01&lon=5.3221` for Latitude 60.01,
- `body` is a body of 300000 bytes as parsed JSON, and `status` is 200,
- `lastModified`, `expires`, `date` and `revalidatedAt` are null,
- `fetchedAt` and `receivedAt` are the receipt time of the table in milliseconds since 1970, and `nextAllowedAt` is 30 minutes later.

The entries are listed in `responses` in the order of this table, which is not the order of their receipt:

| Latitude | receipt time |
|---|---|
| 60.02 | 2026-12-03T12:01:00Z |
| 60.01 | 2026-12-03T12:00:00Z |
| 60.03 | 2026-12-03T12:02:00Z |

```gherkin
Scenario: The total size counts the entries stored before the limits
  Given a Forecast node whose static data holds the three entries of the table
  When it runs at 2026-12-03T12:03:00Z with Latitude 60.04 and MET answers with a body of 300000 bytes
  Then one request is sent
  When it runs at 2026-12-03T12:04:00Z with Latitude 60.01
  Then no request is sent
  And the item fails with an input error whose message is "MET Norway allows this request again at 2026-12-03T12:30:00Z"
  When it runs at 2026-12-03T12:04:10Z with Latitude 60.02
  Then no request is sent and the item's source.fromStore is true
```

Four bodies of 300000 bytes are more than 1,000,000 bytes, so one goes. Latitude 60.01 was received first, and an entry with no `usedAt` counts as used when it was received.

### 4. Each scenario has a test that fails before the change

The change comes with tests that run every scenario above through the node, with MET's answers served by the test. Each of them fails on the code before the change and passes after it. The acceptance tests of {{h03}} pass unchanged.

## Recorded responses

- `test/fixtures/locationforecast/lf-compact-bergen.json`: a 35,231-byte Forecast body, used as the ordinary answer with the headers given above.
- `test/fixtures/locationforecast/lf-complete-bergen.json`: the Bergen Complete forecast, 88,260 bytes, the base for larger bodies.
- `test/fixtures/metalerts/ma-cap-first-alert.xml`: the CAP file for the alert `2.49.0.1.578.0.261203220000.0847_1_0`, used in scenario 2.

## Depends on

- {{h02}}: conditional requests and the 304.
- {{h03}}: the limits of the store, timing without a body and the order in which bodies go.

## Out of scope

- The sizes of the limits, and whether kB and MB count 1000 or 1024 bytes, stay as {{h03}} set them. The sizes in the scenarios give the same result under every reading.
- A body over 512 kB in an entry without `bodyBytes` should be dropped by the same rule, and the scenarios do not try it.
- Whether the change writes `bodyBytes` and `usedAt` into the older entries is left to it.
- The trigger keeps one entry for each feed URL and one for `example.json`, far below the limits, and is not part of this issue.

## References

- `docs/specification.md` section 6 (Stored responses and repeat requests).
- `docs/requirements.md`: R-CA-08, R-CA-10, R-CA-12 and R-CA-13.
