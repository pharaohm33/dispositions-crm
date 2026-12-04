// Fake GitHub (Git Data + Contents API), Drive and Apps Script services for the publishing functions.
var results = [];
function check(name, ok, extra) { results.push((ok ? 'PASS ' : 'FAIL ') + name + (ok ? '' : ' ' + JSON.stringify(extra))); }

var G;                                    // the fake GitHub's state for one scenario
function resetGithub(opts) {
  G = { opts: opts || {}, calls: [], commits: [], head: 'h0', n: 0, contents: {}, patchFails: (opts && opts.patchFails) || 0 };
}
var Utilities = {
  Charset: { UTF_8: 'utf8' },
  base64Encode: function (x) { return 'b64:' + (typeof x === 'string' ? x : 'bytes' + x.length); },
  sleep: function () {}
};
var PropertiesService = { getScriptProperties: function () { return { getProperty: function (k) { return { GITHUB_TOKEN: 't' }[k] || null; } }; } };
function resp(code, obj) { return { getResponseCode: function () { return code; }, getContentText: function () { return JSON.stringify(obj || {}); } }; }
var UrlFetchApp = {
  fetch: function (url, o) {
    o = o || {}; var method = (o.method || 'get').toLowerCase(), path = url.replace('https://api.github.com/repos/pharaohm33/dispositions-crm', '');
    var body = o.payload ? JSON.parse(o.payload) : null; G.calls.push(method.toUpperCase() + ' ' + path.split('?')[0]);
    if (path.indexOf('/git/blobs') === 0) { if (G.opts.blobsFail) return resp(403, { message: 'Resource not accessible' }); return resp(201, { sha: 'blob' + (++G.n) }); }
    if (path.indexOf('/git/ref/heads/') === 0) return resp(200, { object: { sha: G.head } });
    if (path.indexOf('/git/commits/') === 0) return resp(200, { tree: { sha: 'tree-of-' + G.head } });
    if (path === '/git/trees') return resp(201, { sha: 'tree' + (++G.n) });
    if (path === '/git/commits') { var c = { sha: 'c' + (++G.n), message: body.message, parents: body.parents, tree: body.tree }; G.pending = c; return resp(201, c); }
    if (path.indexOf('/git/refs/heads/') === 0) {
      if (G.patchFails > 0) { G.patchFails--; G.head = 'h-other-' + G.n; return resp(422, { message: 'Update is not a fast forward' }); }
      G.commits.push(G.pending); G.head = G.pending.sha; return resp(200, {});
    }
    if (path.indexOf('/contents/') === 0) {
      var p = path.slice('/contents/'.length).split('?')[0];
      if (method === 'get') return G.contents[p] ? resp(200, { sha: 's' }) : resp(404, {});
      G.contents[p] = 1; G.commits.push({ legacy: true, message: body.message }); return resp(201, {});
    }
    return resp(404, {});
  }
};
function bytes(n) { var a = []; a.length = n; return a; }
function driveWith(sizes, reversed) {
  var files = sizes.map(function (sz, i) { return { getName: function () { return String(i + 1).padStart(3, '0') + '.jpg'; }, getMimeType: function () { return 'image/jpeg'; }, getBlob: function () { return { getBytes: function () { return bytes(sz); }, getContentType: function () { return 'image/jpeg'; } }; } }; });
  if (reversed) files.reverse();                  // Drive often hands files back newest first
  return { getFolderById: function () { var i = 0; return { getFiles: function () { return { hasNext: function () { return i < files.length; }, next: function () { return files[i++]; } }; } }; } };
}
var DriveApp = driveWith(Array(30).fill(100000));
var LINK = 'https://drive.google.com/drive/folders/abcDEF12345_xyz';
function count(prefix) { return G.calls.filter(function (c) { return c.indexOf(prefix) === 0; }).length; }

// 1. 30 pictures in Drive -> capped at 24 -> ONE commit, no per-file PUTs
resetGithub();
var r = publishDealPhotosFromDrive('deal1', LINK);
check('24 photos are published as ONE commit', G.commits.length === 1 && count('PATCH /git/refs') === 1 && count('PUT /contents') === 0, { commits: G.commits.length, calls: G.calls.length });
check('the paths come back in order and the total found is kept', r.paths.length === 24 && r.paths[0] === 'deals/deal1/photos/1.jpg' && r.paths[23] === 'deals/deal1/photos/24.jpg' && r.totalFound === 30, r);

// 2. a new deal: the page and its photos go up in ONE commit
resetGithub();
var got = collectDealPhotosFromDrive('deal2', LINK);
check('collecting reads Drive but commits nothing', G.calls.length === 0 && got.files.length === 24, G.calls);
var url = publishDealPageToGithub('deal2', '<html>page</html>', got.files);
check('page + 24 photos = one commit (one GitHub Pages build)', G.commits.length === 1 && G.commits[0].message.indexOf('deal page deal2') !== -1 && count('POST /git/blobs') === 25 && count('PUT /contents') === 0, { commits: G.commits, blobs: count('POST /git/blobs') });
check('the public link is returned', url === 'https://sendmybuyer.com/deals/deal2.html', url);

// 3. page alone (price sync): the normal single Contents call
resetGithub();
publishDealPageToGithub('deal3', '<html></html>');
check('a page on its own is a single normal commit', G.commits.length === 1 && count('PUT /contents') === 1 && count('POST /git/blobs') === 0, G.calls);

// 4. the single-commit way is refused (token scope): falls back to one file at a time, nothing is lost
resetGithub({ blobsFail: true });
var r4 = publishDealPhotosFromDrive('deal4', LINK);
check('fallback: still publishes every photo (one by one)', r4.paths.length === 24 && count('PUT /contents') === 24, { paths: r4.paths.length, puts: count('PUT /contents') });
resetGithub({ blobsFail: true });
var got5 = collectDealPhotosFromDrive('deal5', LINK);
var url5 = publishDealPageToGithub('deal5', '<html></html>', got5.files);
check('fallback for a new deal: photos one by one, then the page', count('PUT /contents') === 25 && url5.indexOf('deal5.html') !== -1, count('PUT /contents'));

// 5. somebody pushed in between: the branch move is retried on the newest commit
resetGithub({ patchFails: 1 });
publishDealPhotosFromDrive('deal6', LINK);
check('a race on the branch is retried, still one landed commit', G.commits.length === 1 && count('PATCH /git/refs') === 2 && count('POST /git/commits') === 2, G.calls.filter(function (c) { return c.indexOf('git/commits') !== -1 || c.indexOf('refs') !== -1; }));
resetGithub({ patchFails: 9 });
var threw = false; try { githubCommitFiles([{ path: 'a.txt', text: 'x' }], 'm'); } catch (e) { threw = /HTTP 422/.test(String(e)); }
check('it gives up after 4 tries with a clear error', threw && count('PATCH /git/refs') === 4, G.calls.length);

// 6. oversize pictures are skipped, the rest still go
DriveApp = driveWith([100000, 950000, 100000]);
resetGithub();
var r6 = publishDealPhotosFromDrive('deal7', LINK);
check('a picture over ~900 KB is skipped, the others keep their numbers', r6.paths.length === 2 && r6.paths[0] === 'deals/deal7/photos/1.jpg' && r6.paths[1] === 'deals/deal7/photos/3.jpg' && r6.totalFound === 3, r6);

// 7. no Drive link -> nothing happens
resetGithub();
var r7 = publishDealPhotosFromDrive('deal8', 'not a drive link');
check('a non-Drive link publishes nothing', r7.paths.length === 0 && G.calls.length === 0, r7);

// 8. fast image loading: lazy photos, first photo high priority, sizes, idempotent
var PAGE = '<html><head><title>x</title></head><body><img src="/logo.png" alt="logo"><img src="/deals/d1/photos/1.webp" alt="a" loading="lazy" width="5" height="5"><img src="/deals/d1/photos/2.jpg" alt="b"><img src="/deals/d1/photos/3.jpg" alt="c" /></body></html>';
var SZ = { 'deals/d1/photos/1.webp': { w: 450, h: 600 }, 'deals/d1/photos/2.jpg': { w: 900, h: 600 } };
var O = optimizePageImages(PAGE, SZ);
check('first photo loads at once with high priority', /<img src="\/deals\/d1\/photos\/1\.webp"[^>]*fetchpriority="high"/.test(O) && !/photos\/1\.webp"[^>]*loading=/.test(O), O);
check('every other photo is lazy and async', /photos\/2\.jpg"[^>]*loading="lazy"[^>]*decoding="async"|photos\/2\.jpg"[^>]*decoding="async"[^>]*loading="lazy"/.test(O) && /photos\/3\.jpg"[^>]*loading="lazy"/.test(O), O);
check('width and height are written, old ones replaced', /photos\/1\.webp"[^>]*width="450" height="600"/.test(O) && !/width="5"/.test(O) && /photos\/2\.jpg"[^>]*width="900" height="600"/.test(O), O);
check('a photo with no known size just has no size', !/photos\/3\.jpg"[^>]*width=/.test(O), O);
check('a non-photo image is left alone', O.indexOf('<img src="/logo.png" alt="logo">') !== -1, O);
check('the height:auto rule is added once', (O.match(/data-img-fix/g) || []).length === 1 && O.indexOf('</style></head>') !== -1, O);
check('running it twice changes nothing', optimizePageImages(O, SZ) === O, optimizePageImages(O, SZ));
check('sizes can be read back from a published page', JSON.stringify(imageSizesFromPage(O)) === JSON.stringify(SZ), imageSizesFromPage(O));
check('a page with no photos is untouched', optimizePageImages('<html><head></head><body>hi</body></html>', {}) === '<html><head></head><body>hi</body></html>');
function sizeIs(r, w, h) { return !!r && r.w === w && r.h === h; }
function signed(a) { return a.map(function (v) { return v > 127 ? v - 256 : v; }); }
var png = [0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A, 0, 0, 0, 13, 0x49, 0x48, 0x44, 0x52, 0, 0, 1, 0xC2, 0, 0, 2, 0x58, 8, 6];
check('PNG size', sizeIs(readImageSize(signed(png)), 450, 600), readImageSize(signed(png)));
var jpg = [0xFF, 0xD8, 0xFF, 0xE0, 0, 4, 0, 0, 0xFF, 0xC0, 0, 17, 8, 2, 0x58, 1, 0xC2, 3, 1, 0x22, 0, 2, 0x11, 1, 3, 0x11, 1];
check('JPEG size (skips other segments)', sizeIs(readImageSize(signed(jpg)), 450, 600), readImageSize(signed(jpg)));
var webpLossy = [0x52, 0x49, 0x46, 0x46, 0, 0, 0, 0, 0x57, 0x45, 0x42, 0x50, 0x56, 0x50, 0x38, 0x20, 0, 0, 0, 0, 0, 0, 0, 0x9D, 0x01, 0x2A, 0xC2, 0x01, 0x58, 0x02, 0, 0];
check('WebP (lossy) size', sizeIs(readImageSize(signed(webpLossy)), 450, 600), readImageSize(signed(webpLossy)));
var wbits = (449 | (599 << 14)) >>> 0;
var webpLossless = [0x52, 0x49, 0x46, 0x46, 0, 0, 0, 0, 0x57, 0x45, 0x42, 0x50, 0x56, 0x50, 0x38, 0x4C, 0, 0, 0, 0, 0x2F, wbits & 255, (wbits >>> 8) & 255, (wbits >>> 16) & 255, (wbits >>> 24) & 255, 0, 0, 0, 0, 0, 0, 0];
check('WebP (lossless) size', sizeIs(readImageSize(signed(webpLossless)), 450, 600), readImageSize(signed(webpLossless)));
var webpExt = [0x52, 0x49, 0x46, 0x46, 0, 0, 0, 0, 0x57, 0x45, 0x42, 0x50, 0x56, 0x50, 0x38, 0x58, 0, 0, 0, 0, 0, 0, 0, 0, 0xC1, 0x01, 0, 0x57, 0x02, 0, 0, 0];
check('WebP (extended) size', sizeIs(readImageSize(signed(webpExt)), 450, 600), readImageSize(signed(webpExt)));
check('garbage and empty data give no size, never an error', readImageSize(bytes(10)) === null && readImageSize([]) === null && readImageSize(null) === null);


// 9. photos are numbered by their file name even when Drive returns them reversed
DriveApp = driveWith([100001, 100002, 100003], true);
var gotRev = collectDealPhotosFromDrive('deal9', LINK);
check('photos keep the numeric name order when Drive returns them reversed', gotRev.files.length === 3 && gotRev.files[0].bytes.length === 100001 && gotRev.files[2].bytes.length === 100003, gotRev.files.map(function (f) { return f.bytes.length; }));
DriveApp = driveWith(Array(30).fill(100000));

// 10. sign-up and add-rep: the check and the write happen under one lock; errors shown to visitors are plain
var LOCK = { held: false, acquired: 0, released: 0 };
var LockService = { getScriptLock: function () { return { waitLock: function () { LOCK.held = true; LOCK.acquired++; }, releaseLock: function () { LOCK.held = false; LOCK.released++; } }; } };
Utilities.getUuid = function () { return 'salt-uuid'; };
var REPS_SHEET = 'Reps', REP_COLUMNS = ['Username'], PERSON_TYPES = ['Buyer', 'Wholesaler'], BUY_BOX_DEAL_TYPES = [], FINANCING_TYPES = [];
function verifySignupCaptcha() { return true; }
var CELLS = [];
function getSheet() { return { getRange: function (r, c) { return { setValue: function (v) { CELLS.push({ r: r, c: c, v: v }); } }; } }; }
function hashPassword(p, s) { return 'hash:' + s; }
function splitCommaList(v) { return String(v || '').split(',').map(function (x) { return x.trim(); }).filter(Boolean); }
var SUPPORT = '';
function getSupportEmail() { return SUPPORT; }
function buildBuyBoxTags() { return []; }
function dealsMatchingArea() { return []; }
function beehiivUpsertSubscriber() {}
function adminGiveUnassignedRepsOpenPool() { return {}; }
var MAILS = [];
var MailApp = { sendEmail: function (m) { MAILS.push(m); } };
var CACHE = { store: {} };
var CacheService = { getScriptCache: function () { return { get: function (k) { return CACHE.store[k] === undefined ? null : CACHE.store[k]; }, put: function (k, v) { CACHE.store[k] = v; }, remove: function (k) { delete CACHE.store[k]; } }; } };
PropertiesService = { getScriptProperties: function () { return { getProperty: function () { return null; } }; } };
var SHEET_ROWS = [], APPENDED = [], LOCK_HELD_AT = { read: [], write: [] }, READS = 0, RACE_AFTER = 0, RACE_ROW = null;
function sheetToObjects() { READS++; LOCK_HELD_AT.read.push(LOCK.held); return (RACE_AFTER && READS > RACE_AFTER) ? SHEET_ROWS.concat([RACE_ROW || { Username: 'new@x.com', Email: 'new@x.com' }]) : SHEET_ROWS.slice(); }
function appendRowByHeaders(sheet, obj) { LOCK_HELD_AT.write.push(LOCK.held); APPENDED.push(obj); }
function resetSignup() { CACHE = { store: {} }; MAILS = []; SUPPORT = ''; LOCK = { held: false, acquired: 0, released: 0 }; SHEET_ROWS = []; APPENDED = []; LOCK_HELD_AT = { read: [], write: [] }; READS = 0; RACE_AFTER = 0; RACE_ROW = null; CELLS = []; }
var SIGNUP = { email: 'new@x.com', name: 'New Person', password: 'longenough1', personType: 'Buyer', captchaToken: 'tok1' };

resetSignup();
var su1 = publicSignup(SIGNUP);
check('a normal sign-up creates one account, written while the lock is held', su1.ok === true && APPENDED.length === 1 && LOCK_HELD_AT.write[0] === true && LOCK.acquired === 1 && LOCK.released === 1, { su1: su1, lock: LOCK, w: LOCK_HELD_AT });
check('the account row is the right one and is not an admin', APPENDED[0].Username === 'new@x.com' && APPENDED[0].IsAdmin === false, APPENDED[0]);
check('the lock is released after the sign-up', LOCK.held === false);

resetSignup(); RACE_AFTER = 1;                  // the quick check (1st read) sees nobody; by the time the lock is held, the same email is there
var su2 = publicSignup(SIGNUP);
check('two sign-ups with the same email arriving together: the second is refused, nothing is written', su2.ok === false && /already exists/.test(su2.error) && APPENDED.length === 0, { su2: su2, appended: APPENDED.length });
check('the second check happened while the lock was held, and the lock was released', LOCK_HELD_AT.read[LOCK_HELD_AT.read.length - 1] === true && LOCK.held === false && LOCK.acquired === 1);

resetSignup(); SHEET_ROWS = [{ Username: 'new@x.com', Email: 'new@x.com' }];
var su3 = publicSignup(SIGNUP);
check('an email that is already there is refused up front without taking the lock', su3.ok === false && LOCK.acquired === 0 && APPENDED.length === 0, { su3: su3, lock: LOCK });

resetSignup();
var ar1 = adminAddRep({ data: { username: 'Sam', name: 'Sam', password: 'pw123456' } });
check('adding a rep checks and writes under one lock', ar1.ok === true && APPENDED.length === 1 && LOCK_HELD_AT.read[0] === true && LOCK_HELD_AT.write[0] === true && LOCK.acquired === 1 && LOCK.released === 1, { ar1: ar1, lock: LOCK, h: LOCK_HELD_AT });
resetSignup(); SHEET_ROWS = [{ Username: 'sam' }];
var ar2 = adminAddRep({ data: { username: 'SAM', name: 'Sam', password: 'pw123456' } });
check('adding a rep with a taken username is refused, lock released', ar2.ok === false && /already in use/.test(ar2.error) && APPENDED.length === 0 && LOCK.held === false, { ar2: ar2 });

// ---- sign-up flood protection ----
resetSignup();
var f1 = publicSignup(SIGNUP);
var f2 = publicSignup({ email: 'other@x.com', name: 'Other', password: 'longenough1', personType: 'Buyer', captchaToken: 'tok1' });
check('a solved puzzle works once: a second account with the same puzzle is refused', f1.ok === true && f2.ok === false && f2.error === CAPTCHA_MESSAGE && APPENDED.length === 1, { f1: f1, f2: f2 });
check('the refused attempt wrote nothing and kept no lock', APPENDED.length === 1 && LOCK.held === false);
resetSignup();
var bad = publicSignup({ email: 'x', name: 'N', password: 'longenough1', personType: 'Buyer', captchaToken: 'tok9' });
var again = publicSignup({ email: 'ok@x.com', name: 'N', password: 'longenough1', personType: 'Buyer', captchaToken: 'tok9' });
check('a sign-up that fails the form checks does not use up the puzzle', bad.ok === false && again.ok === true, { bad: bad, again: again });

resetSignup();
var made = 0, refused = 0, lastBusy;
for (var n = 0; n < 63; n++) { var rr = publicSignup({ email: 'u' + n + '@x.com', name: 'N', password: 'longenough1', personType: 'Buyer', captchaToken: 'cap' + n }); if (rr.ok) made++; else { refused++; lastBusy = rr; } }
check('at most 60 accounts an hour: the 61st is refused with a plain message', made === 60 && refused === 3 && /lot of sign-ups/.test(lastBusy.error), { made: made, refused: refused });
check('the refused ones wrote nothing', APPENDED.length === 60, APPENDED.length);
var realProps = PropertiesService;
PropertiesService = { getScriptProperties: function () { return { getProperty: function (k) { return k === 'SIGNUPS_PER_HOUR' ? '2' : null; } }; } };
resetSignup();
var c = [0, 1, 2].map(function (i) { return publicSignup({ email: 'c' + i + '@x.com', name: 'N', password: 'longenough1', personType: 'Buyer', captchaToken: 'k' + i }).ok; });
PropertiesService = realProps;
check('the hourly limit can be changed with the SIGNUPS_PER_HOUR setting', c.join() === 'true,true,false', c);

resetSignup(); SUPPORT = 'owner@x.com';
for (var m = 0; m < 9; m++) publicSignup({ email: 'm' + m + '@x.com', name: 'N', password: 'longenough1', personType: 'Buyer', captchaToken: 'mm' + m });
var subjects = MAILS.map(function (x) { return x.subject; });
check('9 sign-ups send 5 alerts and one "many sign-ups" note, then stay quiet', MAILS.length === 6 && subjects.slice(0, 5).every(function (x) { return /new account signed up/.test(x); }) && /many new sign-ups/.test(subjects[5]), subjects);
check('all 9 accounts were still created', APPENDED.length === 9, APPENDED.length);

// ---- the same listing is never added twice, and one rep gets one page per deal ----
var DEFAULT_STATUSES = ['New'], DEALS_SHEET = 'Deals', DEAL_COLUMNS = [], REP_PAGES_SHEET = 'RepPages', REP_PAGE_COLUMNS = [];
function resolveDealContactInfo(x) { return { phone: x.ContactPhone || '520-000-0000', email: x.ContactEmail || 'info@x.com', company: x.CompanyName || 'Co' }; }
function scrubSource(t) { return t; }
function beehiivCreateDraftPost() { return ''; }
function dealDraftHtml() { return ''; }
function applyDealAssignMode() { return 0; }
function getColumnIndex() { return 3; }
function canAccessDeal() { return true; }
function repPageUrl(deal, id) { return 'https://x/' + id; }
function repPageIsActive(r) { return r.Active !== false; }
var NEWDEAL = { address: '1 Main St', price: '100000', dealCode: 'IL-9', sourceLink: 'https://investorlift.com/buy/deals/ABCDEFGH1234' };

resetSignup();
var ad1 = adminAddDeal({ data: NEWDEAL });
check('a new listing is added under the lock', ad1.ok === true && APPENDED.length === 1 && LOCK_HELD_AT.write[0] === true && LOCK.released === 1, { ad1: ad1, w: LOCK_HELD_AT });
resetSignup(); SHEET_ROWS = [{ DealID: 'old1', DealCode: 'IL-2', Status: 'Active', SourceLink: 'https://investorlift.com/buy/deals/ABCDEFGH1234' }];
var ad2 = adminAddDeal({ data: NEWDEAL });
check('the same listing while the first is live is refused with the old deal named', ad2.ok === false && ad2.duplicate === true && ad2.existingDealId === 'old1' && /IL-2/.test(ad2.error) && APPENDED.length === 0 && LOCK.held === false, { ad2: ad2 });
resetSignup(); SHEET_ROWS = [{ DealID: 'old1', DealCode: 'IL-2', Status: 'Active', SourceLink: 'https://investorlift.com/deals/ABCDEFGH1234?x=1' }];
check('the same listing written another way (other path, extra bits) is still caught', adminAddDeal({ data: NEWDEAL }).duplicate === true);
resetSignup(); SHEET_ROWS = [{ DealID: 'old1', DealCode: 'IL-2', Status: 'Dead', SourceLink: 'https://investorlift.com/buy/deals/ABCDEFGH1234' }];
check('a listing whose old deal is Dead may be added again (the sync reactivates instead, but a person may choose to)', adminAddDeal({ data: NEWDEAL }).ok === true && APPENDED.length === 1);
resetSignup(); SHEET_ROWS = [{ DealID: 'old1', Status: 'Sold', SourceLink: 'https://investorlift.com/buy/deals/ABCDEFGH1234' }];
check('a Sold deal does not block it either', adminAddDeal({ data: NEWDEAL }).ok === true);
resetSignup(); SHEET_ROWS = [{ DealID: 'old1', Status: 'Active', SourceLink: 'https://investorlift.com/buy/deals/ZZZZZZZZ9999' }];
check('a different listing is fine', adminAddDeal({ data: NEWDEAL }).ok === true);
resetSignup(); SHEET_ROWS = [{ DealID: 'old1', Status: 'Active', SourceLink: 'https://investorlift.com/buy/deals/ABCDEFGH1234' }];
var manual = adminAddDeal({ data: { address: '2 Oak', price: '5' } });
check('a deal added by hand with no source link is never treated as a duplicate', manual.ok === true && APPENDED.length === 1);
resetSignup(); SHEET_ROWS = [{ DealID: 'old1', DealCode: 'IL-2', Status: 'Active', SourceLink: 'https://investorlift.com/buy/deals/ABCDEFGH1234' }];
adminAddDeal({ data: NEWDEAL });
check('the duplicate check reads the sheet while the lock is held (so a second save cannot slip in between check and write)', LOCK_HELD_AT.read[0] === true && LOCK.acquired === 1 && LOCK.released === 1, LOCK_HELD_AT);

resetSignup(); SHEET_ROWS = [{ DealID: 'd1', _row: 2, PublicPageUrl: 'https://x/d1.html' }];
var rp1 = repSaveRepPage({ dealId: 'd1', fee: '5000', name: 'Sam', phone: '520-555-0100' }, { u: 'sam@x.com' });
check('a rep\'s first save creates the page under the lock', rp1.ok === true && APPENDED.length === 1 && LOCK_HELD_AT.read[LOCK_HELD_AT.read.length - 1] === true && LOCK_HELD_AT.write[0] === true && LOCK.released === 1, { rp1: rp1 });
resetSignup(); SHEET_ROWS = [{ DealID: 'd1', _row: 2, PublicPageUrl: 'https://x/d1.html' }]; RACE_AFTER = 1; RACE_ROW = { RepPageID: 'p1', DealID: 'd1', Username: 'sam@x.com', _row: 7, Active: true };
var rp2 = repSaveRepPage({ dealId: 'd1', fee: '5000', name: 'Sam', phone: '520-555-0100' }, { u: 'sam@x.com' });
check('two saves together: the second updates the first page instead of creating another', rp2.ok === true && rp2.repPageId === 'p1' && LOCK_HELD_AT.read[LOCK_HELD_AT.read.length - 1] === true && APPENDED.length === 0 && CELLS.length === 5 && LOCK.held === false, { rp2: rp2, cells: CELLS.length, a: APPENDED.length });

// ---- deleting rows in blocks ----
function fakeRows(n) { var calls = [], rows = []; for (var i = 1; i <= n; i++) rows.push(i); return { calls: calls, rows: rows, deleteRows: function (start, count) { calls.push([start, count]); this.rows.splice(start - 1, count); }, deleteRow: function (r) { this.rows.splice(r - 1, 1); } }; }
var dr = fakeRows(12); deleteRowsBlocks(dr, [5, 3, 4, 10, 9, 2]);
check('neighbouring rows go in one call, from the bottom up', JSON.stringify(dr.calls) === '[[9,2],[2,4]]', dr.calls);
check('the right rows are gone', dr.rows.join() === '1,6,7,8,11,12', dr.rows);
var dr2 = fakeRows(6); deleteRowsBlocks(dr2, [3, 3, 4]);
check('a row listed twice is deleted once', JSON.stringify(dr2.calls) === '[[3,2]]' && dr2.rows.join() === '1,2,5,6', dr2);
var dr3 = fakeRows(6); deleteRowsBlocks(dr3, []); deleteRowsBlocks(dr3, [6]);
check('an empty list does nothing and a single row is one call', JSON.stringify(dr3.calls) === '[[6,1]]' && dr3.rows.length === 5, dr3);
var seed = 12345, same = true;
for (var t = 0; t < 200; t++) {
  var picks = []; for (var q = 0; q < 30; q++) { seed = (seed * 1103515245 + 12345) & 0x7fffffff; if (seed % 3 === 0) picks.push(2 + (seed >> 8) % 40); }
  var a = fakeRows(45), b = fakeRows(45);
  deleteRowsBlocks(a, picks);
  picks.filter(function (r, i, all) { return all.indexOf(r) === i; }).sort(function (x, y) { return y - x; }).forEach(function (r) { b.deleteRow(r); });
  if (a.rows.join() !== b.rows.join()) { same = false; break; }
}
check('on 200 random sets the result is exactly what deleting one row at a time gives', same);

var loggedErrors = [];
var logLines = [];
var console = { error: function (m) { loggedErrors.push(m); }, log: function (m) { logLines.push(m); } };
function liveSession(b) { return parseSessionToken(b.token); }
function parseSessionToken(t) { if (t === 'admin') return { a: true }; if (t === 'rep') return { a: false }; if (t === 'boom') throw new Error('bad secret'); return null; }
var boom = new Error('GitHub POST /git/blobs failed: HTTP 403 Resource not accessible');
var PLAIN = /Something went wrong on our side/;
check('a visitor with no login gets a plain message, not the internal text', PLAIN.test(clientErrorMessage(boom, { action: 'x' })) && clientErrorMessage(boom, { action: 'x' }).indexOf('GitHub') === -1);
check('a signed-in non-admin gets the plain message too', PLAIN.test(clientErrorMessage(boom, { action: 'x', token: 'rep' })));
check('an admin still sees the real error text', clientErrorMessage(boom, { action: 'x', token: 'admin' }).indexOf('GitHub POST') !== -1);
check('a broken token check never hides the reply', PLAIN.test(clientErrorMessage(boom, { action: 'x', token: 'boom' })));
check('the real error is always logged', loggedErrors.length === 5 && loggedErrors[0].indexOf('Action "x" failed') === 0, loggedErrors.length);
check('no body at all still gives the plain message', PLAIN.test(clientErrorMessage(boom, undefined)));

// ---- slow-request logging ----
var CLOCK = 1000, realDateNow = Date.now; Date.now = function () { return CLOCK; };
var SLOW_REQUEST_MS = 3000;
function handleRequest(e) { CLOCK += e.spend; return 'answer-' + e.spend; }
logLines = [];
var fast = doPost({ spend: 200, postData: { contents: JSON.stringify({ action: 'getDeals' }) } });
check('a fast request is answered and leaves no log line', fast === 'answer-200' && logLines.length === 0, logLines);
var slow = doPost({ spend: 3500, postData: { contents: JSON.stringify({ action: 'getDeals' }) } });
check('a slow request is still answered the same and the log names the action and the time', slow === 'answer-3500' && logLines.length === 1 && /Slow action "getDeals" took 3500 ms/.test(logLines[0]), logLines);
logLines = [];
var slow2 = doPost({ spend: 4000, postData: { contents: 'not json' } });
check('a slow request with an unreadable body is still answered and logged', slow2 === 'answer-4000' && /Slow action "\?"/.test(logLines[0]), logLines);
var slow3 = doPost({ spend: 4000 });
check('a slow request with no body at all does not crash', slow3 === 'answer-4000');
logLines = [];
var tm = stepTimer('getDeals');
CLOCK += 100; tm.mark('read'); CLOCK += 50; tm.mark('compute'); tm.done(function () { return 'x'; });
check('a quick timed action logs nothing', logLines.length === 0, logLines);
tm = stepTimer('getDeals');
CLOCK += 2500; tm.mark('read'); CLOCK += 900; tm.mark('compute'); tm.done(function () { return '79 deals'; });
check('a slow timed action logs every step and the extra info', logLines.length === 1 && /getDeals took 3400 ms: read 2500 ms, compute 900 ms \| 79 deals/.test(logLines[0]), logLines);
logLines = [];
tm = stepTimer('x'); CLOCK += 5000; tm.done(function () { throw new Error('describe broke'); });
check('a describe function that throws never breaks the request', logLines.length === 1 && /x took 5000 ms/.test(logLines[0]), logLines);
Date.now = realDateNow;

results;
