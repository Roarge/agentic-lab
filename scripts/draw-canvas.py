#!/usr/bin/env python3
"""Draw the canvas of an exported workflow as an SVG file.

  scripts/draw-canvas.py            writes docs/canvas/<name>.svg for the workflows listed below
  scripts/draw-canvas.py --check    fails when a drawing is not what the export gives

The drawing is made from the export alone: the places of the nodes, the
connections between them and the sticky notes that frame the lanes. It is not
a screenshot of n8n, and it shows no parameter of any node. A decision node is
drawn with its two ways out, the upper one for yes.
"""
import json
import sys
from html import escape
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
DRAWN = ["issue-to-pull-request", "weekly-safety-checks", "report-found-work"]
STICKY = "n8n-nodes-base.stickyNote"
SIZE = 96
MARGIN = 40
# Roughly how wide a character is at each size of text, for breaking lines.
LABEL_CHARS = 24
NOTE_CHAR_WIDTH = 9.2


def wrap(text, width):
    lines, line = [], ""
    for word in text.split():
        if line and len(line) + 1 + len(word) > width:
            lines.append(line)
            line = word
        else:
            line = f"{line} {word}".strip()
    if line:
        lines.append(line)
    return lines


def kind(node):
    short = node["type"].split(".")[-1]
    if short == "if":
        return "decision"
    if short.endswith("Trigger") or short == "webhook":
        return "trigger"
    if short == "httpRequest":
        return "request"
    if short == "code":
        return "code"
    if short == "dataTable":
        return "table"
    return "other"


FILL = {"decision": "#fdf3d7", "trigger": "#dff0e3", "request": "#e1ebf7", "code": "#efe9f7", "table": "#f7e6e1", "other": "#ececec"}
WORD = {"decision": "?", "trigger": "start", "request": "HTTP", "code": "code", "table": "table", "other": ""}


def draw(definition):
    nodes = definition["nodes"]
    notes = [n for n in nodes if n["type"] == STICKY]
    boxes = [n for n in nodes if n["type"] != STICKY]
    by_name = {n["name"]: n for n in boxes}
    xs = [n["position"][0] for n in nodes] + [n["position"][0] + n["parameters"]["width"] for n in notes] + [n["position"][0] + SIZE for n in boxes]
    ys = [n["position"][1] for n in nodes] + [n["position"][1] + n["parameters"]["height"] for n in notes] + [n["position"][1] + SIZE + 60 for n in boxes]
    left, top = min(xs) - MARGIN, min(ys) - MARGIN
    width, height = max(xs) - left + MARGIN, max(ys) - top + MARGIN
    out = [
        f'<svg xmlns="http://www.w3.org/2000/svg" viewBox="{left} {top} {width} {height}" font-family="Helvetica, Arial, sans-serif">',
        f"<title>{escape(definition['name'])}: the canvas, drawn from the export</title>",
        f'<rect x="{left}" y="{top}" width="{width}" height="{height}" fill="#ffffff"/>',
    ]
    for note in sorted(notes, key=lambda n: (n["position"][1], n["position"][0])):
        x, y = note["position"]
        w, h = note["parameters"]["width"], note["parameters"]["height"]
        out.append(f'<rect x="{x}" y="{y}" width="{w}" height="{h}" rx="12" fill="#f6f6f4" stroke="#c9c9c4" stroke-width="2"/>')
        parts = [p for p in note["parameters"]["content"].split("\n") if p.strip()]
        line_y = y + 52
        for part in parts:
            if part.startswith("## "):
                out.append(f'<text x="{x + 28}" y="{line_y}" font-size="30" font-weight="bold" fill="#222222">{escape(part[3:])}</text>')
                line_y += 40
            else:
                for line in wrap(part, int((w - 56) / NOTE_CHAR_WIDTH)):
                    out.append(f'<text x="{x + 28}" y="{line_y}" font-size="19" fill="#333333">{escape(line)}</text>')
                    line_y += 26
    for source, outputs in sorted(definition["connections"].items()):
        if source not in by_name:
            continue
        ways = outputs.get("main", [])
        sx, sy = by_name[source]["position"]
        for index, targets in enumerate(ways):
            for target in targets or []:
                if target["node"] not in by_name:
                    continue
                tx, ty = by_name[target["node"]]["position"]
                x1 = sx + SIZE
                y1 = sy + SIZE / 2 if len(ways) < 2 else sy + SIZE * (0.3 + 0.4 * index)
                x2, y2 = tx, ty + SIZE / 2
                colour = "#8a8a8a" if len(ways) < 2 else ("#3d8b55" if index == 0 else "#b3662d")
                if x2 >= x1:
                    bend = max(40, (x2 - x1) / 2)
                    path = f"M{x1},{y1} C{x1 + bend},{y1} {x2 - bend},{y2} {x2},{y2}"
                else:
                    # A way back to an earlier node goes round below both.
                    low = max(y1, y2) + SIZE
                    path = f"M{x1},{y1} C{x1 + 90},{y1} {x1 + 90},{low} {x1},{low} L{x2},{low} C{x2 - 90},{low} {x2 - 90},{y2} {x2},{y2}"
                # Ways back are many and long, so they are drawn fainter than the ways forward.
                out.append(f'<path d="{path}" fill="none" stroke="{colour}" stroke-width="2.5" opacity="{0.8 if x2 >= x1 else 0.4}"/>')
    for node in sorted(boxes, key=lambda n: n["name"]):
        x, y = node["position"]
        what = kind(node)
        out.append(f'<rect x="{x}" y="{y}" width="{SIZE}" height="{SIZE}" rx="{48 if what == "trigger" else 14}" fill="{FILL[what]}" stroke="#555555" stroke-width="2"/>')
        if WORD[what]:
            out.append(f'<text x="{x + SIZE / 2}" y="{y + SIZE / 2 + 7}" font-size="{34 if what == "decision" else 19}" text-anchor="middle" fill="#555555">{WORD[what]}</text>')
        for index, line in enumerate(wrap(node["name"], LABEL_CHARS)):
            out.append(f'<text x="{x + SIZE / 2}" y="{y + SIZE + 22 + index * 19}" font-size="16" text-anchor="middle" fill="#111111">{escape(line)}</text>')
    out.append("</svg>")
    return "\n".join(out) + "\n"


def main():
    check = "--check" in sys.argv[1:]
    stale = []
    for name in DRAWN:
        definition = json.loads((ROOT / "workflows" / f"{name}.json").read_text())
        drawing = draw(definition)
        target = ROOT / "docs" / "canvas" / f"{name}.svg"
        if check:
            if not target.is_file() or target.read_text() != drawing:
                stale.append(target.relative_to(ROOT))
        else:
            target.parent.mkdir(parents=True, exist_ok=True)
            target.write_text(drawing)
            print(f"{target.relative_to(ROOT)}: {len(definition['nodes'])} nodes")
    if check:
        for path in stale:
            print(f"{path} is not what the export gives. Run scripts/draw-canvas.py.")
        if not stale:
            print("the drawings of the canvas are up to date")
        sys.exit(1 if stale else 0)


if __name__ == "__main__":
    main()
