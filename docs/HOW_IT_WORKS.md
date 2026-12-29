# SendMyBuyer: How It Works (Rule Book)

Owned and operated by Suede Buffalo LLC. This is the rule book for the site, its backend and the browser agent that feeds it. It exists so that long working sessions (people or AI) do not drift: every rule has an ID, a reason, and a check. The machine-readable version is `rules/site_rules.json`; the harness is `tools/rules_check.py` (runs on every push) and `tools/live_check.py` (runs against the real deals).

## 1. The pieces

| Piece | What it is | Where |
|---|---|---|
| Site | Static HTML/CSS/JS on GitHub Pages (`sendmybuyer.com`). Login-gated app in `index.html` + `app.js`; public deal pages in `deals/`. | this repo |
| Backend | A Google Apps Script web app (`backend/Code.gs`) that owns the Google Sheet (deals, reps, buyers). The site calls it through `config.js`. | `backend/Code.gs` |
| Sheet | The data: Deals, Reps, Buyer leads, Pitches and more. Columns are added automatically (`ensureHeaders`). | Google Sheet |
| Browser agent | A local Python/Playwright tool on the owner's Mac that reads the source marketplace, creates the deal on this site, builds the Google Drive pictures folder and publishes the public page. | separate repo (`browser-agent`) |
| Drive | One pictures folder per deal. Photos are copied from the source into it, then published into this repo. | Google Drive |

Hosting detail that matters: GitHub Pages serves whatever is pushed to `main` within a minute or two. The backend does **not** deploy from GitHub: after editing `backend/Code.gs` the owner must redeploy the Apps Script web app by hand (rule PROC-4).

## 2. Accounts and access

- Anyone can sign up; the account is active at once. A Buyer is granted all-deal access automatically and fills out a Buy Box; Wholesaler, Realtor and Other start with no deals until the admin assigns some.
- Self-signup can never create an admin (SEC-4). Abuse is limited (SEC-6): at most 60 new accounts an hour (change it with the `SIGNUPS_PER_HOUR` script property), a solved sign-up puzzle works once, only 5 sign-up alert emails are sent an hour (then one note that the rest are held), 10 wrong passwords for a username lock that username for the rest of 10 minutes, and a non-admin can run 30 AI actions per 10 minutes. Admin sessions use a token that slides for one hour of inactivity. A token is not enough on its own (SEC-5): every request also checks the Reps sheet, so a rep who is deactivated or an admin who is demoted is cut off within 30 seconds (at once when changed in the app), and an access change applies without a new login.
- Non-admins only see a deal's full address after the admin grants address access; until then they see state, zip, county and price.

## 3. Deals

A deal is one row in the Deals sheet. The fields that matter to the rules:

- `DealID` (UUID), `DealCode` (for example `NC-14`: state plus a running number), `Status` (Active, Dead, Sold and others), `Address`, `Description`.
- `SourceLink`: the link to the original listing. It is **admin-only data**. It is never shown on a public page (LEAK-1, LEAK-2).
- `BuyerNumbers`: the listing's own buyer-profit check, copied word for word by the browser agent (verdict such as "Tight for flippers", the flip and rental math, exit risk), stored as JSON text. **Admin-only data**: `applyAddressSecrecy` removes it from every non-admin response, so reps and buyers never receive it. It also holds how long the deal has been on the source page as that page says it ("listed 6 days ago"), or when the page does not say, the date the agent added the deal (land has no verdict box, so it holds only this). Admin sees it on the deal card and in the deal detail, marked "Admin only". The deal-page builder never reads it (LEAK-5). The agent also passes a short summary of it to the Outreach Hub for choosing which deals to push.
- `CompsData`, `CompsAt`: the comps behind the deal's ARV, written by the browser agent (and kept in the Outreach Hub and on the agent's Mac too): every comp with its **date sold, price per square foot or per acre and distance from the subject**, the engine that found them (Google AI or DeepSeek), and any adjustment the owner made beside the original numbers. JSON text. **Admin-only data** (LEAK-6): `applyAddressSecrecy` removes both columns from every non-admin response, the page builder never reads them, and they are never written to any file in this public repository.
- `CompanyName`, `ContactPhone`, `ContactEmail`: what buyers see as the contact. Defaults are Suede Buffalo LLC's own details. They must never be a link (LEAK-4, LEAK-3).
- `ArtifactPhotoPaths`, `PublicPageUrl`: the published photos and the public page `deals/<DealID>.html`.

### Statuses

- **Active**: shown and workable. Active deals must equal the source company's live listings (STATUS-1).
- **Dead**: the listing was pulled or is no longer for sale. The page is replaced with a "no longer available" placeholder. Nothing is ever deleted. A deal that comes back live on the source is set Active again automatically by the sync (it never makes a second active copy), or by hand with the status tool.
- **Sold**: closed. Same placeholder page. Closed deals are never price-synced (STATUS-2).
- **Checking the source**: once a day the browser agent opens every Active deal's source listing in a real browser and marks an ended one Dead (read twice first; a page it cannot read changes nothing). The site cannot get past the source's bot challenge, so the admin page has no check button; it says to use the browser agent (STATUS-4). For the same reason the admin page has no price sync or regenerate-all buttons: change a price by editing the deal, then rebuild its page with Create Deal Artifact Page.
- **A different price**: the agent reports it and the owner answers on Telegram: change it and let fee links move with it, change it and keep fee link totals, message reps (those with their own fee on the deal, those who opened it in the last 7 days, or all), or leave it. A rep opening a deal in the app is noted (DealViews) for that. The deal and its public page change together (PRICE-1).

## 4. Intake from the source marketplace (the browser agent)

The agent's sync (`il_sync_all`) does, in order: list the live deals on the chosen company profile, read each deal, add the new ones to this site, fill in approved addresses, mark pulled deals Dead, keep prices in step, then publish pages.

Rules the agent follows:

1. **Only the chosen company profile** (INTAKE-2). The deal list comes from the profile's deals table only, and each deal's seller is checked before it is saved. Another company is imported only when the owner names that profile.
2. **No duplicates** (INTAKE-1, INTAKE-5). Each source listing becomes one deal. The agent waits for a save to finish, keeps a cross-run save marker, and a de-duplication tool exists for cleanup. The server also refuses a second live deal for the same source listing and names the existing one, so a double click or a retry cannot add it again.
3. **Addresses.** The source now answers an address request with "Pending Approval". The agent saves the deal with a "not disclosed" placeholder address, and the address-refresh step fills the real address after approval (INTAKE-3).
4. **Photos in source order, max 24** (PHOTO-1, PHOTO-3). Files are `deals/<DealID>/photos/<N>.<ext>`, N from 1, sorted numerically.
5. **New deals start unassigned** (INTAKE-4).
6. **Nothing from the source leaks** (LEAK-1 to LEAK-4). Descriptions are scrubbed of links and source-marketplace sentences; company, phone and email values that are links are emptied.
7. **Cost control.** Page text is written by Claude and falls back to DeepSeek when Claude has no credit (PAGE-3).

## 5. Public deal pages and the site shell

- Page file: `deals/<DealID>.html`; photos in `deals/<DealID>/photos/`.
- Every page works on a phone (viewport tag); the main header is sticky and its buttons never wrap (PAGE-1). The footer states the site is owned and operated by Suede Buffalo LLC (PAGE-2).
- A live page must load, show at least one photo and not say it is no longer available (STATUS-3, PHOTO-2).
- **The app always loads current code (PAGE-5).** `index.html` loads `app.js` and `config.js` with a version that is the first 8 characters of each file's hash. After editing either file run `python3 tools/bump_assets.py`; the push check fails when it is out of date.
- **Front-page images are small (cold load of a few seconds).** The category cards use `<picture>` with AVIF and WebP at 480, 800 and 1200 px (the browser picks by screen size), and the hero uses `image-set()` with AVIF, WebP and a JPEG fallback, preloaded in `<head>`. The big `*-2400.jpg` and `hero-3840.jpg` files are only the originals and are never sent to visitors. After replacing an original run `python3 tools/make_images.py` (needs Pillow with WebP and AVIF), then commit the new files. The whole front page should stay under about 500 KB of images.
- **Photos load fast (PAGE-4).** The first photo loads at once with high priority; every other photo is lazy and each carries its width and height, so a 24-photo page loads only what is near the screen and does not jump. The backend applies this to every page it publishes, and `python3 tools/optimize_pages.py` repairs existing pages. Photo size and quality are unchanged.

## 6. Security

- The repository is public. No tokens, keys or passwords in any file (SEC-1, SEC-2). Secrets live in Apps Script properties and the agent's local vault only. `config.js` holds only the public Apps Script URL, which is useless without a login.
- The agent masks secrets in its step log. If a password was ever printed in a log, rotate it.
- `app.js` and `Code.gs` must parse (SEC-3); a syntax error takes the site or backend down.

## 6a. Contact info (who a buyer can reach)

**Rule (CONTACT-3): always change all contact info to the admin's, and change cleanly to the rep's only when a rep builds their own page.** That covers the company name, the person's name, the phone and the email, both in the contact fields and inside the description text. Only two kinds of contact may ever appear to a buyer (PHONE-1, PHONE-2, PHONE-3, CONTACT-1, CONTACT-2):

1. **The admin's contact.** Company Suede Buffalo LLC, number 520-633-6437, email info@sendmybuyer.com. It is the default on every public deal page and in every deal description. The agent replaces a source poster's number and email when it imports a deal, and a list of source-poster names (`forbidden_contact_names` in `rules/site_rules.json`) is checked everywhere; add a name there whenever a new source company is imported.
2. **A rep's own number, on that rep's own page.** A rep adds their own name, number, email and **their own fee** in the app and builds a rep page for a deal (the deal link ending in `?r=<id>`). The rep sends that link to their own buyers. The page raises each price by the rep's fee and swaps in the rep's contact. If the rep deletes the page, visitors see a "no longer active" notice, never the admin's contact.

No other contact (a seller's, a poster's, another company's) may be in a page or a description. The digits in a page's Parcel ID or APN row are a parcel number, not a phone number, so the check skips that row only (PHONE-1).

**In the browser agent:** the SendMyBuyer tab's Settings come pre-filled with the admin's contact info (company, contact person, phone, email) and apply to every deal it adds, in the deal's fields and in the description text. Any box can be changed, and a changed set can be saved as a named **contact template** and picked later; a blank box falls back to the admin's value, and a link can never be saved as contact info. `tools/rules_check.py` fails the push if one is in a public file; `tools/live_check.py` fails if one is on an active deal.

## 7. Process rules for long sessions (people and AI)

1. Start by reading `CLAUDE.md`, this file and `rules/site_rules.json` (PROC-1).
2. Run `python3 tools/rules_check.py` before every commit. Fix failures; never edit a check just to make it pass unless the rule itself changed.
3. Commit and push only when the owner asks, and only after checks pass (PROC-2). Report failures and skipped steps plainly.
4. Run syncs and anything that writes to the live site only when the owner asks (PROC-3). `./run.sh off` is the master stop switch.
5. When `backend/Code.gs` changes, tell the owner it needs an Apps Script redeploy (PROC-4).
6. When a rule changes, update `rules/site_rules.json`, this file and the code or check together, then rebuild the PDF with `python3 tools/build_docs.py` (PROC-5).
7. Review and change code in the ponytail order (PROC-6): correct, safe, holds under load, tested, fast, and only last lean. The method comes from https://github.com/DietrichGebert/ponytail and is a reference only: nothing from it is installed or runs on the site. A finding needs a concrete failing case and the smallest fix; never cut validation, error handling, security, accessibility or existing functionality to make code shorter. Findings are listed first and code changes only when the owner asks.
8. The backend tests run on every push (PROC-7): `node tests/run_node.js` in GitHub Actions, or `osascript -l JavaScript tests/publish_driver.jxa` on a Mac without Node. Both must end with `0 failed`.
9. After a sync, run `python3 tools/live_check.py --expect-active N` (N = live listings on the source profile). The first live check after a re-listing found two live deals still marked Dead and descriptions that still named the source: both are the kind of drift this check exists to catch.

## 8. The harness

| Tool | What it checks | When |
|---|---|---|
| `tools/rules_check.py` | Offline rules: leaks in public files, photo numbering and references, backend guards still present, no secrets, JavaScript parses, mobile header, footer, and that this rule book and the rules file agree. | Every push (GitHub Actions) and before every commit |
| `tools/live_check.py` | Live rules against the real deals: active count, duplicates, placeholder addresses, links in contact fields, every active public page loads and looks live. Needs the admin password in the environment. | After every sync |
| `tools/optimize_pages.py` | Rewrites deal pages so photos load fast (same rules the backend applies on publish); `--check` only reports. | When pages show up unoptimized |
| `tools/bump_assets.py` | Sets the `?v=` version of `app.js` and `config.js` in `index.html` to each file's hash; `--check` only reports. | After editing `app.js` or `config.js` |
| `tools/make_images.py` | Makes the small AVIF and WebP front-page sizes from the big originals in `img/`. | After replacing a front-page image |
| `tools/build_docs.py` | Builds `docs/SendMyBuyer_Rule_Book.pdf` from this file and `rules/site_rules.json`. | When a rule changes |
| `tests/publish_tests.js` | Publishing, sign-up (lock, hourly cap, one-time puzzle, alert cap), add-rep, add-deal duplicate guard, rep page lock, block row deletes and slow-request logging, the shared access check (one read of Reps, Assignments and Deals instead of three per rep), the open-pool sweep (reads Reps and Assignments once) and batched dead-page archiving (up to 50 pages per commit, per-deal fallback), against fake GitHub, Drive and Apps Script services. | When that code changes |
| `tests/auth_tests.js` | Login, session tokens (tamper, expiry, admin-only) and the sign-up puzzle, against fake Sheets and crypto. Both test files run through `tests/driver_core.js`: `node tests/run_node.js` (GitHub Actions) or `osascript -l JavaScript tests/publish_driver.jxa` (a Mac without Node); the run ends with `0 failed`. | When login, tokens or the puzzle change |

## 9. Known gotchas

- **Slow requests are logged.** Any backend request that takes 3 seconds or more writes `Slow action "<name>" took N ms` to the Apps Script execution log (Executions, open a run, Logs); `getDeals` also logs the time of each step and the size of its answer. Read those lines before changing anything for speed.

- Editing the agent's code needs a restart of its control panel; the panel keeps old code in memory.
- A sync can take a long while (pictures are copied through Drive). Do not start a second sync at the same time.
- Drive lists folders oldest-first and scrolls inside a custom element; the agent scrolls to the end before concluding a folder is missing.
- If a deal page shows pictures in the wrong order, check the numeric file names first (PHOTO-1), then the backend sort (PHOTO-3).

## 10. Rule index

The full table, with reasons and where each rule is enforced, is in the last pages of the PDF and in `rules/site_rules.json`. IDs: LEAK-1 to LEAK-4, PHONE-1 to PHONE-3, CONTACT-1 to CONTACT-3, INTAKE-1 to INTAKE-5, PHOTO-1 to PHOTO-3, STATUS-1 to STATUS-4, PAGE-1 to PAGE-5, SEC-1 to SEC-6, PROC-1 to PROC-7.
