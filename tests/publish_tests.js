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
function getSheet() { return {}; }
function hashPassword(p, s) { return 'hash:' + s; }
function splitCommaList(v) { return String(v || '').split(',').map(function (x) { return x.trim(); }).filter(Boolean); }
function getSupportEmail() { return ''; }
function buildBuyBoxTags() { return []; }
function dealsMatchingArea() { return []; }
function beehiivUpsertSubscriber() {}
function adminGiveUnassignedRepsOpenPool() { return {}; }
var MailApp = { sendEmail: function () {} };
PropertiesService = { getScriptProperties: function () { return { getProperty: function () { return null; } }; } };
var SHEET_ROWS = [], APPENDED = [], LOCK_HELD_AT = { read: [], write: [] }, READS = 0, RACE_AFTER = 0;
function sheetToObjects() { READS++; LOCK_HELD_AT.read.push(LOCK.held); return (RACE_AFTER && READS > RACE_AFTER) ? SHEET_ROWS.concat([{ Username: 'new@x.com', Email: 'new@x.com' }]) : SHEET_ROWS.slice(); }
function appendRowByHeaders(sheet, obj) { LOCK_HELD_AT.write.push(LOCK.held); APPENDED.push(obj); }
function resetSignup() { LOCK = { held: false, acquired: 0, released: 0 }; SHEET_ROWS = []; APPENDED = []; LOCK_HELD_AT = { read: [], write: [] }; READS = 0; RACE_AFTER = 0; }
var SIGNUP = { email: 'new@x.com', name: 'New Person', password: 'longenough1', personType: 'Buyer' };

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

var loggedErrors = [];
var console = { error: function (m) { loggedErrors.push(m); } };
function parseSessionToken(t) { if (t === 'admin') return { a: true }; if (t === 'rep') return { a: false }; if (t === 'boom') throw new Error('bad secret'); return null; }
var boom = new Error('GitHub POST /git/blobs failed: HTTP 403 Resource not accessible');
var PLAIN = /Something went wrong on our side/;
check('a visitor with no login gets a plain message, not the internal text', PLAIN.test(clientErrorMessage(boom, { action: 'x' })) && clientErrorMessage(boom, { action: 'x' }).indexOf('GitHub') === -1);
check('a signed-in non-admin gets the plain message too', PLAIN.test(clientErrorMessage(boom, { action: 'x', token: 'rep' })));
check('an admin still sees the real error text', clientErrorMessage(boom, { action: 'x', token: 'admin' }).indexOf('GitHub POST') !== -1);
check('a broken token check never hides the reply', PLAIN.test(clientErrorMessage(boom, { action: 'x', token: 'boom' })));
check('the real error is always logged', loggedErrors.length === 5 && loggedErrors[0].indexOf('Action "x" failed') === 0, loggedErrors.length);
check('no body at all still gives the plain message', PLAIN.test(clientErrorMessage(boom, undefined)));

results;
