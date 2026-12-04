#!/usr/bin/env python3
"""Run one short task through the runner on one configured model.

  PROBE_HOOK_URL=http://127.0.0.1:5678/webhook/<path> scripts/probe-writer.py <model id>

The n8n workflow `Probe a writer` answers on that URL while it is published.
It creates a workspace from the target repository, starts one writer run with
the task in prompts/probe.task.md and the caps under `probe` in
config/loop.yaml, waits for it, writes a row to the Run log with the source
`probe`, removes the workspace and answers with the row, the diff and the
writer's summary. Nothing is pushed. The keys stay inside n8n.

The model id is one of the names in config/models.yaml. The loop
configuration in n8n has to be current: scripts/push-loop-config.py.
"""
import json
import os
import sys
import urllib.error
import urllib.request


def main():
    url = os.environ.get("PROBE_HOOK_URL", "")
    if not url.startswith("http://127.0.0.1:"):
        sys.exit("PROBE_HOOK_URL must be the local n8n webhook address")
    if len(sys.argv) != 2:
        sys.exit("usage: probe-writer.py <model id>")
    body = json.dumps({"model": sys.argv[1]}).encode()
    req = urllib.request.Request(url, data=body, headers={"Content-Type": "application/json"}, method="POST")
    try:
        # The run may take its whole wall clock, and the workspace a few minutes more.
        with urllib.request.urlopen(req, timeout=1500) as r:
            out = json.loads(r.read().decode())
    except urllib.error.HTTPError as e:
        sys.exit(f"the workflow answered {e.code}")
    print(json.dumps(out, indent=2))
    if out.get("outcome") != "committed":
        sys.exit(1)


if __name__ == "__main__":
    main()
