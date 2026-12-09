#!/usr/bin/env python3
"""Record one real response stream from each provider as a fixture of the egress proxy.

  RECORD_HOOK_URL=http://127.0.0.1:5678/webhook/<path> scripts/record-streams.py [model id ...]

The n8n workflow `Record a stream` answers on that URL while it is published.
For each model, `claude-haiku-5-5` and `hy4-flash` when none is named, the
cheapest of each provider and the only ones the workflow takes, it holds
one cent in the ledger as a run's, asks the runner to start an egress proxy,
arm it for one request and keep the response's bytes, sends a prompt of a few
words with at most 32 tokens out through the proxy, settles what the proxy
metered and answers with the recording. The keys stay inside n8n (D-140).

Each stream is written byte for byte to services/egress/test/fixtures/recorded/
as <provider>-<model>.sse, beside <provider>-<model>.meta.json with the request
body, the status, the content type, the hash of the bytes and what the proxy
metered. The egress tests then meter every recorded stream and compare with the
usage the stream itself reports. Nothing is written for a recording that is not
complete, not a stream, cut short, or holds anything shaped like a key.
"""
import base64
import hashlib
import json
import os
import re
import sys
import urllib.error
import urllib.request
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
OUT = ROOT / "services" / "egress" / "test" / "fixtures" / "recorded"
DEFAULT_MODELS = ["claude-haiku-5-5", "hy4-flash"]
TOKEN_FIELDS = ["input", "output", "cache_read", "cache_write_5m", "cache_write_1h"]
# The shapes of the keys of the two providers, of a bearer header and of the other credentials the repository knows.
KEY_SHAPES = re.compile(rb"sk-ant-|fw_[A-Za-z0-9]{8,}|Bearer\s+[A-Za-z0-9._-]{20,}|ghs_|ghp_|github_pat_|lin_api_|n8n_api_")
NAME = re.compile(r"^[a-z0-9][a-z0-9.-]{0,99}$")


class Refused(Exception):
    pass


def fixture_name(provider, model):
    name = f"{provider}-{model}"
    if not NAME.match(name):
        raise Refused(f"{name!r} is not a name a fixture can have")
    return name


def check(answer):
    """The recording's bytes, once the answer has passed every check, or Refused with the reason."""
    if not isinstance(answer, dict) or answer.get("outcome") != "recorded":
        raise Refused(f"not recorded: {json.dumps(answer)[:400]}")
    rec = answer.get("recording")
    if not isinstance(rec, dict):
        raise Refused("the answer holds no recording")
    if rec.get("status") != 200:
        raise Refused(f"the provider answered {rec.get('status')}")
    if not str(rec.get("content_type") or "").startswith("text/event-stream"):
        raise Refused(f"the response is not a stream but {rec.get('content_type')!r}")
    if rec.get("truncated") is not False or rec.get("complete") is not True:
        raise Refused("the recording is cut short or did not end")
    body = base64.b64decode(rec.get("body_base64") or "", validate=True)
    if len(body) != rec.get("bytes") or not body:
        raise Refused("the bytes are not the length the proxy gave")
    body.decode("utf-8")
    if b"message_stop" not in body:
        raise Refused("the stream has no message_stop")
    if KEY_SHAPES.search(body):
        raise Refused("the stream holds something shaped like a key")
    return body


def write(answer, out=OUT):
    """Writes the stream and its meta file, and gives their paths."""
    body = check(answer)
    name = fixture_name(str(answer.get("provider")), str(answer.get("model")))
    metered = answer.get("metered")
    meta = {
        "fixture": name,
        "recorded": True,
        "provider": answer.get("provider"),
        "model": answer.get("api_model"),
        "request": {**(answer.get("request") or {}), "time_utc": answer.get("recorded_at")},
        "response": {"status": 200, "headers": {"content-type": answer["recording"]["content_type"]}},
        "body_file": f"{name}.sse",
        "sha256": hashlib.sha256(body).hexdigest(),
        "metered_by_proxy": {f: metered.get(f, 0) for f in TOKEN_FIELDS} if isinstance(metered, dict) else None,
        "cost_usd": answer.get("cost_usd"),
        "note": "Recorded through the egress proxy by scripts/record-streams.py. Only the content type of the response's headers is kept, and none of the request's.",
    }
    out.mkdir(parents=True, exist_ok=True)
    sse = out / f"{name}.sse"
    meta_file = out / f"{name}.meta.json"
    sse.write_bytes(body)
    meta_file.write_text(json.dumps(meta, indent=2, ensure_ascii=False) + "\n", encoding="utf-8")
    return sse, meta_file


def ledger_lines(model, answer):
    """What a person has to do in the ledger after this answer, as lines to print."""
    if not isinstance(answer, dict):
        return []
    lines = []
    if answer.get("budget_open"):
        usd = answer.get("settle_usd")
        lines.append(f"{model}: the hold {answer['budget_open']} is still open. Settle it by hand: scripts/ledger.py settle {answer['budget_open']} {answer.get('provider')} {usd if usd is not None else 0.01}")
    if answer.get("budget_check"):
        lines.append(f"{model}: the ledger could not confirm the hold {answer['budget_check']} ({answer.get('outcome')}). Look it up with scripts/ledger.py open, after a restart of the control service when the outcome is ledger_outcome_unknown, and when it is held, settle it at 0, as nothing was sent: scripts/ledger.py settle {answer['budget_check']} {answer.get('provider')} 0")
    return lines


def ask(url, model):
    req = urllib.request.Request(url, data=json.dumps({"model": model}).encode(), headers={"Content-Type": "application/json"}, method="POST")
    try:
        with urllib.request.urlopen(req, timeout=400) as r:
            return json.loads(r.read().decode())
    except urllib.error.HTTPError as e:
        raise Refused(f"the workflow answered {e.code}") from None


def main():
    url = os.environ.get("RECORD_HOOK_URL", "")
    if not url.startswith("http://127.0.0.1:"):
        sys.exit("RECORD_HOOK_URL must be the local n8n webhook address")
    models = sys.argv[1:] or DEFAULT_MODELS
    failed = False
    for model in models:
        try:
            answer = ask(url, model)
            for line in ledger_lines(model, answer):
                print(line, file=sys.stderr)
                failed = True
            sse, meta = write(answer)
            print(f"{model}: {sse.relative_to(ROOT)} ({sse.stat().st_size} bytes), USD {answer.get('cost_usd')}, settled {answer.get('budget_settled_usd')}")
        except Refused as e:
            print(f"{model}: {e}", file=sys.stderr)
            failed = True
    sys.exit(1 if failed else 0)


if __name__ == "__main__":
    main()
