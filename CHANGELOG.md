# Change log

What changed in each step, newest first. The reasons behind a change are in `docs/decisions.md`.

## 2026-12-03

### Added

- The plan in `docs/plan.md`, written after checking the assumptions behind it against current documentation and one live API call.
- MIT licence.
- This change log, the engineering decision log in `docs/decisions.md` and the ideas backlog in `docs/ideas.md`.
- `CLAUDE.md` with the few rules an agent could not work out from the repository.
- A CI job that fails on any commit whose author or committer is not the repository's identity or that carries a co-author line.
- `compose.yaml` for n8n 3.4.3 with its task-runner sidecar, bound to 127.0.0.1, and `scripts/init-env.sh`, which generates the two instance secrets into a git-ignored `.env`. Started on this machine: both JavaScript and Python runners registered with the broker.
