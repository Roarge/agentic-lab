#!/usr/bin/env python3
"""Copy what the node's contributors work from into the node's repository.

  scripts/sync-subject.py <path to the n8n-nodes-metno checkout>

Copies the specification and the requirements to docs/, and the recorded
responses with their .meta.json files to test/fixtures/, and writes
test/fixtures/README.md from the meta files. The originals stay here under
subjects/met-norway/. The request list, the recorder and the grading of the
backlog are not copied.

In the two documents a reference such as `fixtures/nowcast/nc-complete-bergen`
becomes `test/fixtures/nowcast/nc-complete-bergen`, which is where the file is
in that repository. Nothing else is changed. The script commits nothing.
"""
import json
import re
import shutil
import sys
from pathlib import Path

SUBJECT = Path(__file__).resolve().parent.parent / "subjects" / "met-norway"
FORBIDDEN = re.compile(r"agentic|evaluation|calibration|canary|replay|\bdemo\b|subjects/|record-met", re.I)


def main():
    if len(sys.argv) != 2:
        sys.exit(__doc__)
    node = Path(sys.argv[1]).resolve()
    if not (node / "AGENTS.md").is_file() or not (node / "package.json").is_file():
        sys.exit(f"{node} does not look like the node's repository")

    for name in ("specification.md", "requirements.md"):
        text = (SUBJECT / "spec" / name).read_text()
        text = re.sub(r"(?<![\w/.-])fixtures/", "test/fixtures/", text)
        if FORBIDDEN.search(text):
            sys.exit(f"{name}: contains a word that must not leave this repository")
        (node / "docs" / name).write_text(text)

    dest = node / "test" / "fixtures"
    for old in dest.iterdir() if dest.exists() else []:
        if old.is_dir():
            shutil.rmtree(old)
    rows = []
    for meta_file in sorted((SUBJECT / "fixtures").glob("*/*.meta.json")):
        meta = json.loads(meta_file.read_text())
        product = meta_file.parent.name
        body = meta_file.parent / meta["body_file"]
        if FORBIDDEN.search(meta_file.read_text()) or "@" in json.dumps(meta["request"]):
            sys.exit(f"{meta_file.name}: contains something that must not leave this repository")
        (dest / product).mkdir(parents=True, exist_ok=True)
        shutil.copyfile(meta_file, dest / product / meta_file.name)
        shutil.copyfile(body, dest / product / body.name)
        headers = meta["request"]["headers"]
        note = meta.get("note") or ""
        if "If-Modified-Since" in headers:
            note = f"{note} (sent `If-Modified-Since: {headers['If-Modified-Since']}`)".strip()
        rows.append((product, body.name, meta["response"]["status"], meta["request"]["path"], note, body.stat().st_size))

    lines = [
        "# Recorded responses",
        "",
        "Real responses from the MET Norway Weather API at https://api.met.no, recorded on 3 December 2026.",
        "Data from MET Norway, under the NLOD 2.0 and CC BY 4.0 licences (https://api.met.no/license_data.html).",
        "",
        "Each response has two files in the folder of its product: the body exactly as received after",
        "decompression, and a `.meta.json` file with the same base name. The meta file holds the request",
        "(`method`, `path`, `headers`, `time_utc`), the response `status` and a selection of response",
        "`headers` with lower-case names, and `conditional_source`, which names the earlier response whose",
        "`last-modified` value was sent as `If-Modified-Since`. A body file can be empty.",
        "",
        "They were recorded one request at a time with an identifying User-Agent, inside MET's terms of",
        "service. The User-Agent is not stored. Tests read these files and never call the live API.",
        "Pull requests do not change this folder.",
        "",
        "No response with status 304, 403, 429 or 5xx was recorded. A test that needs one describes it.",
        "",
        "| File | Status | Bytes | Request | What it shows |",
        "|---|---|---|---|---|",
    ]
    seen_statuses = {r[2] for r in rows}
    for product, name, status, path, note, size in rows:
        lines.append(f"| `{product}/{name}` | {status} | {size} | `{path}` | {note} |")
    text = "\n".join(lines) + "\n"
    if 304 in seen_statuses:
        text = text.replace("status 304, 403, 429 or 5xx", "status 403, 429 or 5xx")
    (dest / "README.md").write_text(text)
    print(f"documents: 2, recorded responses: {len(rows)}, statuses: {sorted(seen_statuses)}")


if __name__ == "__main__":
    main()
