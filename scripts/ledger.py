#!/usr/bin/env python3
"""Read the budget ledger and enter into it by hand.

  scripts/ledger.py show                          what is spent, held and free at each provider, in total and this month
  scripts/ledger.py open                          the reservations that are still held
  scripts/ledger.py settle <ref> <provider> <usd> count a spend, with or without a reservation
  scripts/ledger.py ack <provider>                say that a crossed notice line has been passed on
  scripts/ledger.py slots                         the run slots that are held, and until when (D-152)
  scripts/ledger.py release-slot <holder>         give back the run slot of an execution that holds it no longer

The ledger belongs to the control service, which listens on the loop
network only, so every request is made from inside its container with
`docker compose exec`. Run it from the root of the repository.

`settle` is how spend from before the ledger existed is entered, under a
ref that says what it is, and how a reservation that a broken execution
left held is closed, at the amount held. A settled amount is never
lowered, so check the figure first.

`release-slot` gives back a run slot that an execution which stopped could not
give back itself, so that the loop need not wait for the lease to run out. The
holder is as `slots` lists it, such as e645-20261204T074610. Check first that
the execution has ended.
"""
import json
import re
import subprocess
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
FETCH = (
    "const [m,p,b]=process.argv.slice(1);"
    "fetch('http://control-api:8091'+p,{method:m,headers:b?{'content-type':'application/json'}:{},body:b||undefined})"
    ".then(async r=>{console.log(JSON.stringify({status:r.status,body:await r.json().catch(()=>null)}))})"
    ".catch(e=>{console.log(JSON.stringify({status:0,body:null,error:String(e)}))})"
)


def call(method, path, body=""):
    done = subprocess.run(
        ["docker", "compose", "exec", "-T", "control", "node", "-e", FETCH, method, path, body],
        cwd=ROOT, capture_output=True, text=True, timeout=60,
    )
    if done.returncode != 0:
        sys.exit(f"the control service could not be asked: {done.stderr.strip()[:300]}")
    answer = json.loads(done.stdout.strip().splitlines()[-1])
    return answer["status"], answer["body"]


def main():
    args = sys.argv[1:]
    if args == ["show"] or args == ["open"]:
        status, body = call("GET", "/ledger")
        if status != 200:
            sys.exit(f"status {status}: {json.dumps(body)}")
        if args == ["open"]:
            for held in body.get("reservations", []):
                print(f"{held['since']}  {held['provider']:<10} {held['usd']:>10}  {held['ref']}")
            listed = len(body.get("reservations", []))
            held = sum(p["open_reservations"] for p in body["providers"].values())
            # The ledger lists the oldest first and not more than a hundred.
            print(f"{held} held" + ("" if listed == held else f", of which {listed} are listed"))
            return
        if body.get("stale"):
            print("stale: the last write's outcome is not known, and these are the figures from before it")
        # A control service from before the latest time was kept answers without it.
        journal = body.get("journal", {})
        if journal.get("clock_behind"):
            print(
                f"reservations are refused: the clock is more than an hour behind the latest time in the journal, "
                f"{journal.get('latest_at')}. This lifts by itself once the clock has caught up"
            )
        for name, p in sorted(body["providers"].items()):
            notice = "not crossed"
            if p["notice_crossed"]:
                notice = "crossed " + str(p["notice_crossed_at"]) + (", acknowledged" if p["notice_acknowledged"] else ", NOT acknowledged")
            print(
                f"{name}: spent {p['spent_usd']} of {p['budget_usd']}, held {p['reserved_usd']} in {p['open_reservations']}, "
                f"free {p.get('total_free_usd', p['free_usd'])} below the stop line at {p['stop_line_usd']}. Notice line {p['notice_line_usd']}: {notice}"
            )
            # A control service from before the month's budget answers without it.
            m = p.get("month")
            if m:
                reached = ", notice line reached" if m["notice_line_reached"] else ""
                print(
                    f"  {m['month']} (UTC): spent {m['spent_usd']} of {m['budget_usd']}, held {m['reserved_usd']}, "
                    f"free {m['free_usd']} below the month's stop line at {m['stop_line_usd']}{reached}. "
                    f"A reservation may hold {p['free_usd']}"
                )
        return
    if len(args) == 4 and args[0] == "settle":
        ref, provider, usd = args[1:]
        if not re.fullmatch(r"[A-Za-z0-9][A-Za-z0-9._:-]{0,63}", ref):
            sys.exit("the ref is not in the form the ledger takes")
        if not re.fullmatch(r"[a-z][a-z0-9-]{0,31}", provider):
            sys.exit("the provider is not in the expected form")
        # The amount goes into the body as it was typed, so the ledger reads the digits that were meant.
        # The ledger takes no amount above 100,000.
        if not re.fullmatch(r"(0|[1-9][0-9]{0,4})(\.[0-9]{1,9})?|100000(\.0{1,9})?", usd):
            sys.exit("the amount is a plain decimal number of dollars, at most 100000, with at most nine decimals")
        body = '{"ref":' + json.dumps(ref) + ',"provider":' + json.dumps(provider) + ',"usd":' + usd + ',"source":"by_hand"}'
        status, answer = call("POST", "/ledger/settle", body)
        print(status, json.dumps(answer))
        sys.exit(0 if status == 200 else 1)
    if args == ["slots"]:
        status, body = call("GET", "/slots")
        if status != 200:
            sys.exit(f"status {status}: {json.dumps(body)}")
        held = body.get("held", [])
        # The claim of a hand-back holds no slot (D-154), so it is named apart and not counted as one.
        slots = [lease for lease in held if lease.get("slot") is not False]
        claims = len(held) - len(slots)
        also = f", and {claims} claim(s) of a hand-back without a slot" if claims else ""
        print(f"{len(slots)} of {body['limit']} run slots held{also}, a lease lasts {body['lease_minutes']} minutes, file {body['state']}")
        if body["state"] == "unreadable":
            print("no slot is given until a person has looked at slots.json in the control service's data directory, as the runbook says")
        elif body["state"] == "unwritable":
            print("no slot is given until the control service restarts, since its file of slots could not be written")
        for lease in held:
            claim = (" claimed" if lease["claimed"] else "") + (" no slot" if lease.get("slot") is False else "")
            print(f"{lease['since']}  until {lease['expires_at']}  {lease['holder']}  {lease['issue_key']}{claim}  {lease['stage']} {lease['source']}")
        return
    if len(args) == 2 and args[0] == "release-slot":
        if not re.fullmatch(r"e[1-9][0-9]{0,19}-[0-9]{8}T[0-9]{6}", args[1]):
            sys.exit("the holder is not in the form scripts/ledger.py slots lists, such as e645-20261204T074610")
        status, answer = call("POST", "/slots/release", json.dumps({"holder": args[1]}))
        print(status, json.dumps(answer))
        # A release the file did not take holds again after a restart, until the lease runs out.
        sys.exit(0 if status == 200 and answer.get("written") is True else 1)
    if len(args) == 2 and args[0] == "ack":
        if not re.fullmatch(r"[a-z][a-z0-9-]{0,31}", args[1]):
            sys.exit("the provider is not in the expected form")
        status, answer = call("POST", "/ledger/notice/ack", json.dumps({"provider": args[1]}))
        print(status, json.dumps(answer))
        sys.exit(0 if status == 200 else 1)
    sys.exit(__doc__)


if __name__ == "__main__":
    main()
