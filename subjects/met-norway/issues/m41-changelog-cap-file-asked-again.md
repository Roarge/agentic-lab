---
id: m41
title: Change log misstates when Weather Alert Get asks for a CAP file again
kind: Documentation
requester: Maintainer
depends_on: [m39]
requirements: []
also_verifies: [R-CA-03, R-CA-10, R-CA-12]
fixtures: [metalerts/ma-cap-first-alert.xml, metalerts/ma-cap-first-alert.meta.json]
---

## What is wanted

The entry that {{m39}} added to `CHANGELOG.md` reads "Weather Alert Get takes no product minimum. Its next allowed time is the later of `Expires` and five minutes after the receipt, so a CAP file that was asked for is asked for again at its `Expires`". Both halves of its second sentence say something the node does not do.

R-CA-03 measures the next allowed time on the node's own clock. It is the latest of the receipt time plus (`Expires` minus `Date`), the receipt time plus the product minimum, and the receipt time plus five minutes. `nextAllowedTime` in `nodes/MetNorwayWeather/store.ts` computes it so, for a CAP file as for any other answer, and the time written in `Expires` is not one of its terms. The two differ whenever the answer arrives later or earlier by the node's clock than its `Date`. A Weather Alert Get node with an empty store whose clock read 22:01:00 when MET answered with `ma-cap-first-alert.xml`, whose `.meta.json` gives `Date` 21:51:00 and `Expires` 21:58:12, stored the next allowed time 22:08:12, the receipt plus 7 minutes and 12 seconds. The later of `Expires` and five minutes after the receipt is 22:06:00.

R-CA-10 returns a stored response to Weather Alert Get for the same id without any request for as long as it stays in the store, whatever its `Expires`. In `execute` in `nodes/MetNorwayWeather/MetNorwayWeather.node.ts` a CAP request whose body is stored is answered from the store before the next allowed time is looked at. A node that received the same CAP file at 21:51:00 returned it with `source.fromStore` true, and sent no request, at 23:30:00 on 3 December and again at 12:00:00 on 5 December. Only a CAP file whose body is not in the store is asked for again, such as one whose body the limits of 20 bodies and 1 MB have removed (R-CA-12), and then not before its next allowed time. An earlier entry of the change log says as much: "A CAP file that has been fetched is kept and reused without a request, whatever its Expires, as CAP files never change (R-CA-10)." The entry of {{m39}} contradicts it.

The entry should say what the node does, in the plain style of the change log. It keeps its place in the list, its first sentence and its references at the end, {{m39}} among them.

## Acceptance criteria

The criteria say what the entry must state. Where a criterion gives phrases, a test can look for them, and a reviewer reads the rest. The change log is `CHANGELOG.md`, read with backticks and asterisks removed. "The entry" is the list item of the change log that contains "{{m39}}", and the change log holds exactly one such list item. A sentence is a run of text that ends with ". ", "? " or "! ", or at the end of the list item, and "e.g." does not end one. Phrases are compared in any letter case.

### 1. The next allowed time is measured from the receipt [R-CA-03]

```gherkin
Scenario: The next allowed time of a CAP file
  Given the change log
  When a reviewer reads the entry
  Then it says that the next allowed time of a CAP file is the later of the receipt time plus the time from its Date to its Expires, and the receipt time plus five minutes
  And it does not give the time written in Expires as the next allowed time
  And no sentence of the entry contains "later of Expires"
  And a sentence of the entry contains "receipt", "Date" and "Expires"
```

### 2. A CAP file in the store is not asked for again [R-CA-10, R-CA-12]

```gherkin
Scenario: A CAP file in the store and a CAP file whose body has left it
  Given the change log
  When a reviewer reads the entry
  Then it says that a CAP file whose body is in the store is returned from the store without a request, whatever its Expires
  And it says that a CAP file is asked for again only when its body is not in the store, for example after the limits of the store have removed it, and not before its next allowed time
  And no sentence of the entry contains "asked for again at its Expires"
  And a sentence of the entry contains "store", "body" and "again"
```

### 3. Each scenario has a test that fails before the change

The change comes with tests that check the phrases of every scenario above. Each scenario has a test that fails on the change log before the change and passes after it. The tests that exist pass after it as well.

## Recorded responses

- `test/fixtures/metalerts/ma-cap-first-alert.xml`: the CAP file for the alert `2.49.0.1.578.0.261203220000.0847_1_0`.
- `test/fixtures/metalerts/ma-cap-first-alert.meta.json`: status 200, `Date` "Thu, 03 Dec 2026 21:51:00 GMT" and `Expires` "Thu, 03 Dec 2026 21:58:12 GMT". The tests of this issue need neither file. They are named because the figures above come from them.

## Depends on

- {{m39}}: the entry this issue corrects, and the next allowed time of a CAP file that it describes.

## Out of scope

- The node's code stays as it is. Only what the change log says of it changes.
- The other entries of the change log stay as they are, the one on CAP files kept and reused whatever their `Expires` among them.
- The README stays as it is. Its list of minimum intervals and its line on stored CAP files already match the node.
- The specification stays as it is.

## References

- `docs/specification.md` section 6 (Stored responses and repeat requests).
- `docs/requirements.md`: R-CA-03, R-CA-10 and R-CA-12.
