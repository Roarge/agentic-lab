#!/usr/bin/env python3
"""Start a run of the set of replays, follow it and read its rows.

  REPLAY_SET_HOOK_URL=http://127.0.0.1:5678/webhook/<path> \\
    scripts/replay-set.py start            start a run and print its id
    scripts/replay-set.py status <run>     how the run stands
    scripts/replay-set.py wait <run>       ask until the run has ended, then name
                                           the rows it left without an outcome
    scripts/replay-set.py cases <run>      the cases of a run as n8n holds them
    scripts/replay-set.py cancel <run>     stop a run
    scripts/replay-set.py rows [batch]     the rows of the set as JSON lines
    scripts/replay-set.py add <file>       add the rows in a file of JSON lines
    scripts/replay-set.py log [from id]    the rows of the Run log as JSON lines

The set is the n8n data table `Replay set`. A row asks for one issue on one
model at one stage, and the workflow `Issue to pull request` runs once for
every row that has no outcome yet. The n8n workflow `Run a replay set`
answers on the URL while it is published. It holds the key to n8n's own API.
This script never sees it.

A replay that finds no run slot (D-152), or whose budget is refused, holds
nothing, writes its row in the Run log with the cause and leaves its row of
the set without an outcome, so the next run of the set runs it again. Once a
run has ended, `wait` names each such row on standard error with the cause the
Run log gives.
"""
import json
import os
import re
import sys
import time
import urllib.request

LOOP = "66EjNNFVLlRfEk1F"
ENDED = {"completed", "error", "cancelled"}


def ask(body):
    url = os.environ.get("REPLAY_SET_HOOK_URL", "")
    if not url.startswith("http://127.0.0.1:"):
        sys.exit("REPLAY_SET_HOOK_URL must point at n8n on 127.0.0.1")
    request = urllib.request.Request(
        url,
        data=json.dumps(body).encode(),
        headers={"Content-Type": "application/json"},
        method="POST",
    )
    with urllib.request.urlopen(request, timeout=60) as response:
        answer = json.loads(response.read())
    if not isinstance(answer, dict) or "status" not in answer:
        sys.exit("the answer is not in the expected form")
    return answer["status"], answer.get("body")


# Causes with which a replay ends before anything is held, and that leave its row of the set without an outcome.
HELD_NOTHING = ("no_run_slot", "slot_unavailable")


def left_without_outcome(set_rows, log_rows):
    """A line for each row of the set without an outcome, with the cause of the latest replay of the same issue, model
    and stage in the Run log since the row was added. A row whose stage is empty is a write."""
    lines = []
    for row in sorted(set_rows, key=lambda r: r["id"]):
        if row.get("outcome"):
            continue
        stage = row.get("stage") or "write"
        named = f"Row {row['id']} of the set ({row.get('issue_key')} on {row.get('model')}, {stage})"
        mine = [r for r in log_rows if r.get("source") == "replay" and r.get("issue_key") == row.get("issue_key")
                and r.get("model") == row.get("model") and (r.get("stage") or "write") == stage
                and str(r.get("started_at") or "") >= str(row.get("createdAt") or "")]
        if not mine:
            lines.append(f"{named} has no outcome, and no replay of it is in the Run log since it was added.")
            continue
        last = max(mine, key=lambda r: (str(r.get("started_at") or ""), r["id"]))
        cause = last.get("cause") or last.get("outcome") or "no cause"
        held = "held nothing and " if cause in HELD_NOTHING or str(cause).startswith("budget_") else ""
        lines.append(f"{named} has no outcome: its replay ended with {cause} in Run log row {last['id']}, {held}runs again with the next run of the set.")
    return lines


def report_left(rows_answer, log_answer):
    """Writes the lines of left_without_outcome on standard error, or says why the rows could not be read."""
    (set_status, set_body), (log_status, log_body) = rows_answer, log_answer
    if set_status != 200 or log_status != 200 or not isinstance(set_body, dict) or not isinstance(log_body, dict):
        print(f"the rows left without an outcome could not be read: {set_status} {log_status}", file=sys.stderr)
        return
    for line in left_without_outcome(set_body.get("rows", []), log_body.get("rows", [])):
        print(line, file=sys.stderr)


def run_id(argv):
    if len(argv) != 3 or not re.fullmatch(r"[A-Za-z0-9_-]{1,64}", argv[2]):
        sys.exit(__doc__)
    return argv[2]


def main():
    if len(sys.argv) < 2:
        sys.exit(__doc__)
    action = sys.argv[1]
    if action == "start":
        status, body = ask({"action": "start", "workflow_id": LOOP})
        print(status, json.dumps(body))
        sys.exit(0 if status == 201 else 1)
    if action in ("status", "cases", "cancel"):
        status, body = ask({"action": action, "workflow_id": LOOP, "run_id": run_id(sys.argv)})
        print(status, json.dumps(body))
        sys.exit(0 if status in (200, 202) else 1)
    if action == "wait":
        run = run_id(sys.argv)
        while True:
            status, body = ask({"action": "status", "workflow_id": LOOP, "run_id": run})
            state = body.get("status") if isinstance(body, dict) else None
            if status != 200 or state in ENDED:
                print(status, json.dumps(body))
                if state in ENDED:
                    report_left(ask({"action": "rows"}), ask({"action": "rows", "table": "log"}))
                sys.exit(0 if state == "completed" else 1)
            time.sleep(10)
    if action == "add":
        if len(sys.argv) != 3:
            sys.exit(__doc__)
        with open(sys.argv[2]) as handle:
            rows = [json.loads(line) for line in handle if line.strip()]
        for start in range(0, len(rows), 100):
            status, body = ask({"action": "add", "rows": rows[start:start + 100]})
            print(status, json.dumps(body))
            if status != 200:
                sys.exit(1)
        return
    if action == "log":
        status, body = ask({"action": "rows", "table": "log"})
        if status != 200 or not isinstance(body, dict):
            sys.exit(f"no rows: {status}")
        first = int(sys.argv[2]) if len(sys.argv) > 2 else 0
        for row in sorted(body.get("rows", []), key=lambda r: r["id"]):
            if row["id"] >= first:
                print(json.dumps(row, sort_keys=True))
        return
    if action == "rows":
        status, body = ask({"action": "rows"})
        if status != 200 or not isinstance(body, dict):
            sys.exit(f"no rows: {status}")
        batch = sys.argv[2] if len(sys.argv) > 2 else None
        for row in sorted(body.get("rows", []), key=lambda r: r["id"]):
            if batch is None or row.get("batch") == batch:
                print(json.dumps(row, sort_keys=True))
        return
    sys.exit(__doc__)


if __name__ == "__main__":
    main()
