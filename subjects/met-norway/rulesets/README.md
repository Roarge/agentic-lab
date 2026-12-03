# Repository rulesets for n8n-nodes-metno

These four files describe the rulesets for `Roarge/n8n-nodes-metno`. They are request bodies for the GitHub REST API (`POST /repos/{owner}/{repo}/rulesets`).

## Not applied yet

The repository is private and on GitHub's Free plan, and GitHub refuses repository rulesets there. Nothing in this folder is in force. The repository becomes public later, and the files wait for that day.

## What is unprotected until then

Anyone with write access can push straight to `main`, move or delete a tag under `tests/`, or force-push an issue branch. The only checks in the meantime are the two CI jobs, `Lint, type check, build and test` and `Protected files and frozen acceptance tests`, and neither stops a direct push.

## The rulesets

`main.json` protects the default branch. A pull request is required, with one approving review, and approvals go stale when new commits arrive. The two jobs above must pass, under exactly the names the workflows report. Force pushes and deletion are blocked, history must stay linear, and only squash and rebase merges are allowed so that the linear history rule can be met. There are no bypass actors. The status check policy is not strict, so a branch need not be up to date with `main` before merging.

`acceptance-tags-create.json` and `acceptance-tags-freeze.json` protect tags matching `refs/tags/tests/**`. The first restricts creation, and its only bypass actor is the GitHub App that publishes the acceptance tests. The second blocks update and deletion and has no bypass actor, so nobody can move or delete an agreed tag, the App included. They are two rulesets because a bypass actor is exempt from every rule in its ruleset.

`issue-branches.json` blocks force pushes to `refs/heads/issue/**` for everyone except the same App.

## The App id placeholder

The two bypass lists hold one entry each with `"actor_id": 0`. That value is a placeholder. The real App id is passed to the apply script as an argument, and the script replaces the `actor_id` of every `Integration` bypass actor with it before sending the request.

## Applying them

Run this once the repository is public:

```
scripts/apply-rulesets.sh [--dry-run] <owner/repo> <app-id>
```

`gh` must be signed in with admin rights on the repository. The script creates each ruleset, or updates it in place when a ruleset of the same name already exists. With `--dry-run` it validates the files and prints the requests it would send, and makes no call that writes. Run a dry run first:

```
scripts/apply-rulesets.sh --dry-run Roarge/n8n-nodes-metno <app-id>
```

Both required checks in `main.json` are pinned to the GitHub Actions app (`integration_id` 15368, read from `GET /apps/github-actions` on 3 December 2026). Without the pin, a status of the same name posted by anything with write access to commit statuses would satisfy the rule.
