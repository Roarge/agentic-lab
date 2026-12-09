#!/usr/bin/env python3
"""File the node's backlog in Linear from subjects/met-norway/issues/.

The script holds no Linear token. It posts to a workflow in the local n8n
(`File backlog issues in Linear`), which accepts four fixed operations and
attaches the stored credential. Give the workflow's address in FILE_HOOK_URL.
The workflow is published only while this script runs.

Issues are created in dependency order, with ties broken by where their first
requirement stands in requirements.md, so that the keys read as a maintainer
would have filed them. The backlog ids (s01, m03 and so on) never reach
Linear. A `{{id}}` token in a text becomes the key of that issue.

The issues listed under `gate_cases` in grading.yaml are filed the same way,
after the tasks and in the order of that list. They have no requirements and
no dependencies. Like every issue this script files, they go to Backlog
without the label that would let the loop start on them, and they stay there.

Usage:
  FILE_HOOK_URL=http://127.0.0.1:5678/webhook/<path> scripts/file-issues.py [--check]

Without --check it creates what is missing, sets every description, creates
the blocking relations and then reads everything back. With --check it only
reads back and compares. Keys are kept in subjects/met-norway/tasks/linear.yaml.

An issue that Report found work filed and that is adopted as an original keeps
the marker line that ends its description in Linear, since the workflow finds
a point it filed by that line and would file it again without it. Before it
creates or sets anything the script reads each description, and stops with
nothing changed when the original of an issue does not end with the marker
line it has.
"""
import json
import os
import re
import sys
import time
import urllib.request
from pathlib import Path

import yaml

ROOT = Path(__file__).resolve().parent.parent
SUBJECT = ROOT / "subjects" / "met-norway"
KEYS = SUBJECT / "tasks" / "linear.yaml"
TOKEN = re.compile(r"\{\{([smhx]\d\d)\}\}")
FOUND_MARKER = re.compile(r"^Noted with pull request #[0-9]+ of \S+, point [0-9]+\.$", re.M)


def call(op, variables):
    url = os.environ.get("FILE_HOOK_URL")
    if not url or not url.startswith("http://127.0.0.1:"):
        sys.exit("FILE_HOOK_URL must be the local n8n webhook address")
    req = urllib.request.Request(
        url,
        data=json.dumps({"op": op, "variables": variables}).encode(),
        headers={"Content-Type": "application/json"},
        method="POST",
    )
    with urllib.request.urlopen(req, timeout=60) as r:
        out = json.loads(r.read().decode())
    if out.get("errors") or "data" not in out:
        messages = [e.get("message", "?") for e in out.get("errors", [])]
        sys.exit(f"Linear refused {op}: {messages or list(out)}")
    time.sleep(0.4)
    return out["data"]


def load():
    cfg = yaml.safe_load(KEYS.read_text())
    graded = yaml.safe_load((SUBJECT / "tasks" / "grading.yaml").read_text())
    grading = {t["id"]: t for t in graded["tasks"]}
    cases = [c["id"] for c in graded.get("gate_cases") or []]
    assert not set(cases) & set(grading), "an id is both a task and a gate case"
    order_of = {}
    for n, m in enumerate(re.finditer(r"\bR-[A-Z]+-\d+\b", (SUBJECT / "spec" / "requirements.md").read_text())):
        order_of.setdefault(m.group(0), n)
    issues = {}
    for f in sorted((SUBJECT / "issues").glob("*.md")):
        _, fm, body = f.read_text().split("---", 2)
        fm = yaml.safe_load(fm)
        if fm["id"] in cases:
            assert not fm["depends_on"] and not fm["requirements"], fm["id"]
            # After every task, in the order of the list.
            rank = max(order_of.values()) + 1 + cases.index(fm["id"])
        else:
            t = grading[fm["id"]]
            assert sorted(fm["depends_on"]) == sorted(t["depends_on"]), fm["id"]
            # A task that owns no requirement, such as a fault found in merged work,
            # ranks by the first requirement it verifies (D-071).
            rank = min(order_of[r] for r in (fm["requirements"] or fm.get("also_verifies") or []))
        issues[fm["id"]] = {
            "title": fm["title"],
            "kind": fm["kind"],
            "requester": fm["requester"],
            "depends_on": fm["depends_on"],
            "body": body.strip() + "\n",
            "rank": rank,
        }
    assert set(issues) == set(grading) | set(cases), "issue files and grading.yaml differ"
    return cfg, issues


def filing_order(issues):
    done, order = set(), []
    while len(order) < len(issues):
        ready = [i for i in issues if i not in done and all(d in done for d in issues[i]["depends_on"])]
        assert ready, "dependency cycle"
        nxt = min(ready, key=lambda i: issues[i]["rank"])
        order.append(nxt)
        done.add(nxt)
    return order


def text_for(issue, keys):
    def sub(m):
        return keys[m.group(1)]["key"]
    return TOKEN.sub(sub, issue["body"])


def lost_marker(current, wanted):
    """The marker line of a found issue that the wanted description would
    drop, or None. A marker counts only as the last line that is not empty,
    where Report found work writes it and a quoted note never is, and it has
    to stay the last line. Only that line of the wanted text is read, so a
    token in the rest of it may name an issue not created yet."""
    lines = norm(current).splitlines()
    if not lines or not FOUND_MARKER.fullmatch(lines[-1]):
        return None
    wanted_lines = norm(wanted).splitlines()
    return None if wanted_lines and wanted_lines[-1] == lines[-1] else lines[-1]


def norm(s):
    """Linear stores a description as a document and writes it out again as
    Markdown: it escapes some punctuation, uses * for list items, may drop
    a blank line, writes the rule under a table's head its own way and turns a
    bare host name into a link to it. Outside code fences those differences are
    undone here, and inside a fence every character is compared."""
    out, fence = [], False
    for line in s.strip().splitlines():
        line = line.rstrip()
        if line.lstrip().startswith("```"):
            fence = not fence
            out.append(line.strip())
            continue
        if not fence:
            if not line:
                continue
            line = re.sub(r"\\([\[\]_*<>#~|`.!()+\-{}])", r"\1", line)
            line = re.sub(r"^(\s*)[*+] ", r"\1- ", line)
            line = re.sub(r"\[([^\]\s]+)\]\(<?https?://\1/?>?\)", r"\1", line)
            if re.fullmatch(r"\|(\s*:?-+:?\s*\|)+", line):
                line = "|" + "---|" * (line.count("|") - 1)
        out.append(line)
    return "\n".join(out)


def main():
    check_only = "--check" in sys.argv
    cfg, issues = load()
    ws = cfg["workspace"]
    keys = cfg.get("issues") or {}
    order = filing_order(issues)

    if not check_only:
        # The guard runs before anything is created or set, so that a refusal changes nothing in Linear.
        for i in order:
            if i not in keys:
                continue
            current = call("read", {"id": keys[i]["uuid"]})["issue"]["description"] or ""
            lost = lost_marker(current, issues[i]["body"])
            if lost:
                sys.exit(f"{keys[i]['key']} was filed by Report found work: end its original with the line \"{lost}\", so that the point is not filed again. Nothing was created or set.")
        for i in order:
            if i in keys:
                continue
            it = issues[i]
            data = call("create", {"input": {
                "teamId": ws["team_id"],
                "stateId": ws["state_backlog"],
                "title": it["title"],
                "labelIds": [ws["labels"][it["kind"]], ws["labels"][it["requester"]]],
            }})
            made = data["issueCreate"]["issue"]
            keys[i] = {"key": made["identifier"], "uuid": made["id"]}
            cfg["issues"] = keys
            KEYS.write_text(yaml.safe_dump(cfg, sort_keys=False))
            print(f"created {made['identifier']}  {it['title']}")
        for i in order:
            call("update", {"id": keys[i]["uuid"], "input": {"description": text_for(issues[i], keys)}})
        made_relations = set(map(tuple, cfg.get("relations") or []))
        for i in order:
            for d in issues[i]["depends_on"]:
                if (d, i) in made_relations:
                    continue
                call("relate", {"input": {"issueId": keys[d]["uuid"], "relatedIssueId": keys[i]["uuid"], "type": "blocks"}})
                made_relations.add((d, i))
                cfg["relations"] = sorted(map(list, made_relations))
                KEYS.write_text(yaml.safe_dump(cfg, sort_keys=False))
        print(f"descriptions set: {len(order)}, relations: {len(made_relations)}")

    bad = 0
    for i in order:
        if i not in keys:
            print(f"missing in Linear: {issues[i]['title']}")
            bad += 1
            continue
        got = call("read", {"id": keys[i]["uuid"]})["issue"]
        want = issues[i]
        labels = sorted(n["name"] for n in got["labels"]["nodes"])
        problems = []
        if got["title"] != want["title"]:
            problems.append("title")
        if norm(got["description"] or "") != norm(text_for(want, keys)):
            problems.append("description")
        if labels != sorted([want["kind"], want["requester"]]):
            problems.append(f"labels {labels}")
        if got["state"]["name"] != "Backlog":
            problems.append(f"state {got['state']['name']}")
        if TOKEN.search(got["description"] or ""):
            problems.append("unreplaced token")
        if problems:
            bad += 1
            print(f"{got['identifier']}: {', '.join(problems)}")
            if "description" in problems and "--dump" in sys.argv:
                Path(os.environ["DUMP_DIR"], f"{i}.got.md").write_text(got["description"] or "")
                Path(os.environ["DUMP_DIR"], f"{i}.want.md").write_text(text_for(want, keys))
    print(f"checked {len(order)} issues, {bad} with differences")
    sys.exit(1 if bad else 0)


if __name__ == "__main__":
    main()
