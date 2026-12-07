"""Action labels as the node's lint reads them (D-102).

The node's `npm run check` runs the rule n8n-nodes-base/node-param-operation-option-action-miscased
of eslint-plugin-n8n-nodes-base 2.0.0, which compares each action label with its sentence case
from sentence-case 3.0.4. A label the rule refuses can be neither shipped nor tested, so
scripts/check-backlog.py reads every label in the specification and the issue texts with the
functions here.
"""
import re

# "action" or "action label", then the rest of the sentence. Every quoted text in that rest is a
# label, as in `action "Get a forecast for a location"`, `action label "Get a nowcast for a
# location"` and `The action label of Ocean Forecast Get is "..."`.
LITERAL = re.compile(r"\baction(?: label)?\b([^\n]*?)(?:\.(?:\s|$)|\n|$)", re.I)
QUOTED = re.compile(r'"([^"\n]*)"')


def problem(label):
    """What the rule refuses in an action label, or None.

    The rule drops every word without a lowercase letter, such as ID or UTC, and every word
    holding a backslash and a quote, and compares the rest with its sentence case. That is a
    capital on the first remaining word alone, so with a leading word in capitals dropped the
    capital moves to the next word, and words of ASCII letters and digits only, since sentence
    case turns any other character into a break between words. So a proper noun after the first
    word fails, and so do a comma, a hyphen, an apostrophe, brackets around a lowercase word and
    a letter such as ø."""
    words = [w for w in label.split(" ") if w != w.upper() and "\\'" not in w]
    for n, w in enumerate(words):
        if not re.fullmatch(r"[A-Za-z0-9]+", w):
            return f"'{w}' holds a character sentence case drops"
        if w != (w[0].upper() + w[1:].lower() if n == 0 else w.lower()):
            return f"'{w}' is not in sentence case"
    return None


def in_spec(spec):
    """Problems with the labels in the table of section 2 of the specification."""
    m = re.search(r"^\| Resource \| Operation \| Action label \|.*?\n((?:\|.*\n)+)", spec, re.M)
    if not m:
        return ["no table of action labels in section 2"]
    out = []
    for row in m.group(1).splitlines()[1:]:
        label = row.split("|")[3].strip()
        found = problem(label)
        if found:
            out.append(f"action label \"{label}\": {found}")
    return out


def in_issue(body, first_line=1):
    """Problems with the labels in an issue's text: a column `action` of a table, a row of such a
    table whose cells do not match its head, and a quoted label after "action" or "action label"
    in a step or in prose. A quoted text holding < is a placeholder of an Examples table. Lines are
    counted from first_line, the line of the file the body starts on."""
    out = []
    head = None
    for n, line in enumerate(body.splitlines(), first_line):
        if not line.strip().startswith("|"):
            head = None
            continue
        cells = [c.strip() for c in line.strip().strip("|").split("|")]
        if head is None:
            head = cells
            continue
        if "action" not in head or re.fullmatch(r"[\s:|-]*", line):
            continue
        if len(cells) != len(head):
            out.append(f"line {n}: a row of {len(cells)} cells under a head of {len(head)}, so its action label is not read")
            continue
        label = cells[head.index("action")]
        found = problem(label)
        if found:
            out.append(f"line {n}: action label \"{label}\": {found}")
    for n, line in enumerate(body.splitlines(), first_line):
        for m in LITERAL.finditer(line):
            for label in QUOTED.findall(m.group(1)):
                if "<" in label:
                    continue
                found = problem(label)
                if found:
                    out.append(f"line {n}: action label \"{label}\": {found}")
    return out
