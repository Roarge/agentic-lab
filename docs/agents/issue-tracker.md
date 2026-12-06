# Issue trackers

Linear is the input of the flow. It holds the node's backlog, which is filed once from the specification under `subjects/met-norway/` by the repository's filing procedure (`scripts/check-backlog.py`, then `scripts/file-issues.py`) and is then worked by the loop, one ready issue at a time.

GitHub is where the flow works. The loop's changes arrive as pull requests in the node's repository, `n8n-nodes-metno`.

Work on agentic-lab itself is tracked in GitHub Issues on `Roarge/agentic-lab`. A skill that files or triages issues puts them there, and never in Linear, since every Linear issue is read by the loop's agents as work on the node.
