#!/usr/bin/env python3
"""One-off / repair tool: makes every deal page load its photos fast (same rules as optimizePageImages in backend/Code.gs).

    python3 tools/optimize_pages.py          # rewrite the pages in place
    python3 tools/optimize_pages.py --check  # only report pages that are not optimized (exit 1 if any)

First photo: decoding=async + fetchpriority=high. Every other photo: decoding=async + loading=lazy. Each photo gets
width/height read from the file (macOS `sips`, else Pillow when installed) so the page does not jump while photos arrive.
"""
import glob
import os
import re
import struct
import subprocess
import sys

ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), ".."))
IMG = re.compile(r"<img\b[^>]*>", re.I)
FIX = '<style data-img-fix>:where(img[width][height]){height:auto}</style>'


def size_of(path):
    try:
        d = open(path, "rb").read()
        if d[:8] == b"\x89PNG\r\n\x1a\n":
            return struct.unpack(">II", d[16:24])
    except OSError:
        return None
    try:
        o = subprocess.run(["sips", "-g", "pixelWidth", "-g", "pixelHeight", path], capture_output=True, text=True).stdout
        return int(o.split("pixelWidth:")[1].split()[0]), int(o.split("pixelHeight:")[1].split()[0])
    except Exception:
        pass
    try:
        from PIL import Image
        with Image.open(path) as im:
            return im.size
    except Exception:
        return None


def optimize(html):
    seen = [0]

    def one(m):
        tag = m.group(0)
        src = re.search(r"""\ssrc=["']([^"']+)["']""", tag, re.I)
        if not src or "/photos/" not in src.group(1):
            return tag
        first = seen[0] == 0
        seen[0] += 1
        t = re.sub(r"""\s(?:loading|decoding|fetchpriority|width|height)=["'][^"']*["']""", "", tag, flags=re.I)
        sz = size_of(os.path.join(ROOT, src.group(1).lstrip("/")))
        add = ' decoding="async"' + (' fetchpriority="high"' if first else ' loading="lazy"') + (' width="%d" height="%d"' % sz if sz and sz[0] and sz[1] else "")
        return re.sub(r"\s*/?>$", lambda e: add + e.group(0).lstrip(), t)
    out = IMG.sub(one, html)
    if seen[0] and "data-img-fix" not in out and re.search(r"</head>", out, re.I):
        out = re.sub(r"</head>", FIX + "</head>", out, count=1, flags=re.I)
    return out


def main():
    check = "--check" in sys.argv
    changed = []
    for f in sorted(glob.glob(os.path.join(ROOT, "deals", "*.html"))):
        html = open(f, encoding="utf-8", errors="surrogateescape").read()
        new = optimize(html)
        if new != html:
            changed.append(os.path.basename(f))
            if not check:
                open(f, "w", encoding="utf-8", errors="surrogateescape").write(new)
    print(("%d page(s) not optimized: " if check else "%d page(s) rewritten: ") % len(changed) + ", ".join(c[:8] for c in changed))
    return 1 if (check and changed) else 0


if __name__ == "__main__":
    sys.exit(main())
