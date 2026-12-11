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
    scripts/replay-set.py drive <file> [batch]
                                           put the rows of a file to the set one at
                                           a time, each run to its end before the next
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

`drive` is for replays of a write (D-159) and of the review stage (D-157). n8n 3.4.3 takes a case of a run of the
set as finished once its execution waits at a Wait node, which a write does
while its writer works, and then starts the next case. Run as one set, the
writes after the first would find the run slots taken and stay without an
outcome. So `drive` adds one row, starts a run that holds that row alone, and
waits until the row has its outcome, or the Run log says why it has none,
before it adds the next. A replay that found no run slot is started again. A
refused budget, an execution that stopped, a row the Run log has and the set
never shows, and a row that shows nothing for 75 minutes end the drive, and so
does a set that holds a row without an outcome when the drive begins. A row of
the file whose batch, issue, model, stage and prepared change the set already
holds with an outcome is passed over, so the same command takes a drive up again. A row the
file names twice runs twice, and is passed over only as often as the set holds
it with an outcome.
"""
import http.client
import json
import os
import re
import sys
import time
import urllib.error
import urllib.request

LOOP = "66EjNNFVLlRfEk1F"
ENDED = {"completed", "error", "cancelled"}


# The address of the webhook of `Run a replay set` on this machine. Its path is as good as a key while the workflow is
# published, so no message of this script holds the address or the text of an error that may.
HOOK_URL = re.compile(r"http://127\.0\.0\.1:[0-9]{1,5}/webhook(-test)?/[A-Za-z0-9/_-]+")
# What urlopen and the reading of its answer raise when n8n does not answer, or not in JSON.
NO_ANSWER = (OSError, ValueError, http.client.HTTPException)


class NoAnswer(OSError):
    """n8n gave no answer that could be read. The text names the kind of error and never the address."""


def ask(body):
    url = os.environ.get("REPLAY_SET_HOOK_URL", "")
    if not HOOK_URL.fullmatch(url):
        sys.exit("REPLAY_SET_HOOK_URL must be the address of the webhook of Run a replay set on this machine, "
                 "http://127.0.0.1:<port>/webhook/<path>")
    request = urllib.request.Request(
        url,
        data=json.dumps(body).encode(),
        headers={"Content-Type": "application/json"},
        method="POST",
    )
    try:
        with urllib.request.urlopen(request, timeout=60) as response:
            answer = json.loads(response.read())
    except NO_ANSWER as e:
        code = f", HTTP {e.code}" if isinstance(e, urllib.error.HTTPError) else ""
        raise NoAnswer(f"n8n did not answer in a form that could be read ({type(e).__name__}{code})") from None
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
        last = latest_replay(row, log_rows)
        if last is None:
            lines.append(f"{named} has no outcome, and no replay of it is in the Run log since it was added.")
            continue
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


def latest_replay(row, log_rows):
    """The latest replay in the Run log of the issue, model and stage of a row of the set since the row was added, or None.
    A row whose stage is empty is a write, and so is a row of `When the loop fails`, which has no stage."""
    stage = row.get("stage") or "write"
    mine = [r for r in log_rows if r.get("source") == "replay" and r.get("issue_key") == row.get("issue_key")
            and r.get("model") == row.get("model") and (r.get("stage") or "write") == stage
            and str(r.get("started_at") or "") >= str(row.get("createdAt") or "")]
    return max(mine, key=lambda r: (str(r.get("started_at") or ""), r["id"])) if mine else None


# How long drive waits, in seconds, and how often it tries. A write's execution has n8n's hour, and its run slot frees
# itself 70 minutes after it was taken (D-152).
POLL_S = 20
READ_AGAIN_S = 20
READ_RETRIES = 3
LOG_EVERY = 3
AGAIN_AFTER_S = 60
MOST_TRIES = 20
ROW_LIMIT_S = 75 * 60
GRACE_READS = 3
OTHERS_LIMIT_S = 45 * 60


def key_of(row):
    # A replay of the review stage names the prepared change it applies, and several may share an issue, a model and a
    # batch (D-157). A row of another stage names none, which the set gives as an empty string once it has the column.
    return (row.get("batch"), row.get("issue_key"), row.get("model"), row.get("stage") or "write", row.get("change") or "")


def named(row):
    return f"{row.get('issue_key')} on {row.get('model')}, {row.get('batch')}" + (f", {row['change']}" if row.get("change") else "")


def drive(rows, batch, ask, sleep, now):
    """Puts each row to the set alone and waits for it, as the module's text says. Returns the exit code."""
    rows = [r for r in rows if batch is None or r.get("batch") == batch]

    def read(table=None):
        # A read asks for nothing to be done, so one that gets no answer is asked again, up to READ_RETRIES times.
        for attempt in range(READ_RETRIES + 1):
            try:
                status, body = ask({"action": "rows", **({"table": table} if table else {})})
                break
            except NO_ANSWER:
                if attempt == READ_RETRIES:
                    raise RuntimeError(f"n8n did not answer {READ_RETRIES + 1} reads of the {'Run log' if table else 'set'}, "
                                       f"{READ_AGAIN_S} seconds apart. The drive stopped, and the same command takes it up again.") from None
                sleep(READ_AGAIN_S)
        if status != 200 or not isinstance(body, dict) or not isinstance(body.get("rows"), list):
            raise RuntimeError(f"the rows of the {'Run log' if table else 'set'} could not be read: {status}")
        return body["rows"]

    def stop(text):
        print(text, file=sys.stderr)
        return 1

    ran, spent = 0, 0.0
    try:
        open_rows = [r for r in read() if not r.get("outcome")]
        if open_rows:
            return stop("The set holds rows without an outcome, which a run would take with the drive's own: "
                        + ", ".join(f"Row {r['id']} ({named(r)})" for r in open_rows) + ". Nothing was added.")
        named_so_far = {}
        for row in rows:
            # A row the file names a second time is a second run of it, so the n-th naming is passed over when the set
            # holds n rows of it with an outcome.
            nth = named_so_far[key_of(row)] = named_so_far.get(key_of(row), 0) + 1
            held = sorted((r for r in read() if key_of(r) == key_of(row) and r.get("outcome")), key=lambda r: r["id"])
            if len(held) >= nth:
                print(f"{named(row)}, has its outcome in row {held[nth - 1]['id']} of the set, passed over.")
                continue
            # Another run, such as a pass of the weekly checks, may have added rows since the last one ended.
            waited = now()
            while True:
                others = [r for r in read() if not r.get("outcome")]
                if not others:
                    break
                if now() - waited >= OTHERS_LIMIT_S:
                    return stop("Rows without an outcome stayed in the set for 45 minutes: "
                                + ", ".join(f"Row {r['id']} ({named(r)})" for r in others) + ". The drive stopped before " + named(row) + ".")
                sleep(AGAIN_AFTER_S)
            try:
                status, body = ask({"action": "add", "rows": [row]})
            except NO_ANSWER:
                return stop(f"n8n did not answer when {named(row)} was to be added, so the row may be in the set or not. "
                            "The drive stopped. Read the set with scripts/replay-set.py rows before it is taken up again.")
            if status != 200 or not isinstance(body, dict) or not isinstance(body.get("first_id"), int):
                return stop(f"{named(row)} was not added: {status} {json.dumps(body)}")
            row_id = body["first_id"]
            tries, handled, began, reads, grace = 0, 0, now(), 0, 0
            while True:
                tries += 1
                try:
                    status, body = ask({"action": "start", "workflow_id": LOOP})
                except NO_ANSWER:
                    return stop(f"n8n did not answer the start of a run for Row {row_id} of the set ({named(row)}), so the row may be running. "
                                "The drive stopped. Wait until the set or the Run log shows how the row ended before it is taken up again.")
                if status != 201:
                    return stop(f"Row {row_id} of the set ({named(row)}) was added and n8n did not start a run: {status} {json.dumps(body)}")
                again = False
                while not again:
                    sleep(POLL_S)
                    reads += 1
                    mine = next((r for r in read() if r.get("id") == row_id), None)
                    if mine is None:
                        return stop(f"Row {row_id} of the set ({named(row)}) is no longer in the set.")
                    if mine.get("outcome"):
                        ran += 1
                        spent += mine["cost_usd"] if isinstance(mine.get("cost_usd"), (int, float)) else 0
                        print(f"Row {row_id} of the set ({named(row)}): {mine['outcome']}"
                              + (f", {mine['cause']}" if mine.get("cause") else "")
                              + f", USD {mine.get('cost_usd')}, Run log row {mine.get('run_log_id')}")
                        break
                    if now() - began >= ROW_LIMIT_S:
                        return stop(f"Row {row_id} of the set ({named(row)}) has no outcome after 75 minutes and the Run log names no end. "
                                    "Look at its execution in n8n, by its status only, before the drive is taken up again.")
                    if reads % LOG_EVERY:
                        continue
                    last = latest_replay(mine, read("log"))
                    if last is None or last["id"] <= handled:
                        continue
                    cause = str(last.get("cause") or "")
                    if cause in HELD_NOTHING:
                        handled = last["id"]
                        if tries >= MOST_TRIES:
                            return stop(f"Row {row_id} of the set ({named(row)}) found no run slot {tries} times, the last in Run log row {last['id']}. "
                                        "The drive stopped, and the row stays without an outcome.")
                        print(f"Row {row_id} of the set ({named(row)}) found no run slot, {cause} in Run log row {last['id']}, and is started again.", file=sys.stderr)
                        sleep(AGAIN_AFTER_S)
                        again = True
                    elif cause.startswith("budget_") or cause == "execution_stopped":
                        return stop(f"Row {row_id} of the set ({named(row)}) ended with {cause} in Run log row {last['id']} and stays without an outcome. "
                                    "The drive stopped. The runbook says what to do on that cause.")
                    else:
                        grace += 1
                        if grace > GRACE_READS:
                            return stop(f"Row {row_id} of the set ({named(row)}) has no outcome, and its replay ended in Run log row {last['id']} "
                                        f"({last.get('outcome')}{', ' + cause if cause else ''}). The drive stopped.")
                if not again:
                    break
        print(f"{ran} rows ran in this drive, for USD {spent:.4f} together, writers and reviews.")
        return 0
    except RuntimeError as e:
        return stop(str(e))


def run_id(argv):
    if len(argv) != 3 or not re.fullmatch(r"[A-Za-z0-9_-]{1,64}", argv[2]):
        sys.exit(__doc__)
    return argv[2]


def main():
    try:
        command()
    except NoAnswer as e:
        sys.exit(str(e))


def command():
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
    if action == "drive":
        if len(sys.argv) not in (3, 4):
            sys.exit(__doc__)
        with open(sys.argv[2]) as handle:
            rows = [json.loads(line) for line in handle if line.strip()]
        sys.exit(drive(rows, sys.argv[3] if len(sys.argv) == 4 else None, ask, time.sleep, time.monotonic))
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
