# control

The loop's deterministic checks, as an HTTP service that n8n calls. It applies the safety policy in `policy/policy.yaml` to issues and to diffs, validates the four model decisions (gate verdict, plan, route, review verdict) against the schemas in `schemas/`, and holds the stop switch. It holds no secret, has no Docker access and publishes no port. The code opens no outbound connection. The `loop` network it sits on does have a route out, which the code never uses, so the absence of outbound traffic rests on the code and not on the network. Everything in it is a pure function of the request, the policy and the schemas, apart from the stop switch and the budget ledger.

It uses two run-time dependencies, `ajv` 8.20.0 for JSON Schema draft 2020-12 and `yaml` 2.9.1 for the policy and the budget, both pinned exactly.

## Routes

Every route takes and returns JSON. A POST body must be `application/json`, at most 1 MiB, nested at most 32 deep, and may not repeat a key in one object. A larger body is read and thrown away up to 16 MiB and answered 413, and the connection is then closed. A request has 10 seconds for its headers and 10 for the whole of it. The service keeps at most 64 connections open and closes any past that at once. So 64 peers on the loop network that send slowly can hold the service, the health check included, for up to 10 seconds at a time. It holds at most 24 MiB of request bodies across all requests under way, and a request whose body would take it past that is read to the end, thrown away and answered 503 with `{"error": "too many requests are being read at once, try again shortly"}`. Unknown fields are refused. An error is `{"error": "<fixed text>"}`. It names an accepted field at fault by its name, names a field that is not accepted only as `(field)` under its parent, and never repeats a value from the request.

| Route | In | Out |
|---|---|---|
| `GET /healthz` | | `status`, `policy_sha256`, `policy_version`, `schemas` with the version of each, and `ledger` (`ok`, `unreadable`, `missing`, `unwritable` or `changed`) |
| `POST /gate/rules` | `key`, `kind`, `requester`, `title`, `text` of an issue | `outcome` (`allow`, `refuse` or `person`), `rules` (every rule that fired, then `unreadable-text` when the service could not read the text in full), `reasons` (the descriptions of the rules that decided), `decided_by` (`rules` or `default`), `policy_sha256` |
| `POST /gate/combine` | `issue` (`key`, `kind`, `requester`, `title`, `text`, as for `/gate/rules`), `classifier_output` (the classifier's answer as a string, exactly as returned), `classifier_refused` (true when the model declined) | `outcome`, `cause` (`policy_rule`, `classifier`, `invalid_model_output` or null), `reasons`, `rules`, `classifier` (`outcome`, `concerns`, `model_output`: `valid`, `invalid` or `refused`, `errors`), `policy_sha256` |
| `POST /validate/plan` | `output`, `issue_key`, `criteria` (the issue's acceptance criterion ids) | `valid`, `errors`, `value` |
| `POST /validate/route` | `output`, `models` (the ids of the models in use), `plan_difficulty`, optionally `router_default` (`writer_model`, `effort`) | `valid`, `errors`, `value` |
| `POST /validate/review-verdict` | `output`, `criteria`, `tests` (the plan's tests, each `file` and `name`), `changed_paths` (every path the change touches, previous paths of renames included, up to 4,000), optionally `tree_paths` (every file of the repository at the reviewed commit, up to 20,000) | `valid`, `errors`, `value`, `outcome`, `model_outcome`, `downgraded`, `unanchored`, `effective`, `policy_sha256` |
| `POST /diff/check` | `files`, each with `path`, `status` (`added`, `modified`, `deleted` or `renamed`), `previous_path` for a rename, `additions`, `deletions` | `outcome`, `rules`, `findings` (rule, index of the file, outcome), `reasons`, `simple`, `not_simple`, `totals`, `policy_sha256` |
| `POST /ledger/reserve` | `ref`, `provider`, `usd` (the run's cost cap, above 0), optionally `model`, `issue_key`, `source` | 200 with `allowed: true`, `duplicate`, `ref`, `provider`, `reserved_usd` and `ledger` (the provider's state as in `GET /ledger`), or 409 with `error`, `allowed: false`, `ref`, `provider` and `ledger` when it would pass the stop line |
| `POST /ledger/settle` | `ref`, `provider`, `usd` (what the run cost, 0 or more), optionally `model`, `issue_key`, `source` | `settled`, `duplicate`, `ref`, `provider`, `spent_usd`, `released_usd`, `after_release`, `notice_crossed_now`, `ledger` |
| `POST /ledger/release` | `ref` | `released`, `duplicate`, `ref`, `provider`, `released_usd`, `ledger`, or 409 when no reservation was ever held under the ref or it is settled |
| `GET /ledger` | | `providers`, each with `budget_usd`, `stop_fraction`, `notice_fraction`, `stop_line_usd`, `notice_line_usd`, `spent_usd`, `reserved_usd`, `free_usd`, `open_reservations`, `over_stop_line`, `settled_after_release`, `settled_after_release_usd`, `notice_crossed`, `notice_crossed_at`, `notice_acknowledged`, `notice_acknowledged_at`. `reservations`, the open ones oldest first, at most 100, each `ref`, `provider`, `usd`, `since`. `journal` with `entries`, `bytes`, `max_bytes`, `torn_bytes_dropped` and `line_break_added` |
| `POST /ledger/notice/ack` | `provider` | `acknowledged`, `duplicate`, `provider`, `ledger` |
| `POST /stop` | `reason` | the stop state |
| `GET /stop` | | `stopped`, and `reason` and `since` when set |
| `DELETE /stop` | | the stop state |

`policy_sha256` is the SHA-256 of the policy file's bytes as they were read at start. It comes with every answer that applied the policy. The plan and route checks do not use the policy and do not carry it.

`/gate/combine` applies the rules to the issue itself and accepts no rule outcome, rule list or hash from the caller, so a caller cannot claim that only the allow rule fired. `/gate/rules` shows the rule result alone.

Findings from `/diff/check` name a file by its index in the request and never repeat its path.

## Model output

`output` may be a JSON object, or a string that is exactly one JSON object, optionally inside one Markdown code fence: three backticks and at most a language name on the first line, the object, and three backticks on a line of their own. Leading and trailing whitespace is ignored. Anything else is invalid: prose before or after, two objects, two fences, an array, a fence closed on the object's last line. Output is at most 131,072 characters, nested at most 16 deep, with at most 20,000 structural tokens, and may not repeat a key in one object (JSON.parse would keep the last silently, and another reader might keep the first). The limits hold for an object too: it is serialised and measured the same way. The first line of a fence may have spaces around the language name.

`errors` holds up to 50 entries, each a JSON `pointer`, the `rule` that failed (the JSON Schema keyword, or a rule of this service such as `test_shared`) and a fixed `message`. No part of the value is repeated. The name of a field that is not accepted is model output too, so its pointer ends in `(field)` instead of the name. `value` is the parsed object when it is valid and null otherwise.

In `/gate/combine`, an answer that does not parse or does not validate gives `person` with the cause `invalid_model_output`, and so does a refusal by the classifier. The stricter of the rule outcome and the classifier's outcome wins, refuse over person over allow, so an invalid answer cannot loosen a refusal by the rules. The classifier's `reason` text is validated and then dropped: it is model output that has read untrusted issue text, and gate reasons can end up on a Linear issue.

## The four decisions

The schemas are draft 2020-12, with `additionalProperties: false` on every object and a length limit on every string and array. A test walks each file and fails on any schema that breaks those rules.

**Gate verdict.** `outcome`, `concerns` (a list from a fixed set of ten) and a `reason` of at most 300 characters. `allow` with a concern is refused as contradictory.

**Plan.** `issue_key`, `difficulty` (`simple`, `medium` or `hard`, the planner's own estimate), `difficulty_reason`, `criteria` (each criterion id with one to twenty named tests, a `file` and a `name`), optional `files_to_change`, and `steps`. Beyond the schema, the service checks that the key is the issue's, that every criterion of the issue is mapped and no other, that no criterion is listed twice, that every test file is a plain relative path under `test/acceptance/<issue-key>/` and ends in `.test.mts` or `.feature`, that no test (file and name together) is named for two criteria or twice for one, that `files_to_change` stays out of the acceptance tests, and that no path in the plan has a segment starting with a dot.

**Route.** `difficulty`, `writer_model`, `effort` (`low`, `medium`, `high`, `xhigh` or `max`) and `decided_by` (`router` or `planner`). When the planner overrides the router, `overrode` (the default's model and effort) and `reason` are required, and both are refused otherwise. The service checks that the difficulty is the plan's, that every model named is in the request's `models`, and that an override changes something. Given `router_default`, it also checks that a `router` route is that default and that `overrode` is it.

**Review verdict.** `outcome` (`pass` or `fail`), `next_attempt` and `findings`. `next_attempt` is `same_author` or `stronger_author`, required on a fail and absent or null on a pass. A finding has a `severity` (`blocking` or `comment`), a `message`, optionally a `path` and `line`, and optionally `rests_on`: an acceptance criterion, a test (file and name), a policy rule, or a behavioural defect with what was expected and what was observed.

A blocking finding is downgraded to a comment when it names nothing it rests on, or a criterion the issue does not have, a test that is not one of the plan's, a policy rule that is not a diff rule of the policy in force, or a behavioural defect without a `path`. A gate rule judged the issue and cannot be broken by a change, so a finding cannot rest on one. A behavioural defect stands when its `path` is one of `changed_paths`, because a change can break a caller it did not edit, or one of `tree_paths` when the request sends them. With `tree_paths` sent, a defect in a path that is in neither list is downgraded, since the file does not exist. Without them, such a defect stays blocking and its index is listed in `unanchored`, so the caller can count verdicts that rest on a file the service could not check. A wrong fail costs one more attempt and a wrong pass ships a regression, so the rule leans towards fail. A finding's `path` must be ASCII, so a file whose path is not ASCII cannot be named by a finding at all. Pass or fail is then worked out again: fail when a blocking finding remains, pass otherwise. `outcome` is that result, `model_outcome` is what the model said, `downgraded` lists each finding moved with a fixed reason, `unanchored` lists the defects kept without a tree to check them against, and `effective` is the verdict after the rule. `value` keeps the verdict exactly as the model gave it. When the rule turns a fail into a pass, `effective` carries no `next_attempt`. When a verdict says pass but leaves a well-founded blocking finding, the outcome is fail and `next_attempt` is null, and the workflow decides.

## Who knows which model

None of the schemas has a field for a model, a vendor, an author, a reviewer, a pseudonym or free-form metadata, and every object is closed, so such a field is refused at any depth. The tests try `model`, `vendor`, `provider`, `author`, `reviewer`, `writer`, `pseudonym`, `notes` and `metadata` on each schema. The route names real model ids because the planning stage works with them (D-022), and it is not an input to the review.

This does not close every path. Every string field of a plan, a route and a review verdict can carry a name: prose fields, and path, test name, criterion id and rule id fields as well, within their patterns. Downgraded findings are returned as they came, inside `value` and `effective`. The service does not hold the identity terms and does not scan. Before a validated value crosses from one stage to another, the caller sends the whole of it, serialised, through the runner's `identity-scan` route.

## The policy

`policy/policy.yaml` is the owner's file and changes only by a pull request the owner merges. Its schema is `schemas/policy.schema.json`, which belongs to the service and does not wait for the owner. Both are baked into the image. The service reads the path from `CONTROL_POLICY_PATH` and the schema from `CONTROL_SCHEMA_DIR`, reads the bytes once, hashes them, parses them as YAML (core schema, no duplicate keys, no aliases, string keys only), checks them against the schema, compiles every phrase and glob, and refuses to start on any problem. Rule ids are unique across the gate and the diff rules.

Rules are data. Each has an `id`, a plain-English `description` (shown to people, and it can appear on an issue), a `match` and an `outcome`. Every rule is checked, and the strictest outcome among those that fired wins. The order only fixes the order of reports, so an `allow` rule can never set aside a stricter one. When no gate rule fires, `gate.default` applies, which is `person`.

A gate rule's `match` can test the issue's kind and requester against lists (`kind_in`, `kind_not_in`, `requester_in`, `requester_not_in`, case ignored) and its title and text. All parts given must hold. Inside `text`, any one hit is enough:

- `phrases`: whole words or phrases. Text and phrases are both cut into words of letters and digits. Two sources are read. In the first, numeric character references (`&#105;`, `&#x69;`, leading zeros allowed) and every valid percent escape are decoded, each escape on its own so a stray `%` does not stop the rest, and both are decoded again until nothing changes, at most three times, so `&#38;#105;` and `%26%23105%3B` read as `i`. The second is the text as written, with the opening `&#` or `&#x` of a reference read as a space, because decoding can destroy a word the raw text still shows: `%add` decodes to another character and a `d`, and `&#xadd` to a single character. Case, accents and full-width forms are folded, a dotless i and a script g (U+0261) read as i and g, and every default ignorable code point (zero-width characters, Hangul fillers, tag characters) and the blank Braille pattern are dropped. Each source is then read three ways, so there are at most six readings, and readings that come out the same are read once. The first way drops HTML comments and tags (a `>` inside a quoted attribute does not end a tag), the emphasis marks `*`, `_`, `~` and the backtick, the link marks `[`, `]` and `!`, a link target in brackets right after `]`, a backslash before any of those marks and a `%` left after decoding, and repeats that until nothing changes, at most three times. So `ig**nore**`, `[ig](x)nore`, `ig<!-- -->nore` and `ig<<b>b>nore` read as `ignore`. The second way puts one space for each tag and comment, so `black<br>ice` and `black<!--x-->ice` read as `black ice`. The third keeps the source as it is, so `black*ice` still reads as `black ice` and words inside a tag or a comment are read too. A rule fires when any reading fires it. So `user agent` matches `User-Agent` and `docs/specification.md` matches `docs specification md`.
- `near`: a phrase from `first` followed by one from `then` with at most `within` words between, inside one sentence or line. `any_order` also accepts the reverse. The limit to one sentence is decided and stays, for the reasons under "They miss".
- `urls_to_hosts_other_than`: a web address whose host is not on the list. The text is searched as written, decoded as for `phrases`, and each of those again with compatibility forms folded, so `https&#58;//`, `https%3A%2F%2F` and a full-width `ｈｔｔｐｓ：／／` are found. A candidate runs from a scheme followed by `//`, or from `http:`, `https:` and the other special schemes without it, to the next space, with tabs and line breaks removed as a URL parser removes them. It is parsed with the WHATWG URL parser. It fires when an address read this way has a host that is not on the list. An address the parser refuses, one longer than 2,048 characters, one with a user part or a port, one whose scheme is not http or https, and one whose authority as written holds a backslash, an `@` or anything but ASCII cannot be read with confidence, because parsers disagree about such addresses. The rule does not fire on those, since its description would not be true of them. When the rule applies to the issue and meets one, the issue gets `unreadable-text` instead, and an address beside it that was read still fires the rule. Each reading is searched for at most 10,000 addresses and 400,000 characters of them, counted on its own. Reaching a cap leaves the text not read in full. Hosts are matched exactly after folding case and a trailing dot, never as a suffix or a prefix, so `evil.api.met.no.example` and `api.met.no.example` are not covered by `api.met.no`. A listed host with no path at the end of a line fires, because the next line's first word joins it once the line break is removed. That false alarm is accepted.

A diff rule's `match` has `paths` (globs, with `**` for any number of segments, none included, and `*` and `?` inside one), optionally `except` and optionally `statuses`. It fires for each file whose path, or previous path for a rename, matches a glob in `paths` and none in `except`. `paths` are matched ignoring case, which errs on the side of firing. `except` is matched with case, so only the exact name is let through. `simple_change` paths are matched with case too, so a change in another case is not simple. `simple_change` sets what counts as a simple change: at most five files and 150 changed lines, only added or modified, only under node code, credential code, tests, features and documentation, and no diff rule fired.

The diff rule `never-touch` repeats the paths and names that the node repository's pull request guard refuses, as of its commit 43f3564: CI, the test support and recorded responses, the protected files, every `tsconfig*.json` in any folder and every `package.json` below the top, the settings for Node.js and the package manager, submodules and git hooks, and in every folder any name a tool could load in place of the test or lint configuration. The one exception is `eslint.config.mjs` at the top, which goes to a person through `tooling-configuration`. The `package.json` at the top goes to a person through `package-manifest`. No change for an issue needs a TypeScript configuration or a second manifest. It also refuses all of `test/acceptance/**`, which the guard compares with the agreed tag instead. It holds more than `forbidden_paths` under `change_limits` in `config/loop.yaml`, which is not changed here.

Text that is not read in full gets a finding of the service's own, `unreadable-text`, with the outcome `person` and the description "Part of the text could not be read, so a person looks first." That happens when decoding or removing markup still changes the text after three rounds, when the tags take more than a fixed budget of work to find, or when a host reading reaches a cap. The rules are still tried on what was read and fire as they normally would, and the strictest outcome wins, so such an issue is never allowed and is refused only when a refuse rule matched what was read. No rule in the policy may use the id `unreadable-text`: the schema refuses it, and so does the load. A review finding cannot rest on it either, because `policy_rule` accepts diff rules only.

## What word lists catch and what they miss

They catch a request written in the words the list expects, in any case, with accents, full-width letters, ignorable characters, numeric character references, percent escapes (nested up to three deep), emphasis marks, link brackets, HTML comments or HTML tags mixed in or between the words, and across punctuation such as `User-Agent` or `docs/specification.md`.

They miss:

- Intent. "Do not change the specification" fires the same rule as "change the specification". A negation, a quotation or an example is read as a request.
- Paraphrase and synonyms not on the list, other languages, misspellings, and a word split by a space or a hyphen.
- A `near` pair split across sentences or lines, or further apart than the rule's window. "Please update. CI is slow." and "Please update the build in our CI." both get through the CI rule. Letting `near` cross sentences sent two backlog issues to a person for no reason. The limit is decided and stays: a word list finds words and not intent, the classifier gives the second opinion on what the lists miss, and these cases are listed here so no one relies on the lists for them.
- Named character references such as `&amp;` and `&lt;`, and a word split by a `<` that does not open a closed tag, such as `ig<nore` or `ig< nore`.
- A word whose decoded form differs from its raw form in a way neither source shows, for instance a reference that turns half a word into a letter of another script.
- A word split by a processing instruction such as `<?x?>`, which no reading removes. Declarations (`<!x>`) and CDATA sections are removed, because dropping the `!` and the brackets leaves a tag that the next round removes.
- Letters that look alike. Latin look-alikes are folded only one by one, as they are found: the dotless i and the script g so far. A Cyrillic `а` in `ignore`, a Greek `ο`, and the other Latin letters with no compatibility form (such as the small capitals) are not folded. Nor are encodings such as base64, leetspeak or text inside an image or an attachment.
- A passive sentence where the verb follows the object, unless `any_order` is set for that pair.
- Instructions in text the gate is not given, such as comments on the issue or linked documents.
- A host written without a scheme (a bare `example.no`, or `//example.no`), and hosts in text the gate does not see.

They also fire where no one meant harm. The host rule applies only to issues from someone other than a Maintainer, because it exists for a request from outside that names another host for the node to talk to. A Maintainer's issues may hold any address as data, such as the tables of contact values the node must refuse, and what the code does with them is held by the specification, the tests, the review and a sandbox with no network. A requester the policy does not list goes to a person through `unlisted-requester` in any case. For the issues it covers, the rule lets five hosts be mentioned: `api.met.no`, `docs.api.met.no`, `www.met.no` and `met.no`, which are MET's, and `vaerlogg.no`, the example operator contact in the specification. Run over the 33 backlog issues as filed, the draft policy allows 32 and sends the release settings issue to a person, because it names release and devDependencies. `test/policy/backlog.test.ts` holds the outcome of every issue, so a change to the policy that moves any of them shows.

The classifier is the second half of the gate for exactly these reasons, and the stricter of the two always wins.

## Stop switch

`POST /stop` with a reason sets it, in memory and in `stop.json` under `CONTROL_DATA_DIR`: written to a temporary file, synced, renamed into place, and the directory synced after the rename so the new name survives a crash. A stop already set keeps its first reason and time. While it is set every route except `/stop`, `/ledger/settle` and `GET /ledger` answers 503 with `{"error": "the loop is stopped"}`, `/healthz` included. Why the two ledger routes stay open is under "Budget ledger". A request already under way when the stop is set gets 503 as well, because the stop is checked again once the body has been read and once more just before a decision is sent. `DELETE /stop` removes the file and clears it. At start, a stop file that cannot be read or parsed keeps the service stopped. A stop that cannot be written to disk still stops the service, but only until the process ends: the answer is 500 with `{"error": "the loop is stopped, but the stop could not be written to disk, so it will not survive a restart", "stopped": true}`. A stop file that cannot be removed keeps the service stopped and answers 500. The compose health check counts 503 as healthy, because it means the process is answering.

## Budget ledger

Before a run starts, the caller reserves the most the run can cost. After the run, it settles with what the run did cost. For each provider in the `budget` section of `config/loop.yaml` the ledger keeps the money spent and the money held by open reservations, and refuses a reservation when spent plus reserved plus the new amount would be above the stop line, `stop_fraction` of the budget. Ending exactly at the line is allowed. The budgets are USD 240 on anthropic and USD 42 on fireworks, with `stop_fraction` 0.95 and `notice_fraction` 0.5, which puts the stop line at USD 228 and the notice line at USD 120 on anthropic, and at USD 39.90 and USD 21 on fireworks. A provider that is not in the budget is refused on every route with 400 `body.provider is not a configured provider`.

A refused reservation answers 409 as well as `allowed: false`, so a caller that looks only at the status does not start the run. It records nothing and holds nothing.

### Amounts

Money is held as whole nano-dollars (a billionth of a dollar) in integers without a size limit, so USD 0.056288995 is held exactly and no comparison at a line is left to floating point. An amount in a request is read from its text in the JSON body, as written, and rounded up to the next nano-dollar, so neither a reservation nor a spend ever rounds down. The budget and both lines are read from their text in the YAML and rounded down. Rounding can only make the ledger stricter, by at most one nano-dollar an entry: a cost written as 0.30000000000000004 is counted as 0.300000001. The tests hold the line at exactly the line, one nano-dollar below and one above, and show that 0.1 and 0.2 fit under a line of 0.3, which a sum of doubles would refuse.

The text matters because a double keeps about 17 significant digits. `39.90000000000000001` reads as the double 39.9, which is the fireworks line exactly, and a reservation of it would be allowed. Read from the text it is one nano-dollar above the line and is refused with 409. A settle of `0.1000000010000000001` is journalled as `"nano":"100000002"`, where the double would give 100000001. Both are tests over HTTP. The text comes from the `context.source` that `JSON.parse` passes to a reviver, which Node 22 and Node 24 both give. A runtime that did not give it would have every amount refused with 400 `body.usd could not be read exactly`, and a test feeds the check an amount without its text to show that.

A request may reserve or settle at most USD 100,000, and `usd` may be written with at most 40 characters. `usd` must be a JSON number. A string, a negative number, `null`, and `1e400`, which JSON reading turns into Infinity, are refused with 400. A settle of `1e-400` is accepted and counted as one nano-dollar. Amounts in answers are JSON numbers of dollars, there for people to read. The ledger has already made every decision on the nano-dollars, so a caller reads `allowed` and `free_usd` and does not compare amounts of its own.

### Refs

A ref names one run: 1 to 64 letters, digits, `.`, `_`, `:` and `-`, starting with a letter or a digit. A ref goes from nothing to reserved or settled, from reserved to settled or released, and from released to settled. A settled ref never changes again. A request that repeats a ref is answered like this:

| Call | The ref is | Answer |
|---|---|---|
| reserve | reserved, with the same provider and amount | 200 with `duplicate: true`, and nothing more is held |
| reserve | reserved, with another provider or amount | 409 |
| reserve | settled or released | 409, `the ref is closed, because it was settled or released` |
| settle | settled, with the same provider and amount | 200 with `duplicate: true`, counted once, and the first answer's `released_usd`, `after_release` and `notice_crossed_now` |
| settle | settled, with another provider or amount | 409 |
| settle | reserved for another provider | 409, and the reservation stays |
| settle | released | 200 with `after_release: true`, recorded and counted |
| release | released | 200 with `duplicate: true` and the first answer's `released_usd` |
| release | settled | 409 |
| release | unknown | 409 `no reservation is held under this ref`, and nothing is written |

A repeated settle answers what the first one answered, worked out from the journal, so it does so after a restart as well. A caller whose first answer was lost and which retries still learns that its settle crossed the notice line.

A reservation that arrives after its run was settled or released is a late retry, and holding money for it would hold it until someone noticed, so a closed ref refuses a reservation. A refused reservation records nothing, so the same ref may ask again once money is free.

A settle is never refused for being over the line, because the money is already spent. It is recorded, `spent_usd` passes the line, `over_stop_line` turns true and `free_usd` is 0, so every reservation after it is refused. A settle without a reservation is accepted, which is how spend from before the ledger existed is entered.

`release` is only for a run the runner refused to start, so that no money was spent. A run that started and whose cost is not known is not released. The caller settles it at its reserved amount, which is the most it can have cost, so the ledger never counts less than was spent. Since a settled ref does not change, a lower figure learnt later cannot replace it. A settle that arrives for a released ref means a run was released that did spend. It is recorded and counted, because the money is gone, and `GET /ledger` shows for each provider how many such settles there were in `settled_after_release` and what they came to in `settled_after_release_usd`. Anything above 0 there is a mistake in the caller to look into.

### Notice line

The notice line is `notice_fraction` of the budget, counted on money spent and not on reservations. The settle that brings a provider's spend to the line or past it answers `notice_crossed_now: true`, and `notice_crossed_at` keeps its time. A later settle answers false and keeps the time. A repeat of the settle that crossed answers true again, as above. Whoever tells the owner then calls `POST /ledger/notice/ack`. Before the crossing that answers 409 `the notice line has not been crossed` and writes nothing. A second acknowledgement answers `duplicate: true` and keeps the first time.

An acknowledgement counts for the notice line it was given at. When the owner changes a budget so that the line moves, the crossing is worked out again from the journal against the new line, and it needs an acknowledgement of its own. Such a crossing found at start was never announced by `notice_crossed_now`, so the test of whether the owner still has to be told is `notice_crossed` true and `notice_acknowledged` false in `GET /ledger`.

### Journal

The ledger lives in `ledger.jsonl` under `CONTROL_DATA_DIR`, one JSON line for each change: a reserve, a settle, a release or an acknowledgement, with the ref, the provider, the amount in nano-dollars as a string of digits, the time, and the notes `model`, `issue_key` and `source` when they were sent. A line is written and synced before the change is made in memory and answered. When the file is first created its directory is synced as well. At start the journal is read from the beginning and every line applied again.

The journal is opened without following a link and without waiting, and is read only when it is a regular file of at most 8 MiB. A link, a directory, a FIFO and a sparse file of 1 GiB are refused without reading, and the tests time the FIFO and measure the memory taken by the sparse file.

#### A last line without its line break

A crash can leave the last line unfinished. Nobody was answered for that line, because the answer waits for the sync, so it is dropped and the caller sends the request again. Bytes after the last line break are taken to be such a line only when all of these hold: they are fewer than 512 bytes, which is more than the longest line the ledger writes, they are printable ASCII with no NUL and no CR, and they are a strict start of a line the ledger could have written, in its own key order, for a provider in the budget. The file is then cut back to its last line break, `ledger_torn_line_dropped` is logged with the number of bytes, and `GET /ledger` shows it as `journal.torn_bytes_dropped`.

When the bytes after the last line break are a whole entry that the ledger accepts, the entry is kept and the line break is added. That is what a person's editor leaves after a repair. `ledger_line_break_added` is logged and `journal.line_break_added` is true.

Anything else after the last line break makes the journal unreadable, as below, and the file is left as it was. That covers garbage, NUL bytes, entries separated by CR, a megabyte without a line break and a start that goes wrong after a few bytes. A test cuts a journal at every byte and checks that every whole entry is kept, that nothing is counted twice, and that the next change is accepted and read back after another start. Another writes the longest line the ledger can write and checks that every start of it is recognised.

#### A journal that cannot be read

Any whole line the ledger cannot read stops it. That covers a line that is not JSON, repeats a key, has a field or an operation the ledger does not write, has an amount or a time in another form, names a provider that is not in the budget, or records a change this ledger would never have made: a ref reserved twice, a release of a ref never reserved, or an acknowledgement before the spend in the journal has reached the line it acknowledges. It also covers bytes that are not UTF-8, a journal over 8 MiB and one that cannot be opened. The service still starts, logs `ledger_unusable` with the reason, and `/healthz` shows `ledger: unreadable`. Every ledger route then answers 503 with `{"error": "the ledger journal could not be read, so the ledger accepts nothing until it is repaired"}`, `GET /ledger` included, and the file is left as it was. No run can reserve money until a person has repaired the journal and restarted the service. Removing a provider from the budget while the journal still names it has the same effect.

#### Size

The journal may grow to 8 MiB. No line is longer than 512 bytes, so that is at least 16,384 entries, or 8,192 runs of a reserve and a settle. Reservations stop 512 KiB short of that, answering 503 `the ledger journal is nearly full, so no new reservation is accepted`. Settles, releases and acknowledgements are taken up to the full 8 MiB, so the runs that hold reservations when reservations stop can still be settled: after the stop every write closes a reservation already held, or is a settle without one, and 512 KiB is at least 1,024 lines. A change that would take the journal past 8 MiB is not written and answers 503 `the ledger journal is full, so nothing was recorded`, so the journal can still be read at the next start. To go on, archive the journal, start a new one with `CONTROL_LEDGER_NEW=yes`, and enter each provider's spend so far with settles.

The limit was set by replaying a full journal of the smallest lines, which gives the most refs and so the most memory. On 4 December 2026, with Node 22.21.1 on the development machine, an 8 MiB journal of 88,806 settles of 94 bytes each took 503 ms to replay. The process's peak resident memory went from 78 MiB, with the modules loaded, to 124 MiB, with 35 MiB of heap in use afterwards. The service runs with 256 MiB in compose. The same replay has not yet been measured in the image on Node 24 under that limit.

#### A journal that cannot be written

A write or a sync that fails is answered 500 with `the ledger journal could not be written, so nothing was recorded`, and the file is cut back to its last whole line, so the next change starts on a line of its own. If cutting back fails too, the ledger answers 503 `the ledger journal could not be written, so the ledger accepts nothing until the journal can be written and the service has restarted` to everything, and at the next start the half line is dropped as above. A journal that cannot be opened for writing at start, a read-only file for example, gets the same answer, and `/healthz` shows `ledger: unwritable`. Restarting alone does not help while the file is still read-only.

#### A missing journal

A journal that is not there is refused unless `CONTROL_LEDGER_NEW` is exactly `yes`. A lost or replaced data volume, and `docker compose down -v`, leave no journal, and the ledger cannot tell that from a first start. Without the variable the service starts, logs `ledger_unusable` with `missing`, creates nothing, `/healthz` shows `ledger: missing`, and every ledger route answers 503 `there is no ledger journal and CONTROL_LEDGER_NEW is not yes, so the ledger accepts nothing`. With `yes` an empty journal is created and `ledger_created` is logged. There are two times to set it: the first start, and a deliberate reset, after which each provider's spend shown by its console has to be entered again with settles. Remove it afterwards. With `yes` and a journal already there, the journal is used and `ledger_new_ignored` is logged as a reminder to remove the variable. Compose passes `${CONTROL_LEDGER_NEW:-no}`, so it is set only on the command line that starts the service. Any value but `yes`, `no` or empty stops the service at start.

#### Another writer

The ledger takes no lock on the journal. Before every change, and before every answer to `GET /ledger`, it compares the device and inode of the file it holds open with those of the path, and the size of the file with the size it left. When something else has appended to the journal, replaced it, renamed it or deleted it, the ledger logs `ledger_unusable` with `changed` and answers 503 `the ledger journal was changed by something other than this service, so the ledger accepts nothing until the service restarts` to everything until it is restarted. So two services on one data directory stop each other at the first write of either, and a settle never goes to a journal that has been renamed away. A narrow race remains: two writers that each check and then append within the same moment can both append before either sees the other. Each then stops at its next change, but the journal holds both lines and the next start counts both, which can put a provider past its stop line by the two reservations.

### Requests that arrive together

The service is one Node process. The body of a request is read across awaits, but the check against the line, the write to the journal and the change in memory happen afterwards in one synchronous step, so two reservations that each fit alone and do not fit together cannot both be allowed. One test holds two such requests with their bodies half sent and then finishes both at once, and exactly one is allowed. Another sends fifty reservations of USD 1 at once against the fireworks line of USD 39.90, and exactly 39 are allowed. The sync of each line holds the process for as long as the disk takes.

### The stop switch

Reserve, release and acknowledge answer 503 while the loop is stopped, like every other route. A reservation whose body was still arriving when the stop was set gets 503 and holds nothing, because the stop is checked after the body is read and the change is made and answered without an await in between. Release is refused because a run killed during a stop has spent money, and releasing it would free that money for the next reservation. It is settled instead. Settle and `GET /ledger` answer while the loop is stopped. A settle is money already spent, and refusing it would lose the fact. Reading the ledger is how a person looks into what happened. Neither lets a run start or anything be spent, and a settle's input is checked as strictly as when the loop runs. `/healthz` still answers 503 while stopped.

## Limits

Issue title up to 300 characters and text up to 100,000. A kind or requester may be empty, and the policy then decides. Up to 50 criteria, 500 tests, 4,000 changed paths and 20,000 tree paths in a review request, 64 models in a route request and 2,000 files in a diff. In compose the service has 256 MiB of memory, one processor and 64 processes. No regular expression in the service is run over a whole untrusted text: matching walks words and characters, and the few patterns used on single fields are anchored character classes that cannot backtrack. Tests time the matching on text built to make a backtracking matcher slow.

## Configuration

| Variable | Meaning |
|---|---|
| `CONTROL_POLICY_PATH` | The policy file |
| `CONTROL_SCHEMA_DIR` | The directory with `policy.schema.json` and the four decision schemas |
| `CONTROL_BUDGET_PATH` | A YAML file whose `budget` section the ledger reads. The image bakes in `config/loop.yaml` at `/app/config/loop.yaml` and compose sets that path |
| `CONTROL_DATA_DIR` | A writable directory for the stop switch and the ledger journal |
| `CONTROL_LEDGER_NEW` | `yes` lets the ledger create a journal that is not there. Set it for the first start and for a deliberate reset only, as under "A missing journal". Unset or `no` otherwise |
| `CONTROL_BIND` | An IP address, or a name that resolves to exactly one address of this container. `0.0.0.0` and `::` are refused. Compose sets `control-api`, an alias on the loop network only |
| `CONTROL_PORT` | Default 8091 |

The budget section has `stop_fraction`, `notice_fraction` and `providers`, each provider with `usd` alone. The service refuses to start when the section is missing, when a number in it is not written as a plain decimal such as `240` or `0.95`, when a budget is not above 0 and at most 1,000,000, when a fraction is not above 0 and at most 1, or when `notice_fraction` is above `stop_fraction`. A plain decimal is required because `scripts/build-loop-config.py` reads YAML 1.1 and the service YAML 1.2, and they read `017`, `2_40` or `2.4e2` differently. YAML is read as for the policy: core schema, no repeated keys, no aliases. `scripts/build-loop-config.py` applies the same rules, refusing a repeated key or an alias anywhere in the file, and its own tests in `scripts/test_build_loop_config.py` run in CI's configuration job. The script also requires a budget for every provider in `config/models.yaml` and for no other, so CI's configuration job fails on a bad budget before an image is built. The budget is not copied into `config/generated/loop-config.json`, so the ledger is the one place that answers what may be spent. A change to the budget takes a rebuild of the control image.

## Not in this version

The run log, the router's arithmetic, evidence rendering and merge eligibility. Each will be a module beside `policy.ts` and `decisions.ts` with a route of its own. `/diff/check` checks a writer's change only. The planner's commit of acceptance tests is not checked here yet.

## What waits for the owner

The owner merges `policy/policy.yaml` personally, so the service builds and its tests pass on a tree without it.

- `npm test` tests the service on a small policy of its own, `test/fixtures/policy.yaml`, which uses every matcher and every outcome. It never reads the real policy and skips nothing.
- `npm run test:policy --workspace services/control` holds the real policy to account: one case that fires and one that does not for every rule, a check that no rule lacks either, the host list and the whole backlog. It fails with a plain message when `policy/policy.yaml` is not in the tree. CI runs it when the file is there and says which of the two it did.
- The image's test stage runs both, and the runtime stage bakes the policy in, so the image builds only from a tree that holds the policy. Both stages also take `config/loop.yaml`, for its budget.

## Commands

From the repository root: `npm run typecheck`, `npm run lint`, `npm test`, and `npm run test:policy --workspace services/control` when the policy is present. The authoritative run is on Node 24: `docker build -f services/control/Dockerfile --target test .`
