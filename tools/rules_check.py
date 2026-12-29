#!/usr/bin/env python3
"""SendMyBuyer rules harness (offline). Run before every commit and on every push (GitHub Actions).

    python3 tools/rules_check.py            # all offline rules
    python3 tools/rules_check.py -v         # also list passing checks

Reads rules/site_rules.json. Every rule marked "offline" must have a check below, and every check must
belong to a rule in the file (the drift test at the end), so the rule book and the harness cannot
silently disagree. Python standard library only. Exit code 1 when anything fails.
"""
import json
import os
import re
import shutil
import subprocess
import sys
import tempfile

ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), ".."))
RULES = json.load(open(os.path.join(ROOT, "rules", "site_rules.json")))["rules"]
VERBOSE = "-v" in sys.argv

failures = []   # (rule id, message)
warnings = []   # things worth a look that do not fail the run
passes = []     # (rule id, message)
CHECKS = {}     # rule id -> function


def rule(rule_id):
    def deco(fn):
        CHECKS[rule_id] = fn
        return fn
    return deco


def read(path):
    with open(os.path.join(ROOT, path), encoding="utf-8", errors="replace") as f:
        return f.read()


def deal_pages():
    d = os.path.join(ROOT, "deals")
    return sorted(f for f in os.listdir(d) if f.endswith(".html"))


def fail(rid, msg):
    failures.append((rid, msg))


def ok(rid, msg):
    passes.append((rid, msg))


# Names that must never appear in a public page. Built from pieces so this file does not trip its own check.
SOURCE_NAME = re.compile(r"investor\s*-?\s*lift|win\s+it\s+now", re.I)
SOURCE_LINK = re.compile(r"investorlift\.com|images\.investorlift|docs\.google\.com/(?:document|spreadsheets|presentation)|drive\.google\.com/(?:file|open|drive/u)", re.I)   # our own pictures folder (drive.google.com/drive/folders/...) is allowed


@rule("LEAK-1")
def leak_names():
    files = ["index.html", "privacy/index.html", "terms/index.html"] + ["deals/" + f for f in deal_pages()]
    bad = [f for f in files if SOURCE_NAME.search(read(f))]
    if bad:
        fail("LEAK-1", "source marketplace named in public file(s): " + ", ".join(bad[:8]))
    else:
        ok("LEAK-1", "%d public files checked" % len(files))


@rule("LEAK-2")
def leak_links():
    bad = []
    more_photos = re.compile(r"<a[^>]*class=\"more-photos\"[^>]*>.*?</a>", re.I | re.S)
    for f in deal_pages():
        if SOURCE_LINK.search(more_photos.sub("", read("deals/" + f))):
            bad.append(f)
    if bad:
        fail("LEAK-2", "source or Drive link in deal page(s): " + ", ".join(bad[:8]))
    else:
        ok("LEAK-2", "%d deal pages have no source/Drive links" % len(deal_pages()))


@rule("LEAK-3")
def backend_scrubs():
    code = read("backend/Code.gs")
    miss = [n for n in ("function scrubSource(", "function cleanContactField(", "function resolveDealContactInfo(") if n not in code]

    def body(fn):
        m = re.search(r"function " + fn + r"\(.*?\n\}\n", code, re.S)
        return m.group(0) if m else ""
    if "cleanContactField(" not in body("resolveDealContactInfo"):
        miss.append("resolveDealContactInfo does not call cleanContactField")
    create, edit = body("adminAddDeal"), body("adminUpdateDeal")
    if "scrubSource(" not in create:
        miss.append("adminAddDeal does not call scrubSource")
    if "resolveDealContactInfo(" not in create:
        miss.append("adminAddDeal does not call resolveDealContactInfo")
    if "scrubSource(" not in edit or "cleanContactField(" not in edit:
        miss.append("adminUpdateDeal must call scrubSource and cleanContactField")
    if miss:
        fail("LEAK-3", "; ".join(miss))
    else:
        ok("LEAK-3", "scrub helpers present and applied on create and edit")


@rule("LEAK-5")
def buyer_numbers_admin_only():
    code = read("backend/Code.gs")
    miss = []
    cols = re.search(r"const DEAL_COLUMNS = \[.*?\];", code, re.S)
    if not cols or "'BuyerNumbers'" not in cols.group(0):
        miss.append("BuyerNumbers is not a Deals column")
    sec = re.search(r"function applyAddressSecrecy\(.*?\n\}\n", code, re.S)
    if not sec or "delete copy.BuyerNumbers" not in sec.group(0):
        miss.append("applyAddressSecrecy does not delete BuyerNumbers")
    page = re.search(r"function generateDealPageHtml\(.*?\n\}\n", code, re.S)
    if page and "BuyerNumbers" in page.group(0):
        miss.append("generateDealPageHtml reads BuyerNumbers")
    leaked = [f for f in deal_pages() if re.search(r"flippers want|landlords want|Exit risk", read("deals/" + f))]
    if leaked:
        miss.append("buyer-profit words in public deal page(s): " + ", ".join(leaked[:8]))
    if miss:
        fail("LEAK-5", "; ".join(miss))
    else:
        ok("LEAK-5", "BuyerNumbers is stripped for non-admins and absent from the %d public deal pages" % len(deal_pages()))


@rule("PHOTO-1")
def photo_numbering():
    bad = []
    n = 0
    for f in deal_pages():
        did = f[:-5]
        pdir = os.path.join(ROOT, "deals", did, "photos")
        if not os.path.isdir(pdir):
            continue
        names = os.listdir(pdir)
        nums = []
        for name in names:
            m = re.fullmatch(r"(\d+)\.(jpe?g|png|webp|gif)", name, re.I)
            if not m:
                bad.append("%s: odd file name %r" % (did[:8], name))
            else:
                nums.append(int(m.group(1)))
        nums.sort()
        n += 1
        if len(nums) != len(set(nums)):
            bad.append("%s: duplicate photo numbers" % did[:8])
        elif nums and nums[0] != 1:
            bad.append("%s: photos do not start at 1 (%s)" % (did[:8], nums[:6]))
        elif nums and nums != list(range(1, nums[-1] + 1)):
            warnings.append("PHOTO-1  %s: photo number(s) %s missing; order is still correct" % (did[:8], sorted(set(range(1, nums[-1] + 1)) - set(nums))))
        if len(nums) > 24:
            bad.append("%s: %d photos (max 24)" % (did[:8], len(nums)))
    if bad:
        fail("PHOTO-1", "; ".join(bad[:8]))
    else:
        ok("PHOTO-1", "%d photo folders are numbered 1..N" % n)


@rule("PHOTO-2")
def photo_refs():
    bad = []
    for f in deal_pages():
        did = f[:-5]
        html = read("deals/" + f)
        refs = set(re.findall(r"photos/(\d+\.[A-Za-z]+)", html))
        pdir = os.path.join(ROOT, "deals", did, "photos")
        have = set(os.listdir(pdir)) if os.path.isdir(pdir) else set()
        missing = sorted(r for r in refs if r not in have)
        if missing:
            bad.append("%s uses missing %s" % (did[:8], missing[:3]))
        closed = "no longer available" in html.lower()
        if not closed and not have:
            bad.append("%s is a live-looking page with no photos" % did[:8])
    if bad:
        fail("PHOTO-2", "; ".join(bad[:8]))
    else:
        ok("PHOTO-2", "every referenced photo exists")


@rule("PHOTO-3")
def photo_sort_numeric():
    code = read("backend/Code.gs")
    m = re.search(r"function collectDealPhotosFromDrive\(.*?\n\}\n", code, re.S)
    if m and "allFiles.sort(" in m.group(0) and re.search(r"parseInt|Number\(|match\(/\\d", m.group(0)):
        ok("PHOTO-3", "numeric sort present")
    else:
        fail("PHOTO-3", "collectDealPhotosFromDrive no longer sorts photos by the number in the file name")


@rule("STATUS-2")
def closed_not_synced():
    code = read("backend/Code.gs")
    m = re.search(r"function adminSyncDealPricing\(.*?\n\}\n", code, re.S)
    if m and "'Dead'" in m.group(0) and "'Sold'" in m.group(0):
        ok("STATUS-2", "pricing sync skips Dead and Sold")
    else:
        fail("STATUS-2", "adminSyncDealPricing must refuse Dead and Sold deals")


@rule("STATUS-4")
def blocked_page_not_live():
    code = read("backend/Code.gs")
    bad = [n for n in ("checkSourceLinkDead", "checkSourceLinkPrice") if not re.search(r"function %s\(.*?code === 202.*?code !== 200.*?\n\}\n" % n, code, re.S)]
    if bad:
        fail("STATUS-4", "%s must treat a blocked (202) or non-200 source page as not checked" % ", ".join(bad))
    else:
        ok("STATUS-4", "a blocked source page is never counted as live")


@rule("PRICE-1")
def price_and_page_together():
    code = read("backend/Code.gs")
    m = re.search(r"function adminApplyPrice\(.*?\n\}\n", code, re.S)
    body = m.group(0) if m else ""
    if body and 0 < body.find("publishDealPageToGithub(") < body.find("'Price')).setValue("):
        ok("PRICE-1", "the public page is updated before the price")
    else:
        fail("PRICE-1", "adminApplyPrice must publish the page before it writes the price")


@rule("PAGE-1")
def mobile_ready():
    bad = []
    for f in ["index.html"] + ["deals/" + p for p in deal_pages()]:
        if 'name="viewport"' not in read(f):
            bad.append(f)
    idx = read("index.html")
    if not re.search(r"header\.top\s*\{[^}]*position:\s*sticky", idx) and not re.search(r"header\.top \{ position: sticky", idx):
        bad.append("index.html header is not sticky")
    if "white-space: nowrap" not in idx:
        bad.append("index.html header buttons may wrap")
    if bad:
        fail("PAGE-1", "; ".join(bad[:8]))
    else:
        ok("PAGE-1", "viewport tag on every page, header sticky")


@rule("PAGE-2")
def footer_owner():
    if "owned and operated by Suede Buffalo LLC" in read("index.html"):
        ok("PAGE-2", "footer present")
    else:
        fail("PAGE-2", "index.html footer must say the site is owned and operated by Suede Buffalo LLC")


@rule("PAGE-3")
def model_fallback():
    code = read("backend/Code.gs")
    if "function callDeepSeekForPage(" in code and "function callClaudeForPage(" in code and "function generatePageModelHtml(" in code:
        ok("PAGE-3", "Claude then DeepSeek fallback present")
    else:
        fail("PAGE-3", "page generation lost its Claude -> DeepSeek fallback")


PHONE_RX = re.compile(r"(?<![\w-])(?:\+?1[\s.\-]?)?\(?(\d{3})\)?[\s.\-]?(\d{3})[\s.\-]?(\d{4})(?![\w-])")
# A page's parcel number row is often 10 bare digits: it is not a phone number (PHONE-1).
PARCEL_ROW_RX = re.compile(r"<th>\s*(?:Parcel ID|APN)\s*</th>\s*<td>[\d.\- ]*</td>")


@rule("LEAK-6")
def comps_admin_only():
    code = read("backend/Code.gs")
    miss = []
    cols = re.search(r"const DEAL_COLUMNS = \[.*?\];", code, re.S)
    for c in ("CompsData", "CompsAt"):
        if not cols or "'" + c + "'" not in cols.group(0):
            miss.append(c + " is not a Deals column")
    sec = re.search(r"function applyAddressSecrecy\(.*?\n\}\n", code, re.S)
    for c in ("CompsData", "CompsAt"):
        if not sec or "delete copy." + c not in sec.group(0):
            miss.append("applyAddressSecrecy does not delete " + c)
    page = re.search(r"function generateDealPageHtml\(.*?\n\}\n", code, re.S)
    if page and re.search(r"CompsData|CompsAt", page.group(0)):
        miss.append("generateDealPageHtml reads the comps record")
    leaked = [f for f in deal_pages() if re.search(r"CompsData|CompsAt|\"comps\":\s*\[|\"ppsf\"", read("deals/" + f), re.I)]
    if leaked:
        miss.append("comps data in public deal page(s): " + ", ".join(leaked[:8]))
    if miss:
        fail("LEAK-6", "; ".join(miss))
    else:
        ok("LEAK-6", "the comps record is stripped for non-admins and absent from the %d public deal pages" % len(deal_pages()))


@rule("PHONE-1")
def only_admin_phone():
    allowed = set(json.load(open(os.path.join(ROOT, "rules", "site_rules.json"))).get("allowed_public_phones", []))
    bad = []
    files = ["index.html", "privacy/index.html", "terms/index.html"] + ["deals/" + f for f in deal_pages()]
    for f in files:
        text = PARCEL_ROW_RX.sub("", re.sub(r"<script.*?</script>|<style.*?</style>", "", read(f), flags=re.S))
        for m in PHONE_RX.finditer(text):
            digits = "".join(m.groups())
            if digits in allowed or digits[:3] == "555" or digits[3:6] == "555":      # the admin's number, or an obvious placeholder like 555-123-4567
                continue
            bad.append("%s has %s" % (f, m.group(0).strip()))
    if bad:
        fail("PHONE-1", "a number that is not the admin's: " + "; ".join(bad[:6]))
    else:
        ok("PHONE-1", "only the admin's number appears in %d public files" % len(files))


@rule("PHONE-3")
def rep_page_contact():
    js, code = read("rep-link.js"), read("backend/Code.gs")
    missing = []
    if "no longer active" not in js.lower():
        missing.append("rep-link.js lost its 'no longer active' notice")
    if not re.search(r"phone", js, re.I):
        missing.append("rep-link.js no longer swaps in the rep's phone")
    m = re.search(r"function publicGetRepPage\(.*?\n\}\n", code, re.S)
    if not m or "'Phone'" not in m.group(0):
        missing.append("publicGetRepPage must return the rep page's own Phone")
    if missing:
        fail("PHONE-3", "; ".join(missing))
    else:
        ok("PHONE-3", "rep link swaps in the rep's own contact; inactive pages show a notice")


EMAIL_RX = re.compile(r"[\w.+-]+@[\w-]+(?:\.[\w-]+)+")


@rule("CONTACT-1")
def only_admin_contact():
    cfg = json.load(open(os.path.join(ROOT, "rules", "site_rules.json")))
    emails = {e.lower() for e in cfg.get("allowed_public_emails", [])}
    names = [n.lower() for n in cfg.get("forbidden_contact_names", [])]
    bad = []
    for f in ["privacy/index.html", "terms/index.html"] + ["deals/" + p for p in deal_pages()]:
        text = re.sub(r"<script.*?</script>|<style.*?</style>", "", read(f), flags=re.S)
        for m in EMAIL_RX.findall(text):
            if m.lower() not in emails and not m.lower().endswith("@example.com"):
                bad.append("%s has email %s" % (f, m))
        low = text.lower()
        for n in names:
            if n in low:
                bad.append("%s names %r" % (f, n))
    if bad:
        fail("CONTACT-1", "; ".join(bad[:6]))
    else:
        ok("CONTACT-1", "only the admin's email, no source-poster names")


@rule("PAGE-4")
def photos_load_fast():
    code = read("backend/Code.gs")
    bad = []
    m = re.search(r"function publishDealPageToGithub\(.*?\n\}\n", code, re.S)
    if "function optimizePageImages(" not in code or not m or "optimizePageImages(" not in m.group(0):
        bad.append("publishDealPageToGithub no longer calls optimizePageImages")
    no_size = 0
    n = 0
    for f in deal_pages():
        html = read("deals/" + f)
        photos = [t for t in re.findall(r"<img\b[^>]*>", html, re.I) if "/photos/" in t]
        if not photos:
            continue
        n += 1
        if "fetchpriority=\"high\"" not in photos[0] or "loading=" in photos[0]:
            bad.append("%s: first photo must load at once with high priority" % f[:8])
        if any("loading=\"lazy\"" not in t for t in photos[1:]):
            bad.append("%s: a photo after the first is not lazy" % f[:8])
        if any("width=" not in t or "height=" not in t for t in photos):
            no_size += 1
    if no_size:
        warnings.append("PAGE-4  %d page(s) have photos without width/height (run python3 tools/optimize_pages.py)" % no_size)
    if bad:
        fail("PAGE-4", "; ".join(bad[:6]))
    else:
        ok("PAGE-4", "%d photo pages: first photo eager, the rest lazy" % n)


SECRET_PATTERNS = [
    ("GitHub token", re.compile(r"\bgh[pousr]_[A-Za-z0-9]{30,}\b|\bgithub_pat_[A-Za-z0-9_]{30,}\b")),
    ("Anthropic/OpenAI style key", re.compile(r"\bsk-(?:ant-)?[A-Za-z0-9_\-]{30,}\b")),
    ("Google API key", re.compile(r"\bAIza[0-9A-Za-z_\-]{35}\b")),
    ("private key", re.compile(r"-----BEGIN (?:RSA |EC |OPENSSH )?PRIVATE KEY-----")),
    ("Slack token", re.compile(r"\bxox[abprs]-[A-Za-z0-9-]{10,}\b")),
]
TEXT_EXT = (".html", ".js", ".gs", ".json", ".md", ".txt", ".py", ".yml", ".yaml", ".css", ".jxa")


def repo_text_files():
    for base, dirs, files in os.walk(ROOT):
        dirs[:] = [d for d in dirs if d not in (".git", "photos", "node_modules")]
        for name in files:
            if name.endswith(TEXT_EXT):
                yield os.path.relpath(os.path.join(base, name), ROOT)


@rule("SEC-1")
def no_secrets():
    hits = []
    for rel in repo_text_files():
        text = read(rel)
        for label, pat in SECRET_PATTERNS:
            if pat.search(text):
                hits.append("%s in %s" % (label, rel))
    if hits:
        fail("SEC-1", "; ".join(hits[:8]))
    else:
        ok("SEC-1", "no tokens or keys found")


@rule("SEC-2")
def no_admin_password():
    hits = []
    pat = re.compile(r"(SMS_ADMIN_PASSWORD|smb_pass(?:word)?|admin[_ ]?password)\s*[:=]\s*[\"'][^\"'\s{]{4,}[\"']", re.I)
    for rel in repo_text_files():
        if rel.startswith("tools/rules_check.py"):
            continue
        if pat.search(read(rel)):
            hits.append(rel)
    if hits:
        fail("SEC-2", "password-looking assignment in " + ", ".join(hits[:6]))
    else:
        ok("SEC-2", "no password assignments")


@rule("SEC-3")
def js_parses():
    node = shutil.which("node")
    if not node:
        ok("SEC-3", "skipped: node is not installed here (GitHub Actions has it)")
        return
    bad = []
    tmp = tempfile.mkdtemp()
    try:
        for rel in ("app.js", "rep-link.js", "config.js", "backend/Code.gs"):
            if not os.path.exists(os.path.join(ROOT, rel)):
                continue
            src = os.path.join(tmp, os.path.basename(rel).replace(".gs", ".js"))
            shutil.copy(os.path.join(ROOT, rel), src)
            r = subprocess.run([node, "--check", src], capture_output=True, text=True)
            if r.returncode != 0:
                bad.append("%s: %s" % (rel, (r.stderr or "").strip().splitlines()[-1:][:1]))
    finally:
        shutil.rmtree(tmp, ignore_errors=True)
    if bad:
        fail("SEC-3", "; ".join(map(str, bad)))
    else:
        ok("SEC-3", "app.js, rep-link.js, config.js and Code.gs parse")


@rule("SEC-4")
def signup_not_admin():
    code = read("backend/Code.gs")
    m = re.search(r"function publicSignup\(.*?\n\}\n", code, re.S)
    if m and "'IsAdmin': false" in m.group(0):
        ok("SEC-4", "publicSignup hard-codes IsAdmin false")
    else:
        fail("SEC-4", "publicSignup must set 'IsAdmin': false")


@rule("SEC-5")
def session_checks_sheet():
    code = read("backend/Code.gs")
    problems = []
    for fn in ("withSession", "withAdminSession"):
        m = re.search(r"function %s\(.*?\n\}\n" % fn, code, re.S)
        if not m or "liveSession(body)" not in m.group(0):
            problems.append("%s must use liveSession(body)" % fn)
        elif "parseSessionToken(" in m.group(0):
            problems.append("%s must not trust the token on its own" % fn)
    m = re.search(r"function liveSession\(.*?\n\}\n", code, re.S)
    if not m or "currentRepState(" not in m.group(0) or "state.active" not in m.group(0):
        problems.append("liveSession must check the sheet state and the active flag")
    if "repStateCacheKey(username)" not in (re.search(r"function adminSetRepAccess\(.*?\n\}\n", code, re.S) or [""])[0]:
        problems.append("adminSetRepAccess must clear the cached state")
    if problems:
        fail("SEC-5", "; ".join(problems))
    else:
        ok("SEC-5", "sessions are checked against the Reps sheet")


def function_body(code, name):
    m = re.search(r"\nfunction %s\(.*?\n\}\n" % name, code, re.S)
    return m.group(0) if m else ""


@rule("SEC-6")
def abuse_limits():
    code = read("backend/Code.gs")
    need = {
        "login": ["windowCount(failKey, LOGIN_WINDOW_SECONDS)", "windowBump(failKey"],
        "publicSignup": ["captchaUsed(body)", "markCaptchaUsed(body)", "signupCap()", "windowBump('signup_alerts'"],
        "adminBulkAnalyzeBuyerCriteria": ["aiRateLimited(session)"],
        "repSetBuyerPurchaseCriteria": ["aiRateLimited(session)"],
        "repFindMyBuyerMatchesForDeal": ["aiRateLimited(session)"],
    }
    problems = []
    for fn, tokens in need.items():
        body = function_body(code, fn)
        for t in tokens:
            if t not in body:
                problems.append("%s is missing %s" % (fn, t))
    # a new place that spends AI credit must be limited too: list the functions that call the model and are open to non-admins
    for m in re.finditer(r"case '(\w+)':\s*\n\s*return jsonOut\(withSession\(body, (\w+)\)\)", code):
        fn = m.group(2)
        body = function_body(code, fn)
        if "deepSeekChatJSON(" in body and "aiRateLimited(" not in body and "helpRateLimited(" not in body:
            problems.append("%s calls the AI model for any signed-in user without a rate limit (aiRateLimited or helpRateLimited)" % fn)
    if problems:
        fail("SEC-6", "; ".join(problems))
    else:
        ok("SEC-6", "sign-up, login and AI use are rate-limited")


@rule("INTAKE-5")
def server_blocks_duplicate_deal():
    body = function_body(read("backend/Code.gs"), "adminAddDeal")
    missing = [t for t in ("dealSourceKey(", "withLock(", "duplicate: true", "appendRowByHeaders(") if t not in body]
    if missing:
        fail("INTAKE-5", "adminAddDeal is missing: " + ", ".join(missing))
    elif body.index("withLock(") > body.index("appendRowByHeaders("):
        fail("INTAKE-5", "adminAddDeal must write inside the lock")
    else:
        ok("INTAKE-5", "adminAddDeal checks the listing and writes under the lock")


@rule("PAGE-5")
def asset_versions_current():
    from bump_assets import stale
    old = stale()
    if old:
        fail("PAGE-5", "; ".join("%s is v=%s in index.html but the file is v=%s" % o for o in old) + " (run python3 tools/bump_assets.py)")
    else:
        ok("PAGE-5", "index.html loads the current app.js and config.js")


@rule("PROC-7")
def tests_run_in_ci():
    wf = read(".github/workflows/rules.yml")
    missing = [f for f in ("tests/run_node.js", "tests/driver_core.js", "tests/publish_tests.js", "tests/auth_tests.js") if not os.path.exists(os.path.join(ROOT, f))]
    if "node tests/run_node.js" not in wf:
        fail("PROC-7", ".github/workflows/rules.yml does not run node tests/run_node.js")
    elif missing:
        fail("PROC-7", "missing test files: " + ", ".join(missing))
    else:
        ok("PROC-7", "the backend tests run on every push")


def drift():
    """Every offline rule has a check; every check belongs to a rule; ids are unique; process/live rules have a home."""
    ids = [r["id"] for r in RULES]
    if len(ids) != len(set(ids)):
        fail("RULES", "duplicate rule ids in rules/site_rules.json")
    for r in RULES:
        if r["check"] == "offline" and r["id"] not in CHECKS:
            fail("RULES", "%s is marked offline but tools/rules_check.py has no check for it" % r["id"])
        if r["check"] not in ("offline", "live", "process"):
            fail("RULES", "%s has an unknown check type %r" % (r["id"], r["check"]))
    for rid in CHECKS:
        if rid not in ids:
            fail("RULES", "tools/rules_check.py checks %s but rules/site_rules.json does not list it" % rid)
    doc = read("docs/HOW_IT_WORKS.md") if os.path.exists(os.path.join(ROOT, "docs", "HOW_IT_WORKS.md")) else ""
    for r in RULES:
        if r["id"] not in doc:
            fail("RULES", "%s is not mentioned in docs/HOW_IT_WORKS.md" % r["id"])
    claude = read("CLAUDE.md") if os.path.exists(os.path.join(ROOT, "CLAUDE.md")) else ""
    if "rules_check.py" not in claude:
        fail("RULES", "CLAUDE.md must tell sessions to run tools/rules_check.py")


def main():
    for rid, fn in CHECKS.items():
        try:
            fn()
        except Exception as e:  # a crashing check is a failure, never a silent pass
            fail(rid, "check crashed: %r" % (e,))
    drift()
    if VERBOSE:
        for rid, msg in passes:
            print("PASS %-9s %s" % (rid, msg))
    for w in warnings:
        print("WARN " + w)
    for rid, msg in failures:
        print("FAIL %-9s %s" % (rid, msg))
    print("\n%d checks passed, %d failed, %d warning(s)" % (len(passes), len(failures), len(warnings)))
    return 1 if failures else 0


if __name__ == "__main__":
    sys.exit(main())
