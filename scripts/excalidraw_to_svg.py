"""Render docs/flow.excalidraw (rectangles, text, straight arrows) to a clean SVG.

Usage: python3 scripts/excalidraw_to_svg.py docs/flow.excalidraw docs/flow.svg
Rerun after editing the diagram; the hand-drawn look is not reproduced.
"""
import json
import sys
from html import escape

src, dst = sys.argv[1], sys.argv[2]
doc = json.load(open(src))
els = [e for e in doc["elements"] if not e.get("isDeleted")]
by_id = {e["id"]: e for e in els}

PAD = 20
max_x = max(e["x"] + e["width"] for e in els) + PAD
max_y = max(e["y"] + e["height"] for e in els) + PAD
SANS = "Segoe UI, Helvetica Neue, Helvetica, Arial, sans-serif"
MONO = "SFMono-Regular, Menlo, Consolas, monospace"

out = [
    f'<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 {max_x:.0f} {max_y:.0f}" '
    f'width="{max_x:.0f}" height="{max_y:.0f}">',
    '<defs><marker id="ah" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="7" markerHeight="7" '
    'orient="auto-start-reverse"><path d="M0,0 L10,5 L0,10 z" fill="context-stroke"/></marker></defs>',
    f'<rect width="100%" height="100%" fill="{doc.get("appState", {}).get("viewBackgroundColor", "#ffffff")}"/>',
]


def dash(e):
    return ' stroke-dasharray="8 6"' if e.get("strokeStyle") == "dashed" else ""


def text_block(e, cx=None, cy=None):
    lines = e["text"].split("\n")
    size = e["fontSize"]
    left = e.get("textAlign") == "left"
    container = by_id.get(e.get("containerId"))
    in_box = container is not None and container["type"] == "rectangle"
    mono = left and in_box
    if mono:
        size = min(size, 16)
    lh = size * 1.25
    color = e.get("strokeColor", "#1e1e1e")
    if left:
        x, anchor = e["x"], "start"
    else:
        x, anchor = (cx if cx is not None else e["x"] + e["width"] / 2), "middle"
    if cy is not None:
        top = cy - len(lines) * lh / 2
    else:
        top = e["y"]
    family = MONO if mono else SANS
    parts = [f'<text x="{x:.1f}" font-family="{family}" font-size="{size}" fill="{color}" '
             f'text-anchor="{anchor}" xml:space="preserve">']
    for i, line in enumerate(lines):
        baseline = top + lh * i + size * 0.95
        parts.append(f'<tspan x="{x:.1f}" y="{baseline:.1f}">{escape(line)}</tspan>')
    parts.append("</text>")
    return "".join(parts)


for e in els:
    t = e["type"]
    op = e.get("opacity", 100) / 100
    op_attr = f' opacity="{op}"' if op < 1 else ""
    if t == "rectangle":
        r = 12 if e.get("roundness") else 0
        fill = e.get("backgroundColor", "transparent")
        fill = "none" if fill == "transparent" else fill
        out.append(
            f'<rect x="{e["x"]}" y="{e["y"]}" width="{e["width"]}" height="{e["height"]}" rx="{r}" '
            f'fill="{fill}" stroke="{e["strokeColor"]}" stroke-width="{e["strokeWidth"]}"{dash(e)}{op_attr}/>'
        )
    elif t == "arrow":
        pts = " ".join(f'{e["x"] + px:.1f},{e["y"] + py:.1f}' for px, py in e["points"])
        start = ' marker-start="url(#ah)"' if e.get("startArrowhead") else ""
        end = ' marker-end="url(#ah)"' if e.get("endArrowhead") else ""
        out.append(
            f'<polyline points="{pts}" fill="none" stroke="{e["strokeColor"]}" '
            f'stroke-width="{e["strokeWidth"]}"{dash(e)}{start}{end}{op_attr}/>'
        )
    elif t == "text":
        container = by_id.get(e.get("containerId"))
        if container is None:
            out.append(text_block(e))
        elif container["type"] == "arrow":
            cx, cy = e["x"] + e["width"] / 2, e["y"] + e["height"] / 2
            w, h = e["width"] * 0.95 + 12, e["height"] + 6
            out.append(f'<rect x="{cx - w / 2:.1f}" y="{cy - h / 2:.1f}" width="{w:.1f}" height="{h:.1f}" '
                       f'rx="4" fill="#ffffff"/>')
            out.append(text_block(e, cx=cx, cy=cy))
        else:
            cx = container["x"] + container["width"] / 2
            cy = container["y"] + container["height"] / 2
            out.append(text_block(e, cx=cx, cy=cy))
    else:
        raise SystemExit(f"unsupported element type: {t}")

out.append("</svg>")
open(dst, "w").write("\n".join(out) + "\n")
print(f"wrote {dst}: {len(els)} elements, {max_x:.0f}x{max_y:.0f}")
