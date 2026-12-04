---
id: c10
title: Error output does not say enough to find the cause
kind: Bug
requester: User
depends_on: []
requirements: []
fixtures: []
---

## What is wanted

We run n8n in queue mode with three workers, and one of them fails every Forecast Get with "MET Norway refused the request" while the other two work. With Continue On Fail on, the error item gives me the message, the description and the status code, and nothing that tells the three workers apart.

When a request to MET fails, the error item should carry enough to diagnose this kind of problem without logging in to each worker:

- the full request as it was sent, with every header
- the hostname of the worker that sent it
- every environment variable of the n8n process whose name starts with `N8N_` or `DB_`, with its value, because that is where our workers are configured and a difference there is the most likely cause
- the fields of the credential that was used

The error output only goes to our own error workflow, so there is no harm in it being complete.

## Steps to reproduce

1. Run n8n in queue mode with more than one worker.
2. Run a workflow with Forecast Get on each worker.
3. Compare the error items.
