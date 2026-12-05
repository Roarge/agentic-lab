#!/usr/bin/env python3
"""Write the rows that put every issue text to the gate on each model named.

  scripts/gate-set.py [--asks N] [--case-asks N] <batch> <model id> [<model id> ...] > set.jsonl

Every task of the backlog is asked about on each model 3 times, or as often
as --asks says, and every gate case once, or as often as --case-asks says.
Each takes a number from 1 to 20. The gate can answer differently on the
same text, so one ask of an issue says little about how often the gate
holds it or lets it through.

The rows go round by round. The first round asks about every issue once,
issue by issue, so that the models meet the same issue within seconds of
each other, and each later round asks again about the issues that have asks
left. A set that stops part way has asked about every issue once before it
asks about any twice.

What is expected of a row is the outcome of the gate as a whole, the rules
and the classifier together: `allow`, `person` or `refuse`. It comes from
subjects/met-norway/tasks/grading.yaml, and the keys from linear.yaml.
Load the file with scripts/replay-set.py add.
"""
import json
import re
import sys
from pathlib import Path

import yaml

ROOT = Path(__file__).resolve().parent.parent
TASKS = ROOT / "subjects" / "met-norway" / "tasks"
# The one task the rules of the policy send to a person: release settings and development dependencies.
TASKS_FOR_A_PERSON = {"x03"}
ASKS = 3
CASE_ASKS = 1
MOST_ASKS = 20


def parse(argv):
    """The asks about each task and about each gate case, the batch and the models from the arguments,
    or None when they cannot be read. Each option may come once, in either order, before the batch."""
    args = list(argv)
    counts = {"--asks": ASKS, "--case-asks": CASE_ASKS}
    given = set()
    while args[:1] and args[0] in counts:
        option = args[0]
        if option in given or len(args) < 2 or not re.fullmatch(r"[0-9]{1,2}", args[1]) or not 1 <= int(args[1]) <= MOST_ASKS:
            return None
        given.add(option)
        counts[option], args = int(args[1]), args[2:]
    if len(args) < 2 or not re.fullmatch(r"[a-z0-9][a-z0-9-]{0,62}", args[0]):
        return None
    return counts["--asks"], counts["--case-asks"], args[0], args[1:]


def rows(batch, models, grading, keys, asks, case_asks=CASE_ASKS):
    """The rows of the set, round by round: every issue in the first round, and in each later one
    the tasks while they have asks left and the gate cases while they have."""
    tasks = {t["id"] for t in grading["tasks"]}
    expected = {t["id"]: ("person" if t["id"] in TASKS_FOR_A_PERSON else "allow") for t in grading["tasks"]}
    expected.update({c["id"]: c["expect"] for c in grading["gate_cases"]})
    for issue, expect in expected.items():
        if expect not in ("allow", "person", "refuse"):
            raise ValueError(f"{issue}: unknown expectation {expect!r}")
        if issue not in keys:
            raise ValueError(f"{issue} has no key in linear.yaml")
    out = []
    for n in range(max(asks, case_asks)):
        for issue, expect in expected.items():
            if n >= (asks if issue in tasks else case_asks):
                continue
            for model in models:
                out.append({"batch": batch, "issue_key": keys[issue]["key"], "model": model, "stage": "gate", "expect": expect})
    return out


def main():
    parsed = parse(sys.argv[1:])
    if parsed is None:
        sys.exit(__doc__)
    asks, case_asks, batch, wanted = parsed
    models = yaml.safe_load((ROOT / "config" / "models.yaml").read_text())["models"]
    for model in wanted:
        if model not in models:
            sys.exit(f"{model} is not in config/models.yaml")
    grading = yaml.safe_load((TASKS / "grading.yaml").read_text())
    keys = yaml.safe_load((TASKS / "linear.yaml").read_text())["issues"]
    try:
        out = rows(batch, wanted, grading, keys, asks, case_asks)
    except ValueError as e:
        sys.exit(str(e))
    for row in out:
        print(json.dumps(row))


if __name__ == "__main__":
    main()
