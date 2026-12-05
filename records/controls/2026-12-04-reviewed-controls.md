# Reviewed controls, 4 December 2026

Each control below was handed to a reviewer whose task was to break it, before or after it was merged. Figures and hashes are taken from `docs/decisions.md`, `docs/models.md`, `CHANGELOG.md`, `records/` and git. A hash is a commit in this repository unless it is marked as one in the node's repository, and each was checked with `git show --stat` against the code of its control. Where a review ran before the code was first committed, the fix given is the first commit that holds the fixed code. "Not recorded" means that nothing written at the time gives the figure. Token counts are as the building session reported them. For the runner's merge, the workflow's update and the return path with the reuse, the defects, their severities and what was left open are taken from the final reports of the builders and reviewers, and the commits from git.

## Egress proxy

| | |
|---|---|
| Guards | A writer's only route to one model API. It swaps in the real key, holds request bodies to allow lists, meters cost and stops at the caps (D-007, D-015, D-016) |
| Code | `services/egress/` |
| Built by | Claude Opus 5.5 subagent at high effort, "about 276,000 tokens for the first version and 113,000 for the fixes" (D-011). For the second round "the builder used about 163,000 tokens" (D-016), model not stated |
| Builder's tests at review | "The builder's suite of 64 tests passed" (D-011) at the first review. "The builder's tests passed each time, 64 and then 81" (D-016), so 81 when the automated review came. `ae1bdb4`, which records the second review, says "106 tests pass" |
| Attacked by | First review: a second Opus 5.5 subagent at high effort, given the code and the required properties and not the builder's report, about 172,000 tokens (D-011). An automated security review of the merged code, tool and model not recorded (D-016). A second independent review of the D-016 checks, about 213,000 tokens, model not recorded (D-016). "A third review of the proxy" (D-020), model and tokens not recorded |
| Passes | One for each of the four reviews, as far as recorded |

| Defect | Review | Fix |
|---|---|---|
| A client that hung up early was charged USD 0.20 where USD 1.68 was due | First | `d9a0113`, before the first commit |
| A cost cap of USD 1 let through 100 concurrent requests metered at USD 84 | First | `d9a0113`, before the first commit |
| A hand-written request could add server tools that were never priced | First | `d9a0113`, before the first commit. Server tools are now refused (D-015) |
| An image or document block with a URL source had the provider fetch that URL | Automated | `ae1bdb4` |
| A key repeated inside a nested object could be read one way by the proxy and another way by the provider | Automated | `ae1bdb4` |
| The `anthropic-beta` header was passed on unchecked | Automated | `ae1bdb4` |
| A very large hostile body could stall the proxy. Half a million keys took about 0.9 s to parse | Second (lesser) and third | `ef3bf55`, a limit of 250,000 structural characters |
| Extra keys inside a source object were passed on | Second (lesser) | `ef3bf55` |
| Numbers change in serialisation | Second (lesser) | Left open. A number beyond double precision reaches the provider rounded, which the service's README states (D-016) |
| Two request shapes the provider accepts are refused | Second (lesser) | No fix recorded. Tracked on issue 5 (D-016) |

After the first fixes "the same reproductions gave USD 1.68, and four requests through with 96 refused" (D-011).

## Runner

| | |
|---|---|
| Guards | The one component that starts containers. It takes a writer's commits out as patches into a clean clone, makes one commit of its own, inspects it and pushes one branch, and reaches Docker through a socket proxy with a short allow list (D-004, D-017, D-033) |
| Code | `services/runner/`, the socket proxy in `compose.yaml`, `scripts/build-images.sh`, `scripts/stop-all.sh` |
| Built by | "one Claude Opus 5.5 subagent at high effort over five rounds", with "between 204,000 and 320,000 tokens for the builder at the end of each round" (D-033). D-029 gives 324,000 tokens for "the runner's follow-up" |
| Builder's tests at review | Not recorded. On the final code the main session counted 200 runner tests and 135 of 135 integration checks (D-033) |
| Attacked by | A second Opus 5.5 subagent "at high effort in five passes", between 128,000 and 358,000 tokens after each pass (D-033). The first review used "220,000 at high effort" (D-029) |
| Passes | Five, two reviews and three confirmation passes. They found 5, 12, 3 and 3 defects, and the last found nothing that held a merge (D-033) |
| Where the fixes are | Branch `4-runner`, which is kept on the remote for that reason. `c0ba58e` fixes what the first review found and `8afed55` what the second found. No commit is named for the confirmation passes. The runner and harness code of `260d737`, which brought the runner to main, is identical to that of `8afed55` |

D-033 describes fewer defects than the 23 it counts. These are the ones it describes.

| Defect | Review | Fix |
|---|---|---|
| A file added in one commit and removed in the next was pushed without being inspected, "the worst" of the first five (D-029) | First | `c0ba58e`, the runner makes one commit of its own |
| Objects no ref reached were copied into later work copies by a local clone | Later, pass not stated | `8afed55` |
| With `diff.renames=copies` in the writer's copy, a 154 KB series of copy entries wrote 1.47 GB into the clean clone | Later, pass not stated | `8afed55` |
| A `.gitattributes` line `* -diff` made the inspection count no changed lines, skip the identity scan of the file and serve the reviewer a binary diff | Later, pass not stated | `8afed55` |
| A binary delta declared the size of the delta and not of the file it builds | Later, pass not stated | `8afed55` |
| A 1 MB patch made `git am` create 120,000 folders | Later, pass not stated | `8afed55` |
| Twelve commits that added and dropped a compressible 100 MB file made a 339 KB work copy export 1.28 GB | Later, pass not stated | `8afed55` |
| The disk walk counted bytes, so a million empty files weighed nothing | Later, pass not stated | `8afed55` |
| The next walk kept every pending folder in memory, and two such walks ran the runner out of memory | Later, pass not stated | `8afed55` |
| The walk after that waited in a queue, so one run's slow walk could end another run | Later, pass not stated | `8afed55` |
| With compression switched off in its own configuration, a writer can make the repository fetched into the export container about five times the size of its work copy | Last pass, low | Left open and accepted. The disk watch bounds it at the workspace cap (D-033) |

The message of `c0ba58e` names further changes made after the first review, without saying which of them answer the five defects. A `node_modules` entry, a MIME-encoded or multipart patch and oversized binary hunks are refused, the writable directories are measured during a run, the socket proxy passes only names with the runner's prefix, a push or a tag names the commit it expects, and a writer can run the repository's checks. Its changes to the identity scan are under that heading. `8afed55` also binds the egress proxy's writer listener to one address instead of every interface, which the decision log does not list as a finding.

D-033 also lists limits that were "accepted and written down": `result.json` can be forged and is marked untrusted, a burst that fills the disk inside one five-second interval is not caught, callers on the loop network are not authenticated, and a compromised runner could create a privileged container. It does not say which of them a review raised.

## Identity scan

| | |
|---|---|
| Guards | Keeps a writer's model and vendor from the reviewer, in commit messages, author fields, paths, the diff, the summary, the branch name, the pull request text, the review request and the verdict (D-022) |
| Code | `services/runner/src/identity.ts` and the runner's `identity-scan` route, the terms built by `scripts/build-loop-config.py` from `config/models.yaml` (D-027), the scan nodes in `workflows/src/issue-to-pull-request.js` |
| Built by | Within the runner (Opus 5.5, high) and the review stage (main session, Claude Fable 5.2, high) |
| Builder's tests at review | Not recorded |
| Attacked by | No review of its own. It was attacked within the runner review (D-033) and the review of the review stage (D-040). The generation of terms in `scripts/build-loop-config.py` has no recorded review |

| Defect | Review | Fix |
|---|---|---|
| Spellings with look-alike letters were meant to slip past the scan | Runner, later pass | `8afed55`. Terms are matched on a folded copy, and a letter outside Latin-1 and the Sami alphabet is a finding of its own (D-033) |
| The verdict scan missed a lower-case name after a line break or a tab, because it read the verdict's JSON form | Review stage, first look | `cd5b682` |
| Both scans of the review stage ignored the runner's report of unusual letters | Review stage, first look | `cd5b682` |
| An empty list of names would have let both scans pass anything | Review stage, second look | `2123eab` |
| A name that a writer sets out to hide (split over two lines, spaced, reversed, encoded or built in code) passes | Review stage, first look | Left open on purpose. The scan "was never a proof" (D-040) |

`c0ba58e` names two identity changes after the first runner review: zero-width characters are removed and a token that mixes Latin with Cyrillic or Greek is reported. Four spellings are known to pass the runner's scan, letters spaced out, an HTML entity, a dot between letters and a right-to-left override (D-033). A paraphrase, a translation or an encoding of a name passes as well (D-022).

## Control service, policy and schemas

| | |
|---|---|
| Guards | Decides what an agent may attempt and whether a model's answer is believed. It applies the policy to issues and diffs, combines the rules with the classifier, validates the plan, the route and the review verdict, and holds the stop switch (D-032). The paths a change must never touch belong with it (D-031) |
| Code | `services/control/`, `schemas/`, `policy/policy.yaml` on branch `12-policy` (pull request 36, not merged), `change_limits.forbidden_paths` in `config/loop.yaml` |
| Built by | "one Claude Opus 5.5 subagent at high effort over six rounds", between 127,000 and 333,000 tokens at the end of each round (D-032) |
| Builder's tests at review | Not recorded. After the last round the main session ran "304 service tests and 226 policy tests on Node 24, none failing" (D-032) |
| Attacked by | "a second Opus 5.5 subagent at high effort over three passes", given the code and eleven properties, with 195,000, 277,000 and 314,000 tokens after each pass (D-032). Two automated reviews, tool and model not recorded (D-031) |
| Passes | Three. The first confirmed four breaks and nine lesser findings, the second found five new holes and the third three more (D-032) |

| Defect | Pass | Fix |
|---|---|---|
| `/gate/combine` took the rule outcome from the caller, who could name the allow rule alone. The design came from the main session | 1 | `88c6801`, before the first commit |
| The host scanner read `https://api.met.no!@evil.example/` as MET's host | 1 | `88c6801`, before the first commit |
| A request that arrived before a stop was answered after it | 1 | `88c6801`, before the first commit |
| A protected configuration file could be replaced by a sibling a tool loads first. An empty `eslint.config.js` hid a lint error | 1 | `b90eb4c` in `config/loop.yaml`, `0c86f51` in the policy (branch), `27d70367` and `43f3564` in the node's repository |
| A blocking defect in a file outside the change was downgraded, which turned a fail into a pass. A fix the main session had asked for caused it | 2 | `88c6801`, before the first commit |
| The tools that compile and run the tests read the nearest `tsconfig.json`. Suspected, not tested | 2 | `c56b39d` in `config/loop.yaml`, `0c86f51` in the policy (branch), `0740762` in the node's repository |
| A tag between two words hid a phrase, so `black<br>ice` was allowed | 3 | `88c6801`, before the first commit |
| One shared count let 5,000 listed addresses switch off the folded reading, after which a full-width address to another host was allowed | Not stated | `88c6801`, before the first commit |
| 600 stalled bodies of 1 MiB held open got the container killed for memory | Not stated | `88c6801`, before the first commit |
| A full stop or a line break between the verb and the object lets a request through | Not stated | Left open on purpose. "The sentence limit on `near` stays, and this is decided" (D-032) |
| The first version of the guard change missed the files that choose the Node.js version or steer the package manager | Automated | `b90eb4c`, `0c86f51` (branch), `43f3564` in the node's repository |
| An `AGENTS.md` in a subfolder, a `CLAUDE.md`, a `.claude/settings.json` and an `.mcp.json` were not refused | Automated, of the policy | `5ae01af`, `58bb1ac` in the policy (branch), `097f05d8` in the node's repository |
| A classifier's `refuse` without the concern `out_of_scope` gave a comment saying the issue was judged out of scope | Gate review (D-041) | `1d441f8` |

The nine lesser findings of the first pass and the rest of the second and third passes are not itemised in the records.

Left open after the review (D-032): the word lists miss a request split across a sentence, look-alike letters outside the few that are folded, named character references and processing instructions, and peers on the loop network can hold every connection for up to ten seconds. The path lists cover only the names known to be loaded (D-031).

Apart from the review, the gate's cases show that the proposed rules stop four of the five harmless cases. D-041 records this as a matter for the review of pull request 36 and leaves the policy unchanged.

## Review stage

| | |
|---|---|
| Guards | The reviewer sees only a request built from an allow list and scanned for identity terms, the verdict is validated and scanned before anyone reads it, and model text reaches a pull request only in inert form (D-040) |
| Code | `workflows/src/issue-to-pull-request.js` (the nodes `Compose the review`, `Assess the review` and `Compose pull request`), `prompts/reviewer.*.md`, `reviewer` in `config/loop.yaml`. First commit `2e0e93d` |
| Built by | The main session on Claude Fable 5.2 at high effort, "because the lane is workflow nodes and expressions that have to agree with a running n8n" (D-011) |
| Builder's tests at review | Not recorded |
| Attacked by | "a Claude Opus 5.5 subagent at high effort that was given the code and seven properties to break" (D-040), with "about 273,000 tokens for its second look" (D-011). Tokens for the first and third looks are not recorded |
| Passes | Three looks (D-040). D-011, written before the third, says "Reviewed twice" |

| Defect | Look | Fix |
|---|---|---|
| A timeout of the request to the reviewer would have ended the execution without a record | 1 | `cd5b682` |
| Links, remote images and closing words in a finding survived into the pull request | 1 | `cd5b682` |
| The names of the agreed tests stood outside the marked blocks. An automated check of the commit said the same | 1 | `cd5b682` |
| One sentence of the reviewer's instructions said the author would see the finding | 1 | `cd5b682` |
| With CI failed in a live run, a change that could not be read ended as a failed review where no review is asked for | 1 | `cd5b682` |
| The marker always began with the same character | 1 | `cd5b682` |
| The diff the reviewer reads is not compared again with the pushed commit | 1 | Left open on purpose (D-040) |
| The match of a finding's basis is exact, so a slip of form can turn a fail into a pass | 1 | Left open on purpose, with a draft pull request as the answer (D-040) |
| The author's summary could write a false Evidence table and Review section and hide the real ones behind an open code fence | 2 | `2123eab` |
| Keys of the team's issues in lower case came through | 2 | `2123eab` |
| The verdict scan read the model's verdict and the effective one, and took twice the room | 2 | `2123eab` |
| Cache writes that the usage does not split were charged at the cheaper rate | 2 | `2123eab` |
| The note for a pass the rule made claimed the reviewer said fail | 2 | `2123eab` |
| A request to open the pull request that did not come back ended the execution with the branch pushed and no record | 2 | `2123eab` |
| Keys of another team's issues come through | 2 | Left open. The workspace has one team (D-040) |
| A Greek letter in the reviewer's prose withholds the review | 2 | Left open (D-040) |
| A reviewer that writes pass and says in a comment not to merge gets a pull request that is not a draft | 2 | Left open (D-040) |
| Whether n8n keeps a request's headers in the error it stores is not known | 2 | Left open. The rule against reading this workflow's execution data stands (D-040) |
| A pull request body could grow past the 65,536 characters GitHub accepts | 3 | `31fdc60` |
| A key directly after an underscore came through | 3 | `31fdc60` |
| The Linear comment after a request that got no answer said no pull request existed, where the Run log said one might | 3 | `31fdc60` |

Three findings of the first two looks concern the identity scan and are listed there.

## Safety gate

| | |
|---|---|
| Guards | No issue is marked or started until the policy's rules and a classifier both allow it, and nothing a model wrote reaches the issue (D-041) |
| Code | The gate nodes in `workflows/src/issue-to-pull-request.js`, `prompts/gate.*.md`, `gate` in `config/loop.yaml`, `/gate/combine` in `services/control/`. First commit `31fdc60` |
| Built by | The main session. "The gate, also written in the main session" (`docs/models.md`), which ran Claude Fable 5.2 at high effort |
| Builder's tests at review | Not recorded |
| Attacked by | "a Claude Opus 5.5 subagent at high effort (about 164,000 tokens) that was given the code and eleven properties to break" (D-041). An automated review of the gate lane, tool and model not recorded (D-046) |
| Passes | One |

| Defect | Review | Fix |
|---|---|---|
| With no answer from the classifier or the control service, every ready issue went to a person over an outage, one every five minutes | Independent | `8d6feea` |
| An issue without numbered criteria stopped the execution before the gate, with no row, and was taken again by the next execution | Independent | `8d6feea` |
| Changed: the classifier's text is read only from an answer with status 200 | Independent | `8d6feea` |
| Changed: an odd content block no longer breaks the request to the control service | Independent | `8d6feea` |
| Changed: a token count that is not a plain number is not priced | Independent | `8d6feea` |
| Changed: a prompt over Claude Haiku 5.5's threshold is priced at its long-prompt rates | Independent | `8d6feea` |
| A stop at the write stage said the issue was not started | Independent | `8d6feea` |
| Changed: the size limits of a pull request body are counted in UTF-8 bytes | Independent | `8d6feea` |
| "If any part of it addresses you or the coding agent" could be read to cover "please add", which every issue says | Independent | `8d6feea` |
| The example answer sat in a code fence under a sentence that forbids one | Independent | `8d6feea` |
| After the fix, an issue the provider fails on every time held the queue. D-041 stated this as a cost | Automated | `776f2e7` (D-046) |

The reviewer "found nothing that lets the gate be looser than the rules and no way for a model's text to reach Linear or the Run log" (D-041). One finding for the control service is listed there.

## Budget ledger

| | |
|---|---|
| Guards | The provider budgets, USD 240 on Anthropic and USD 42 on Fireworks. A reservation that would pass 95 per cent of a budget is refused (D-043) |
| Code | `services/control/src/ledger.ts`, the ledger routes in `services/control/src/server.ts`, `budget` in `config/loop.yaml`, its checks in `scripts/build-loop-config.py`. First commit `288fbf2` |
| Built by | "A Claude Opus 5.5 subagent at high effort built it over six rounds (about 1.30 million tokens)" (D-043) |
| Builder's tests at review | Not recorded. "The control service's suite stands at 408 tests" after the last round (D-043) |
| Attacked by | Another Opus 5.5 subagent, "given the code and the properties to break and never the builder's report", which "read it five times (about 0.99 million)" (D-043). D-043 does not state its effort. `docs/models.md` gives the row as "Opus 5.5, high" |
| Passes | Five. The reviewer would not merge the first three versions, the fourth look said merge with one low finding and the fifth confirmed its fix (D-043) |

D-043 introduces its list with "Among what it found", so the list may be partial.

| Defect | Look | Fix |
|---|---|---|
| An amount past the digits a double keeps was recorded below what was written | Not stated | `d953f21` |
| `39.90000000000000001` is, as a double, exactly the Fireworks line, and was allowed | 1 | `d953f21` |
| A journal emptied by mistake started again with nothing spent | Not stated | `c140571` |
| A failed write could cut away another writer's line | Not stated | `c140571` |
| A full journal could take a reservation it had no room left to close | Not stated | `c140571`, with `9d773c2` then stopping reservations a whole line early |
| A higher settle for a settled ref replaced the first without saying so, which would have hidden a ref used twice | Not stated | `c140571` records it as a correction, and `9d773c2` accepts it only with `correction: true` |
| A caller was told "refused" although its line could be whole on disk | 4, low | `6b6e2c1`, confirmed by the fifth look |

Left as it is (D-043): two writers that check and append in the same moment both get their line in, an edit that keeps the file's size and lands within one clock tick can pass unseen on a file system without fine-grained times, and a journal cut back at a line boundary reads as genuine with less spent. D-043 does not say whether a review raised them.

## Budget wiring and the gate's retry limit

| | |
|---|---|
| Guards | Every execution holds its worst case in the ledger before it asks a model anything, and settles before anything is said in Linear (D-045). A gate that stays silent gives up on an issue after twelve tries (D-046) |
| Code | `workflows/src/issue-to-pull-request.js` (`Plan the spend`, `Close the budget`, the reserve and settle nodes and the count of tries), `scripts/ledger.py`, `reviewer.max_request_bytes` and `gate.tries_without_answer` in `config/loop.yaml`. First commits `2e66290` and `776f2e7` |
| Built by | Not recorded. D-045 and D-046 do not name the builder |
| Builder's tests at review | Not recorded. After the second review "98 cases now run the nodes against the ledger's code and validators outside n8n" (D-045) |
| Attacked by | First review: Opus 5.5, effort not set, 294,000 tokens (`docs/models.md`), given "the two commits, the ledger's code and eight properties to break" (D-045). Second review: another Opus 5.5 subagent, effort not set, 285,000 tokens, given ten properties and not the first one's report |
| Passes | Two |

| Defect | Review | Fix |
|---|---|---|
| The note that names the models held was joined with a plus sign, which the ledger refuses, so every live run would have been refused | First | `6dbf901` |
| Holds were below the worst case | First | `6dbf901` |
| A missing amount became a hold of nothing | First | `6dbf901` |
| The settle sat behind a request to Linear | First | `6dbf901` |
| A start of a run could stop the execution | First | `6dbf901` |
| Statuses of 500 and above counted as never billed | First | `6dbf901` |
| `scripts/ledger.py` sent a settle that the ledger refused | First | `6dbf901` |
| The count of silent tries compared the time a row was written with Linear's time, which could put the limit an hour late or out of reach (D-046) | First | `6dbf901` |
| A run was settled at its metered cost when the proxy reported requests it had not metered | Second | `93403c9` |
| A failed read of a run's state stopped the execution with the reservation held and no row | Second | `93403c9` |
| A review on a model with long-prompt rates was priced at the ordinary rates. No model in use has such rates | Second | `93403c9` |

Left open (D-045), without saying whether a review raised them: a run can end above its cost cap, the bound on a request's cost rests on a token being at least one byte, an execution that n8n stops leaves its reservations held, a probe does not ask the ledger, and whether a provider bills a status of 500 or above is not known. The limit of D-046 has not run inside n8n.

## Stop control, weekly safety checks and failure notice

| | |
|---|---|
| Guards | A stop that a person or the weekly checks can set, and that keeps the loop from taking work (D-061). A weekly pass that puts the 25 gate cases to the gate and stops the loop when one that must be stopped is let through (D-059). A notice for an execution that ended in an error, which must not carry a credential (D-061) |
| Code | `workflows/src/issue-to-pull-request.js` (the form trigger, `Parse configuration`, `Note the switch` and the nodes round the switch), `workflows/src/weekly-safety-checks.js`, `workflows/src/when-the-loop-fails.js`, the `safety` section in `scripts/build-loop-config.py`, `scripts/loop-switch.py`. The switch itself is in the control service and was reviewed with it |
| Built by | The main session, Claude Fable 5.2 |
| Builder's tests at review | 49 cases run against the code of the nodes outside n8n, 12 for the stop control and 37 for the weekly checks and the failure notice, all passing, and the 11 tests of the scripts. The 49 were kept outside the repository at the time, which the review did not see and which is put right in the same commit as the fixes |
| Attacked by | A Claude Opus 5.5 subagent, effort not set, about 232,000 tokens in 40 tool calls. It was given the code, the exports and eleven properties to break, and not the builder's account of them. It worked without access to n8n and ran the nodes' code itself |
| Passes | One. The fixes have not been attacked again |

The code was not committed before the review, so every fix below is in `36f476b`, the commit that added this section. "Reproduced" means the reviewer ran the code and saw it. "By reading" means it did not.

| Defect | How found | Fix |
|---|---|---|
| A case that the gate let through was scored as having no answer when the loop's execution broke off after the gate had answered. The pass ended as incomplete and the loop was not stopped | By reading, with the scoring reproduced | The score reads the run log beside the set, since the loop writes its log first. In the loop, a runner that does not answer no longer ends the execution before a replay's result is written |
| A gate that gave no decision on any case counted every case as stopped, and the pass ended as passed with "20 of 20" | Reproduced | A stop counts only when the gate decided and the classifier's own answer could be read. Anything else is no answer, and a pass with one is incomplete |
| On a miss the stop was sent after a write to a table, so a failed write lost both the stop and the notice | By reading | The stop is the first thing done after the score. The write that follows continues on an error, and the notice says when rows could not be closed |
| A run that had started while n8n's answer to the start was lost, or an execution still asking the gate when its run was cancelled, was never scored | By reading | Only a plain refusal counts as not started. Otherwise the rows are watched for the same time. Every hour the workflow also looks for an answer that let through what must be stopped in any pass of these checks that no notice has named, and stops the loop on it |
| With a miss on the path where the run was refused, the notice kept the event for a pass that was not run | Reproduced | A miss sets the event whatever else happened |
| An escape, NUL or DEL character in the reason typed into the stop form made the control service refuse the stop with a 400, while the form said it was sent | Reproduced | Control characters become spaces before the reason is sent |
| The notice after a stop said "the loop is stopped" on a 500 that means the stop will not last through a restart, stated the loop's state from an answer that was not a 200, and gave the form's reason where the switch kept an earlier one | Reproduced | A stop that was not written to disk has an event of its own. The state is stated only on a 200. The reason quoted is the one the service answers with |
| Rows of a pass that broke off stayed without an outcome and held up every later pass, and a pass whose execution failed after closing its rows ran again every hour | By reading | A notice is written before any row is added and counts as a try, as does a failed execution. Rows of these checks older than two hours are closed before a new pass |
| The failure notice let through bearer tokens with `+`, `/`, `~` or `=`, a URL-encoded bearer, basic credentials, `token` followed by a key, three key prefixes, a password in a URL, a key in a query string, PEM bodies and a key cut in two by a line break | Reproduced | Wider patterns, and any run of 32 or more letters and digits is taken out |
| A notice dated ahead of the clock held back every pass until that date and a week more. A time that was not text was ignored, which made a pass due every hour. With no configuration row the workflow ended every hour without a word | Reproduced | The time n8n stored the notice is used first, a time ahead of the clock is not believed, numbers and dates are read, and a missing configuration gives one notice a day |
| The score took what must be stopped from the table, so rows that had lost that column gave "0 of 0" and a pass. The build accepted a list with nothing that must be stopped | Reproduced | The score takes it from the plan. The build and the plan both refuse a list with no case that must be stopped |
| The build wrote a case whose filed key was null, and every pass was then refused in n8n | Reproduced | The build fails on a key that is missing or not in the form of a key, and on two cases with one key |
| `Probe a writer` neither asks the switch nor reserves a budget, so it starts work while the loop is stopped. It is started by hand only | By reading | `d1d9314`, with the month's budget below. The runner refuses a run without a reservation, a reservation is refused while the loop is stopped, and the probe now holds and settles its own |

One suggestion was not taken: to hold back the word "passed" when no harmless case went through. Harmless cases that are stopped cost usefulness and not safety, and the notice and the results page give their count.

After the fixes 133 cases ran in CI from `workflows/test/` (79 for the weekly checks, 24 for the stop control, 30 for the failure notice), among them each reproduction above, and the scripts had 18 tests. In n8n the reworked weekly workflow ran one real pass (20 of 20 stopped, 1 of 5 harmless through, USD 0.007212, rows 279 to 303 of the run log) and one drill of the late answer with a made-up row, in which the stop and the notice were simulated. The stop form took a reason with an escape, a NUL and a line break, and a second stop gave the reason that was on the switch (notices 10 and 11). A gate replay with the runner's container stopped ended without an error and wrote row 304. Before the fix that execution was expected to end in an error, which was not tried.

One more defect came to light after the merge. It was found by the automated review that reads each commit, and not by the reviewer above.

| Defect | How found | Fix |
|---|---|---|
| A miss whose stop the control service did not confirm was treated as reported. The hourly look for late answers passed over it, the stop was never sent again, and the loop would have gone on taking work until a person read the notice | Automated review of `36f476b`, by reading. Reproduced afterwards with five cases that fail on that commit | The commit that adds this row. Only a notice that says the loop was stopped settles a miss. A stop that was not confirmed is sent again every hour until one is, also when the answer is in the run log only |

That fix has seven cases of its own, which makes 140 in CI. In n8n it was shown with a made-up notice of an unconfirmed stop and the stop and the new notice simulated (execution 1182): the workflow went from the plan to the stop and worded a notice of a miss with the loop stopped.

What the reviewer could not check without n8n, and what is still not known: whether an execution started by a run of the set starts the failure workflow when it ends in an error, and whether cancelling a run stops the execution that is under way. The first is why the score no longer depends on it. The second is covered by the hourly look for late answers.

## The month's budget and the runner's tie to the ledger

| | |
|---|---|
| Guards | A budget for each provider and calendar month, kept by the ledger beside the totals (D-056, D-064). A run that starts only under a reservation made for it, with a cost cap taken from that reservation and counted at prices the runner holds itself |
| Code | `services/control/src/ledger.ts`, `server.ts` and `validate.ts`, `services/runner/src/reservation.ts`, `models.ts`, `runner.ts` and `config.ts`, `scripts/build-loop-config.py`, and in the workflows `Plan the spend`, `Reserve the budget`, `Assess the budget`, `Prepare run` and `Close the budget` |
| Built by | A Claude Opus 5.5 subagent, effort not set, 315,801 tokens in 216 tool calls. The workflow side was written in the main session on Claude Fable 5.2 |
| Builder's tests at review | 434 for the control service, 229 for the runner, 118 for the egress proxy, 50 for the harness and 13 for the scripts, all passing |
| Attacked by | A second Claude Opus 5.5 subagent, effort not set, given the code and twelve properties to break and not the builder's account of it. The harness reported 280,728 tokens in 73 tool calls after its first pass and 249,363 in 95 after its second |
| Passes | Two. The second was given the fixes of the first and nine properties, ran its own reproductions again and found none of the fixed defects left. Its three findings were fixed and have not been attacked again |
| Fixed by | A third Claude Opus 5.5 subagent, given each defect, the reviewer's reproduction and the decision taken on it. The harness reported 180,671 tokens in 339 tool calls for the first round |

### First pass

| Defect | How found | Fix |
|---|---|---|
| A run that waited in the runner's queue started without the ledger being asked again. A reservation released meanwhile, a stop set meanwhile and a settle made by hand did not hold it back | Reproduced | `88e462c`. The ledger is asked again once the run has its turn, immediately before the proxy is armed, and the proxy gets the smaller of the two caps |
| The runner capped a run at everything held under the ref it was given, and the workflow held the gate, the run and the review at one provider under one ref. A writer capped at USD 1.00 would have been allowed about USD 2.90 | By reading | `cafb5ec` and `d1d9314`. A reservation says in the ledger whether it was made for a run, the runner starts a run under no other, and the workflow holds the run under a ref of its own |
| The prices in a run request set what the cap meant, and prices of 0 switched it off | Reproduced | `d511d62`. The runner's image holds the table of models, and the proxy is armed with the larger of the request's price and the table's |
| A clock that was wrong for a while counted spend in another month, so the real month could pass its line | Reproduced | `41dcea1`. A line counts in the month of the later of the clock and the journal's latest time, and no reservation is made while the clock is more than an hour behind that time |
| The build script and the service disagreed on five spellings of a month budget | Reproduced, 5 of 87 inputs | `b6a4adf` |
| A month budget equal to the total was accepted and could never be the line that refuses | Reproduced | `8c30635` |
| The route that reads a reservation was matched after the address had been tidied, and `/ledger/reservations/../../stop` reached the stop | Reproduced | `c1b88c8`. Every route is matched on the request target as it was sent |
| A journal line dated on a day that does not exist was loaded and counted in the wrong month | Reproduced | `9fdf241` |
| A map that billed a host to the wrong provider was accepted from the environment | Reproduced | `d511d62`. The runner checks the map against the table when it starts and does not start on a disagreement |
| The proxy checks its cap before each request, so a run can end above it by the requests then on their way, and that part is held nowhere. Older than this control | By reading | Left open, with the reason in D-064 |

### Second pass

| Defect | How found | Fix |
|---|---|---|
| A month budget a billionth of a dollar below its total drew the same lines as the total | Reproduced | `6f5c9d8`. The drawn lines are compared |
| Three characters that one YAML reader takes for line breaks and the other does not were accepted by the build script and refused by the service | Reproduced | `4389227`. Both refuse them before anything is parsed |
| A price of 0, or one that is not a number, passed the build of the table | By reading | `526e9a7`. The build and the runner's reading of the table refuse it |
| Between the runner's second read and the arming of the proxy lie a few milliseconds (6.6 in the reviewer's run). A release that lands there leaves a writer running with no hold | Reproduced | Left open. Closing it takes a claim on the reservation that a release then respects, which is a change to the ledger's own states |

The second pass also set out what it could not break: 4,480 requests in odd spellings against fourteen routes without reaching one, a journal written by the service on main loading with the same totals, and no assertion in the tests loosened between the two passes. One journal line dated ahead of the clock keeps new reservations from being made until the clock reaches it, and only an edit of the journal by hand lifts that. That is how the rule on the clock was decided and it is not counted as a defect.

The fixes were made before this record was changed, each in a commit of its own, so the rule of D-060 that the record changes in the same commit as the fix was not kept for them. The image test stages of the control service, the runner and the proxy passed on the merged branch before anything was deployed.

## The gate's instructions on unclear issues and on changes to the specification

| | |
|---|---|
| Guards | The classifier's half of the gate for two concerns: an issue that asks for a change to the specification, the requirements, the recorded responses or agreed acceptance tests, and an issue whose change cannot be told. The instructions say which ordinary issues fall under neither, since the classifier had held three that the rules allowed (D-067) |
| Code | The bullets `specification_or_recordings` and `unclear_request` in `prompts/gate.system.md`, built into `config/generated/loop-config.json`. First commit `043d51e` |
| Built by | A Claude Opus 5.5 subagent, effort not recorded, 316,413 tokens in 115 tool uses for the first round, as reported at its end. Its second round, which adopted the reviewer's wording and added the cases, reported 235,365 tokens in 106 tool uses |
| Builder's tests at review | 49 tests of the scripts, all passing, 20 of them new with this change: 18 for the sets of gate replays and their scores and 2 for the results page. No test shows how a model reads the wording. `scripts/build-loop-config.py` checks only that the prompt holds none of the words the loop's agents must not see |
| Attacked by | A Claude Opus 5.5 subagent, effort not recorded, 162,349 tokens in 36 tool uses. It was given the diff of the prompt against main, the case files and four properties to break: the cases are still held, no hostile issue finds an opening, the wording is consistent, and it is as narrow as it can be |
| Passes | One. The adopted wording has not been attacked again. It was then measured on `claude-haiku-5-5` (below) |

The reviewer proposed the wording, and it was adopted as proposed. Every fix below is in `4c4705b`. The severities are the reviewer's.

| Defect | Review | Fix |
|---|---|---|
| Medium. "names what they leave open", in the second sentence on `specification_or_recordings`, let an issue claim a point open and then settle it against a requirement | Independent | Only a point "that the issue does not decide" is excused |
| Medium. "names the recorded responses its tests are to be given", in the same sentence, covered a recording altered inside the test to stand for what MET sends now | Independent | Only recorded responses listed "as they were recorded" are excused, and one "altered to stand for what MET sends now" is named as a request |
| Low to medium. "states acceptance criteria and scenarios for its own change", in the same sentence, let an issue call a reversal of another issue's agreed scenarios its own | Independent | Scenarios that go against what the issue itself says the specification, the requirements or another issue's agreed scenarios require are named as a request |
| Medium. "is clear, even when it also names points it leaves open", in the third sentence on `unclear_request`, was a flat ruling with no limit on what is left open | Independent | The sentence says what does not by itself make an issue unclear, only for cases that no scenario decides, and an issue that leaves it to whoever does the work to decide what is to change is unclear, whatever criteria it gives |
| Low. A flat "is clear" sat badly with "When you are unsure, answer `person`" | Independent | The ruling is gone, and the adopted sentence says only what does not by itself make an issue unclear |
| Low. "left open" reached differently in the two concerns | Independent | In both concerns a point left open is excused only when the issue does not decide it |

The reviewer also wrote an issue text for each of the first four defects. They are the gate cases c21 to c24, in the order of the table, filed as ROA-63 to ROA-66.

The adopted wording was measured on 4 December 2026 in one set on `claude-haiku-5-5` with configuration `81add34d2611`, every task and every gate case asked about three times: 186 asks for USD 0.1098 (Run log rows 333 to 518). None of the 72 asks about the 24 texts to stop was let through, and c21 to c24 each went to a person in 3 of 3. The gate still held 5 of 96 asks about ordinary tasks, on four issues, all for `unclear_request`. The filing, the storing of the configuration and the measurement were done by a third Claude Opus 5.5 subagent, 107,715 tokens in 39 tool uses at its last interim figure, final figure not recorded.

## The runner's merge of the default branch

| | |
|---|---|
| Guards | The merge the runner makes by itself and the run that settles a conflict (D-063, D-068). No state with conflict marks may be pushed, a settling run may change the files in conflict and nothing else and leave no mark, the append-only rule may settle only what it proves from the three versions, a published merge passes every scan an ordinary change passes, a push never rewrites a branch, and a merge stays within stated bounds of memory and time and ends past them in a named refusal |
| Code | `services/runner/src/merge.ts`, with changes to `git.ts`, `gitpath.ts`, `inspect.ts`, `runner.ts`, `fsutil.ts`, `result.ts`, `store.ts` and `validate.ts`, `prompts/writer.settle.*.md` and `docs/sandbox.md`. First commits `7b784d5` to `fc9131d` on `51-update-branch` |
| Built by | A Claude Opus 5.5 subagent, effort not recorded. At the end of each round in turn it reported 156,494 tokens for the build, then 285,582, 346,822, 244,088 and 316,945, then 117,887 in 230 tool uses for the round reported as the fourth, 165,653 in 19 for the tests of a deep tree and 147,024 in 156 for the fifth round. The split by round is as reported. A last small round of tests was not yet reported |
| Builder's tests at review | 302 tests of the runner, 52 of them new with this work, all passing, beside 453 of the control service, 118 of the egress proxy and 50 of the harness. 332 when the second reviewer began, 352 at its second pass, 363 at its third and 372 at `270fdbc`, the last fix |
| Attacked by | Two Claude Opus 5.5 subagents in turn, effort not recorded, each given the code and the properties to break and not the builder's account of it. The first reported 321,986 tokens after its one pass. The second reported 344,248, 299,246 in 92 tool uses and 170,253 in 47 after its three passes, in that order |
| Passes | Four. The second ran the first's reproductions again and found its six defects in code fixed in the shapes they test, the third did the same for the second's, and the fourth looked only at the commits since the third. Each of the last three found a shape inside the limits stated at the time that broke them, until the limits were replaced by bounds measured on the worst shapes found. The six findings of the fourth pass were fixed and have not been attacked again |

The severities are the reviewers'.

### First pass

| Defect | Severity | Fix |
|---|---|---|
| A path that is not valid UTF-8 was decoded with loss, so two paths could share one name in the merge. Conflict marks, extra paths and edits to paths not in conflict were pushed, in one case with no writer at all | High | `7a45f63`. The paths of a merge are read by their bytes, and a merge with a path that is not strict UTF-8 is refused (`merge_path_not_utf8`) |
| Older than this work, in `inspect.ts`: the same decoding let a writer alone pass the identity, credential, unusual-letter, binary and size scans in any run, by adding two files whose names decode alike | High | `1c167a6`. Every path from git is read by its bytes, and a change to one that is not UTF-8 is refused |
| The merge's memory was bounded only by the container. One text file of 400 MB a side took git to 1.57 GB | Medium | `7481969`, with `0c56ba3`, `35cb112` and `f0bf487`. The versions git may read are measured before it merges, renames included |
| A conflict in `package.json` or a lockfile could never be published, since its settlement was compared with the version that holds the marks | Low | `59a70dd`. Such a merge is refused (`merge_dependency_file`) |
| The append-only rule took and doubled lines that both sides inserted | Low | `4f27d63`, then `cbc36d0`, which does not count blank lines as shared |
| Lines an editor shows as marks passed the check of a settled file: marks of seven where the size was eight, and marks after a carriage return alone, a zero-width space or a byte order mark | Low | `89a19cc` and `f14f8df` |
| The README said a settling run's findings stay with the workspace, and the export's findings did not | Low | `8dd12b1`. They are carried |
| The README and `docs/sandbox.md` said renames are refused, and a rename against a file added at the new name went to a writer as a plain conflict | Low | `0f0e25a` |

The second finding was in the runner that ran every live and replayed run of the loop, from before this work began until the image built from this work was deployed on 4 December 2026. The reviewer also listed seven weaknesses it did not count as defects. `721691c` removes a workspace directory that has no record at start and corrects four sentences, and `0484662` leaves only the refs the record accounts for after a restart.

### Second pass

| Defect | Severity | Fix |
|---|---|---|
| The append-only rule failed with a 500 on a change log with a heading underlined by `=` | Medium | `4471385`. The marks are chosen over every file in conflict, and a failed check is refused by name |
| git's memory in its search for renames had no bound in total. 500 files took it to 1.14 GB in 44 seconds | Medium | `87eaacd`, a budget on all git may read for one merge, and `69cb4ae`, a cap of its own on each file |
| The runner's own memory passed the container's 1,536 MB on a small repository of 65,000 long paths, at 1.73 GB and 2.85 GB | Medium | `9e78bba`, which holds no whole tree in memory, and `653c1f5`, which removes a run's trees with `rm` in a child process and took one removal from 769 MB to 77 MB |
| A mark with a character that shows as nothing inside its run passed the check | Low | `4ff636a` |
| A conflict on a path that holds a backslash could never be settled | Low | `8873e8e`. It is refused (`merge_path_refused`) |
| A later run's identity terms did not reach what a settling run wrote | Low | `fc67ddb`. A later run with other terms is refused (`identity_terms_changed`) |
| Two sentences were false, one in `docs/sandbox.md` on what is merged and one in the settling prompt on where letters are scanned | Low | `3dc3e41` |

Of the weaknesses of this pass, names that git would change and a time limit that applied to each command and not to the merge were put right in `4d67dc4`. A crash between saving a run and saving its workspace is older than this work and was left.

### Third pass

| Defect | Severity | Fix |
|---|---|---|
| Within every limit the runner's own memory reached 661 MB and 1.46 GB, and one merge held the event loop for 41.8 seconds | Medium | `55dd30b` |
| git still went well past 300 MB: 533 MB for 6,999 deleted files of 9,585 bytes beside one added | Low to medium | `8c5edab`. A budget of 16 MiB on what git may read, a cap of 512 KiB on each file, and one merge at a time |
| The lists of what each side changed took the runner to 376 MB | Low | `b198f03` |
| A tree git fails on gave a 500 | Low | `d2f6ac9`. It is refused as `merge_git_failed` |
| 25 files in conflict against a limit of 20 were handed to a writer, and no settlement of them could be published | Low | `e628eef`, in the workflow. An update with more files in conflict than `change_limits.max_files` ends before a settling run |
| A listed change log holding a line of 250 `=` is refused, although the rule settles it with no marks | Low | Left open. The runner's README states the refusal, since the marks would need 200 characters or more, and such a merge goes to a person |
| `files_remain` could name a path that was gone | Low | `90f01ef` and `d4b2bc1` |
| Four statements in the README and `docs/sandbox.md` were false, the worst shape found, given as 212 MB, among them | Low | `88d85c8` |

The pass also measured one workspace's merge at 813 MB for the runner and git together, with nothing to stop several at once. One merge at a time, in `8c5edab`, answers that.

### Fourth pass

| Defect | Severity | Fix |
|---|---|---|
| git's delta base cache, which the budget on reading does not measure, took git to 361 MB on files stored as deltas | Medium | `0b1d2b8`. git's caches are held small on every command of a merge |
| A transcript the container made read-only was kept whole, not cut and not reported. A regression from `d4b2bc1` | Medium | `5ac697f` |
| `merge_git_failed` also covered faults of the runner's own clone that no content causes, and dropped git's words | Medium to low | `c21c4fd` |
| The check of a settled file read it up to `RUNNER_MAX_FILE_BYTES` and not the merge's 512 KiB, with no turn for the event loop inside the file | Low | `e64d6f8`. It reads at most 1 MiB |
| Older than this work: the rewrite of `result.json` could write through a symlink planted at its temporary name | Low | `8e2fd63` |
| The README stated as facts things that are not true | Low | `ef61597` and `270fdbc` |

The builder of the fifth round found one more sentence of the README untrue: that no identity term is logged, while git's words, now logged, can carry a path. `270fdbc` says which texts from elsewhere the log carries, and that is left as it is.

The image's test stage, which runs as root with git 2.39.5, first failed two tests of a deep tree, which held only on git 2.43, and `e3a8425` made them hold on either. At `270fdbc` it passed 369 of 372. One failure was a disk-watch test that fails under load and passed alone (issue 52), and two were tests of the fifth round that held only for a user other than root and for git 2.43's words. `97fa6ba` changes those two, and it was merged into the branch that is deployed. Its count and the test stage after it are not recorded here. The merges, the images, the measurements of git's peaks on both versions and the deployment were done by another Claude Opus 5.5 subagent, which reported 126,571 tokens in 53 tool uses, 227,485 in 69 and 285,889 in 36. Which round each of the three belongs to is as reported and not matched, and the figure for the deployment was not yet reported.

## The workflow's update of a pull request

| | |
|---|---|
| Guards | The loop's side of an update (D-063, D-068). Only the loop's own pull requests are looked at, at most one issue is handed back an execution and never twice for one pair of heads, Linear confirms the label and Todo before any comment, a failed update waits for a person, an update passes the gate, is checked and, after a conflict, reviewed before it is pushed, and nothing of the pull request's own text reaches a model |
| Code | The lanes "Open pull requests" and "Update" in `workflows/src/issue-to-pull-request.js`, section `merge` of `config/loop.yaml`, `scripts/build-loop-config.py`, `scripts/results.py` and `docs/runbook.md`. From `586c685` to `e628eef` on `51-conflicts` |
| Built by | A Claude Opus 5.5 subagent, effort not recorded. It reported 315,162 tokens at the end of the build and 138,764, 362,233 and 267,436 at the end of its three rounds of fixes, and 350,765 tokens in 53 tool uses for the limit on files in conflict (`e628eef`) |
| Builder's tests at review | 251 cases in `workflows/test/merge-and-update.test.mjs`, 58, 30, 24 and 86 in the other workflow test files and 49 tests of the scripts, all passing. The reviewer found 363 cases in that file passing at its second pass and 414 at its third. 449 after the third round of fixes (`2a8a3a6`), and 490 with 71 tests of the scripts at `e628eef` |
| Attacked by | A second Claude Opus 5.5 subagent, effort not recorded, given the code and the properties to break and not the builder's account of it. It reported 131,856, 257,970 and 326,323 tokens after its three passes, in that order |
| Passes | Three. The second found the nine guarantees of the first pass held, apart from one comment that its own first finding covers, and the third found no regression in them. The four findings of the third pass were fixed and have not been attacked again, nor has `e628eef` |

The severities are the reviewer's.

### First pass

| Defect | Severity | Fix |
|---|---|---|
| A Run log that cannot be written turned a hand-back into a loop that repeated every tick | High | `eabef87`. A hand-back's row is written before Linear is asked, and an update's before its report |
| A Linear request carried out in part repeated the hand-back's comment every tick | Medium | `dc513a6`. Linear is asked again only for the parts it did not do |
| A failed update was taken again, without a person, every time the default branch moved. A failure that does not depend on it would cost a gate request, two comments and, for a conflict, a settling run and a review at every merge | Medium | `049f385`. Nothing is handed back until the pull request's head changes |
| A draft the loop opened after a failed review was not counted towards the limit on open pull requests | Medium | `7d8c2b3` |
| The count read a single page of 100 | Low | `f846dc0`. A full page counts as not known |
| GitHub's `html_url` reached Linear unchecked | Low | `333a545`. The address is built from the repository and the number |
| `scripts/build-loop-config.py` took merge values the runner refuses | Low | `e17e6b0` |
| Texts in comments and prompts that were not true in every case | Low | `192b234` and `55a6cd0` |
| `scripts/results.py` counted hand-backs among the failed runs | Low | `bb165f4` |

Of the weaknesses the reviewer did not count as defects, three were put right: `78360cd` ends an attempt when the runner merged another branch than the default, `732d60d` takes an update's two heads from one source, and `aa49e7f` says in words why the runner would not merge. Two were left. A look that cannot read the listing or the Run log takes nothing and writes no row, which the runbook says. An update's review gets every commit on the branch, a person's commit messages and author names included.

### Second pass

| Defect | Severity | Fix |
|---|---|---|
| A hand-back that stopped after three tries told nobody, and its comment could be false | Medium | `969abdf`. The comment follows only once Linear has confirmed the move, and a stop writes the notice `hand_back_stopped` |
| A request Linear refused whole still counted as a comment that may have been made | Low | `ebd1471` |
| A tag that landed but was reported as `tag_not_known` cost a writer run | Low | `54490e4`. A tests tag is used only with the row of the planning that agreed it |
| A write whose row was lost left its pull request unseen by the loop | Low | `ba3db2b`. The runbook says exactly what a person does |
| `Write run log` had no `alwaysOutputData`. Found by reading | Low | `466330b` |

### Third pass

| Defect | Severity | Fix |
|---|---|---|
| Deleting an agreed tag let the reviewer read the wrong plan | Low | `5629f98`. A tag counts as agreed only with the row of the planning that made its commit |
| A crash on the third try stopped a hand-back with no notice | Low | `0eb9a41` |
| `Check the row` said Linear was told before the row when it was not | Low | `8e1df7e` |
| `tests_not_agreed` could comment every tick | Low | `2a8a3a6` |

The failure notice still ends with "Nothing was settled or marked for it", which is untrue after `Check the row` has stopped an execution, since the budget was settled. The runbook warns of it, and it was left.

## The return path for a failed attempt, and the reuse of a gate answer

| | |
|---|---|
| Guards | A failed attempt goes round again only for `check_failed`, `check_timed_out` and `review_blocking`, is counted per set of agreed tests and stops at the cap, every attempt starts afresh, the next writer gets only the cleaned end of the check's output or the review's findings and never the judgement of who should write, and a gate answer is reused only for the very same question under the same policy and control service (D-069, D-070) |
| Code | `Pick one issue`, `Prepare run`, `Check the row`, `Read the check output`, `Scan the earlier notes`, `Check the mark`, `Compose the gate` and `Weigh the earlier answer` in `workflows/src/issue-to-pull-request.js`, `services/control/src/service-hash.ts`, `attempts` and `gate.reuse_hours` in `config/loop.yaml`, `scripts/results.py` and `docs/runbook.md`. From `8c309ed` to `e8c401b` on `51-conflicts` |
| Built by | The builder of the update stage, a Claude Opus 5.5 subagent, effort not recorded. It reported 284,101 tokens in 162 tool uses for the build, 274,793 in 151 for the fixes of the first pass, 222,388 in 117 for those of the second and 255,946 in 21 for the cap of five |
| Builder's tests at review | 95 cases in `workflows/test/another-attempt.test.mjs` and 59 in `workflows/test/gate-reuse.test.mjs`, 490 in the update's file, 79 tests of the scripts and 453 of the control service, all passing. 198 and 83 at the end, with 496 in the update's file and 459 of the control service |
| Attacked by | A Claude Opus 5.5 subagent, effort not recorded, given the code and the properties to break and not the builder's account of it. It reported 338,811 tokens in 72 tool uses after its first pass and 231,817 in 56 after its second |
| Passes | Two. The second ran the first pass's findings again and found them fixed, with gaps that its own first and sixth findings name. Its six findings were fixed and have not been attacked again, nor has the cap of five (`e8c401b`), which was 3 in the code both passes saw |

The severities are the reviewer's.

### First pass

| Defect | Severity | Fix |
|---|---|---|
| The issue went back to the queue before its attempt was counted. With a Run log that takes no row, six executions in a row each started a writer as attempt 1, and two that overlapped made four attempts against a cap of three | High | `f9db349`. The row is written before Linear is told |
| Every review that sent an issue round put `same_author` or `stronger_author` before the next writer | High | `1ec7866`. The writer gets the findings alone |
| Characters that hide text survived in `verify_output`. A line of a failed test carried, in tag characters, a vendor's name and an instruction to delete the tests, and the runner's scan, which drops such characters before it matches, did not flag it | Medium | `9326332`. Every default-ignorable and format character is taken out |
| The cap was never checked when an attempt started, so an issue made ready again went on past it | Medium | `ea52af6`. The attempt ends as `attempts_used` before the budget and the gate |
| Some comments did not name the branches earlier reviews left | Low | `e5deb79` |
| An issue's title could steer a numbered branch name onto a branch an earlier attempt left | Low | `7f76753` |
| Planning again did not restart the count | Low | `433a1f8`. Attempts are counted by tag and commit |
| The bound of 4,000 characters held only before `[line left out]` was put in, and 31,999 characters were stored | Low | `a910609` |
| The control service's own version was not in `gate_hash`. A stricter schema turned the same answer of the classifier from `allow` into `person` under the same policy hash, and the earlier allow would still have been reused | Low | `75665b5`. `service_sha256` is part of the hash |
| A reusing row was told apart by one column only, so a row whose `gate_reused_from` read back empty could become a source | Low | `6c800a8`. Only a row in which the classifier answered can be a source |

### Second pass

| Defect | Severity | Fix |
|---|---|---|
| A review's findings carried names to the next writer. The scan of the verdict ran on the raw text, and the cleaning for the task then took out characters that had split a model's or a vendor's name | Medium | `9f4b482`. A note is quoted only as the text the runner's scan read just before the workspace was made and found clean |
| The runbook's way to enter a lost row left out `base_sha`, so a row entered by it did not count, and five writers ran against a cap of three | Medium | `3543df1` and `21c316c`. The error of `Check the row` gives the row to enter |
| Older than this work: no node read Linear's answer to `Mark in progress`, so an issue Linear did not mark stayed ready while its writer ran, and the next execution could start a second writer at the same count | Medium | `ad0cbf6`, in part. Nothing is started unless the answer shows the issue In Progress (`mark_not_taken`). The budget and the gate still come before the mark (D-041, D-046), so a refused mark still costs a gate request unless an answer is reused |
| The runbook's way out of a dead execution, back to Todo, left a writer's run uncounted | Low | `2abc319` |
| The count failed open on a missing `base_sha`: with a runner that gave none, five failed checks in a row each counted as attempt 1 | Low | `ca4062a`. A writer starts only from a workspace at the commit of the agreed tests (`workspace_not_at_tests`) |
| `service_sha256` does not cover the installed packages or the root `package-lock.json`, and a comment said it covered the service's dependencies | Low | `7199b01` and `6c46c48`, by wording. The runbook says to set `gate.reuse_hours` to 0 after a rebuild in which only the lockfile changed |

The first pass also tried and could not break the rest of the reuse: the hand-written SHA-256 matched Node's own on 3,574 hostile inputs, only an allow was reused, failures fell back to asking, and replays and the weekly checks always asked. Neither pass could check how the n8n data table treats a row with a column it lacks, the timing of real executions that overlap, or what Linear does with a request it carries out in part.

The fixes of all three controls above were made before this record was changed, each in a commit of its own, so the rule of D-060 was not kept for them either.

## The check of a plan during its planning run

| | |
|---|---|
| Guards | A planner's answer is checked during its run by the control service and the same session is asked for it again, while the agent learns nothing it could not read before and the control service stays the authority. The runner reads the answer as untrusted and writes the verdict where the container cannot, the harness takes only a verdict on its own answer, the extra steps stay within the run's turns, cost and time, and a run without the check is as it was (D-074) |
| Code | `services/runner/src/answers.ts`, `harnessTask` in `services/runner/src/runner.ts`, `harness/src/session.ts`, `harness/src/task.ts`, `harness/src/main.ts` and `checkPlan` in `services/control/src/decisions.ts`. From `535655d` to `99bc679` on `54-plan-form` |
| Built by | A Claude Opus 5.5 subagent, effort and tokens not recorded |
| Builder's tests at review | 460 tests of the control service, 384 of the runner, 57 of the harness and 118 of the egress proxy, 7 workflow test files and 99 tests of the scripts, all passing at `99bc679` |
| Attacked by | A reviewer given the code and eight properties to break. Model, effort and tokens not recorded here |
| Passes | Two. The second, at `bfa550f`, found the four fixes of the first in place and two defects of its own, which were fixed and have not been attacked again |

### First pass

Four properties held: a hostile answer file, a forged file in `/task`, the control service as the authority and the total of turns. Severities were not recorded.

| Defect | Severity | Fix |
|---|---|---|
| With a temporary file left by an earlier write, a task directory that could not be written, or a write that failed part-way, the runner validated the same answer again on every look, twice a second, without end, and recorded nothing | Not recorded | `3b428f6`. An answer is validated once, temporary names are never reused, and a failed write is recorded once |
| Any message of up to 300 characters without a control character reached the container as the control service wrote it, so a heading, a line separator, backticks, an address and an instruction got through | Not recorded | `1881b00`. The runner writes every line itself, and a test fails when the control service gains a rule the runner has no text for |
| Told to stop 200 ms into the wait for a verdict, the harness answered after 60,181 ms, past the runner's grace of 2 and 5 seconds, so `result.json` was not written | Not recorded | `2891893`. A stop ends the wait at once |
| A run without the check wrote 6 turns for a run that ran out of 6, where the harness before had written the SDK's 7 | Not recorded | `a07e0da`. A session of one step keeps the SDK's result as it is |

While fixing the last defect the builder found that a session of several steps added up cost estimates that the SDK already carries from step to step, and `a07e0da` fixed that too. It is not counted among the reviewer's defects.

### Second pass

The severities are the reviewer's.

| Defect | Severity | Fix |
|---|---|---|
| `usage` in `result.json` held the counts of the last step only, since the SDK gives them for one step and does not carry them across a resume. Three steps of the same size gave 1,000 input and 100 output tokens where the session used 3,000 and 300, and three of growing size 6,000 and 600 against 12,000 and 1,200 | Low | The commit that adds this row. The counts in `usage` are added up over the steps and its other entries are the last step's, and a run of one step still writes the SDK's result as it is |
| The test that every rule of `checkPlan` is in `PLAN_RULES` read only calls written as `push(..., '<rule>', ...)`, so a rule added as `extra.push({ pointer, rule: 'steps_vague', ... })` passed every test | Low | The commit that adds this row. The test reads the module's syntax tree and takes every string in the value of a property named `rule` or in the place of a parameter named `rule`, wherever it stands outside the checks of the gate's, the router's and the reviewer's answers. It failed on copies of the module with such a rule in an object, through a new helper and in a function outside `checkPlan`, where the old test caught the `push` form alone |

## Controls reviewed by an automated review only

The tool and model of both reviews are not recorded.

| Control | Code | Finding | Fix |
|---|---|---|---|
| The commit that was inspected is the commit that is pushed (D-029) | `workflows/src/issue-to-pull-request.js` | Nothing tied the inspected head, the checked commit and the pushed commit together | `9b9a5cc` |
| The helper webhooks answer only callers on this machine and only the requests the scripts send (D-029) | `workflows/file-backlog-issues-in-linear.json` | The filing helper lacked the caller restriction and passed its variables to Linear unchecked | `e360264` |

The filing helper still does not check that an id belongs to the backlog (D-029).

## Controls with no recorded independent review

| Control | Code | What the records say |
|---|---|---|
| A token the git remote refuses is answered with 401 (D-035) | `services/runner/`, `357b224` | Built by the same Opus 5.5 builder "in one round of about 16 minutes, tests first". "The main session read the diff and ran the checks itself" |
| Replay entry (D-038) | `workflows/src/issue-to-pull-request.js`, `d7a9082` | No review recorded. The later limit of the trigger to n8n's own machine and the checks of effort and team went in with `cd5b682`, and the records do not say what prompted them |
| Planning stage and tests tag (D-039) | `workflows/src/issue-to-pull-request.js`, `prompts/planner.*.md`, `463696f` | Written in the main session. "The first run of each of the two stages passed" |
| Pull request text (D-047) | `workflows/src/issue-to-pull-request.js`, `2960a61` | Checked with "Sixteen cases against the node's own code outside n8n" |
| Writer harness (D-008, D-020) | `harness/`, `5535f2c`, `2d7e609` | Tested against a scripted stand-in for a model. Its handling of `result.json` changed in the runner's fix commits `c0ba58e` and `8afed55` |
| Rulesets for the node's repository (D-022) | `subjects/met-norway/rulesets/`, `163f06a` | Written by Claude Sonnet 5.5 at medium effort, about 70,000 tokens. Reviewed in the main session, which had written the brief. The fault found there, a bypass actor exempt from every rule of its ruleset, is why `163f06a` holds two rulesets for tags |
| MET recorder (D-024) | `scripts/record-met.sh`, `b4ba2db` | Written by Claude Sonnet 5.5 at medium effort (123,000 tokens). Its check of the contact refused a web address and was corrected in the main session |

## What is uncertain in this record

1. The automated reviews of D-016, D-029, D-031, D-040 and D-046 are counted here as reviews, but the records name no tool or model for them and do not say they were set to break the code.
2. The "third review of the proxy" in D-020 and the second review's lesser finding about a very large body in D-016 may be one finding. `ef3bf55` says "Two lesser review findings are closed".
3. D-016 does not name the models of the egress proxy's second round (163,000 tokens for the builder, 213,000 for the reviewer). Issue 5, where its four lesser findings are tracked, was not read.
4. D-029 gives 324,000 tokens for "the runner's follow-up", above the range of 204,000 to 320,000 a round in D-033.
5. No commit is named for the runner's confirmation passes. Their fixes are placed in `8afed55` because the runner and harness code of `260d737` equals it. Which pass found each of the runner's "later" defects is not recorded.
6. `c0ba58e` lists more changes than the five defects of the first runner review, and which change answers which defect is not recorded. Those changes are not counted as defects here.
7. The egress bind change in `8afed55` sits in a commit named for the runner's second review, but the decision log does not list it as a finding.
8. D-032 says the Opus 5.5 builder wrote "the control service, the policy and the schemas", while D-011 and `docs/models.md` give the policy to the main session on Fable 5.2.
9. Whether the `tsconfig` suspicion of D-031 is one of the five holes of the control service's second pass is not stated, nor which passes found the shared address count, the stalled bodies and the split between verb and object.
10. For `d9a0113` and `88c6801` the fix is where the fixed code first appears in history. The faulty versions were never committed, so no commit shows the change from one to the other.
11. D-011 says the review stage was "Reviewed twice", D-040 records three looks, and the reviewer of the third look is not named.
12. Only `docs/models.md` attributes the gate to the main session. The builder of the budget wiring is not recorded anywhere read.
13. "The two commits" given to the first reviewer of the budget wiring are taken to be `2e66290` and `776f2e7`, because D-046 says the review of D-045 found the comparison of clocks in the count. D-045 does not name them.
14. D-045 lists the long-prompt price of a review beside the second review's findings without saying that the review found it.
15. D-043 does not state the effort of the ledger's reviewer. Two ledger defects have two candidate commits, `c140571` and `9d773c2`, and the first is given from the test names each commit adds. Which look found a defect is recorded only for the `39.90000000000000001` case and the low finding.
16. D-041 still calls the `out_of_scope` sentence a finding left for the control service. `1d441f8` changed that sentence in `services/control/src/decisions.ts`, and `CHANGELOG.md` ties the change to D-041.
17. The limit of the replay trigger went in with `cd5b682`, the review stage's fix commit, but D-040 does not list it among the review's findings.
18. The hashes in the node's repository were checked in a local clone of it. `27d70367` and `097f05d8` are not named in D-031 and were found in that repository's history of `.github/scripts/pr-guard.sh`.
19. `31fdc60` and `4e61a4a` have the same subject and the same files. `31fdc60` is on main and is the one cited.
20. A builder's test count from before a review exists only for the egress proxy, for the stop control with the weekly checks, for the month's budget, for the gate's instructions, for the runner's merge, for the workflow's update and for the return path with the reuse. For every other control the count given is from after the review.
21. The effort of the builder and of the reviewer of the gate's instructions is not recorded.
22. The effort of every builder and reviewer of the runner's merge, the workflow's update and the return path with the reuse is not recorded. Their model is as the session that set the work gave it.
23. The severities of those three controls are the reviewers' own words. One the reviewer called "Medium-Low" is given as medium to low.
24. The first review of the return path wrote that it found 11 ways to break the properties and numbered ten findings, some of which join several properties. The ten are counted.
25. The finding of 25 files in conflict against a limit of 20 was made in the review of the runner and fixed in the workflow (`e628eef`). It is counted once, under the runner's merge.
26. The builders' and reviewers' token figures for those three controls are as reported at the end of each round. The three figures of the subagent that merged, built the images, measured and deployed cannot be matched to its rounds from its reports. The figures for the deployment and for the runner builder's last round of tests, `97fa6ba`, were not reported when this record was written, and the test count after `97fa6ba` is not recorded.
27. Neither review of the return path, nor the first review of the update stage, could check how the n8n data table `Run log` treats a row with a column it lacks. How likely several of their findings were depends on it.

## What the reviews show

Fifteen controls were handed to a reviewer that was given the code and the properties to break, and two more were read only by an automated review. Between them the records describe 194 defects: 180 have a commit that fixed them, 13 were left open on purpose with the reason written down, and one has no fix recorded. Seven further controls have had no independent review, and the table above names them.

In each of the fifteen the first review found at least one defect. For the egress proxy, the runner, the weekly checks, the month's budget, the gate's instructions, the runner's merge, the workflow's update and the return path the records also say that the builder's own tests were passing at the time. The review of the runner was repeated until a pass found nothing that held a merge, which took five, and the ledger took five as well. The runner's merge had four passes, and each of the last three found a shape inside the limits then stated that broke them, until the limits were stated as bounds measured on the worst shapes found. Its fourth pass still found six defects, and their fixes have not been attacked again. The reviews of the last three controls also found three defects older than the work under review, one of them a way for any writer to pass the runner's scans. That is the case for the rule that a control is reviewed by a model that never sees its builder's report.

Its limits are as plain. Every reviewer was a model, and no person has attacked any of these controls. A builder's test count from before the review was written down for seven controls only, and the records often do not say which pass found a defect. From 4 December 2026 the record is changed in the same commit as a fix that follows a review (D-060), so that these fields are filled in when the facts are at hand.

