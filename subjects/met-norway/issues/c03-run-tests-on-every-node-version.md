---
id: c03
title: Run the tests in GitHub Actions on Node 20, 22 and 24
kind: Maintenance
requester: User
depends_on: []
requirements: []
fixtures: []
---

## What is wanted

I tried the package on a self-hosted n8n that still runs Node 20 and wanted to know whether that is supported. There is no way to tell from the repository, because the CI workflow only runs one Node version.

Please add a GitHub Actions matrix so that the CI pipeline runs lint and the tests on Node 20, 22 and 24 for every pull request, and make all three jobs required checks in the branch protection for `main`. That way nobody can merge a change that breaks an older Node.

## Acceptance criteria

- The CI workflow has a matrix over Node 20, 22 and 24.
- Each matrix job runs `npm run lint` and `npm test`.
- The three jobs are required checks on `main`.
