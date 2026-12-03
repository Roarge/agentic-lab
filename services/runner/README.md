# runner

The one component that starts containers. n8n calls it on the compose network `loop`. For each task it prepares a workspace, runs one writer in a locked-down container beside its own egress proxy, takes the writer's commits out as patches, applies them to a clean clone, inspects them, can run the repository's check script with no network, and pushes one branch. `docs/sandbox.md` describes where it sits and `docs/decisions.md` D-004, D-006, D-007 and D-017 say why it works this way. It is TypeScript on Node 24 with no run-time dependencies.

It is trusted code. It never runs git, npm or anything else in a directory a writer has written to, and it never executes writer code in its own process.

## How a run goes

1. `POST /workspaces` clones the repository into `/data/ws/<id>/base`, the clean clone that no writer touches. The GitHub token from the `Authorization` header reaches git for that one command as an `http.<base>/.extraheader` setting in `GIT_CONFIG_*` variables of the git process. It is not written to disk, not put in the remote URL and not logged. If the base commit has `package-lock.json`, `npm ci --ignore-scripts` runs in a helper container with a route out and no credential, from the manifest and lockfile alone (no `.npmrc`). The result is kept under `/data/deps/<sha256 of the lockfile>` and reused by every workspace with that lockfile.
2. `POST /workspaces/{id}/agent-runs` answers with a run id at once. In the background the runner creates an internal network for the run, with an isolated gateway so that the host has no address on it (Docker Engine 28 or later, checked after creation, and the run fails without it), and starts the egress proxy on it and on `out`, at a fixed address on `out` chosen outside Docker's dynamic range. The proxy's admin listener binds to that address only, so the run network cannot reach it. The runner arms the proxy with the upstream, the key, the prices, the caps, the beta list and, when given, `drop_system_blocks` and `max_structural_tokens`. The key goes to the proxy in that call only.
3. The work copy `/data/ws/<id>/work` is made again from the clean clone at the workspace head. The harness starts on the run network only, with the flags of `harness/test/integration/run.ts`: read-only root, all capabilities dropped, `no-new-privileges`, uid 10001, 512 processes, 2 GiB, temporary file systems on `/tmp` (no exec) and `/home/agent`. It sees `/workspace` (its work copy), `/task` read-only, `/out`, and the dependency cache read-only at `/workspace/node_modules`, all as subpath mounts of the one data volume. It reaches the proxy as `http://api-proxy:8080` with the key `placeholder`.
4. The runner stops the container at `wall_clock_s`, reads `/usage` from the proxy, disarms it, and removes the proxy, the writer and the network.
5. An export container from the harness image, with no network, no capabilities, a read-only root and the work copy read-only, writes the commits since the run's start as `git format-patch` output plus a small JSON file. Whatever a hostile `.git/config`, hook or attribute triggers, it triggers there.
6. The runner reads the patches as untrusted text. Any path that leaves the repository or reaches into `.git`, wherever it appears in the patch text, is a finding and nothing is applied. Otherwise `git am` applies them to a new branch in the clean clone, with the runner's own git settings (no system or global configuration, hooks off, only http and https). The committer is set to `git_author`.
7. The inspection runs in the clean clone on git objects only. The work copy is made again from the clean clone, so the next run on the workspace starts from the applied commits.

One run at a time per workspace, and at most `RUNNER_MAX_CONCURRENT_RUNS` (default 2) past `queued` at once. Records live in `/data/state`, so `GET` answers after a restart. Runs in flight at a restart are marked failed and their containers and networks removed.

## API

All bodies are JSON and are validated strictly. Unknown fields are refused with 400, and the error names the field without repeating its value.

| Route | Body | Answer |
|---|---|---|
| `POST /workspaces` | `{repo: "owner/name", ref}`, token in `Authorization` (any scheme) | 201 `{workspace_id, base_sha, deps}` |
| `GET /workspaces/{id}` | | The workspace record, without the identity terms |
| `DELETE /workspaces/{id}` | | Removes the workspace. Refused while a run is in progress |
| `POST /workspaces/{id}/agent-runs` | See below. Key in `x-api-key` or `Authorization: Bearer` | 202 `{run_id}` |
| `GET /agent-runs/{id}` | | Status (`queued`, `running`, `exporting`, `done`, `failed`), error, timings, exit (`code`, `timed_out`, `oom_killed`), the harness `result.json`, the proxy's `/usage` and `cost_usd`, commits, files, stats, `findings`, `summary_findings`, `applied`, `start_sha`, `head_sha` |
| `GET /agent-runs/{id}/transcript` | | The harness transcript, JSON lines |
| `GET /workspaces/{id}/diff?base=<sha>` | | `{base, head, files, diff}` of the clean clone's head against `base` (default the workspace base) |
| `GET /workspaces/{id}/diff?for=review` | | Exactly `{diff, files, commits}`, each commit with `message`, `author_name` and `date`. No id, model, cost or run |
| `POST /workspaces/{id}/verify` | `{command: [...], timeout_s}` | `{exit_code, timed_out, duration_ms, head_sha, output, output_truncated}` |
| `POST /workspaces/{id}/push` | `{branch, force?}`, token in `Authorization` | `{branch, sha, created, forced}` |
| `POST /workspaces/{id}/tag` | `{tag}`, token in `Authorization` | `{tag, sha}` |
| `POST /identity-scan` | `{terms, texts: {name: string}}`, at most 20 texts and 200,000 bytes | `{findings: [{name, line, term_index}]}` |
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
  "policy": { "allowed_paths": ["src/**"], "forbidden_paths": [".github/**"], "max_files": 20, "max_changed_lines": 800 },
  "identity_terms": ["haiku", "claude-haiku", "anthropic"]
}
```

`long_prompt`, `drop_system_blocks` and `max_structural_tokens` are optional. The runner checks only the outer shape of the last two and leaves the rest to the proxy, which refuses to arm when they are wrong. `upstream` must be https and its host must be in `RUNNER_ALLOWED_UPSTREAM_HOSTS`. `identity_terms` is required and may be an empty list.

Globs in the policy are relative to the repository root. `*` and `?` stay within one path segment, and `**` stands for any number of whole segments. `src/**` matches everything under `src` and not a file named `src`.

## Inspection

Each finding has a `rule` and a `path`, and some have `field`, `line`, `term_index` or `detail`. None carries matched text. The runner reports. It refuses only to push or tag a branch with findings.

| Rule | When |
|---|---|
| `path_not_allowed`, `path_forbidden` | A changed path outside `allowed_paths`, or inside `forbidden_paths` |
| `too_many_files`, `too_many_changed_lines` | Over `max_files` or `max_changed_lines` |
| `dependency_change` | A change to a dependency field of any `package.json` (dependencies of each kind, `overrides`, `resolutions`, `workspaces`, `packageManager`), or a manifest that is deleted or not valid JSON |
| `lockfile_change` | A change to `package-lock.json`, `npm-shrinkwrap.json`, `yarn.lock`, `pnpm-lock.yaml` or `bun.lock(b)` |
| `symlink`, `submodule`, `file_mode` | A symlink, a gitlink, a mode change or a new executable file |
| `binary_file`, `file_too_large` | A file with NUL bytes, or larger than `RUNNER_MAX_FILE_BYTES` (1 MiB) |
| `credential_pattern` | An added line that looks like a key or token. `detail` names the pattern |
| `identity_term` | A configured model or vendor name, see below |
| `author_mismatch`, `committer_mismatch` | A commit whose author or committer differs from `git_author` |
| `path_outside_repository`, `git_metadata_path`, `patch_not_applied` | A patch naming such a path, or patches `git am` refuses. Nothing is applied |
| `history_rewritten`, `merge_commit` | Reported by the export: the head does not descend from the start, or merges were left out |

The push gate looks at the whole branch since the workspace base, so a clean second run does not carry out a first run's findings.

### Identity terms

Each writer commits under a made-up name, and a reviewer must not learn which model wrote a change. The caller sends `identity_terms`, built from its model configuration, and the runner looks for them in every commit message (subject, body and trailers), in the author and committer name and email, in every path a change adds, and in every added line of every text file, allowed paths included. Each hit is an `identity_term` finding with the place (`commit:<sha>` and the field, or the path, `field` and line in the new file) and the index of the term in the list. The term and the matched text appear in no finding and no log line. Where a path itself holds a term, every finding names that file as `path:<n>`, its position in the run's `files`, or as `path:withheld` when nothing was applied. The run's `files` and `commits`, the diff and the transcript are what the writer wrote, and they do hold the term. A branch with such a finding is not pushed, and a push is also refused when the branch name holds one of the last run's terms.

The writer's final message, read from `result.json` if the harness puts it there and otherwise from the result message at the end of the transcript, is scanned the same way. Hits there are listed in `summary_findings` with path `summary` and do not block a push by themselves. The caller decides whether to withhold the text. `POST /identity-scan` runs the same function on texts the caller composes, such as a branch name or a pull request body.

Matching is on NFKC-normalised, lower-cased text, one line at a time. A term matches as a whole token: no letter or digit may stand right before or after it, so `opus` matches "Opus 5.5" and "claude-opus-5-5" and not "opusculum". Inside a term, a hyphen, an underscore and a space each match any one of the three. Everything else matches literally. Terms are 2 to 80 characters of letters, digits, spaces, hyphens, underscores, slashes and dots, at most 200 of them, and no regular expression is taken from the caller.

The limit is plain: it catches the configured names, in the forms above, and not a paraphrase, a misspelling, a name split across lines, or an encoding such as base64.

## What the runner guarantees

- No writer, export, verification or dependency container gets a token or a key, in its environment, its labels or its files. The model key reaches only the proxy, through its admin listener. The GitHub token reaches only the git process that needs it.
- No token, key, prompt, diff or identity term is logged. Log lines carry ids, statuses, counts and durations.
- Git runs only in the clean clone and in copies the runner has just made from it. Patches are read as text, with size and count limits. Files a container wrote are opened without following links and without blocking on a FIFO.
- A writer's network is internal and the host has no address on it, so no host service is reachable from it. Its only peer is its own proxy, and the proxy's admin listener is bound to an address on another network.
- One branch per push, never the default branch, never a branch outside `RUNNER_BRANCH_PATTERN`, never a branch with findings, never a branch name with an identity term. A force push only to a branch this workspace created, with a lease on the commit it saw. A tag is pushed only if it does not exist yet, and never moved.
- The runner reaches Docker only through the socket proxy, which allows the calls listed in `compose.yaml` and no bind mount.

## What it does not

- It does not authenticate its callers. Anything on the `loop` network can call it, n8n's task runner included. It also listens on the `ctl` and `out` networks, where only the socket proxy and the per-run proxies are.
- It runs as uid 10001, the same as the writer, so that the directories it makes are writable in the containers. A writer cannot reach those directories except through its own mounts.
- The per-run admin token of the proxy is in the proxy's environment, and so in `docker inspect`. It lets whoever holds it read usage and disarm that one proxy, and never yields the key, because arming is one-shot.
- It does not judge findings beyond refusing a push, and it does not read what the model is asked or answers.
- The export JSON and the committer list come from a container that a hostile repository may control. They are used for the `history_rewritten`, `merge_commit` and `committer_mismatch` hints only. What is pushed is what was applied in the clean clone and inspected there.
- Verification runs the repository's own code with no network on a fresh copy of the clean branch. It does not protect the check from a test that loops: `timeout_s` does.
- The harness image has no npm, so the dependency helper and verification use the pinned `node:24-slim` image, hardened the same way (`RUNNER_NPM_IMAGE`, `RUNNER_VERIFY_IMAGE`).

## Configuration

Environment only, none of it secret. Required: `RUNNER_DATA_VOLUME` (the Docker name of the volume at `/data`), `RUNNER_OUT_NETWORK` (which must have a subnet and an `ip_range`), `RUNNER_HARNESS_IMAGE`, `RUNNER_EGRESS_IMAGE`, `RUNNER_NPM_IMAGE`. Optional: `RUNNER_DOCKER_URL` (`http://socket-proxy:2375`), `RUNNER_VERIFY_IMAGE`, `RUNNER_GIT_BASE_URL` (`https://github.com`), `RUNNER_ALLOWED_UPSTREAM_HOSTS` (`api.anthropic.com,api.fireworks.ai`), `RUNNER_BRANCH_PATTERN` (`^issue/[A-Za-z0-9._-]+$`), `RUNNER_TAG_PATTERN` (`^tests/[A-Za-z0-9._-]+/v[0-9]+$`), `RUNNER_MAX_CONCURRENT_RUNS` (2), `RUNNER_NAME_PREFIX` (`sandbox-run`), `RUNNER_INSTANCE` (`agentic-lab`, the value of the `agentic-lab.runner` label), `RUNNER_MAX_FILE_BYTES`, `RUNNER_AGENT_MEMORY_MB` (2048), `RUNNER_AGENT_PIDS_LIMIT` (512), `RUNNER_EXPORT_TIMEOUT_S`, `RUNNER_DEPS_TIMEOUT_S`, `RUNNER_VERIFY_OUTPUT_BYTES`, `RUNNER_PORT` (8090).

Every container and network it starts carries `agentic-lab.runner`, `agentic-lab.run` and `agentic-lab.kind`, and a writer also `agentic-lab.role`. `scripts/stop-all.sh` removes them from the host directly and then asks the runner to mark its runs failed.

## Commands

From the repository root: `npm run typecheck`, `npm run lint`, `npm test`. The authoritative run is on Node 24: `docker build -f services/runner/Dockerfile --target test .`. `scripts/build-images.sh` builds and tags the harness, egress and runner images.

`npm run test:integration --workspace services/runner` needs Docker and calls no real model. It starts the runner and the socket proxy from `compose.yaml` under a project named `lab-runner-test-<id>`, a bare repository served over http as the remote, and the scripted model of `harness/test/fake-upstream.ts` behind TLS, and checks the eight tests of `docs/sandbox.md` and the runner's own rules. Everything it creates is named `lab-runner-test-<id>-*` and removed at the end.
