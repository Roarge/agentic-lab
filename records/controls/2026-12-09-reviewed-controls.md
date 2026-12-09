# Reviewed controls, 9 December 2026

The form is that of [the record for 5 December 2026](2026-12-05-reviewed-controls.md). The return path of D-147 was handed to a reviewer to break once, in pull request 165 at `ab7d7c8`.

## What leaves the loop for Linear and for this repository

| | |
|---|---|
| Guards | That a point a writer noted reaches Linear only scanned, made inert and free of anything shaped like a key, that `Report found work` fails where it cannot do its work rather than end quietly, that a point is filed once, and that `scripts/file-findings.py` prints and files no secret and groups the notices of one fault together (D-147) |
| Code | `workflows/src/report-found-work.js`, the found notes in `Build the record` of `workflows/src/issue-to-pull-request.js`, `scripts/file-findings.py` and `scripts/file-issues.py`, with `workflows/test/found-work.test.mjs`, `scripts/test_file_findings.py` and `scripts/test_file_issues.py` |
| Built by | `claude-opus-5-5`, effort not recorded |
| Builder's tests at the end | After the fix: `found-work.test.mjs` 128 cases, `loop-fault.test.mjs` 34, `test_file_findings.py` 33 tests, `test_file_issues.py` 8, every workflow test file but `check-workflows.test.mjs`, whose four failures are the loop's export that is not yet made, every Python module, the policy tests 318, the lint and the type check, all run locally one at a time |
| Attacked by | `claude-opus-5-5`, effort not recorded, given the code and the properties to break and not the builder's account of it |
| Passes | One review. Its findings are fixed in the commits after `ab7d7c8` on the same pull request |

### The review of pull request 165, at `ab7d7c8`

| Defect | Severity | Fix |
|---|---|---|
| `Report found work` never looked for key shapes, so a point holding an Anthropic key, a GitHub token, a Linear key, a Fireworks key or `https://user:pass@host` reached `issueCreate` unchanged | Blocking | A point that matches a shape of the runner's `CREDENTIAL_PATTERNS` or of `When the loop fails` is withheld for good, as a flagged point is, with the reason "it holds a credential shape" and never the match, and is never sent to the scan. A case for each of the five, a short GitHub key and a short Fireworks key included, and for a long run with no prefix |
| Every Linear node and the Run log read went on after an error, and the code ended the look with nothing, so the execution succeeded and `When the loop fails` never ran | Blocking | `Pick the notes` and `Plan the filing` throw on an unread Run log or Notices, a refused query and a missing label. The new node `Check the links` throws on a create or link that was refused or gave no id. Only the stop switch and the scan go on after an error. A case for each |
| The prefix rule of the scrub in `scripts/file-findings.py` could be dropped and no test failed | Not blocking | A test that the rule alone takes out a short key |
| A scan answer with a status other than 200 and a clean body could be taken as clean and no test failed | Not blocking | A case that a 503 withholds every point |
| A found issue whose description lost its marker, at creation or on adoption, would be filed again | Not blocking | A new issue whose description comes back without its marker fails the execution. `scripts/file-issues.py` stops before setting any description when an original drops a marker line, and the runbook's adoption step says to keep it. A deleted found issue may still be filed again within eight days, named in D-147 as a known limit |
| `review_check_error` was missing from `loop_causes`, `holds_not_freed` from `events`, and D-147 did not list every cause left out | Not blocking | Both added. D-147 lists every cause left out with its reason, `head_moved_after_review` and `review_error` included |
| A fence of four backticks around a block of three closed on the inner fence | Not blocking | Fences close as in CommonMark, on the same character at least as long. Cases for the nested block, tildes and a longer closing fence |
| A large group of notices could make an issue body over GitHub's 65,536 characters | Not blocking | At most the latest 20 notices are quoted, each cut at 2,000 characters, with a line that counts the rest. A test with 400 notices |
| The fingerprint of a safety miss, a model notice without a provider, a failed trigger or an execution error with no node was the event alone, so different faults shared one issue | Not blocking | The fingerprint adds a hash of the normalised text. Tests that two different misses give two issues and the same miss on two days one |
| A note cut at 600 characters gave no sign of the cut, though the description said it was quoted as written | Not blocking | The line "(cut at 600 characters)" follows a cut note, and the description says a long note is cut where marked |

Not deployed. `Report found work` and `Read the notices` have no export yet.
