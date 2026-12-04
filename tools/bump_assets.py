#!/usr/bin/env python3
"""Keeps the cache-busting version of app.js and config.js in index.html equal to what the files contain.

    python3 tools/bump_assets.py          # rewrite index.html when a script changed
    python3 tools/bump_assets.py --check  # only report (exit 1 when out of date)

The version is the first 8 characters of the file's SHA-256, so it changes exactly when the file does. A person never has to remember to
bump a number: forgetting would leave visitors on an old app.js talking to a newer backend. tools/rules_check.py (rule PAGE-5) fails the
push when index.html is out of date. Python standard library only.
"""
import hashlib
import os
import re
import sys

ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), ".."))
ASSETS = ("config.js", "app.js")


def asset_version(name):
    with open(os.path.join(ROOT, name), "rb") as f:
        return hashlib.sha256(f.read()).hexdigest()[:8]


def stale():
    """The assets whose ?v= in index.html is not the version of the file as it is now."""
    html = open(os.path.join(ROOT, "index.html"), encoding="utf-8").read()
    out = []
    for name in ASSETS:
        m = re.search(r'<script src="%s\?v=([^"]*)"' % re.escape(name), html)
        if not m:
            out.append((name, None, asset_version(name)))
        elif m.group(1) != asset_version(name):
            out.append((name, m.group(1), asset_version(name)))
    return out


def main():
    todo = stale()
    if "--check" in sys.argv:
        for name, have, want in todo:
            print("%s: index.html says v=%s, the file is v=%s" % (name, have, want))
        return 1 if todo else 0
    path = os.path.join(ROOT, "index.html")
    html = open(path, encoding="utf-8").read()
    for name, have, want in todo:
        if have is None:
            sys.exit("index.html has no <script src=\"%s?v=...\"> tag to update" % name)
        html = html.replace('<script src="%s?v=%s"' % (name, have), '<script src="%s?v=%s"' % (name, want))
        print("%s: v=%s -> v=%s" % (name, have, want))
    open(path, "w", encoding="utf-8").write(html)
    if not todo:
        print("index.html is already up to date")
    return 0


if __name__ == "__main__":
    sys.exit(main())
