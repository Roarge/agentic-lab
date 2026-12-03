# runner

The one component that starts containers. n8n calls it on the compose network `loop`. For each task it prepares a workspace, runs one writer in a locked-down container beside its own egress proxy, takes the writer's commits out as patches, applies them to a clean clone, makes one commit of its own from the result, inspects it, can run the repository's check script with no network, and pushes one branch. `docs/sandbox.md` describes where it sits and `docs/decisions.md` D-004, D-006, D-007 and D-017 say why it works this way. It is TypeScript on Node 24 with no run-time dependencies.

It is trusted code. It never runs git, npm or anything else in a directory a writer has written to, and it never executes writer code in its own process.

## How a run goes

1. `POST /workspaces` clones the repository into `/data/ws/<id>/base`, the clean clone that no writer touches. The GitHub token from the `Authorization` header reaches git for that one command as an `http.<base>/.extraheader` setting in `GIT_CONFIG_*` variables of the git process. It is not written to disk, not put in the remote URL and not logged. If the base commit has `package-lock.json`, `npm ci --ignore-scripts` runs in a helper container with a route out and no credential, from the manifest and lockfile alone (no `.npmrc`). The result is kept under `/data/deps/<sha256 of the lockfile>` and reused by every workspace with that lockfile. Install scripts do not run. Against a repository with 612 packages (five of them with install scripts, none needed by its checks) lint, type check, build and tests passed from such a cache.
2. `POST /workspaces/{id}/agent-runs` answers with a run id at once. In the background the runner creates an internal network for the run, with an isolated gateway so that the host has no address on it (Docker Engine 28 or later, checked after creation, and the run fails without it), and starts the egress proxy on it and on `out`, at a fixed address on `out` chosen outside Docker's dynamic range. The proxy's admin listener binds to that address only, so the run network cannot reach it. The runner arms the proxy with the upstream, the key, the prices, the caps, the beta list and, when given, `drop_system_blocks` and `max_structural_tokens`. The key goes to the proxy in that call only. The admin token for that call is 32 random bytes made for the run with `crypto.randomBytes`, never logged and never written to `/data`.
3. The runner writes `/task/task.json` in the harness's current schema (`model`, `system_prompt`, `prompt`, `max_turns`, `git_author`, `effort`, `max_output_tokens`, `disable_experimental_betas`), read-only on disk and by its mount. The work copy `/data/ws/<id>/work` is made again from the clean clone at the workspace head. The harness starts on the run network only, with the flags of `harness/test/integration/run.ts`: read-only root, all capabilities dropped, `no-new-privileges`, uid 10001, 512 processes, 2 GiB, temporary file systems on `/tmp` (no exec) and `/home/agent`. It sees `/workspace` (its work copy), `/task` read-only, `/out`, and the dependency cache read-only at `/workspace/node_modules`, all as subpath mounts of the one data volume. It reaches the proxy as `http://api-proxy:8080` with the key `placeholder`. While it runs, the runner sums the work copy and `out` every 5 seconds and stops the writer once they pass `RUNNER_DISK_CAP_MB` (2048). The run then fails with `exit.cause` `disk_limit` and an error that starts `disk_limit`.
4. The runner stops the container at `wall_clock_s`, reads `/usage` from the proxy, disarms it, and removes the proxy, the writer and the network.
5. An export container from the harness image, with no network, no capabilities, a read-only root and the work copy read-only, writes the commits since the run's start as `git format-patch` output plus a small JSON file. Whatever a hostile `.git/config`, hook or attribute triggers, it triggers there.
6. The export directory is measured before anything in it is read, and refused when it is larger than the patch limit (64 MiB). The runner then reads the patches as untrusted text and refuses them, with nothing applied, when a header declares a `Content-Transfer-Encoding` other than `7bit` or `8bit` or a multipart `Content-Type` (git am would decode or split such a mail before it reads the diff, so the text the runner scans would not be what git applies), when the binary hunks declare more than 32 MiB in all, or when any path leaves the repository or reaches into `.git`, wherever it appears in the text. That scan is an early refusal. Otherwise `git am` applies them to a scratch branch in the clean clone, with the runner's own git settings (no system or global configuration, hooks off, only http and https).
7. The tree the patches produced is the authority. Every entry of it is checked before the workspace head moves: a path that leaves the repository or reaches into `.git`, or an entry named `node_modules` at any depth and of any type, refuses the run with nothing applied, and the head stays where it was. If the tree equals the start commit's, no commit is made and the run has `no_change: true`.
8. The runner makes one commit with that tree. Its parent is the run's start commit, its author and committer are `git_author`, its dates come from the runner's clock, and its message is the subject of the agent's last commit, a blank line and the other subjects as a list, oldest first. Subjects are read from the commit objects with `git cat-file`, control characters are removed, and the message holds at most 20 subjects and 2,000 characters. The scratch branch is deleted and the workspace head moves to the new commit. The inspection then runs on that commit in the clean clone, on git objects only, its message included.
9. When the run reaches a final state, its `export` and `task` directories, everything in `out` but `transcript.jsonl` and `result.json`, and the work copy are removed. The next run makes a fresh work copy from the clean clone.

The invariant: nothing an agent committed is ever pushed. The only commits reachable from a pushed branch or tag are the runner's own, one per applied run, so a file that an agent added in one commit and removed in the next, and anything in an agent's commit metadata, never leaves the clean clone. `run.agent_commits` says how many commits the agent made.

One run at a time per workspace, and at most `RUNNER_MAX_CONCURRENT_RUNS` (default 2) past `queued` at once. Verifications and dependency cache builds have caps of their own, `RUNNER_MAX_CONCURRENT_VERIFY` and `RUNNER_MAX_CONCURRENT_DEPS` (default 1 each), and wait in turn. Starting a run and deleting a workspace take the same per-workspace lock. Records live in `/data/state`, so `GET` answers after a restart. Runs in flight at a restart are marked failed and their containers and networks removed.

## API

All bodies are JSON and are validated strictly. Unknown fields are refused with 400, and the error names the field without repeating its value.

| Route | Body | Answer |
|---|---|---|
| `POST /workspaces` | `{repo: "owner/name", ref}`, token in `Authorization` (any scheme) | 201 `{workspace_id, base_sha, deps}` |
| `GET /workspaces/{id}` | | The workspace record, without the identity terms |
| `DELETE /workspaces/{id}` | | Removes the workspace. Refused while a run is in progress |
| `POST /workspaces/{id}/agent-runs` | See below. Key in `x-api-key` or `Authorization: Bearer` | 202 `{run_id}` |
| `GET /agent-runs/{id}` | | Status (`queued`, `running`, `exporting`, `done`, `failed`), error, timings, exit (`code`, `timed_out`, `oom_killed`, `cause`), the harness `result.json` (or `{unreadable}` with a fixed text when it is not valid JSON), the proxy's `/usage` and `cost_usd`, the runner's commit, files, stats, `agent_commits`, `findings`, `summary_findings`, `applied`, `no_change`, `start_sha`, `head_sha` |
| `GET /agent-runs/{id}/transcript` | | The harness transcript, JSON lines |
| `GET /workspaces/{id}/diff?base=<sha>` | | `{base, head, files, diff}` of the clean clone's head against `base` (default the workspace base) |
| `GET /workspaces/{id}/diff?for=review` | | Exactly `{diff, files, commits}`, each commit with `message`, `author_name` and `date`. No id, model, cost or run |
| `POST /workspaces/{id}/verify` | `{command: [...], timeout_s}` | `{exit_code, timed_out, cause?, duration_ms, head_sha, output, output_truncated}`. `cause` is `disk_limit` when the copy passed the disk cap |
| `POST /workspaces/{id}/push` | `{branch, expect_sha, force?}`, token in `Authorization` | `{branch, sha, created, forced}`. 409 `the workspace head is not the expected commit` when the head is not `expect_sha` |
| `POST /workspaces/{id}/tag` | `{tag, expect_sha}`, token in `Authorization` | `{tag, sha}`. 409 as for a push |
| `POST /identity-scan` | `{terms, texts: {name: string}}`, at most 20 texts and 200,000 bytes | `{findings: [{name, line, term_index}], mixed_script: [{name, line}]}` |
| `POST /stop-all` | | Stops and removes every container and network with this runner's label, marks its runs failed, and waits up to 6 seconds for their workspaces to be freed |
| `GET /healthz` | | `{status, active_runs, queued_runs, slots_free}` |

The run body:

```json
{
  "role": "writer",
  "upstream": "https://api.anthropic.com",
  "auth_header": "x-api-key",
  "model": "claude-haiku-5-5",
  "prices": { "input": 1, "output": 5, "cache_read": 0.1, "cache_write_5m": 1.25, "cache_write_1h": 2 },
  "long_prompt": { "threshold_tokens": 200000, "input": 2, "output": 10, "cache_read": 0.2, "cache_write_5m": 2.5, "cache_write_1h": 4 },
  "caps": { "cost_usd": 2.5, "requests": 400, "max_in_flight": 4, "wall_clock_s": 1800, "max_turns": 80 },
  "allowed_betas": [],
  "drop_system_blocks": [],
  "max_structural_tokens": 4000,
  "system_prompt": "...",
  "prompt": "...",
  "git_author": { "name": "...", "email": "..." },
  "effort": "medium",
  "max_output_tokens": 16000,
  "disable_experimental_betas": false,
  "policy": { "allowed_paths": ["src/**"], "forbidden_paths": [".github/**"], "max_files": 20, "max_changed_lines": 800 },
  "identity_terms": ["haiku", "claude-haiku", "anthropic"]
}
```

`long_prompt`, `drop_system_blocks` and `max_structural_tokens` are optional and go to the proxy's arm call unchanged. The runner applies the proxy's own limits to them (up to 16 texts of 1 to 500 characters, and 1000 to 20000000), so that a bad value is refused here. `drop_system_blocks` takes out a `system` text block that equals one of the texts, such as the line the Agent SDK puts before every system prompt. `max_output_tokens` is 1 to 128000 and `disable_experimental_betas` is required, as in the harness.

`allowed_betas` must track the SDK version in the harness image, because the SDK decides which `anthropic-beta` flags it sends (`harness/README.md` lists them for the pinned version). A request with a flag outside the list is refused by the proxy, the agent sees an error, and the refusal shows in the run's `usage` under `requests.refused` and `requests.refused_names`. `upstream` must be https and its host must be in `RUNNER_ALLOWED_UPSTREAM_HOSTS`. `identity_terms` is required and may be an empty list.

Globs in the policy are relative to the repository root. `*` and `?` stay within one path segment, and `**` stands for any number of whole segments. `src/**` matches everything under `src` and not a file named `src`.

## Inspection

Each finding has a `rule` and a `path`, and some have `field`, `line`, `term_index` or `detail`. None carries matched text. At most 100 findings of one rule are returned, and the last of them carries `more`, the count of the rest. The runner reports. It refuses only to push or tag a branch with findings.

| Rule | When |
|---|---|
| `path_not_allowed`, `path_forbidden` | A changed path outside `allowed_paths`, or inside `forbidden_paths` |
| `too_many_files`, `too_many_changed_lines` | Over `max_files` or `max_changed_lines` |
| `dependency_change` | A change to a dependency field of any `package.json` (dependencies of each kind, `overrides`, `resolutions`, `workspaces`, `packageManager`), a manifest that is deleted or not valid JSON, or a change to `.npmrc`, `.yarnrc*`, `pnpm-workspace.yaml` or `.pnpmfile.cjs` at any depth |
| `lockfile_change` | A change to `package-lock.json`, `npm-shrinkwrap.json`, `yarn.lock`, `pnpm-lock.yaml` or `bun.lock(b)` |
| `symlink`, `submodule`, `file_mode` | A symlink, a gitlink, a mode change or a new executable file |
| `binary_file`, `file_too_large` | A file with NUL bytes, or larger than `RUNNER_MAX_FILE_BYTES` (1 MiB) |
| `credential_pattern` | An added line that looks like a key or token. `detail` names the pattern |
| `identity_term`, `mixed_script` | A configured model or vendor name, or a token that mixes Latin with Cyrillic or Greek letters, see below |
| `path_outside_repository`, `git_metadata_path` | Such a path in the patch text or in the resulting tree. Nothing is applied |
| `node_modules_entry` | An entry named `node_modules` in the resulting tree. Nothing is applied |
| `mime_encoding`, `mime_multipart`, `binary_too_large` | A MIME-encoded or multipart patch, or binary hunks over 32 MiB. Nothing is applied |
| `patch_not_applied` | With any of the four rows above, or when `git am` refuses the patches. The workspace head does not move |
| `history_rewritten`, `merge_commit` | Reported by the export: the head does not descend from the start, or merges were left out |

The push gate looks at the whole branch since the workspace base, so a clean second run does not carry out a first run's findings.

### Identity terms

Each writer commits under a made-up name, and a reviewer must not learn which model wrote a change. The caller sends `identity_terms`, built from its model configuration, and the runner looks for them in the message of its own commit, which is made of the agent's subjects, in every path a change adds, and in every added line of every text file, allowed paths included. Each hit is an `identity_term` finding with the place (`commit:<sha>` and the field, or the path, `field` and line in the new file) and the index of the term in the list. The term and the matched text appear in no finding and no log line. Where a path itself holds a term, every finding names that file as `path:<n>`, its position in the run's `files`, or as `path:withheld` when nothing was applied. The run's `files` and `commits`, the diff and the transcript are what the writer wrote, and they do hold the term. A branch with such a finding is not pushed, and a push is also refused when the branch name holds one of the last run's terms or a mixed-script token.

The writer's final message, `final_message` in the harness's `result.json` (its last text, cut by the harness to 20,000 bytes with `final_message_truncated` set), is scanned the same way. It is the hand-over summary and is served in the run's `result`. Hits there are listed in `summary_findings` with path `summary` and do not block a push by themselves. The caller decides whether to withhold the text. `POST /identity-scan` runs the same function on texts the caller composes, such as a branch name or a pull request body.

Matching is one line at a time, on text that is NFKD-normalised, stripped of default-ignorable code points (zero-width characters, the soft hyphen, the word joiner, bidi controls, variation selectors) and of combining marks, and lower-cased. A term matches as a whole token: no letter or digit may stand right before or after it, so `opus` matches "Opus 5.5" and "claude-opus-5-5" and not "opusculum". The line is also matched with a break put in at every camel-case and letter-to-digit boundary, so `ClaudeOpusClient` holds `claude` and `opus`, and `opus5` holds `opus`. Inside a term, a hyphen, an underscore or a space matches any one dash, underscore or space. Everything else matches literally. A token that mixes Latin letters with Cyrillic or Greek ones, as a look-alike spelling does, is a `mixed_script` finding with the place and no term and no text. It also fires on honest text such as `10µs`, which then blocks the push until the caller looks at it. Terms are 2 to 80 characters of letters, digits, spaces, hyphens, underscores, slashes and dots, at most 200 of them, and no regular expression is taken from the caller.

The limit is plain: it catches the configured names, in the forms above, and not a paraphrase, a misspelling, a name split across lines, text that a bidi override shows reversed, or an encoding such as base64.

## What the runner guarantees

- No writer, export, verification or dependency container gets a token or a key, in its environment, its labels or its files. The model key reaches only the proxy, through its admin listener. The GitHub token reaches only the git process that needs it.
- No token, key, prompt, diff or identity term is logged. Log lines carry ids, statuses, counts and durations.
- Git runs only in the clean clone and in copies the runner has just made from it. Patches are read as text, with size and count limits, and MIME-encoded or multipart patches are refused, so the text the runner scans is the text git am applies. Files a container wrote are opened without following links and without blocking on a FIFO.
- Only the runner's own commits reach a remote, one per applied run (see the invariant above).
- A writer's network is internal and the host has no address on it, so no host service is reachable from it. Its only peer is its own proxy, and the proxy's admin listener is bound to an address on another network.
- A push or a tag sends exactly the commit the caller names in `expect_sha` (40 hex characters, required), the one it verified. The runner compares it with the workspace head under the workspace lock that runs also take, before anything goes to the remote, so no run can move the head in between. Verification works on a throwaway clone and cannot change the head.
- One branch per push, never the default branch, never a branch outside `RUNNER_BRANCH_PATTERN`, never a branch with findings, never a branch name with an identity term. A force push only to a branch this workspace created, with a lease on the commit it saw. A tag is pushed only if it does not exist yet, and never moved.
- The runner reaches Docker only through the socket proxy, which allows the calls listed in `compose.yaml` and no bind mount. Every container and network the runner creates is named with `RUNNER_NAME_PREFIX` and a hyphen, and is addressed by that name, never by id. The proxy's patterns let inspect, logs, start, stop, wait and delete through only for names with that prefix, and network inspect and delete likewise, apart from a read of the out network. The runner therefore cannot inspect, stop or remove n8n or any other container on the host.

## What it does not

- It does not authenticate its callers. Anything on the `loop` network can call it, n8n's task runner included. It listens on its `loop` address alone. `RUNNER_BIND` names that address: an IP address, or a name that resolves to exactly one address of the runner's own interfaces. Compose gives it `runner-api`, an alias that exists on `loop` only. An unspecified address such as `0.0.0.0` is refused, so the API is not reachable from `ctl` or `out`.
- The runner and every container it starts run as uid 10001, so that the directories the runner makes are the containers' own. A shared uid matters only for what a process can reach, and a container reaches the data volume only through the subpaths mounted into it. A writer gets its workspace's work copy and its run's `out` writable, and its run's `task` and the dependency cache read-only. The export container gets the work copy read-only and its run's `export` writable, verification a fresh copy writable and the cache read-only, and the dependency helper only its cache directory. None of them sees the clean clone, another workspace, another run or `/data/state`. A read-only mount cannot be made writable without capabilities, which every container lacks, so the uid does not let a writer change the cache or its task. What it does allow is what the mounts allow: a writer can leave anything in its work copy and `out`, files and links included, and the runner treats both as untrusted.
- The per-run admin token of the proxy is in the proxy's environment, because the proxy needs it before it accepts anything. So it is visible to anything with access to the Docker API, which here is the runner alone, through the socket proxy. It lets its holder read usage and disarm that one proxy, and never yields the key, because arming is one-shot.
- It does not judge findings beyond refusing a push, and it does not read what the model is asked or answers.
- The socket proxy matches paths, not bodies. A create request is let through whatever its body holds, apart from bind mounts, which the proxy refuses: its name, image, volumes, networks, privileges and host settings are not checked. A compromised runner could create a privileged container or mount a named volume, so it is still equivalent to access to the host. The prefix rule keeps a correct runner, and a mistake in it, away from containers it did not make.
- The disk cap is checked every 5 seconds, so a writer that fills the disk faster than that inside one interval is not stopped in time. The export container, which a hostile repository configuration may drive, has no cap while it runs. Its output is measured after it exits. The runner has `mem_limit: 1536m` and the socket proxy `64m` in `compose.yaml`.
- The export JSON comes from a container that a hostile repository may control. It is used for the `history_rewritten` and `merge_commit` hints only. What is pushed is the runner's commit, made in the clean clone and inspected there.
- Verification runs the repository's own code with no network on a fresh copy of the clean branch. It does not protect the check from a test that loops: `timeout_s` does.
- The dependency helper and verification use `agentic-lab/verify` (`verify.Dockerfile`): the pinned `node:24-slim` with a user for uid 10001, because some tools call `os.userInfo()`. They run hardened the same way (`RUNNER_NPM_IMAGE`, `RUNNER_VERIFY_IMAGE`). The harness image has npm and npx and a passwd entry for uid 10001 too, so a writer runs the repository's own scripts in `/workspace`.
- The dependency cache is read-only, for a writer and in verification alike. Tools that keep a cache under `node_modules` (`.cache`, `.vite`, `.vite-temp`, `.vitest-cache`) get an empty temporary file system there in both. A fresh copy's `package-lock.json` would be newer than the cache, and a check script that reinstalls when it is would fail. When the copy's lockfile has the hash the cache was built from, its time is set to just before the cache's, in the writer's work copy and in each verification copy. A changed lockfile keeps its time, and such a check then fails, as it should.
- A writer can run `npm run check`, `npm run lint`, `npm run build` (which writes `dist/` in `/workspace`), `npx vitest run` and the repository's `scripts/check.sh`, and commit as `git_author`, all with no network. It cannot install anything: `npm install`, `npm ci` and `npx` with a package that is not installed fail, because nothing but the model API is reachable and the cache is read-only. A changed lockfile or manifest therefore cannot be tried out in the writer's container.

## Configuration

Environment only, none of it secret. Required: `RUNNER_BIND`, `RUNNER_DATA_VOLUME` (the Docker name of the volume at `/data`), `RUNNER_OUT_NETWORK` (which must have a subnet and an `ip_range`), `RUNNER_HARNESS_IMAGE`, `RUNNER_EGRESS_IMAGE`, `RUNNER_NPM_IMAGE`. Optional: `RUNNER_DOCKER_URL` (`http://socket-proxy:2375`), `RUNNER_VERIFY_IMAGE`, `RUNNER_GIT_BASE_URL` (`https://github.com`), `RUNNER_ALLOWED_UPSTREAM_HOSTS` (`api.anthropic.com,api.fireworks.ai`), `RUNNER_BRANCH_PATTERN` (`^issue/[A-Za-z0-9._-]+$`), `RUNNER_TAG_PATTERN` (`^tests/[A-Za-z0-9._-]+/v[0-9]+$`), `RUNNER_MAX_CONCURRENT_RUNS` (2), `RUNNER_MAX_CONCURRENT_VERIFY` (1), `RUNNER_MAX_CONCURRENT_DEPS` (1), `RUNNER_DISK_CAP_MB` (2048), `RUNNER_NAME_PREFIX` (`sandbox-run`, at most 40 lower-case letters, digits and hyphens, and the same value reaches the socket proxy's patterns through `compose.yaml`), `RUNNER_INSTANCE` (`agentic-lab`, the value of the `agentic-lab.runner` label), `RUNNER_MAX_FILE_BYTES`, `RUNNER_AGENT_MEMORY_MB` (2048), `RUNNER_AGENT_PIDS_LIMIT` (512), `RUNNER_EXPORT_TIMEOUT_S`, `RUNNER_DEPS_TIMEOUT_S`, `RUNNER_VERIFY_OUTPUT_BYTES`, `RUNNER_PORT` (8090).

Every container and network it starts carries `agentic-lab.runner`, `agentic-lab.run` and `agentic-lab.kind`, and a writer also `agentic-lab.role`. `scripts/stop-all.sh` removes them from the host directly and then asks the runner to mark its runs failed.

## Commands

From the repository root: `npm run typecheck`, `npm run lint`, `npm test`. The authoritative run is on Node 24: `docker build -f services/runner/Dockerfile --target test .`. `scripts/build-images.sh` builds and tags the harness, egress, runner and verify images.

`npm run test:integration --workspace services/runner` needs Docker and calls no real model. It starts the runner and the socket proxy from `compose.yaml` under a project named `lab-runner-test-<id>`, a bare repository served over http as the remote, and the scripted model of `harness/test/fake-upstream.ts` behind TLS, and checks the eight tests of `docs/sandbox.md` and the runner's own rules. With `NODE_REPO_SOURCE` set to a local repository that has a lockfile and `scripts/check.sh`, it also clones that repository (reading it only) into the test remote and runs its check through verify and, through the scripted model's Bash tool, in a writer's container. Everything it creates is named `lab-runner-test-<id>-*` and removed at the end.
