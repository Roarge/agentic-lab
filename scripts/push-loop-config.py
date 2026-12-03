#!/usr/bin/env python3
"""Send config/generated/loop-config.json to the loop.

  CONFIG_HOOK_URL=http://127.0.0.1:5678/webhook/<path> scripts/push-loop-config.py

No container mounts this repository, so the workflow reads its configuration
from a data table in n8n. The n8n workflow `Store loop configuration` takes
the file on a local address and keeps it there. It is published only while
this script runs. The script refuses to send a file that is stale against its
sources, and prints the hash the loop now holds.
"""
import json
import os
import subprocess
import sys
import urllib.request
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
FILE = ROOT / "config" / "generated" / "loop-config.json"


def main():
    url = os.environ.get("CONFIG_HOOK_URL", "")
    if not url.startswith("http://127.0.0.1:"):
        sys.exit("CONFIG_HOOK_URL must be the local n8n webhook address")
    check = subprocess.run([sys.executable, str(ROOT / "scripts" / "build-loop-config.py"), "--check"])
    if check.returncode != 0:
        sys.exit(1)
    body = FILE.read_bytes()
    want = json.loads(body)["inputs_sha256"]
    req = urllib.request.Request(url, data=body, headers={"Content-Type": "application/json"}, method="POST")
    with urllib.request.urlopen(req, timeout=30) as r:
        out = json.loads(r.read().decode())
    if not out.get("stored") or out.get("inputs_sha256") != want:
        sys.exit(f"the loop did not confirm the configuration: {out}")
    print(f"stored {want[:12]} ({out.get('bytes')} bytes)")


if __name__ == "__main__":
    main()
