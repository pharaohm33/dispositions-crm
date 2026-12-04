# SendMyBuyer: instructions for AI sessions

Read these first, every session, before changing anything:

1. `docs/HOW_IT_WORKS.md`: how the site, backend and browser agent work, in plain words.
2. `rules/site_rules.json`: every rule has an ID (LEAK-1, PHOTO-1, STATUS-1, PROC-2 ...).

Before every commit run:

```bash
python3 tools/rules_check.py
```

It must print `0 failed`. Fix the cause; never weaken a check just to pass unless the rule itself changed (then update `rules/site_rules.json`, `docs/HOW_IT_WORKS.md` and the check in the same commit, and run `python3 tools/build_docs.py`).

After editing `app.js` or `config.js` run `python3 tools/bump_assets.py` (it updates the version in `index.html`; the push check fails if you forget). Backend tests: `node tests/run_node.js`, or on a Mac without Node `osascript -l JavaScript tests/publish_driver.jxa`; both must end with `0 failed`.

After a sync into the live site run `python3 tools/live_check.py --expect-active N` (needs the admin password in the environment variable `SMB_ADMIN_PASSWORD`; never print or store it).

Reviewing code: use the ponytail order (PROC-6, https://github.com/DietrichGebert/ponytail as a method reference only): correct, safe, holds under load, tested, fast, lean last. Findings need a concrete failing case; list them first, change code only when asked; never cut validation, error handling, security, accessibility or existing functions.

Hard rules in one place:

- This repo is public. No secrets, no passwords, no tokens in any file. Never name the source marketplace on a public page or link to it.
- Commit and push only when the owner asks, only after the checks pass. Pushing publishes the site.
- Live syncs and anything that writes to the live site run only when the owner asks.
- Changes to `backend/Code.gs` do nothing until the owner redeploys the Apps Script web app. Say so.
- Report failures and skipped steps plainly.
