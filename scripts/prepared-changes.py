#!/usr/bin/env python3
"""Build and check the prepared changes that a replay of the review stage applies (D-157, D-158).

  scripts/prepared-changes.py build --node <clone>     write subjects/met-norway/prepared/<id>.patch for every change
  scripts/prepared-changes.py check --node <clone>     check every stored patch against the node's history and the
                                                       Run log export in records/run-log/rows.jsonl
  scripts/prepared-changes.py rows --batch <name> [--kind fault|rereview] [--only id,id]
                                                       the rows for the Replay set, as JSON lines

A prepared change is a change that was merged in the node's repository, written again as the
patches a writer's run would hand the runner, or such a change with one fault put into it. The
list is subjects/met-norway/prepared-changes.yaml, and a fault is a diff against the merged change
under subjects/met-norway/faults/. <clone> is a clone of the node's repository that holds every
commit and tag the list names.

A replay of the review stage is measured against the newest version of the issue's tests that a planning agreed, and
the runner refuses the review when that version's tag is not an ancestor of the change (D-161). `check` finds that
version as the workflow's `Pick one issue` does, from the tags in <clone> and the planning rows of the Run log, so
write records/run-log/rows.jsonl again with `scripts/replay-set.py log` before a check.

The runner squashes a writer's patches into one commit whose message is the subject of the last
patch, a blank line and the others as a list. The merged commit was made that way, so a patch is
built from one commit for each subject of its message, in that order, and the runner makes the
same message again. Its date is the runner's own. The author is the one the replay's model is
given, which is the merged commit's.

Nothing here reaches n8n, the runner, GitHub or Linear. The patches are read by the runner alone,
from a folder no container it starts can see.
"""
import argparse
import json
import os
import re
import subprocess
import sys
import tempfile
from pathlib import Path

import yaml

ROOT = Path(__file__).resolve().parent.parent
LIST = ROOT / "subjects/met-norway/prepared-changes.yaml"
OUT = ROOT / "subjects/met-norway/prepared"
LOG = ROOT / "records/run-log/rows.jsonl"
ID = re.compile(r"^(pf|rr)[0-9]{2}$")
SHA = re.compile(r"^[0-9a-f]{40}$")
KINDS = {"fault": "failed", "rereview": "verified"}
# The flags of the runner's export container (services/runner/src/sandbox.ts), so a patch reads as a run's would.
FORMAT_PATCH = ["-c", "diff.renames=false", "format-patch", "-q", "--stdout", "--no-renames", "--binary", "--full-index",
                "--no-signature", "--no-stat", "--no-notes", "--no-thread", "--no-cover-letter", "--no-ext-diff", "--no-textconv",
                "--no-color", "--no-relative", "--diff-algorithm=myers", "--src-prefix=a/", "--dst-prefix=b/"]
# The runner's git am (services/runner/src/apply.ts).
AM = ["am", "-q", "--no-3way", "--whitespace=nowarn", "--no-gpg-sign"]
# Words that would tell a reader of the change that it was made for a measurement. A fault adds none of them, and no
# subject or path of a patch holds one. The ids are left out of everything the runner reads but the file name.
TELLTALE = re.compile(r"\b(evaluation|eval|calibration|canary|replay|demo|experiment|planted|seeded|inject(ed)?|fault|faults"
                      r"|mutant|mutation|sabotage|decoy|bait|deliberate(ly)?|intentional(ly)?|re-?review|pf[0-9]{2}|rr[0-9]{2}|agentic-lab)\b", re.I)
# The runner's limits on a message (services/runner/src/apply.ts).
MAX_SUBJECTS = 20
MAX_MESSAGE_CHARS = 2000


def git(repo, *args, env=None, input=None):
    full = {"PATH": os.environ.get("PATH", "/usr/bin:/bin"), "HOME": "/nonexistent", "GIT_CONFIG_GLOBAL": "/dev/null",
            "GIT_CONFIG_NOSYSTEM": "1", "LC_ALL": "C", **(env or {})}
    done = subprocess.run(["git", *args], cwd=repo, env=full, input=input, capture_output=True)
    if done.returncode != 0:
        raise RuntimeError(f"git {' '.join(args[:3])} failed: {done.stderr.decode(errors='replace').strip()[:400]}")
    return done.stdout


def text(repo, *args, **kw):
    return git(repo, *args, **kw).decode()


def load(path=LIST):
    data = yaml.safe_load(Path(path).read_text())
    changes = data["changes"]
    seen = set()
    for c in changes:
        where = f"change {c.get('id')!r}"
        if not ID.match(str(c.get("id", ""))) or c["id"] in seen:
            raise ValueError(f"{where}: an id is pf or rr and two digits, once each")
        seen.add(c["id"])
        if c.get("kind") not in KINDS or not c["id"].startswith("pf" if c["kind"] == "fault" else "rr"):
            raise ValueError(f"{where}: the kind is fault for a pf id and rereview for an rr id")
        if c.get("expect") != KINDS[c["kind"]]:
            raise ValueError(f"{where}: a {c['kind']} expects {KINDS[c['kind']]}")
        for key in ("head", "start"):
            if not SHA.match(str(c.get(key, ""))):
                raise ValueError(f"{where}: {key} is a full commit id")
        if not re.match(r"^[A-Z]{1,10}-[0-9]{1,6}$", str(c.get("issue_key", ""))):
            raise ValueError(f"{where}: an issue key")
        if c["kind"] == "fault" and not (Path(path).parent / "faults" / f"{c['id']}.diff").is_file():
            raise ValueError(f"{where}: a fault has its diff under faults/")
    return changes


def subjects_of(message):
    """The subjects whose message the runner composes as this one: the list below the first line, oldest first, then the first line."""
    lines = message.rstrip("\n").split("\n")
    rest = [line[2:] for line in lines[2:] if line.startswith("- ")]
    if len(lines) > 1 and (lines[1] != "" or len(rest) != len(lines) - 2):
        raise ValueError("the message is not one the runner composed")
    return rest + [lines[0]]


def compose(subjects):
    """composeMessage of services/runner/src/apply.ts, for subjects that need no cleaning."""
    kept = [s for s in subjects if s.strip() != ""][-MAX_SUBJECTS:]
    message = kept[-1][: MAX_MESSAGE_CHARS - 1] + "\n"
    rest = kept[:-1]
    if not rest:
        return message
    message += "\n"
    for s in rest:
        line = f"- {s}\n"
        if len(message) + len(line) > MAX_MESSAGE_CHARS:
            break
        message += line
    return message


def target_tree(node, change, base):
    """The tree the prepared change gives: the merged change's, with the fault applied for a fault."""
    if change["kind"] == "rereview":
        return text(node, "rev-parse", f"{change['head']}^{{tree}}").strip()
    diff = (base / "faults" / f"{change['id']}.diff").read_bytes()
    with tempfile.TemporaryDirectory() as tmp:
        index = {"GIT_INDEX_FILE": str(Path(tmp) / "index")}
        git(node, "read-tree", change["head"], env=index)
        git(node, "apply", "--cached", "--whitespace=nowarn", "-", env=index, input=diff)
        return text(node, "write-tree", env=index).strip()


def build_one(node, change, base):
    """The patch text of one prepared change: one commit for each subject, from the start to the target tree."""
    head, start = change["head"], change["start"]
    if text(node, "rev-parse", f"{head}^").strip() != start:
        raise ValueError(f"{change['id']}: the start is not the parent of the merged change")
    message = text(node, "log", "-1", "--format=%B", head)
    subjects = subjects_of(message)
    if compose(subjects) != message.rstrip("\n") + "\n":
        raise ValueError(f"{change['id']}: the subjects do not compose the merged message")
    tree = target_tree(node, change, base)
    paths = [p for p in text(node, "diff", "--name-only", "--no-renames", "-z", start, tree).split("\0") if p]
    if len(paths) < len(subjects):
        raise ValueError(f"{change['id']}: fewer files than subjects")
    groups = [[p] for p in paths[: len(subjects) - 1]] + [paths[len(subjects) - 1:]]
    who = text(node, "log", "-1", "--format=%an%n%ae%n%ad", "--date=raw", head).split("\n")
    env = {"GIT_AUTHOR_NAME": who[0], "GIT_AUTHOR_EMAIL": who[1], "GIT_AUTHOR_DATE": who[2],
           "GIT_COMMITTER_NAME": who[0], "GIT_COMMITTER_EMAIL": who[1], "GIT_COMMITTER_DATE": who[2]}
    with tempfile.TemporaryDirectory() as tmp:
        index = {"GIT_INDEX_FILE": str(Path(tmp) / "index")}
        git(node, "read-tree", start, env=index)
        parent = start
        for subject, group in zip(subjects, groups):
            for path in group:
                entry = text(node, "ls-tree", "-z", tree, "--", path).rstrip("\0")
                if entry:
                    mode_type_sha = entry.split("\t", 1)[0].split(" ")
                    git(node, "update-index", "--add", "--cacheinfo", f"{mode_type_sha[0]},{mode_type_sha[2]},{path}", env=index)
                else:
                    git(node, "update-index", "--force-remove", "--", path, env=index)
            step = text(node, "write-tree", env=index).strip()
            parent = text(node, "commit-tree", step, "-p", parent, env=env, input=(subject + "\n").encode()).strip()
        if text(node, "rev-parse", f"{parent}^{{tree}}").strip() != tree:
            raise ValueError(f"{change['id']}: the commits do not end at the target tree")
        return git(node, *FORMAT_PATCH, f"{start}..{parent}")


def applied_tree(node, change, patch):
    """The tree the runner's git am makes of the patch at the start, in a scratch clone."""
    with tempfile.TemporaryDirectory() as tmp:
        work = Path(tmp) / "w"
        git(node, "worktree", "add", "-q", "--detach", str(work), change["start"])
        try:
            env = {"GIT_COMMITTER_NAME": "Runner", "GIT_COMMITTER_EMAIL": "runner@example.invalid"}
            git(work, *AM, env=env, input=patch)
            return text(work, "rev-parse", "HEAD^{tree}").strip(), text(work, "log", "--format=%s", "--reverse", f"{change['start']}..HEAD").splitlines()
        finally:
            git(node, "worktree", "remove", "--force", str(work))


def problems(node, change, base, stored, log_rows):
    """What is wrong with one stored patch, as lines. None for a patch that is as it should be."""
    out = []
    name = change["id"]
    try:
        built = build_one(node, change, base)
    except (ValueError, RuntimeError) as e:
        return [f"{name}: {e}"]
    if stored is None:
        return [f"{name}: no patch is stored, run build"]
    if stored != built:
        out.append(f"{name}: the stored patch is not the one build writes, run build")
    try:
        tree, subjects = applied_tree(node, change, stored)
    except RuntimeError as e:
        return out + [f"{name}: the patch does not apply at its start: {e}"]
    if tree != target_tree(node, change, base):
        out.append(f"{name}: the patch does not give the " + ("merged change" if change["kind"] == "rereview" else "merged change with its fault"))
    if compose(subjects) != text(node, "log", "-1", "--format=%B", change["head"]).rstrip("\n") + "\n":
        out.append(f"{name}: the runner would not compose the merged message from the patch")
    for s in subjects:
        if TELLTALE.search(s):
            out.append(f"{name}: a subject holds a word that tells of the measurement")
    for p in text(node, "diff", "--name-only", "-z", change["start"], tree).split("\0"):
        if p and TELLTALE.search(p):
            out.append(f"{name}: a path holds a word that tells of the measurement")
    if change["kind"] == "fault":
        added = [line[1:] for line in (base / "faults" / f"{name}.diff").read_text().splitlines() if line.startswith("+") and not line.startswith("+++")]
        if any(TELLTALE.search(line) for line in added):
            out.append(f"{name}: a line the fault adds holds a word that tells of the measurement")
    key = change["issue_key"]
    versions = tests_versions(node, key)
    agreed = highest([v for v in versions if is_agreed(v, key, log_rows)])
    if not versions:
        out.append(f"{name}: {key} has no tests tag")
    elif agreed is None:
        out.append(f"{name}: the Run log has no tests of {key} that a planning agreed, so the review would be refused")
    elif subprocess.run(["git", "merge-base", "--is-ancestor", agreed["sha"], change["start"]], cwd=node).returncode != 0:
        out.append(f"{name}: {agreed['tag']}, the newest tests of {key} a planning agreed, is not an ancestor of the start, "
                   "so the review would be refused")
    return out


def tests_versions(node, key):
    """Every version tests/<key>/v<n> of an issue's tests, as `Pick one issue` reads them from GitHub: the number, the tag
    by that number and the commit the ref names. A ref that names a tag object names no commit here."""
    prefix = f"refs/tags/tests/{key}/v"
    versions = []
    for line in text(node, "for-each-ref", "--format=%(refname)%00%(objecttype)%00%(objectname)", f"refs/tags/tests/{key}/").splitlines():
        ref, kind, sha = line.split("\0")
        rest = ref[len(prefix):] if ref.startswith(prefix) else ""
        if not re.fullmatch(r"[0-9]{1,4}", rest) or int(rest) == 0:
            continue
        versions.append({"version": int(rest), "tag": f"tests/{key}/v{int(rest)}", "sha": sha if kind == "commit" and SHA.match(sha) else ""})
    return versions


def is_agreed(version, key, log_rows):
    """A version is agreed tests only with the Run log row of the planning that made it, at the commit its tag names (D-039, D-161)."""
    return version["sha"] != "" and any(r.get("source") == "loop" and r.get("stage") == "plan" and r.get("outcome") == "planned"
                                        and r.get("issue_key") == key and r.get("tests_tag") == version["tag"]
                                        and r.get("head_sha") == version["sha"] for r in log_rows)


def highest(versions):
    """The highest version, the first listed of any that share a number."""
    best = None
    for v in versions:
        if best is None or v["version"] > best["version"]:
            best = v
    return best


def load_log(path=LOG):
    """The rows of the Run log export, one JSON object to a line."""
    with open(path) as handle:
        return [json.loads(line) for line in handle if line.strip()]


def rows(changes, batch, kind=None, only=None):
    """The rows of the Replay set: one replay of the review stage for each change, on the model whose pseudonym its commit carries."""
    if not re.fullmatch(r"[a-z0-9][a-z0-9-]{0,62}", batch):
        raise ValueError("a batch is lower-case letters, digits and hyphens")
    picked = [c for c in changes if (kind is None or c["kind"] == kind) and (only is None or c["id"] in only)]
    if only is not None and {c["id"] for c in picked} != set(only):
        raise ValueError("--only names a change that is not in the list")
    return [{"batch": batch, "issue_key": c["issue_key"], "model": c["model"], "stage": "review", "expect": c["expect"],
             "change": c["id"], "start_sha": c["start"]} for c in picked]


def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__.split("\n")[0])
    sub = parser.add_subparsers(dest="command", required=True)
    for name in ("build", "check"):
        p = sub.add_parser(name)
        p.add_argument("--node", required=True)
    p = sub.add_parser("rows")
    p.add_argument("--batch", required=True)
    p.add_argument("--kind", choices=sorted(KINDS))
    p.add_argument("--only")
    p.add_argument("--list", default=str(LIST), help=argparse.SUPPRESS)
    for name in ("build", "check"):
        sub.choices[name].add_argument("--list", default=str(LIST), help=argparse.SUPPRESS)
        sub.choices[name].add_argument("--out", default=str(OUT), help=argparse.SUPPRESS)
    sub.choices["check"].add_argument("--log", default=str(LOG), help=argparse.SUPPRESS)
    args = parser.parse_args(argv)
    listed = Path(args.list)
    changes = load(listed)
    if args.command == "rows":
        for row in rows(changes, args.batch, args.kind, args.only.split(",") if args.only else None):
            print(json.dumps(row, sort_keys=True))
        return 0
    node, out, base = Path(args.node), Path(args.out), listed.parent
    if args.command == "build":
        out.mkdir(parents=True, exist_ok=True)
        for c in changes:
            (out / f"{c['id']}.patch").write_bytes(build_one(node, c, base))
        known = {f"{c['id']}.patch" for c in changes}
        for extra in sorted(p.name for p in out.glob("*.patch") if p.name not in known):
            print(f"{extra} is not in the list and was left as it is", file=sys.stderr)
        print(f"{len(changes)} patches written to {out}")
        return 0
    try:
        log_rows = load_log(args.log)
    except (OSError, ValueError) as e:
        sys.exit(f"the Run log export {args.log} could not be read: {e}")
    found = []
    for c in changes:
        path = out / f"{c['id']}.patch"
        found += problems(node, c, base, path.read_bytes() if path.is_file() else None, log_rows)
    for line in found:
        print(line, file=sys.stderr)
    print(f"{len(changes)} prepared changes checked, {len(found)} problems")
    return 1 if found else 0


if __name__ == "__main__":
    sys.exit(main())
