#!/usr/bin/env python3
"""Write the definition of one n8n workflow to a file under workflows/.

  EXPORT_HOOK_URL=http://127.0.0.1:5678/webhook/<path> \\
    scripts/export-workflow.py <workflow id> <file name without folder>

The n8n workflow `Export a workflow` answers on that URL while it is
published. It reads the workflow with the key n8n holds and sends back an
allow list of fields: no owner, no credential id, no webhook path, no pinned
or static data. This script checks the answer once more before it writes
anything, and refuses a definition that holds an address, a key or anything
shaped like one.
"""
import json
import os
import re
import sys
import urllib.request
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
ALLOWED_TOP = {"name", "description", "nodes", "connections", "nodeGroups", "settings"}
SUSPECT = [
    (re.compile(r"[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+\.[A-Za-z]{2,}"), "an email address"),
    (re.compile(r"\b(sk-ant-|lin_api_|ghp_|ghs_|github_pat_|fw_)[A-Za-z0-9_-]{8,}"), "something shaped like a key"),
    (re.compile(r"-----BEGIN [A-Z ]*PRIVATE KEY-----"), "a private key"),
    (re.compile(r"\bBearer\s+[A-Za-z0-9._-]{20,}"), "a bearer token"),
    (re.compile(r"/webhook(-test)?/[A-Za-z0-9-]{16,}"), "a webhook path"),
]


def main():
    if len(sys.argv) != 3:
        sys.exit(__doc__)
    workflow_id, file_name = sys.argv[1], sys.argv[2]
    if not re.fullmatch(r"[A-Za-z0-9]{8,32}", workflow_id):
        sys.exit("the workflow id is not in the expected form")
    if not re.fullmatch(r"[a-z0-9-]+\.json", file_name):
        sys.exit("the file name must be lower case with hyphens and end in .json")
    url = os.environ.get("EXPORT_HOOK_URL", "")
    if not url.startswith("http://127.0.0.1:"):
        sys.exit("EXPORT_HOOK_URL must point at n8n on 127.0.0.1")

    request = urllib.request.Request(
        url,
        data=json.dumps({"id": workflow_id}).encode(),
        headers={"Content-Type": "application/json"},
        method="POST",
    )
    with urllib.request.urlopen(request, timeout=30) as response:
        definition = json.loads(response.read())

    extra = set(definition) - ALLOWED_TOP
    if extra:
        sys.exit(f"the answer has fields that are not on the allow list: {sorted(extra)}")
    for node in definition.get("nodes", []):
        for credential in (node.get("credentials") or {}).values():
            if set(credential) != {"name"}:
                sys.exit(f"node {node.get('name')!r} carries more than the name of a credential")
        if node.get("type") == "n8n-nodes-base.webhook" and node.get("parameters", {}).get("path") != "set-when-imported":
            sys.exit(f"node {node.get('name')!r} still has its webhook path")

    text = json.dumps(definition, indent=2, sort_keys=True, ensure_ascii=False) + "\n"
    for pattern, what in SUSPECT:
        if pattern.search(text):
            sys.exit(f"the definition holds {what}, so nothing was written")

    target = ROOT / "workflows" / file_name
    target.write_text(text)
    print(f"{definition.get('name')}: {len(definition.get('nodes', []))} nodes, {len(text)} bytes -> workflows/{file_name}")


if __name__ == "__main__":
    main()
