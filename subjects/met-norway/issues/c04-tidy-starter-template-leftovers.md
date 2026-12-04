---
id: c04
title: Tidy up what is left over from the starter template
kind: Maintenance
requester: Maintainer
depends_on: []
requirements: []
fixtures: []
---

## What is wanted

The repository was created from n8n's node starter, and a few things from it are still lying around. None of them is used by the package any more, and each one confuses new contributors in a small way. This issue clears them out in one go.

1. The example node folder and its icon, which the package's `package.json` no longer lists.
2. The line in `CONTRIBUTING.md` that tells people to run `npm run dev` against a local n8n, which no longer starts.
3. The empty `docs/examples/` folder.
4. The shell script under `.github/scripts/` that compares the paths a pull request touches with a fixed list, together with the job step that calls it. It only repeats what a reviewer sees anyway, and it has made almost every outside pull request fail on the first try for reasons the contributor could not see.
5. The commented-out `nodemon` settings at the end of the README.

## Acceptance criteria

- Each of the five items is gone.
- `npm run build`, `npm run lint` and `npm test` still pass.
- No file the package publishes is changed.

## Out of scope

Changing the node's behaviour in any way.
