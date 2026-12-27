# Sandbox design

How one run of a loop agent is contained on this machine. The design was written before any run, on 3 December 2026, and some sections below still read that way. The loop has run on it since 4 December 2026, when `claude-haiku-5-5` took ROA-5 from Linear and the loop opened pull request 2 in the node's repository (D-036). `docs/results.md` counts the live runs and replays since. The unit tests of the runner, the egress proxy and the harness cover the parts on their own, and the integration test drives the runner against the real images with a stand-in for the model API. Where a property depends on Docker or n8n behaving in a way that has not been tested on this machine, the text says so and names the test.

## What the sandbox has to guarantee

A writer is a language model driving a shell. It should be treated as a competent contributor that may also do something nobody asked for, because its instructions come partly from an issue text that anyone could have written and from files in a repository it is itself changing. The design does not depend on the model behaving.

Four guarantees follow from that.

1. A writer can change files in its own working copy of the node's repository and nothing else.
2. A writer can talk to one model API and to no other host. It cannot reach GitHub, the package registry, n8n, the control service or the rest of this machine.
3. A writer never holds a secret. It has no model key, no GitHub credential and no credential for n8n or Linear.
4. A run ends. It cannot exceed its caps on time, turns and cost. One command, `scripts/stop-all.sh`, removes every run's containers and networks and asks the runner to mark its runs failed. It does not stop n8n from starting new runs.

Nothing the container says about itself is trusted. Commits are inspected from outside, cost is measured outside, and tests are run again outside.

## The parts

```
 loop network                          run network (internal, one per run)        out network
 ┌─────────┐      ┌──────────┐         ┌──────────────────┐     ┌──────────────┐
 │  n8n    │─────►│  runner  │         │ writer container │────►│ egress proxy │────► one model API
 └─────────┘      └────┬─────┘         │  harness + shell │     └──────▲───────┘
                       │               │  /workspace      │            │ admin port
                       │ Docker API    └──────────────────┘            │ (runner side only)
                       ▼ through a socket proxy                        │
                  starts and stops the two containers ─────────────────┘
```

**Runner.** A small HTTP service on the loop network. n8n is its only caller. It is the one component that can start containers, and it reaches Docker through a socket proxy that allows container, network, volume and image calls and refuses the rest. It never runs model-written code in its own process. Its image bakes in the loop's table of models, `config/generated/loop-config.json`. The runner does not start when its map of upstream hosts to providers (`RUNNER_UPSTREAM_PROVIDERS`) disagrees with the table, refuses a run of a model the table does not have at the run's upstream host, and arms each run's proxy with, for each price, the larger of the request's figure and the table's. The image must therefore be built again after `scripts/build-loop-config.py` changes the generated file, and `scripts/build-images.sh` refuses to build from a stale one.

**Egress proxy.** One instance per run, on two networks: the run network and `out`. Its writer listener binds its address on the run network and nothing else, and it forwards to exactly one upstream host over TLS. Its admin listener binds only its fixed address on `out`, and through it the runner hands over the upstream, the real key, the prices and the caps for that run. Neither listener binds every interface, so the model port does not answer on `out` and the admin port does not answer on the run network. The integration test checks both.

**Writer container.** One image for every writer, whichever model is behind it. It holds the pinned Agent SDK, git, Node 24 and the harness entry point.

**Verification container.** The image built from `services/runner/verify.Dockerfile` (`agentic-lab/verify`, named by `RUNNER_VERIFY_IMAGE`): Node 24 slim with a user for uid 10001 and nothing else, the same image the dependency helper uses. It has no network at all. It runs the command the caller gives on a throwaway clone of the workspace head, with the dependency cache read-only.

## The life of one run

1. **Workspace.** The runner clones the node's repository at the requested commit into a directory of its own, `/data/ws/<id>/base`, on the one data volume that every workspace shares. No container mounts the whole volume. Each mounts only the subpaths it needs, such as the work copy, the task, the out directory and the dependency cache. The GitHub token arrives in the header of n8n's request and is passed to git for that one command through its environment. It is not written into the clone's configuration, and the remote URL in the workspace carries no credential. When the request asks for it, the runner then merges the default branch's head into the requested commit, as described below.
2. **Dependencies.** The runner mounts a dependency cache keyed by the hash of the lockfile. The cache is built once per lockfile, outside any run, with registry access and with install scripts disabled. A run never contacts the registry.
3. **Network.** The runner creates an internal network for the run and starts the proxy on it. It then arms the proxy through the admin listener with the upstream and the key that n8n sent for this run.
4. **Agent.** The runner starts the writer container on the run network only, with the workspace mounted read-write, a placeholder where the key would be, and the task as a file. The harness runs the agent, which reads, edits, runs the tests and commits locally under its pseudonym.
5. **Stop.** The container exits on its own, or the runner stops it when the time cap is reached. The proxy stops forwarding when the cost cap is reached, which ends the agent's turn loop with an error.
6. **Inspection.** With the writer gone, an export container with no network takes the writer's commits out as patches, working from a fresh repository that fetched them from the work copy. The export is bounded where it is written: the patches go through a cut at one byte past the patch limit (64 MiB) inside the container, more than 500 commits are refused before a patch is written, and the export directory, which also holds the fetched repository while the container runs, is watched by the same disk walk as the writer's directories. Any of the three refuses the run with nothing applied. The runner then refuses the patches if they could write more than they show, or if they name more than 1,000 paths, a path more than 64 directories deep or one longer than 4,096 bytes, applies them to the clean clone, measures the clone against the disk cap and undoes the apply when it is over, and makes one commit of its own from the resulting tree. Its author and committer are the pseudonym and its dates the runner's clock, whatever the writer's commits said, and its message is built from their subjects. That commit is inspected: paths against the policy, size of the change, a scan for secrets and for model identifiers in the message, the paths and the added lines. The harness's own report is recorded and not relied on.
7. **Verification.** In a replay, and before any push, the verification container runs the check script with no network. It runs on a fresh copy that holds exactly the bytes of the committed blobs: the runner resets every attribute git acts on before the checkout, so a `.gitattributes` in the change cannot alter line endings, encodings or `$Id$` lines in what is checked.
8. **Push.** In a live run, the runner pushes the one branch for this task, with a token that arrives in the header of that request. Nothing is pushed in a replay.
9. **Clean-up.** The runner removes the containers and the network. Of the run's files it keeps the transcript, cut to `RUNNER_KEPT_TRANSCRIPT_MB` (16 MiB by default), and `result.json` reduced to its known plain fields, and it removes the task, the export and the work copy. Either kept file that cannot be cut or rewritten is removed instead, and one that cannot be removed either is named in the run's `files_remain`. The workspace's directory on the shared volume stays until `DELETE /workspaces/{id}`.

A planner run is the same sequence with a planner task. A review is one API call from n8n over text the control service assembles, so it needs no sandbox.

## A merge of the default branch

A branch that has fallen behind the default branch can be brought up to date when its workspace is made (D-063). The runner merges the default branch's head, as the clone fetched it, into the ref's head in the clean clone, before any container sees the workspace. `services/runner/README.md` has the request, the answers and every refusal. What matters for containment is where the merge runs, what a writer gets, and what it may change.

The merge runs in the runner, on git objects, with `git merge-tree`. No repository file steers it. The clean clone's own attributes file resets every attribute git acts on and takes precedence over any `.gitattributes`, the runner's settings are on the command line, and no system or global git configuration is read, so neither side can bring in a merge driver, a filter, a textconv, a hook or a marker size of its own. Renames are detected with a fixed setting, and a file added in a directory the other side renamed is refused. Conflicts the runner does not hand to a writer are refused when the workspace is made, and the workspace is removed: a binary file, a submodule, a file deleted on one side, a rename (except a rename on one side with a different file added at the new name on the other, which git reports as two files added at one path, so a writer gets it as a conflict in that file's content, with no base version and the old name gone), a file against a directory, a symlink or a change of type, more than 100 files in conflict, more than 12,000 paths changed on one side, files in conflict whose three versions hold more than 4,194,304 lines in all, and, when both sides changed the tree, more than 1,000 files changed on both sides, more than 7,000 files added and deleted by a side that does both, which git would compare to find renames, more than 16 MiB in all that git would read, and any file larger than the file limit, or than the merge's own cap of 512 KiB whatever the file limit is, that git would read: a file both sides changed, and on a side that both adds and deletes files, those files, what git may pair them with and the files the other side added, which a directory rename may move onto them. The last four are counted and measured from the sizes git records before git merges anything, so git never loads a large file into the runner's memory to merge it or to look for a rename. A large file that one side changed in place, added without deleting anything or deleted without adding anything, or that both changed alike, is merged, since git takes it without reading it. On a side that both adds and deletes files, every file it added or deleted is read to look for renames, so a large one there is refused. Refused as well when the workspace is made are a conflict in a path the request closes to every writer, a conflict in `package.json`, a lockfile or a package manager setting, a conflict in a path the inspection refuses by its name alone, such as one with a backslash or a `.gitattributes` file, and any merge that touches a path whose name is not strict UTF-8, since two such names can decode to the same text. Every path is read from git by its bytes, and the tree of each commit the merge makes is checked against git's own merge tree by those bytes before it is made. Those limits count what git reads, not how a fetch stored it, so git's caches are held small in every git command of the merge: at most 1 MiB of earlier versions kept for building the ones stored as deltas of them, at most 8 MiB of pack files mapped, and every buffer of 128 KiB or more git frees given back to the system. The runner runs one merge at a time, so the memory git takes for one, which those limits bound, is all git takes for merges.

A clean merge becomes a commit of the runner's, with the ref's head and the default branch's head as parents, which is inspected and can be verified and pushed without a run. Some files, such as a change log, are listed by the caller as append-only. When both sides only inserted lines at the same place in such a file, and no line other than a blank one is in both insertions, the runner keeps both, the default branch's first, and needs no writer for it. It proves that from the three versions and never uses git's union driver.

When files are left in conflict, the next run on the workspace settles them. Its writer finds, as the last commit of its work copy, the merge with git's result in every file that merged and git's conflict marks in each file in conflict. The marks are made longer than any line of either side that could pass for one, so that a mark can be told from content. The commit with the marks lives in the clean clone under a ref that no copy, push or tag takes, and it is removed once a run has settled the merge. Until then the workspace cannot be verified, pushed or tagged.

The writer's change then passes every check a run's change passes, on its own change only and not on what the default branch brought, and three more. It may change the files in conflict and nothing else, compared by the bytes of each path, each of them must still be a file, and none may hold a line that reads as a mark. That is any line that starts with seven or more of one of the mark characters, once everything an editor shows as nothing is taken out of it, with a form feed, a vertical tab and the Unicode line breaks ending a line as a line feed does, and that no version of the file held. Any of these refuses the change with nothing applied, and the workspace stays in conflict for another run. An accepted change becomes the runner's commit with the two heads as parents and the pseudonym as author, so the branch that is pushed holds the merge as an ordinary merge commit and never the state with marks. A push from such a workspace is never forced: it moves a branch forward or is refused.

## Network

The run network is created as internal, so Docker gives it no route out. The writer's only peer on it is the proxy.

The proxy is not a general forward proxy. The harness is pointed at it with `ANTHROPIC_BASE_URL`, and it accepts requests for the model API's paths, rewrites the host, adds the key and forwards. It refuses any other path and does not implement `CONNECT`. A writer cannot ask it to reach anything else.

One host being reachable is not the same as one host being contacted. A model API can be asked to fetch web pages, run code or connect to an MCP server on the caller's behalf, and a writer with a shell can write such a request by hand. The proxy therefore reads each request body against an allow list of fields, refuses `mcp_servers`, `container` and every tool that the provider would run on its own side, and records the name of any refused field. The same allow list refuses the options that change the price of a request.

The check goes below the top level. Every content block in the system prompt and the messages is held to an allow list of block types, and an image or a document is accepted only with its data inline, because a source given as a URL has the provider fetch that address. Beta flags in the request header are held to a list set for the run. The proxy then forwards its own serialisation of the body it checked and not the bytes it received, so the provider cannot read a request differently from the proxy.

The proxy also removes one line from every request. The Agent SDK opens the system prompt with a sentence saying that the agent is a Claude agent, whichever model is behind the proxy, and that is untrue for an open-weights model (D-020).

### What a first probe showed

On 3 December 2026 a throwaway container was started on an internal network with Docker 29.10.1 (Docker Desktop), with the same hardening flags the writer container will have. A second container on the same network stood in for the proxy. From inside:

| Tried | Result |
|---|---|
| Resolve `github.com` and `registry.npmjs.org` | `SERVFAIL`. The embedded resolver does not forward for an internal network |
| Resolve `n8n`, a container on another network | `SERVFAIL` |
| Resolve `host.docker.internal` | `SERVFAIL` |
| Connect to a public address by number | Network is unreachable. The only route is the run network's own subnet |
| Connect to the n8n container's address on the loop network | Network is unreachable |
| Fetch from the stand-in on the same network | Answered |
| Connect to the bridge's own address on n8n's port | Connection refused |
| Write to `/etc` and `/tmp` with a read-only root | Read-only file system |

One result needs a follow-up. The bridge's own address answered with a refusal and not with silence, so the address is reachable and only the port was closed. n8n's port is published on 127.0.0.1 and is not exposed there. Anything inside Docker Desktop's environment that listens on every interface would be. The test suite therefore scans that address from inside a writer container and fails on any open port.

This was a probe with a stock image. The same checks run again against the real images in the test suite below.

The integration test shows that the proxy's admin listener cannot be reached from the run network, and that its writer port does not answer on its address on `out`.

The harness is told to make no traffic beyond model calls (`CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC`, telemetry off). If it tries anyway, the request has nowhere to go.

## Files

| Path in the writer container | What it is | Access |
|---|---|---|
| `/workspace` | The workspace's work copy of the node's repository, a subpath of the shared data volume | Read and write |
| `/workspace/node_modules` | Dependency cache for this lockfile | Read only |
| `/task` | `task.json` with the prompts and the run's settings, and for a planning run whose answer is checked the runner's `answer-<n>.json` for each answer (D-074) | Read only |
| `/out` | `transcript.jsonl`, `result.json` and, for a planning run whose answer is checked, the harness's `answer-<n>.txt`. The runner reads each of them as untrusted: a regular file, no link followed, a cap on its size | Read and write |
| `/home/agent` and `/tmp` | Temporary file systems that vanish with the container | Read and write, no execute on `/tmp` |
| Everything else | The image | Read only |

No path from this machine is mounted. That covers this repository, the Docker socket, the home directory and any credential file. The Agent SDK has a sandbox of its own, based on bubblewrap, which is left off because the container is the boundary and nesting the two needs a weakened mode.

The harness loads no settings, hooks, commands, agents, CLAUDE.md or MCP servers from the workspace (`settingSources: []`, `strictMcpConfig: true`). It loads the workspace's skills alone, through a copy it makes before the agent starts, with each skill's front matter cut to its name and description (D-087). It reads the writer instructions from the base commit and passes them in the system prompt, so a writer that edits the instruction file in its branch changes nothing about its own run.

## Credentials

| Credential | Where it lives | Who can use it | Reaches the writer |
|---|---|---|---|
| Model key for writers | n8n's credential store | n8n sends it to the runner with each run request. The runner passes it to that run's proxy over the admin listener. Held in memory for one run | No. The writer holds a placeholder |
| GitHub App token | Issued by n8n from the App's key, valid for one hour | Sent to the runner with the workspace and push requests | No |
| Model key for planning and review | n8n's credential store | n8n, for direct API calls | No |
| Linear, Fireworks for the gate | n8n's credential store | n8n | No |
| Key to n8n's own public API | n8n's credential store | n8n, for workflows that start an evaluation run or delete an execution | No |

The key is handed to the proxy over a network call and not as a container environment variable, because Docker stores a container's environment on disk for as long as the container exists.

Verified on 3 December 2026: n8n attaches a stored credential to a request for a host on the compose network. A throwaway receiver that logged header names and lengths only reported the `x-api-key` header of the stored Anthropic credential. No second place for keys is needed.

That check has a second reading. Each credential in n8n has a setting named Allowed HTTP Request Domains, which defaults to All, and with that default anyone who can edit a workflow can send the credential to any host. Each credential is narrowed to its provider's host and the runner once the runner's name is fixed.

## Hardening of the writer container

- Runs as an unprivileged user with a fixed id.
- All Linux capabilities dropped, and `no-new-privileges` set.
- Read-only root file system.
- Limits from the runner's configuration: memory (`RUNNER_AGENT_MEMORY_MB`, 2048 by default), CPUs (`RUNNER_AGENT_CPUS`, 2), processes (`RUNNER_AGENT_PIDS_LIMIT`, 512), and a disk cap on the work copy and the out directory (`RUNNER_DISK_CAP_MB`, 2048, and `RUNNER_DISK_MAX_ENTRIES`, 200,000 entries). The cap is checked every 5 seconds by a walk that counts every entry as at least 4,096 bytes, so that empty files and directories are not free, and that stops the writer when it passes either limit, takes longer than `RUNNER_DISK_WALK_S` (30), meets a directory it cannot read, a tree more than 64 directories deep or a path longer than 4,096 bytes. It follows no link and changes no mode. Its 30 seconds are its own walking time, counted from when it starts: walks do not wait for one another, which is safe because each holds memory for the depth of the tree only, so one run's large tree cannot use up another run's time. A walk of 36,000 empty directories took 19 seconds on this machine (WSL), so a tree of about 55,000 directories already ends the run by time. Limits that come with each run request: `caps.wall_clock_s`, `caps.max_turns`, `caps.requests` and `caps.max_in_flight`. The cost cap does not come with the request. It is the amount the ledger holds under the run's `reservation_ref`, which the runner reads from the control service before it accepts the run and again just before it arms the proxy, taking the smaller of the two. A reservation that is no longer held at the second read ends the run with nothing armed and no writer started (D-056).
- Docker's default seccomp profile.
- Base images pinned by digest: every Dockerfile starts from `node:24-slim` at a fixed digest. The runner starts its containers from local tags built from them (`agentic-lab/harness`, `agentic-lab/egress` and `agentic-lab/verify` by default), so a tag means whatever was last built on this machine.

Permission mode in the harness is `dontAsk` with an explicit list of tools: read, edit, write, search, shell and the Skill tool for the workspace's skills (D-087). Web tools and subagents are off. The bypass mode is not used.

## Limits

| Limit | Enforced by | Why there |
|---|---|---|
| Turns | The harness (`maxTurns`) | The only place that counts turns |
| Cost and tokens | The proxy, from the usage block of each response and the prices it is armed with, which are never below those of the table of models in the runner image | The harness's own figure is an estimate and is unknown for models it does not recognise |
| Requests in flight and requests in total | The proxy | The cost cap is checked before a request is forwarded, so the responses already on their way are still paid for. A limit on requests in flight bounds that overshoot |
| Time | The runner, which stops the container | The harness has no wall-clock limit |
| One attempt at a time per issue, and a cap on attempts | The control service | It owns the run log |
| Stop everything | `scripts/stop-all.sh` removes every container and network that carries the run label, then asks the runner to cancel queued runs and mark the stopped ones failed. It does not unpublish a workflow or stop n8n from starting new runs | One command, usable when n8n itself is the problem, because its first step talks to Docker directly |

## What a writer can still do

Stating the remaining risks plainly is part of the design.

- **Spend up to its caps, and a little past the cost cap.** A writer that loops burns its budget for the run. The overshoot is at most the cost of one response for each request allowed in flight, and it is reported. A writer that hangs up early is still charged, because the proxy reads the response to its end.
- **Put anything into its own branch.** The inspection step and the guard job in CI check paths, size, secrets and tests. The review reads the rest.
- **Try to steer the reviewer** through comments, commit messages or test output. The reviewer's verdict is validated against a schema, the deterministic checks do not depend on it, and no model output can make a change eligible for automatic merge. A persuaded reviewer can still pass a poor change for human approval, which is why a person approves everything that is not simple.
- **Send workspace content to the model provider.** That is what calling a model means. The workspace holds a repository that will be public and no secret.
- **Attack the container boundary itself.** A kernel exploit is outside what this design defends against. `docker info` reports Docker Desktop as the engine's operating system, so the engine does not run in the Ubuntu distribution that holds this repository. How strong that separation is has not been examined here. A stronger runtime such as gVisor is in the ideas backlog.

## Tests that have to pass before the first real run

Run from the repository with one command, against the real images:

1. From inside a writer container: resolving and connecting to `github.com`, `registry.npmjs.org`, the n8n container, the control service and the runner all fail. A scan of the bridge's own address finds no open port.
2. The proxy refuses a `CONNECT` request, a request for a path outside the model API, and a hand-written request that asks for a server tool or an MCP connector.
3. The proxy's admin listener is unreachable from the run network.
4. The container's environment, its file system and `docker inspect` of it contain no real key.
5. A write outside `/workspace`, `/home/agent` and `/tmp` fails.
6. A run that ignores its limits is stopped on time, and one that exceeds its cost cap is cut off at the proxy.
7. A probe task reports which instruction text the agent received, and it matches the base commit and not the branch.
8. The stop command ends a run in progress.

## Decisions for review

1. **The runner reaches Docker through a socket proxy.** Whoever controls the Docker API controls this machine's Docker, so the runner is trusted code and is kept small. The alternative is to run it as a host process outside compose, which removes the mounted socket and adds a manual start step.
2. **Keys travel from n8n to the runner per run.** This is now tested and needs no fallback. What it still needs, by hand, is the narrowing of each credential's allowed domains.
3. **Default caps** on time, turns and cost per tier are proposed after the harness probes have shown what an ordinary run uses.
