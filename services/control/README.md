# control

The loop's deterministic checks, as an HTTP service that n8n calls. It applies the safety policy in `policy/policy.yaml` to issues and to diffs, validates the four model decisions (gate verdict, plan, route, review verdict) against the schemas in `schemas/`, and holds the stop switch. It holds no secret, has no Docker access and publishes no port. The code opens no outbound connection. The `loop` network it sits on does have a route out, which the code never uses, so the absence of outbound traffic rests on the code and not on the network. Everything in it is a pure function of the request, the policy and the schemas, apart from the stop switch.

It uses two run-time dependencies, `ajv` 8.20.0 for JSON Schema draft 2020-12 and `yaml` 2.9.1 for the policy, both pinned exactly.

## Routes

Every route takes and returns JSON. A POST body must be `application/json`, at most 1 MiB, nested at most 32 deep, and may not repeat a key in one object. A larger body is read and thrown away up to 16 MiB and answered 413, and the connection is then closed. A request has 10 seconds for its headers and 10 for the whole of it. The service keeps at most 64 connections open and closes any past that at once. So 64 peers on the loop network that send slowly can hold the service, the health check included, for up to 10 seconds at a time. It holds at most 24 MiB of request bodies across all requests under way, and a request whose body would take it past that is read to the end, thrown away and answered 503 with `{"error": "too many requests are being read at once, try again shortly"}`. Unknown fields are refused. An error is `{"error": "<fixed text>"}`. It names an accepted field at fault by its name, names a field that is not accepted only as `(field)` under its parent, and never repeats a value from the request.

| Route | In | Out |
|---|---|---|
| `GET /healthz` | | `status`, `policy_sha256`, `policy_version`, and `schemas` with the version of each |
| `POST /gate/rules` | `key`, `kind`, `requester`, `title`, `text` of an issue | `outcome` (`allow`, `refuse` or `person`), `rules` (every rule that fired, then `unreadable-text` when the service could not read the text in full), `reasons` (the descriptions of the rules that decided), `decided_by` (`rules` or `default`), `policy_sha256` |
| `POST /gate/combine` | `issue` (`key`, `kind`, `requester`, `title`, `text`, as for `/gate/rules`), `classifier_output` (the classifier's answer as a string, exactly as returned), `classifier_refused` (true when the model declined) | `outcome`, `cause` (`policy_rule`, `classifier`, `invalid_model_output` or null), `reasons`, `rules`, `classifier` (`outcome`, `concerns`, `model_output`: `valid`, `invalid` or `refused`, `errors`), `policy_sha256` |
| `POST /validate/plan` | `output`, `issue_key`, `criteria` (the issue's acceptance criterion ids) | `valid`, `errors`, `value` |
| `POST /validate/route` | `output`, `models` (the ids of the models in use), `plan_difficulty`, optionally `router_default` (`writer_model`, `effort`) | `valid`, `errors`, `value` |
| `POST /validate/review-verdict` | `output`, `criteria`, `tests` (the plan's tests, each `file` and `name`), `changed_paths` (every path the change touches, previous paths of renames included, up to 4,000), optionally `tree_paths` (every file of the repository at the reviewed commit, up to 20,000) | `valid`, `errors`, `value`, `outcome`, `model_outcome`, `downgraded`, `unanchored`, `effective`, `policy_sha256` |
| `POST /diff/check` | `files`, each with `path`, `status` (`added`, `modified`, `deleted` or `renamed`), `previous_path` for a rename, `additions`, `deletions` | `outcome`, `rules`, `findings` (rule, index of the file, outcome), `reasons`, `simple`, `not_simple`, `totals`, `policy_sha256` |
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

The diff rule `never-touch` repeats the paths and names that the node repository's pull request guard refuses, as of its commit 097f05d: CI, the test support and recorded responses, the protected files, every `tsconfig*.json` in any folder and every `package.json` below the top, the settings for Node.js and the package manager, submodules and git hooks, and in every folder any name a tool could load in place of the test or lint configuration and any file that coding agents and editors read as instructions or settings (`AGENTS.md`, `CLAUDE.md`, `.mcp.json`, `.claude/` and the like). Because rule paths ignore case, a document named `agents.md` is refused too. The one exception is `eslint.config.mjs` at the top, which goes to a person through `tooling-configuration`. The `package.json` at the top goes to a person through `package-manifest`. No change for an issue needs a TypeScript configuration or a second manifest. It also refuses all of `test/acceptance/**`, which the guard compares with the agreed tag instead. `forbidden_paths` under `change_limits` in `config/loop.yaml` carries the same names in the runner's own pattern syntax until the generated configuration takes them from the policy.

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

`POST /stop` with a reason sets it, in memory and in `stop.json` under `CONTROL_DATA_DIR`: written to a temporary file, synced, renamed into place, and the directory synced after the rename so the new name survives a crash. A stop already set keeps its first reason and time. While it is set every route except `/stop` answers 503 with `{"error": "the loop is stopped"}`, `/healthz` included. A request already under way when the stop is set gets 503 as well, because the stop is checked again once the body has been read and once more just before a decision is sent. `DELETE /stop` removes the file and clears it. At start, a stop file that cannot be read or parsed keeps the service stopped. A stop that cannot be written to disk still stops the service, but only until the process ends: the answer is 500 with `{"error": "the loop is stopped, but the stop could not be written to disk, so it will not survive a restart", "stopped": true}`. A stop file that cannot be removed keeps the service stopped and answers 500. The compose health check counts 503 as healthy, because it means the process is answering.

## Limits

Issue title up to 300 characters and text up to 100,000. A kind or requester may be empty, and the policy then decides. Up to 50 criteria, 500 tests, 4,000 changed paths and 20,000 tree paths in a review request, 64 models in a route request and 2,000 files in a diff. In compose the service has 256 MiB of memory, one processor and 64 processes. No regular expression in the service is run over a whole untrusted text: matching walks words and characters, and the few patterns used on single fields are anchored character classes that cannot backtrack. Tests time the matching on text built to make a backtracking matcher slow.

## Configuration

| Variable | Meaning |
|---|---|
| `CONTROL_POLICY_PATH` | The policy file |
| `CONTROL_SCHEMA_DIR` | The directory with `policy.schema.json` and the four decision schemas |
| `CONTROL_DATA_DIR` | A writable directory for the stop switch |
| `CONTROL_BIND` | An IP address, or a name that resolves to exactly one address of this container. `0.0.0.0` and `::` are refused. Compose sets `control-api`, an alias on the loop network only |
| `CONTROL_PORT` | Default 8091 |

## Not in this version

The run log, the budget ledger, the router's arithmetic, evidence rendering and merge eligibility. Each will be a module beside `policy.ts` and `decisions.ts` with a route of its own. `/diff/check` checks a writer's change only. The planner's commit of acceptance tests is not checked here yet.

## What waits for the owner

The owner merges `policy/policy.yaml` personally, so the service builds and its tests pass on a tree without it.

- `npm test` tests the service on a small policy of its own, `test/fixtures/policy.yaml`, which uses every matcher and every outcome. It never reads the real policy and skips nothing.
- `npm run test:policy --workspace services/control` holds the real policy to account: one case that fires and one that does not for every rule, a check that no rule lacks either, the host list and the whole backlog. It fails with a plain message when `policy/policy.yaml` is not in the tree. CI runs it when the file is there and says which of the two it did.
- The image's test stage runs both, and the runtime stage bakes the policy in, so the image builds only from a tree that holds the policy.

## Commands

From the repository root: `npm run typecheck`, `npm run lint`, `npm test`, and `npm run test:policy --workspace services/control` when the policy is present. The authoritative run is on Node 24: `docker build -f services/control/Dockerfile --target test .`
