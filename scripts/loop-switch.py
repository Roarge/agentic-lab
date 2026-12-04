#!/usr/bin/env python3
"""Stop the loop, start it again, or ask whether it is stopped.

  scripts/loop-switch.py show             whether the loop is stopped, with the reason and since when
  scripts/loop-switch.py stop <reason>    stop it, with a reason of up to 400 characters
  scripts/loop-switch.py start            start it again

The switch belongs to the control service, which refuses every decision
and every reservation while it is set (D-061). The form on the canvas of
the loop's workflow sets the same switch. This script is for when n8n does
not answer, and it writes no notice. The control service listens on the
loop network only, so every request is made from inside its container with
`docker compose exec`. Run it from the root of the repository.

A stopped loop takes no new issue. Runs that are under way go on, and
scripts/stop-all.sh ends those.
"""
import json
import subprocess
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
FETCH = (
    "const [m,b]=process.argv.slice(1);"
    "fetch('http://control-api:8091/stop',{method:m,headers:b?{'content-type':'application/json'}:{},body:b||undefined})"
    ".then(async r=>{console.log(JSON.stringify({status:r.status,body:await r.json().catch(()=>null)}))})"
    ".catch(e=>{console.log(JSON.stringify({status:0,body:null,error:String(e)}))})"
)


def call(method, body=""):
    done = subprocess.run(
        ["docker", "compose", "exec", "-T", "control", "node", "-e", FETCH, method, body],
        cwd=ROOT, capture_output=True, text=True, timeout=60,
    )
    if done.returncode != 0:
        sys.exit(f"the control service could not be asked: {done.stderr.strip()[:300]}")
    answer = json.loads(done.stdout.strip().splitlines()[-1])
    return answer["status"], answer["body"]


def say(status, body):
    """One line a person can read, and whether the answer was the expected kind."""
    if status != 200 or not isinstance(body, dict) or not isinstance(body.get("stopped"), bool):
        print(f"no usable answer: status {status}, {json.dumps(body)}")
        return None
    if body["stopped"]:
        print(f"stopped since {body.get('since')}: {body.get('reason')}")
    else:
        print("not stopped")
    return body["stopped"]


def main():
    args = sys.argv[1:]
    if args == ["show"]:
        sys.exit(0 if say(*call("GET")) is not None else 1)
    if len(args) == 2 and args[0] == "stop":
        reason = " ".join(args[1].split())
        if not 1 <= len(reason) <= 400:
            sys.exit("the reason is between 1 and 400 characters")
        sys.exit(0 if say(*call("POST", json.dumps({"reason": "Stopped by hand: " + reason}))) is True else 1)
    if args == ["start"]:
        sys.exit(0 if say(*call("DELETE")) is False else 1)
    sys.exit(__doc__)


if __name__ == "__main__":
    main()
