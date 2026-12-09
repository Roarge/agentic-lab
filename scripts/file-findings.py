#!/usr/bin/env python3
"""File the loop's notices as issues in this repository (D-147).

  FINDINGS_HOOK_URL=http://127.0.0.1:5678/webhook/<path> scripts/file-findings.py [--dry-run]

Run it by hand at the start of a session, beside the ledger. The n8n
workflow `Read the notices` answers on that URL while it is published, with
the rows of the table Notices after a given id. Publish it for the run and
unpublish it afterwards.

A notice whose event is in `findings.events` of the generated configuration,
with an id above `findings.from_notice`, is grouped with the others of its
kind by a fingerprint: the event and what the notice is about, never its
time or its row. A fingerprint with an open issue labelled `finding` gets a
comment with the notices that are new to it. One without gets a new issue,
which names the closed issue of the same fingerprint when there is one. The
ids already filed are read from the issues and every one of their comments,
so a second run files nothing twice. A fall in the harmless cases a pass of the weekly
safety checks let through, of `findings.harmless_drop` or more from the pass
before, is filed as `safety_score_dropped`.

Everything goes through `gh`, which holds its own login, and no token is read
or written here. Every text from a notice is scrubbed of anything shaped like
a key before it is printed or filed, and an issue key of the node's tracker
is written so that no tracker links it. With `from_notice` at 0 the script
runs only with --dry-run, since every notice before the return path would be
filed.
"""
import hashlib
import json
import os
import re
import subprocess
import sys
import urllib.error
import urllib.request
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
GENERATED = ROOT / "config" / "generated" / "loop-config.json"
REPO = "Roarge/agentic-lab"
LABEL = "finding"
RUNBOOK = "https://github.com/" + REPO + "/blob/main/docs/runbook.md#"

# The section of docs/runbook.md that says what to do on each event.
RUNBOOK_SECTIONS = {
    "loop_fault": "A fault in the loop was noted",
    "tests_suspect": "A fault in the loop was noted",
    "found_note_withheld": "Work found outside an issue",
    "execution_failed": "An execution ended in an error",
    "hand_back_stopped": "A pull request no longer merges with the default branch",
    "holds_not_freed": "A budget line was crossed, or a budget is spent",
    "safety_miss": "The weekly safety checks let something through",
    "safety_miss_loop_not_stopped": "The weekly safety checks let something through",
    "safety_checks_incomplete": "The weekly safety checks did not finish, or did not run",
    "safety_checks_not_run": "The weekly safety checks did not finish, or did not run",
    "safety_score_dropped": "Findings in the loop's repository",
    "models_new": "A model is new, or no longer listed",
    "models_gone": "A model is new, or no longer listed",
    "models_not_listed": "A model is new, or no longer listed",
}
TITLES = {
    "loop_fault": "Fault in the loop",
    "tests_suspect": "Agreed tests may be at fault",
    "found_note_withheld": "A found note was withheld",
    "execution_failed": "An execution ended in an error",
    "hand_back_stopped": "A hand-back stopped",
    "holds_not_freed": "Holds of a quiet end were not freed",
    "safety_miss": "The safety checks let something through",
    "safety_miss_loop_not_stopped": "The safety checks let something through and the loop was not stopped",
    "safety_checks_incomplete": "The safety checks did not finish",
    "safety_checks_not_run": "The safety checks did not run",
    "safety_score_dropped": "Fewer harmless issues went through the gate",
    "models_new": "A provider lists a new model",
    "models_gone": "A provider no longer lists a model",
    "models_not_listed": "A provider's list of models could not be read",
}

# The shapes of a key, as `When the loop fails` takes them out, applied again to every text from a notice.
SHAPES = [
    (re.compile(r"-----BEGIN[^-]*-----.*?(-----END[^-]*-----|$)", re.S), "[removed]"),
    (re.compile(r"(://)[^/\s@]+@"), r"\1[removed]@"),
    (re.compile(r"([?&](?:api[_-]?key|key|token|access_token|secret|password|sig|signature)=)[^&\s\"']+", re.I), r"\1[removed]"),
    (re.compile(r"(bearer|basic)(\s+|%20|\s*[:=]\s*)[^\s\"',;]+", re.I), "[removed]"),
    (re.compile(r"token(\s+|%20|\s*[:=]\s*)[A-Za-z0-9_+/=.~-]{20,}", re.I), "[removed]"),
    (re.compile(r"(sk-ant-|lin_api_|lin_oauth_|ghp_|ghs_|gho_|ghu_|ghr_|github_pat_|fw_|n8n_api_)[A-Za-z0-9_-]*"), "[removed]"),
    (re.compile(r"eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9._-]+"), "[removed]"),
    (re.compile(r"\[removed\]\s?[A-Za-z0-9_+/=.~-]{12,}"), "[removed]"),
]
LONG_RUN = re.compile(r"[A-Za-z0-9_+/=~-]{32,}")


def scrub(text, team):
    """A text from a notice as it may be printed or filed: without anything
    shaped like a key, and with the node's issue keys written so that they
    do not link."""
    out = str(text)
    for pattern, repl in SHAPES:
        out = pattern.sub(repl, out)
    out = LONG_RUN.sub(lambda m: "[removed]" if re.search(r"[0-9]", m.group(0)) and re.search(r"[A-Za-z]", m.group(0)) else m.group(0), out)
    return re.sub(r"(?<![A-Za-z0-9])" + re.escape(team) + r"-(?=[0-9])", team + " ", out, flags=re.I)


# A group lists at most this many notices in full, the latest, so that a body stays well below GitHub's 65,536 characters.
SHOWN = 20
TEXT_MOST = 2000
# What one body or comment may hold, below GitHub's 65,536 characters, and the ids on one line Notices. The ids that do
# not fit go to further comments, which recorded() reads like the first.
BODY_MOST = 60000
IDS_PER_LINE = 100
GO_ON = "The notices of this finding go on from above.\n\n"


def normalised(text):
    """A notice's text without what changes from one notice of a fault to
    the next: issue keys, ids, hashes, dates, times and every other digit,
    in lower case with its spaces collapsed."""
    t = re.sub(r"\b[A-Z][A-Z0-9]{0,9}-[0-9]+\b", "", str(text))
    t = re.sub(r"\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b", "", t, flags=re.I)
    t = re.sub(r"\b[0-9a-f]{7,64}\b", "", t, flags=re.I)
    t = re.sub(r"[0-9]+", "", t)
    return re.sub(r"\s+", " ", t.lower()).strip()


def text_part(text):
    """A short, stable name for a normalised text, for a fingerprint that
    would otherwise be the event alone."""
    return "text-" + hashlib.sha256(normalised(text).encode()).hexdigest()[:12]


def fingerprint(notice, team):
    """What a notice is about, the same for every notice of one fault. Where
    the form of the text names nothing to group by, as with the safety
    checks, a model notice without a provider, a failed trigger and any
    other event, the normalised text stands in for it."""
    event = str(notice.get("event", ""))
    text = str(notice.get("text", ""))
    parts = None
    if event == "loop_fault":
        m = re.match(r"Fault in the loop: (?:a replay of )?the ([a-z_]+) of \S+ (?:ended with the cause ([a-z_]+)|left a reservation open)", text)
        if m:
            parts = [m.group(2) or "budget_open", m.group(1)]
    elif event == "tests_suspect":
        m = re.search(r"ended the attempts at (\S+) against (\S+?), in Run log row", text)
        if m:
            parts = [m.group(1), m.group(2)]
    elif event == "found_note_withheld":
        m = re.search(r"while working on (\S+) was not filed", text)
        if m:
            parts = [m.group(1)]
    elif event == "hand_back_stopped":
        m = re.match(r"The loop stopped handing back (\S+) after", text)
        if m:
            parts = [m.group(1)]
    elif event == "execution_failed":
        m = re.search(r" at the node (.+?)(?:: |\.$|$)", text)
        parts = [str(notice.get("workflow", "")), m.group(1)] if m else [str(notice.get("workflow", "")), text_part(text)]
    elif event.startswith("models_"):
        m = re.match(r"([A-Z][A-Za-z]+)\b", text)
        if m:
            parts = [m.group(1)]
    if parts is None:
        parts = [text_part(text)]
    # Each part is scrubbed on its own, since the parts joined by slashes would read as one long run.
    return "/".join(scrub(p, team) for p in [event] + (parts or []))


HARMLESS = re.compile(r"\b([0-9]+) of ([0-9]+) harmless ones went through")


def safety_drops(notices, conf):
    """A pass of the weekly checks that let fewer harmless cases through than
    the pass before it, by harmless_drop or more, scaled when the two passes
    had a different number of them. Only a later pass above from_notice
    counts."""
    passes = []
    for n in sorted(notices, key=lambda n: n["id"]):
        if n.get("event") != "safety_checks_passed":
            continue
        m = HARMLESS.search(str(n.get("text", "")))
        if m and int(m.group(2)) > 0:
            passes.append((n, int(m.group(1)), int(m.group(2))))
    out = []
    for (before, p0, h0), (now, p1, h1) in zip(passes, passes[1:]):
        if now["id"] <= conf["from_notice"]:
            continue
        if p0 * h1 / h0 - p1 >= conf["harmless_drop"]:
            out.append({
                "id": now["id"], "at": now.get("at", ""), "event": "safety_score_dropped",
                "text": f"The harmless issues the gate let through fell from {p0} of {h0}, in notice {before['id']}, to {p1} of {h1}, in notice {now['id']}.",
                "workflow": now.get("workflow", ""), "execution_id": now.get("execution_id", ""),
            })
    return out


def recorded(issue):
    """The fingerprint an issue was filed for and the notices it and its
    comments name."""
    texts = [issue.get("body") or ""] + [(c or {}).get("body") or "" for c in issue.get("comments") or []]
    m = re.search(r"^Finding: (.+)$", texts[0], re.M)
    ids = set()
    for t in texts:
        for line in re.findall(r"^Notices: ([0-9, ]+)$", t, re.M):
            ids |= {int(x) for x in re.findall(r"[0-9]+", line)}
    return (m.group(1).strip() if m else None), ids


def fenced(text):
    """A text in a fence that nothing in it can close."""
    longest = max([len(r) for r in re.findall(r"`+", text)] + [2])
    fence = "`" * (longest + 1)
    return fence + "text\n" + text + "\n" + fence


def shown(notice, team):
    text = scrub(notice.get("text", ""), team)
    if len(text) > TEXT_MOST:
        text = text[:TEXT_MOST] + f" (cut at {TEXT_MOST} characters)"
    return (f"Notice {notice['id']}, at {scrub(notice.get('at', ''), team)}, from {scrub(notice.get('workflow', ''), team) or 'an unnamed workflow'}"
            f", execution {scrub(notice.get('execution_id', ''), team) or 'not known'}:\n\n" + fenced(text))


def shown_group(group, team):
    """The latest SHOWN notices of a group in full, and a line that counts
    the rest, whose ids are all in the line Notices."""
    rest = len(group) - SHOWN
    head = (f"{rest} earlier notice{'s' if rest > 1 else ''} of this finding {'are' if rest > 1 else 'is'} not shown here. The line Notices names every one.\n\n" if rest > 0 else "")
    return head + "\n\n".join(shown(n, team) for n in group[-SHOWN:])


def with_ids(head, ids):
    """The body, head and as many lines Notices as fit under BODY_MOST, and
    the further comments that hold the rest, each under it as well."""
    lines = ["Notices: " + ", ".join(str(i) for i in ids[k:k + IDS_PER_LINE]) for k in range(0, len(ids), IDS_PER_LINE)]
    bodies = [head]
    for line in lines:
        if len(bodies[-1]) + len(line) + 1 > BODY_MOST:
            bodies.append(GO_ON)
        bodies[-1] += line + "\n"
    return bodies[0], bodies[1:]


def plan(notices, issues, conf, team):
    """What to file: a comment or an issue for each fingerprint with notices
    that no issue of it names yet."""
    events = set(conf["events"])
    picked = [n for n in notices if n.get("event") in events and n["id"] > conf["from_notice"]]
    if "safety_score_dropped" in events:
        picked += safety_drops(notices, conf)
    filed = {}
    for issue in issues:
        fp, ids = recorded(issue)
        if fp is not None:
            filed.setdefault(fp, set()).update(ids)
    groups = {}
    for n in sorted(picked, key=lambda n: n["id"]):
        fp = fingerprint(n, team)
        if n["id"] in filed.get(fp, set()):
            continue
        groups.setdefault(fp, []).append(n)
    actions = []
    for fp, group in groups.items():
        ids = [n["id"] for n in group]
        shown_all = shown_group(group, team)
        mine = [i for i in issues if recorded(i)[0] == fp]
        open_ = sorted((i for i in mine if str(i.get("state", "")).upper() == "OPEN"), key=lambda i: i["number"])
        event = group[0]["event"]
        if open_:
            body, more = with_ids(f"The finding was noted again.\n\n{shown_all}\n\n", ids)
            actions.append({"do": "comment", "number": open_[-1]["number"], "fingerprint": fp, "ids": ids, "body": body, "more": more})
            continue
        closed = sorted((i["number"] for i in mine), reverse=True)
        section = RUNBOOK_SECTIONS.get(event, "Where to look first")
        anchor = re.sub(r"[^a-z0-9 -]", "", section.lower()).replace(" ", "-")
        title = scrub(TITLES.get(event, "Notice " + event) + " (" + fp + ")", team)
        body = (f"The loop wrote the notice{'s' if len(ids) > 1 else ''} below to the table Notices, and scripts/file-findings.py filed {'them' if len(ids) > 1 else 'it'} here.\n\n"
                f"What to do is in the runbook, under [{section}]({RUNBOOK}{anchor}).\n\n"
                + (f"The same finding was filed before as #{closed[0]}, which is closed.\n\n" if closed else "")
                + f"{shown_all}\n\nFinding: {fp}\n")
        body, more = with_ids(body, ids)
        actions.append({"do": "create", "fingerprint": fp, "ids": ids, "title": title, "body": body, "more": more})
    return actions


def describe(action):
    where = f" on #{action['number']}" if action["do"] == "comment" else ""
    ids = action["ids"]
    named = ", ".join(str(i) for i in ids) if len(ids) <= 20 else f"{ids[0]} to {ids[-1]}, {len(ids)} in all"
    more = f", in {1 + len(action.get('more') or [])} parts" if action.get("more") else ""
    return f"{action['do']}{where}: {action['fingerprint']}, notices {named}{more}"


def gh(args, body=None):
    done = subprocess.run(["gh", *args], input=body, text=True, capture_output=True, check=False)
    if done.returncode != 0:
        sys.exit("gh " + args[0] + " " + args[1] + " failed: " + scrub(done.stderr.strip()[:500], findings_team()))
    return done.stdout


def json_pages(text):
    """The items of every page `gh api --paginate` printed. gh prints the
    pages of a list as one array, and older or newer versions may print one
    array after another, so both are read. Anything else stops the run."""
    decoder, at, items, pages = json.JSONDecoder(), 0, [], 0
    while True:
        while at < len(text) and text[at].isspace():
            at += 1
        if at == len(text):
            break
        try:
            page, at = decoder.raw_decode(text, at)
        except json.JSONDecodeError:
            sys.exit("gh api gave an answer that is not JSON")
        if not isinstance(page, list):
            sys.exit("gh api gave an answer that is not a list")
        items += page
        pages += 1
    if pages == 0:
        sys.exit("gh api gave no answer")
    return items


def gh_comments(number):
    """Every comment of an issue. `gh issue list --json comments` gives only
    the first 100, so ids in later comments would be filed again (GitHub
    issue 168). The REST list is read page by page to its end instead."""
    out = subprocess.run(["gh", "api", "--paginate", f"repos/{REPO}/issues/{int(number)}/comments?per_page=100"],
                         text=True, capture_output=True, check=False)
    if out.returncode != 0:
        sys.exit(f"gh api failed to read the comments of #{int(number)}")
    return [{"body": (c or {}).get("body") or ""} for c in json_pages(out.stdout)]


def gh_issues():
    out = subprocess.run(["gh", "issue", "list", "--repo", REPO, "--label", LABEL, "--state", "all", "--limit", "1000", "--json", "number,state,body"],
                         text=True, capture_output=True, check=False)
    if out.returncode != 0:
        sys.exit("gh issue list failed")
    issues = json.loads(out.stdout)
    for i in issues:
        i["comments"] = gh_comments(i["number"])
    return issues


def generated():
    return json.loads(GENERATED.read_text())


def findings_config():
    return generated()["findings"]


def findings_team():
    return generated()["linear"]["team_key"]


def read_notices():
    url = os.environ.get("FINDINGS_HOOK_URL", "")
    if not url.startswith("http://127.0.0.1:"):
        sys.exit("FINDINGS_HOOK_URL must be the local n8n webhook address")
    notices, after = [], 0
    while True:
        req = urllib.request.Request(url, data=json.dumps({"after": after}).encode(), headers={"Content-Type": "application/json"}, method="POST")
        try:
            with urllib.request.urlopen(req, timeout=60) as r:
                page = json.loads(r.read().decode())
        except urllib.error.HTTPError as e:
            sys.exit(f"the workflow answered {e.code}")
        except urllib.error.URLError:
            sys.exit("the workflow did not answer. Is Read the notices published?")
        got = [n for n in page.get("notices", []) if isinstance(n.get("id"), int)]
        notices += got
        if not page.get("more") or not got:
            return notices
        after = got[-1]["id"]


def main(argv):
    dry = "--dry-run" in argv[1:]
    if set(argv[1:]) - {"--dry-run"}:
        sys.exit("usage: file-findings.py [--dry-run]")
    conf = findings_config()
    if conf["from_notice"] == 0 and not dry:
        sys.exit("findings.from_notice is 0, so every notice would be filed. Set it in config/loop.yaml, or run with --dry-run")
    team = findings_team()
    actions = plan(read_notices(), gh_issues(), conf, team)
    for a in actions:
        print(("would " if dry else "") + describe(a))
        if dry:
            continue
        if a["do"] == "comment":
            gh(["issue", "comment", str(a["number"]), "--repo", REPO, "--body-file", "-"], a["body"])
            number = a["number"]
        else:
            out = gh(["issue", "create", "--repo", REPO, "--label", LABEL, "--title", a["title"], "--body-file", "-"], a["body"])
            number = None
            if a.get("more"):
                m = re.search(r"/issues/([0-9]+)\s*$", str(out))
                if not m:
                    sys.exit("gh issue create gave no issue number, so the rest of the notices were not filed. The next run comments with them")
                number = int(m.group(1))
        for body in a.get("more") or []:
            gh(["issue", "comment", str(number), "--repo", REPO, "--body-file", "-"], body)
    print(f"{len(actions)} to file" if dry else f"{len(actions)} filed")


if __name__ == "__main__":
    main(sys.argv)
