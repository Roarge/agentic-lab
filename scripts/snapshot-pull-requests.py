#!/usr/bin/env python3
"""Write a snapshot of a repository's pull requests for the results page.

  scripts/snapshot-pull-requests.py [--clone <path>]

For every repository in records/pull-requests/sources.yaml this asks GitHub,
through `gh api`, for the pull requests, their commits, their reviews, the
check runs of the first commit of each, the paths each changes, and the
commits on the default branch. It writes records/pull-requests/<owner>-<name>.json, which
scripts/results.py reads. Nothing is asked of a model.

Three things on the page are worked out here, because they need GitHub or
a clone:

- whether every check passed on the first commit of a change. A
  branch that was pushed over leaves no trace of its earlier commits, so the
  first commit is the oldest one the pull request still lists. A commit that
  a tag under tests/ points to is left out: it holds the acceptance tests
  agreed before the change was written, and those are meant to fail until
  the change exists.
- which merged changes were reverted: a later commit on the default branch
  whose message says "This reverts commit <id>".
- which merged changes were patched: with --clone, a later merged change
  within 14 days that alters or deletes a line the first one added. A change
  merged as one commit is taken to be that commit, and one merged with a
  merge commit is the commits the merge brought in.
"""
import datetime
import json
import re
import subprocess
import sys
from pathlib import Path

import yaml

ROOT = Path(__file__).resolve().parent.parent
HERE = ROOT / "records" / "pull-requests"
DAYS = 14


def gh(path):
    """Every page of a list from the API, as one list."""
    out, page = [], 1
    while True:
        sep = "&" if "?" in path else "?"
        done = subprocess.run(["gh", "api", f"{path}{sep}per_page=100&page={page}"], capture_output=True, text=True)
        if done.returncode != 0:
            sys.exit(f"gh api {path}: {done.stderr.strip()[:300]}")
        got = json.loads(done.stdout)
        if isinstance(got, dict):
            return got
        out.extend(got)
        if len(got) < 100:
            return out
        page += 1


def when(text):
    return datetime.datetime.fromisoformat(text.replace("Z", "+00:00"))


def now():
    return datetime.datetime.now(datetime.timezone.utc)


def reverted_ids(message):
    return re.findall(r"This reverts commit ([0-9a-f]{7,40})", message)


def old_hunks(diff):
    """The lines a diff made with -U0 takes away or alters, as (path, first line, count) in the old file."""
    out, path = [], None
    for line in diff.splitlines():
        if line.startswith("--- "):
            path = None if line[4:] == "/dev/null" else line[4:].removeprefix("a/")
        m = re.match(r"@@ -(\d+)(?:,(\d+))? \+", line)
        if m and path:
            count = int(m.group(2)) if m.group(2) is not None else 1
            if count > 0:
                out.append((path, int(m.group(1)), count))
    return out


def lines_from(blame, commits):
    """How many lines of `git blame -l -s` output were last written by one of the commits."""
    return sum(1 for line in blame.splitlines() if line.split(" ", 1)[0].lstrip("^") in commits)


def git(clone, *args):
    done = subprocess.run(["git", "-C", str(clone), *args], capture_output=True, text=True)
    if done.returncode != 0:
        sys.exit(f"git {' '.join(args)}: {done.stderr.strip()[:300]}")
    return done.stdout


def commits_of(clone, merge):
    parents = git(clone, "rev-list", "--parents", "-n", "1", merge).split()[1:]
    if len(parents) == 2:
        return set(git(clone, "rev-list", f"{parents[0]}..{merge}").split())
    return {merge}


def patched(clone, merged):
    """Pairs of merged changes in which the later one touches lines the earlier one added."""
    out = []
    for i, first in enumerate(merged):
        mine = commits_of(clone, first["merge_commit_sha"])
        for later in merged[i + 1:]:
            days = (when(later["merged_at"]) - when(first["merged_at"])).total_seconds() / 86400
            if days > DAYS:
                break
            base = later["merge_commit_sha"] + "^1"
            lines = 0
            for path, start, count in old_hunks(git(clone, "diff", "-U0", "--no-renames", base, later["merge_commit_sha"])):
                lines += lines_from(git(clone, "blame", "-l", "-s", "-L", f"{start},+{count}", base, "--", path), mine)
            if lines:
                out.append({"first": first["number"], "by": later["number"], "days": round(days, 2), "lines": lines})
    return out


def snapshot(source, clone):
    # The time is taken before the first read, so that whatever GitHub held at that time is in what is read after it.
    # Taken at the end, it named a moment later than the list of pull requests, and a merge in between was missing.
    taken_at = now().strftime("%Y-%m-%dT%H:%M:%SZ")
    name = source["repository"]
    repo = gh(f"repos/{name}")
    key = re.compile(source.get("issue_key_pattern") or r"$^")
    agreed = {}
    for ref in gh(f"repos/{name}/git/matching-refs/tags/tests/"):
        target = ref["object"]
        if target["type"] == "tag":
            target = gh(f"repos/{name}/git/tags/{target['sha']}")["object"]
        agreed[target["sha"]] = ref["ref"].removeprefix("refs/tags/")
    pulls = []
    for p in sorted(gh(f"repos/{name}/pulls?state=all"), key=lambda p: p["number"]):
        commits = sorted(gh(f"repos/{name}/pulls/{p['number']}/commits"), key=lambda c: c["commit"]["committer"]["date"])
        change = [c for c in commits if c["sha"] not in agreed]
        checks = gh(f"repos/{name}/commits/{change[0]['sha']}/check-runs")["check_runs"] if change else []
        ended = [c for c in checks if c["status"] == "completed"]
        wanted = [c for c in ended if c["name"] == source["required_check"]]
        found = key.search(p["head"]["ref"]) or key.search(p["title"])
        pulls.append({
            "number": p["number"],
            "title": p["title"],
            "author": p["user"]["login"],
            "by_loop": p["user"]["login"] == source["app_login"],
            "issue_key": found.group(0) if found else "",
            "state": p["state"],
            "draft": p["draft"],
            "created_at": p["created_at"],
            "closed_at": p["closed_at"],
            "merged_at": p["merged_at"],
            "merge_commit_sha": p["merge_commit_sha"] if p["merged_at"] else None,
            "commits": [{"sha": c["sha"], "date": c["commit"]["committer"]["date"], "tests_tag": agreed.get(c["sha"], "")} for c in commits],
            "first_commit": change[0]["sha"] if change else None,
            "first_commit_checks": sorted(
                ({"name": c["name"], "conclusion": c["conclusion"], "completed_at": c["completed_at"]} for c in checks if c["status"] == "completed"),
                key=lambda c: (c["completed_at"], c["name"])),
            # Every check that ran on that commit, the guard job included. None when the required check never ran on it.
            "first_push_passed": (all(c["conclusion"] in ("success", "skipped", "neutral") for c in ended) if wanted else None),
            "reviews": [{"author": r["user"]["login"], "state": r["state"], "submitted_at": r["submitted_at"]}
                        for r in gh(f"repos/{name}/pulls/{p['number']}/reviews")],
            # The paths the pull request changes, so that upkeep of the checks can be told apart (sources.yaml).
            "files": sorted(f["filename"] for f in gh(f"repos/{name}/pulls/{p['number']}/files")),
        })
    branch = repo["default_branch"]
    history = [{"sha": c["sha"], "date": c["commit"]["committer"]["date"], "reverts": reverted_ids(c["commit"]["message"])}
               for c in gh(f"repos/{name}/commits?sha={branch}")]
    merged = sorted((p for p in pulls if p["merged_at"]), key=lambda p: p["merged_at"])
    return {
        "repository": name,
        "default_branch": branch,
        "required_check": source["required_check"],
        "taken_at": taken_at,
        "pull_requests": pulls,
        "default_branch_commits": history,
        "patched_looked_for": bool(clone),
        "patched": patched(clone, merged) if clone and len(merged) > 1 else [],
    }


def main():
    args = sys.argv[1:]
    clone = None
    if args[:1] == ["--clone"] and len(args) == 2:
        clone = Path(args[1])
    elif args:
        sys.exit(__doc__)
    sources = yaml.safe_load((HERE / "sources.yaml").read_text())["repositories"]
    if clone and len(sources) != 1:
        sys.exit("--clone names one clone, and sources.yaml lists more than one repository")
    for source in sources:
        out = HERE / (source["repository"].replace("/", "-") + ".json")
        out.write_text(json.dumps(snapshot(source, clone), indent=1) + "\n")
        print(f"{source['repository']} -> {out.relative_to(ROOT)}")


if __name__ == "__main__":
    main()
