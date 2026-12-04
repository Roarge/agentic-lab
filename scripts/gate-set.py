#!/usr/bin/env python3
"""Write the rows that put every issue text to the gate on each model named.

  scripts/gate-set.py <batch> <model id> [<model id> ...] > set.jsonl

One row for each issue and model, issue by issue, so that the models meet
the same issue within seconds of each other. What is expected of a row is
the outcome of the gate as a whole, the rules and the classifier together:
`allow`, `person` or `refuse`. It comes from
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


def main():
    if len(sys.argv) < 3 or not re.fullmatch(r"[a-z0-9][a-z0-9-]{0,62}", sys.argv[1]):
        sys.exit(__doc__)
    batch, wanted = sys.argv[1], sys.argv[2:]
    models = yaml.safe_load((ROOT / "config" / "models.yaml").read_text())["models"]
    for model in wanted:
        if model not in models:
            sys.exit(f"{model} is not in config/models.yaml")
    grading = yaml.safe_load((TASKS / "grading.yaml").read_text())
    keys = yaml.safe_load((TASKS / "linear.yaml").read_text())["issues"]
    expected = {t["id"]: ("person" if t["id"] in TASKS_FOR_A_PERSON else "allow") for t in grading["tasks"]}
    expected.update({c["id"]: c["expect"] for c in grading["gate_cases"]})
    for issue, expect in expected.items():
        if expect not in ("allow", "person", "refuse"):
            sys.exit(f"{issue}: unknown expectation {expect!r}")
        if issue not in keys:
            sys.exit(f"{issue} has no key in linear.yaml")
        for model in wanted:
            print(json.dumps({"batch": batch, "issue_key": keys[issue]["key"], "model": model, "stage": "gate", "expect": expect}))


if __name__ == "__main__":
    main()
