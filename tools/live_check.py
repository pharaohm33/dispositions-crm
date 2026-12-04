#!/usr/bin/env python3
"""SendMyBuyer live rules check: runs against the real deals through the admin API. READ ONLY.

    SMB_ADMIN_USER=you@example.com SMB_ADMIN_PASSWORD=... python3 tools/live_check.py --expect-active 17

The password is read from the environment and is never printed or written anywhere.
--expect-active N   the number of live listings on the source company profile (rule STATUS-1)
--no-pages          skip fetching each active deal's public page (rule STATUS-3)
Exit code 1 when anything fails. Python standard library only.
"""
import argparse
import json
import os
import re
import sys
import urllib.error
import urllib.request

ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), ".."))
CLOSED = ("dead", "sold")
SOURCE_NAME = re.compile(r"investor\s*-?\s*lift|win\s+it\s+now", re.I)
LINKISH = re.compile(r"https?://|www\.|investorlift|drive\.google", re.I)

failures, passes = [], []


def apps_script_url():
    m = re.search(r'APPS_SCRIPT_URL:\s*"([^"]+)"', open(os.path.join(ROOT, "config.js")).read())
    if not m:
        sys.exit("config.js has no APPS_SCRIPT_URL")
    return m.group(1)


def call(url, action, token=None, **payload):
    body = dict(payload, action=action)
    if token:
        body["token"] = token
    last = None
    for attempt in range(3):                   # Apps Script is sometimes slow or drops a long answer: try again
        try:
            req = urllib.request.Request(url, data=json.dumps(body).encode(), headers={"Content-Type": "text/plain;charset=utf-8"})
            with urllib.request.urlopen(req, timeout=120) as r:      # Apps Script answers POST with a redirect; urllib follows it
                return json.loads(r.read().decode("utf-8", "replace"))
        except Exception as e:
            last = e
    sys.exit("The backend did not answer %s after 3 tries: %s" % (action, type(last).__name__))


def deal_key(link):
    """The source deal id inside a listing link, so the same listing written two ways still counts as one."""
    m = re.search(r"/(?:buy/)?deals?/([A-Za-z0-9]{8,})", link or "")
    return m.group(1) if m else (link or "").strip().lower()


def fail(rid, msg):
    failures.append((rid, msg))


def ok(rid, msg):
    passes.append((rid, msg))


def fetch(url):
    err = 0
    for attempt in range(3):                   # a dropped connection is retried before it counts as a failure
        try:
            req = urllib.request.Request(url, headers={"User-Agent": "Mozilla/5.0 (rules check)"})
            with urllib.request.urlopen(req, timeout=45) as r:
                return r.status, r.read().decode("utf-8", "replace")
        except urllib.error.HTTPError as e:
            return e.code, ""
        except Exception as e:
            err = type(e).__name__
    return err, ""


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--expect-active", type=int)
    ap.add_argument("--no-pages", action="store_true")
    a = ap.parse_args()
    user, pw = os.environ.get("SMB_ADMIN_USER"), os.environ.get("SMB_ADMIN_PASSWORD")
    if not user or not pw:
        sys.exit("Set SMB_ADMIN_USER and SMB_ADMIN_PASSWORD in the environment.")
    url = apps_script_url()
    login = call(url, "login", username=user, password=pw)
    if not login.get("ok") or not login.get("isAdmin"):
        sys.exit("Login failed or not an admin: " + str(login.get("error", "")))
    res = call(url, "getDeals", token=login["token"])
    if not res.get("ok"):
        sys.exit("getDeals failed: " + str(res.get("error", "")))
    deals = res["deals"]
    active = [d for d in deals if str(d.get("Status", "")).strip().lower() not in CLOSED]
    code = lambda d: d.get("DealCode") or str(d.get("DealID", ""))[:8]

    # STATUS-1
    if a.expect_active is None:
        ok("STATUS-1", "%d active of %d deals (no --expect-active given, count not compared)" % (len(active), len(deals)))
    elif len(active) == a.expect_active:
        ok("STATUS-1", "%d active deals, as expected" % len(active))
    else:
        fail("STATUS-1", "%d active deals but the source profile has %d live listings" % (len(active), a.expect_active))

    # INTAKE-1
    seen, dup = {}, []
    for d in active:
        k = deal_key(d.get("SourceLink"))
        if not k:
            continue
        if k in seen:
            dup.append("%s and %s" % (code(seen[k]), code(d)))
        seen[k] = d
    fail("INTAKE-1", "duplicate active deals: " + "; ".join(dup)) if dup else ok("INTAKE-1", "no duplicate active deals")

    # INTAKE-3
    ph = [code(d) for d in active if re.search(r"not disclosed", str(d.get("Address", "")), re.I)]
    fail("INTAKE-3", "placeholder address on: " + ", ".join(ph)) if ph else ok("INTAKE-3", "no placeholder addresses on active deals")

    # LEAK-4: fields buyers can see
    leaks = []
    for d in active:
        for f in ("CompanyName", "ContactPhone", "ContactEmail"):
            if LINKISH.search(str(d.get(f, ""))):
                leaks.append("%s.%s" % (code(d), f))
        if SOURCE_NAME.search(str(d.get("Description", ""))) or re.search(r"https?://", str(d.get("Description", ""))):
            leaks.append("%s.Description" % code(d))
    fail("LEAK-4", "links or source name in: " + ", ".join(leaks[:15])) if leaks else ok("LEAK-4", "contact fields and descriptions are clean")

    # PHONE-2: the only number on an active deal is the admin's
    allowed = set(json.load(open(os.path.join(ROOT, "rules", "site_rules.json"))).get("allowed_public_phones", []))
    phone_rx = re.compile(r"(?<![\w-])(?:\+?1[\s.\-]?)?\(?(\d{3})\)?[\s.\-]?(\d{3})[\s.\-]?(\d{4})(?![\w-])")
    other = []
    for d in active:
        for field in ("ContactPhone", "Description"):
            for m in phone_rx.finditer(str(d.get(field, ""))):
                digits = "".join(m.groups())
                if digits not in allowed and digits[:3] != "555" and digits[3:6] != "555":
                    other.append("%s.%s" % (code(d), field))
    fail("PHONE-2", "a number that is not the admin's in: " + ", ".join(sorted(set(other))[:15])) if other else ok("PHONE-2", "only the admin's number on active deals")

    # CONTACT-2: company, email and names on active deals are the admin's
    cfg = json.load(open(os.path.join(ROOT, "rules", "site_rules.json")))
    ok_emails = {e.lower() for e in cfg.get("allowed_public_emails", [])}
    names = [n.lower() for n in cfg.get("forbidden_contact_names", [])]
    email_rx = re.compile(r"[\w.+-]+@[\w-]+(?:\.[\w-]+)+")
    wrong = []
    for d in active:
        if str(d.get("CompanyName", "")).strip() not in ("Suede Buffalo LLC", ""):
            wrong.append("%s.CompanyName" % code(d))
        em = str(d.get("ContactEmail", "")).strip().lower()
        if em and em not in ok_emails:
            wrong.append("%s.ContactEmail" % code(d))
        desc = str(d.get("Description", ""))
        if any(e.lower() not in ok_emails for e in email_rx.findall(desc)) or any(n in desc.lower() for n in names):
            wrong.append("%s.Description" % code(d))
    fail("CONTACT-2", "not the admin's contact info: " + ", ".join(wrong[:15])) if wrong else ok("CONTACT-2", "company, email and descriptions carry only the admin's contact info")

    # STATUS-3
    if not a.no_pages:
        bad = []

        def check(d):
            link = d.get("PublicPageUrl")
            if not link:
                return "%s has no public page" % code(d)
            status, html = fetch(link)
            if status != 200:
                return "%s page request failed: %s" % (code(d), status)
            if re.search(r"no longer available", html, re.I):
                return "%s page says no longer available" % code(d)
            if SOURCE_NAME.search(html):
                return "%s page names the source marketplace" % code(d)
            if "/photos/" not in html:
                return "%s page has no photos" % code(d)
            return None
        bad = [x for x in map(check, active) if x]      # one at a time: threaded fetches dropped connections on macOS Python
        fail("STATUS-3", "; ".join(bad[:10])) if bad else ok("STATUS-3", "all %d active pages load and look live" % len(active))

    for rid, msg in passes:
        print("PASS %-9s %s" % (rid, msg))
    for rid, msg in failures:
        print("FAIL %-9s %s" % (rid, msg))
    print("\n%d checks passed, %d failed" % (len(passes), len(failures)))
    return 1 if failures else 0


if __name__ == "__main__":
    sys.exit(main())
