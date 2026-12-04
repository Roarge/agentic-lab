#!/usr/bin/env python3
"""Check the exported workflows against their sources and against the rules for an export.

  scripts/check-workflows.py

For every file in workflows/src/ there has to be an export of the same name
in workflows/ with the same nodes by name, and the code of every Code node
in the source has to be the code in the export, character for character. A difference means the file and
the workflow in n8n were not changed together, or the export is old.

No two nodes of an export may stand on the same place on the canvas, and a
source that draws lanes has one sticky note in its export for each lane.

Every export is also held to the rules of scripts/export-workflow.py: only
the allow-listed fields, a credential by name alone, no webhook path, and
nothing shaped like an address, a key or a token.
"""
import json
import re
import sys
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
CODE_NODE = re.compile(
    r"name: '([^']+)',(?: position: (?:at\('[^']+'\)|\[-?\d+, -?\d+\]),)?\n\s*parameters: \{\n\s*mode: 'runOnceForAllItems',\n\s*language: 'javaScript',\n\s*jsCode: `(.*?)`\n",
    re.S,
)


NODE_NAME = re.compile(r"config: \{\s*name: '([^']+)'")
# A lane of the canvas, which the source turns into a sticky note named after it.
LANE_TITLE = re.compile(r"^\s*title: '([^']+)',$", re.M)
STICKY = "n8n-nodes-base.stickyNote"


def template_value(text, where, problems):
    """The string a JavaScript template literal with this body evaluates to."""
    if "${" in text or "\\`" in text:
        problems.append(f"{where}: uses a template feature this check does not read")
    return text.replace("\\\\", "\\")


def main():
    problems = []
    exports = sorted((ROOT / "workflows").glob("*.json"))
    for path in exports:
        text = path.read_text()
        definition = json.loads(text)
        for pattern, what in SUSPECT:
            if pattern.search(text):
                problems.append(f"{path.name}: holds {what}")
        extra = set(definition) - ALLOWED_TOP
        if extra:
            problems.append(f"{path.name}: fields outside the allow list: {sorted(extra)}")
        for node in definition.get("nodes", []):
            for credential in (node.get("credentials") or {}).values():
                if set(credential) != {"name"}:
                    problems.append(f"{path.name}: node {node.get('name')!r} carries more than a credential's name")
            if node.get("type") == "n8n-nodes-base.webhook" and node.get("parameters", {}).get("path") != "set-when-imported":
                problems.append(f"{path.name}: node {node.get('name')!r} still has its webhook path")
        places = {}
        for node in definition.get("nodes", []):
            if node.get("type") == STICKY:
                continue
            places.setdefault(tuple(node.get("position") or ()), []).append(node.get("name"))
        for place, names in sorted(places.items()):
            if len(names) > 1:
                problems.append(f"{path.name}: {len(names)} nodes stand on one place {list(place)}: {', '.join(sorted(map(str, names)))}")

    compared = 0
    for source in sorted((ROOT / "workflows" / "src").glob("*.js")):
        export = ROOT / "workflows" / (source.stem + ".json")
        if not export.is_file():
            problems.append(f"{source.name}: no export named {export.name}")
            continue
        nodes = {n["name"]: n for n in json.loads(export.read_text()).get("nodes", [])}
        blocks = CODE_NODE.findall(source.read_text())
        named = set(NODE_NAME.findall(source.read_text())) | {"Note: " + title for title in LANE_TITLE.findall(source.read_text())}
        for name in sorted(named - set(nodes)):
            problems.append(f"{source.name}: node {name!r} is not in the export")
        for name in sorted(set(nodes) - named):
            problems.append(f"{export.name}: node {name!r} is not in the source")
        exported_code = {name for name, n in nodes.items() if n.get("type") == "n8n-nodes-base.code"}
        for name, body in blocks:
            compared += 1
            if name not in nodes:
                continue
            if nodes[name].get("parameters", {}).get("jsCode") != template_value(body, f"{source.name}: {name}", problems):
                problems.append(f"{source.name}: the code of node {name!r} differs from the export")
        for name in sorted(exported_code - {name for name, _ in blocks}):
            problems.append(f"{export.name}: Code node {name!r} is not in the source")

    for line in problems:
        print(line)
    print(f"{len(exports)} exports, {compared} Code nodes compared, {len(problems)} problems")
    sys.exit(1 if problems else 0)


if __name__ == "__main__":
    main()
