#!/usr/bin/env python3
"""Builds docs/SendMyBuyer_Rule_Book.pdf from docs/HOW_IT_WORKS.md + rules/site_rules.json.

    python3 tools/build_docs.py

Needs Google Chrome (headless print to PDF). Python standard library only.
"""
import html
import json
import os
import re
import subprocess
import sys
import tempfile

ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), ".."))
CHROME = next((p for p in (
    "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
    "/usr/bin/google-chrome", "/usr/bin/chromium", "/usr/bin/chromium-browser") if os.path.exists(p)), None)


def inline(t):
    t = html.escape(t, quote=False)
    t = re.sub(r"`([^`]+)`", r"<code>\1</code>", t)
    t = re.sub(r"\*\*([^*]+)\*\*", r"<strong>\1</strong>", t)
    return t


def md_to_html(md):
    out, lines, i = [], md.splitlines(), 0
    in_list = None
    in_code = False

    def close_list():
        nonlocal in_list
        if in_list:
            out.append("</%s>" % in_list)
            in_list = None
    while i < len(lines):
        ln = lines[i]
        if ln.startswith("```"):
            close_list()
            if in_code:
                out.append("</pre>")
            else:
                out.append("<pre>")
            in_code = not in_code
        elif in_code:
            out.append(html.escape(ln))
        elif ln.startswith("|"):
            close_list()
            rows = []
            while i < len(lines) and lines[i].startswith("|"):
                rows.append([c.strip() for c in lines[i].strip().strip("|").split("|")])
                i += 1
            i -= 1
            head, body = rows[0], [r for r in rows[2:]]
            out.append("<table><thead><tr>" + "".join("<th>%s</th>" % inline(c) for c in head) + "</tr></thead><tbody>")
            for r in body:
                out.append("<tr>" + "".join("<td>%s</td>" % inline(c) for c in r) + "</tr>")
            out.append("</tbody></table>")
        elif re.match(r"#{1,3} ", ln):
            close_list()
            n = len(ln) - len(ln.lstrip("#"))
            out.append("<h%d>%s</h%d>" % (n, inline(ln[n:].strip()), n))
        elif re.match(r"\s*(-|\d+\.) ", ln):
            kind = "ol" if re.match(r"\s*\d+\. ", ln) else "ul"
            if in_list != kind:
                close_list()
                out.append("<%s>" % kind)
                in_list = kind
            out.append("<li>%s</li>" % inline(re.sub(r"^\s*(-|\d+\.) ", "", ln)))
        elif not ln.strip():
            close_list()
        else:
            close_list()
            out.append("<p>%s</p>" % inline(ln))
        i += 1
    close_list()
    return "\n".join(out)


def rules_html():
    rules = json.load(open(os.path.join(ROOT, "rules", "site_rules.json")))["rules"]
    out = ['<h1 class="pb">Appendix: every rule</h1>',
           "<p>Check types: <strong>offline</strong> = enforced by <code>tools/rules_check.py</code> on every push; "
           "<strong>live</strong> = enforced by <code>tools/live_check.py</code> against the real deals; "
           "<strong>process</strong> = a working rule for people and AI sessions.</p>"]
    group = None
    for r in rules:
        if r["group"] != group:
            group = r["group"]
            out.append("<h2>%s</h2>" % html.escape(group))
        out.append('<div class="rule"><div class="rh"><span class="id">%s</span> <strong>%s</strong> <span class="tag t-%s">%s</span></div>'
                   '<div>%s</div><div class="where">Enforced in: %s</div></div>' % (
                       r["id"], html.escape(r["title"]), r["check"], r["check"], html.escape(r["why"]), html.escape(r["where"])))
    return "\n".join(out)


CSS = """
@page { size: Letter; margin: 0.7in; }
body { font-family: -apple-system, 'Helvetica Neue', Arial, sans-serif; color: #221f1a; font-size: 10.5pt; line-height: 1.45; }
h1 { font-family: Georgia, serif; font-size: 20pt; margin: 0 0 6pt; color: #1b1a17; }
h2 { font-family: Georgia, serif; font-size: 14pt; margin: 18pt 0 4pt; border-bottom: 1px solid #e3ddd0; padding-bottom: 2pt; }
h3 { font-size: 11pt; margin: 12pt 0 3pt; }
code { font-family: Menlo, monospace; font-size: 9pt; background: #f1ede3; padding: 0 3pt; border-radius: 3pt; }
pre { background: #f1ede3; padding: 8pt; border-radius: 6pt; font-family: Menlo, monospace; font-size: 9pt; }
table { border-collapse: collapse; width: 100%; margin: 6pt 0; font-size: 9.5pt; }
th, td { border: 1px solid #e3ddd0; padding: 4pt 6pt; text-align: left; vertical-align: top; }
th { background: #f1ede3; }
.pb { page-break-before: always; }
.rule { border: 1px solid #e3ddd0; border-radius: 6pt; padding: 6pt 8pt; margin: 5pt 0; page-break-inside: avoid; }
.rh { margin-bottom: 2pt; } .id { font-family: Menlo, monospace; font-size: 9pt; background: #1b1a17; color: #fff; padding: 1pt 5pt; border-radius: 3pt; }
.tag { font-size: 8pt; padding: 0 5pt; border-radius: 8pt; float: right; }
.t-offline { background: #e4f0e7; color: #1e6b4a; } .t-live { background: #fdf3e2; color: #a5680f; } .t-process { background: #eee; color: #555; }
.where { color: #6c6558; font-size: 9pt; margin-top: 2pt; }
"""


def main():
    if not CHROME:
        sys.exit("Google Chrome (or Chromium) is needed to print the PDF.")
    md = open(os.path.join(ROOT, "docs", "HOW_IT_WORKS.md"), encoding="utf-8").read()
    doc = "<!DOCTYPE html><html><head><meta charset='utf-8'><title>SendMyBuyer Rule Book</title><style>%s</style></head><body>%s\n%s</body></html>" % (
        CSS, md_to_html(md), rules_html())
    out_pdf = os.path.join(ROOT, "docs", "SendMyBuyer_Rule_Book.pdf")
    with tempfile.TemporaryDirectory() as tmp:
        src = os.path.join(tmp, "book.html")
        open(src, "w", encoding="utf-8").write(doc)
        r = subprocess.run([CHROME, "--headless=new", "--disable-gpu", "--no-pdf-header-footer", "--user-data-dir=" + os.path.join(tmp, "p"),
                            "--print-to-pdf=" + out_pdf, "file://" + src], capture_output=True, text=True, timeout=120)
    if not os.path.exists(out_pdf) or os.path.getsize(out_pdf) < 5000:
        sys.exit("PDF was not produced: " + (r.stderr or "")[-300:])
    print("wrote %s (%d KB)" % (os.path.relpath(out_pdf, ROOT), os.path.getsize(out_pdf) // 1024))


if __name__ == "__main__":
    main()
