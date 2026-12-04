// Login, session tokens and the sign-up puzzle (captcha) of backend/Code.gs, against fake Sheets and Utilities services.
// These pin down what the code does today, so a later change that alters it shows up as a failing line.
var results = [];
function check(name, ok, extra) { results.push((ok ? 'PASS ' : 'FAIL ') + name + (ok ? '' : ' ' + JSON.stringify(extra))); }

// ---- fakes: a toy hash (stable for the same input, different for different input) stands in for HMAC and SHA-256 ----
function toyHash(s) { var h = 7, out = []; for (var r = 0; r < 8; r++) { for (var i = 0; i < s.length; i++) h = (h * 31 + s.charCodeAt(i) + r) | 0; out.push((h & 255) - 128); } return out; }
var Utilities = {
  DigestAlgorithm: { SHA_256: 'sha256' },
  computeHmacSha256Signature: function (value, secret) { return toyHash(secret + '|' + value); },
  computeDigest: function (alg, value) { return toyHash(value); },
  base64EncodeWebSafe: function (s) { return encodeURIComponent(s).replace(/\./g, '%2E'); },   // real base64 never contains a dot
  base64DecodeWebSafe: function (s) { return decodeURIComponent(s); },
  newBlob: function (x) { return { getDataAsString: function () { return x; } }; }
};
var SECRET = 'test-secret';
var PropertiesService = { getScriptProperties: function () { return { getProperty: function (k) { return k === 'SESSION_SECRET' ? SECRET : null; } }; } };
var NOW = 1700000000000;
var realNow = Date.now; Date.now = function () { return NOW; };
var realRandom = Math.random;

var CACHE = { store: {}, puts: 0, removed: [] };
// like the real cache, an entry disappears when its time to live is over
var CacheService = { getScriptCache: function () { return {
  get: function (k) { var e = CACHE.store[k]; return (e === undefined || (e.exp !== null && NOW >= e.exp)) ? null : e.v; },
  put: function (k, v, sec) { CACHE.puts++; CACHE.store[k] = { v: v, exp: sec ? NOW + sec * 1000 : null }; },
  remove: function (k) { CACHE.removed.push(k); delete CACHE.store[k]; } }; } };
function findRepByUsername(u) { SHEET_READS++; return REPS.filter(function (r) { return String(r.Username).trim().toLowerCase() === u; })[0]; }
function columnLookup() { return function (name) { return { AllAccess: 3, IsAdmin: 4, Active: 5, BulkAssignOverride: 6 }[name] || 1; }; }
var SHEET_READS = 0;
var REPS_SHEET = 'Reps', REP_COLUMNS = [];
var REPS = [], WRITES = [];
function getSheet() { return { getRange: function (row, col) { return { setValue: function (v) { WRITES.push({ row: row, col: col, value: v }); } }; } }; }
function sheetToObjects() { return REPS; }
function getColumnIndex(sheet, name) { return name === 'LastActive' ? 99 : 1; }

function rep(over) {
  var salt = over && over.Salt || 'salt1';
  var base = { Username: 'sam@x.com', Name: 'Sam', Salt: salt, PasswordHash: hashPassword('right-password', salt), Active: true, IsAdmin: false, AllAccess: false, PersonType: 'Buyer', _row: 5 };
  for (var k in (over || {})) base[k] = over[k];
  return base;
}
function reset() { REPS = [rep()]; WRITES = []; NOW = 1700000000000; CACHE = { store: {}, puts: 0, removed: [] }; SHEET_READS = 0; }

// ---- the shared cell and name helpers ----
check('isTrue reads true and "TRUE" only', isTrue(true) === true && isTrue('TRUE') === true && isTrue('true') === false && isTrue(false) === false && isTrue('') === false && isTrue(undefined) === false && isTrue(1) === false);
check('isFalse reads false and "FALSE" only (an empty cell is not "deactivated")', isFalse(false) === true && isFalse('FALSE') === true && isFalse('') === false && isFalse(undefined) === false && isFalse(true) === false && isFalse(0) === false);
check('normUsername trims and lower-cases, and an empty value is an empty string', normUsername('  Sam@X.com ') === 'sam@x.com' && normUsername(undefined) === '' && normUsername(null) === '' && normUsername(42) === '42');

// ---- password hashing ----
check('the same password with a different salt gives a different hash', hashPassword('pw', 'a') !== hashPassword('pw', 'b'));
check('the same password and salt always gives the same hash', hashPassword('pw', 'a') === hashPassword('pw', 'a'));

// ---- login ----
reset();
var ok = login({ username: 'sam@x.com', password: 'right-password' });
check('the right password logs in and returns a token, name and flags', ok.ok === true && !!ok.token && ok.name === 'Sam' && ok.username === 'sam@x.com' && ok.isAdmin === false && ok.allAccess === false && ok.personType === 'Buyer', ok);
check('a successful login records "last active" on that rep\'s row only', WRITES.length === 1 && WRITES[0].row === 5 && WRITES[0].col === 99 && typeof WRITES[0].value === 'string', WRITES);
var sess = parseSessionToken(ok.token);
check('the token carries the username, name, no admin flag and an expiry in about an hour', sess && sess.u === 'sam@x.com' && sess.n === 'Sam' && sess.a === false && sess.exp === NOW + 3600000, sess);

reset();
var bad = login({ username: 'sam@x.com', password: 'wrong' });
check('a wrong password is refused with the generic message and nothing is written', bad.ok === false && bad.error === 'Incorrect username or password.' && WRITES.length === 0 && !bad.token, bad);
var nouser = login({ username: 'nobody@x.com', password: 'right-password' });
check('an unknown user gets exactly the same message as a wrong password', nouser.ok === false && nouser.error === bad.error, nouser);

reset(); REPS = [rep({ Active: false })];
var dead1 = login({ username: 'sam@x.com', password: 'right-password' });
check('a deactivated account cannot log in (Active = false)', dead1.ok === false && /deactivated/.test(dead1.error) && !dead1.token, dead1);
REPS = [rep({ Active: 'FALSE' })];
check('a deactivated account cannot log in (Active = "FALSE" text)', login({ username: 'sam@x.com', password: 'right-password' }).ok === false);
REPS = [rep({ Active: 'TRUE' })];
check('Active = "TRUE" text still logs in', login({ username: 'sam@x.com', password: 'right-password' }).ok === true);

reset();
check('the username is matched ignoring case and spaces', login({ username: '  SAM@X.COM ', password: 'right-password' }).ok === true);
WRITES = [];
check('an empty username or password is refused before any lookup', login({ username: '', password: 'x' }).error === 'Username and password are required.' && login({ username: 'sam@x.com' }).error === 'Username and password are required.' && WRITES.length === 0, WRITES);

reset(); REPS = [rep({ IsAdmin: 'TRUE', AllAccess: true, BuyBoxStates: 'IL, FL', BuyBoxNationwide: 'TRUE' })];
var adm = login({ username: 'sam@x.com', password: 'right-password' });
check('an admin login carries the admin flag in both the reply and the token', adm.isAdmin === true && adm.allAccess === true && parseSessionToken(adm.token).a === true, adm);
check('the buy box comes back parsed', adm.buyBox.nationwide === true && adm.buyBox.states.join('|') === 'IL|FL', adm.buyBox);

// ---- login attempt limit ----
reset();
var fails = [];
for (var i = 0; i < 10; i++) fails.push(login({ username: 'sam@x.com', password: 'nope' }).error);
check('ten wrong passwords in a row each get the normal message', fails.every(function (e) { return e === 'Incorrect username or password.'; }), fails);
var locked = login({ username: 'sam@x.com', password: 'right-password' });
check('after ten wrong tries even the right password waits (until the 10 minutes are over)', locked.ok === false && /Too many sign-in attempts/.test(locked.error) && WRITES.length === 0, locked);
check('the lock is per username: another account is not affected', (function () { REPS = [rep(), rep({ Username: 'amy@x.com', _row: 6 })]; return login({ username: 'amy@x.com', password: 'right-password' }).ok === true; })());
NOW += 600000 - 1;
check('still locked one millisecond before the window ends', /Too many/.test(login({ username: 'sam@x.com', password: 'right-password' }).error || ''));
NOW += 2;
check('once the 10 minutes are over the right password works again', login({ username: 'sam@x.com', password: 'right-password' }).ok === true);
reset(); for (var j = 0; j < 9; j++) login({ username: 'sam@x.com', password: 'nope' });
check('a right password clears the count', login({ username: 'sam@x.com', password: 'right-password' }).ok === true && (function () { for (var k = 0; k < 9; k++) login({ username: 'sam@x.com', password: 'nope' }); return login({ username: 'sam@x.com', password: 'right-password' }).ok === true; })());
reset(); for (var q = 0; q < 10; q++) login({ username: 'ghost@x.com', password: 'nope' });
check('unknown usernames are counted too, with the same message (no way to tell who exists)', /Too many/.test(login({ username: 'ghost@x.com', password: 'nope' }).error), login({ username: 'ghost@x.com', password: 'nope' }));
check('a broken cache never locks anyone out', (function () { var saved = CacheService; CacheService = { getScriptCache: function () { return { get: function () { throw new Error('down'); }, put: function () { throw new Error('down'); }, remove: function () { throw new Error('down'); } }; } }; reset(); var r = []; for (var z = 0; z < 12; z++) r.push(login({ username: 'sam@x.com', password: 'nope' }).error); var ok2 = login({ username: 'sam@x.com', password: 'right-password' }).ok; CacheService = saved; return ok2 === true && r.every(function (e) { return e === 'Incorrect username or password.'; }); })());

// ---- AI use limit ----
function deepSeekChatJSON() { return { buyers: [] }; }
var BULK_CRITERIA_SEGMENT_PROMPT = 'p';
reset();
var repSession = { u: 'sam@x.com', a: false }, adminSession = { u: 'root@x.com', a: true };
var okAi = 0; for (var a = 0; a < 30; a++) if (adminBulkAnalyzeBuyerCriteria({ blob: 'x' }, repSession).ok) okAi++;
var over = adminBulkAnalyzeBuyerCriteria({ blob: 'x' }, repSession);
check('a rep gets 30 AI analyses per 10 minutes, then a plain "wait" message', okAi === 30 && over.ok === false && over.error === AI_LIMIT_MESSAGE, { okAi: okAi, over: over });
check('another rep is not affected', adminBulkAnalyzeBuyerCriteria({ blob: 'x' }, { u: 'amy@x.com', a: false }).ok === true);
check('an admin is never limited', (function () { for (var b = 0; b < 60; b++) if (!adminBulkAnalyzeBuyerCriteria({ blob: 'x' }, adminSession).ok) return false; return true; })());
NOW += 600000;
check('the limit starts over after 10 minutes', adminBulkAnalyzeBuyerCriteria({ blob: 'x' }, repSession).ok === true);
check('an empty paste is refused without using up the allowance', (function () { reset(); for (var e = 0; e < 40; e++) adminBulkAnalyzeBuyerCriteria({ blob: '' }, repSession); return adminBulkAnalyzeBuyerCriteria({ blob: 'x' }, repSession).ok === true; })());

// ---- session tokens ----
reset();
var tok = makeSessionToken(rep());
check('a fresh token parses', !!parseSessionToken(tok));
var parts = tok.split('.');
check('a token with a changed payload is rejected', parseSessionToken(Utilities.base64EncodeWebSafe(JSON.stringify({ u: 'sam@x.com', a: true, exp: NOW + 99999999 })) + '.' + parts[1]) === null);
check('a token with a changed signature is rejected', parseSessionToken(parts[0] + '.' + parts[1].slice(0, -1) + (parts[1].slice(-1) === 'a' ? 'b' : 'a')) === null);
SECRET = 'another-secret'; var otherTok = makeSessionToken(rep()); SECRET = 'test-secret';
check('a token signed with a different secret is rejected', parseSessionToken(otherTok) === null);
NOW += 3600000 + 1;
check('an expired token is rejected', parseSessionToken(tok) === null);
NOW = 1700000000000;
check('empty, missing and dotless tokens are rejected', parseSessionToken('') === null && parseSessionToken(undefined) === null && parseSessionToken('nodots') === null && parseSessionToken('a.b') === null);

// ---- withSession / withAdminSession ----
reset();
var called = 0;
function handler(body, session) { called++; return { ok: true, who: session.u }; }
check('withSession with no valid token never calls the handler and says the session expired', (function () { var r = withSession({ token: 'x' }, handler); return r.ok === false && r.sessionExpired === true && called === 0; })());
NOW += 1800000;
var r1 = withSession({ token: tok }, handler);
check('withSession with a good token calls the handler', r1.ok === true && r1.who === 'sam@x.com' && called === 1, r1);
check('every good request hands back a refreshed token with a new one-hour clock', parseSessionToken(r1._token).exp === NOW + 3600000, r1);
check('a handler that fails gets no refreshed token', withSession({ token: tok }, function () { return { ok: false, error: 'no' }; })._token === undefined);
NOW = 1700000000000;
called = 0;
var na = withAdminSession({ token: tok }, handler);
check('withAdminSession refuses a non-admin and never calls the handler', na.ok === false && na.error === 'Admin access required.' && called === 0, na);
REPS = [rep({ IsAdmin: true })]; CACHE.store = {};
var adminTok = makeSessionToken(rep({ IsAdmin: true }));
check('withAdminSession lets an admin through and refreshes the token', (function () { var r = withAdminSession({ token: adminTok }, handler); return r.ok === true && called === 1 && !!r._token; })());
check('withAdminSession with a bad token says the session expired', withAdminSession({ token: 'bad' }, handler).sessionExpired === true);

// ---- a token alone is not enough: the Reps sheet decides ----
reset();
var tokSam = makeSessionToken(rep());
check('a signed-in rep who is still active gets through', withSession({ token: tokSam }, handler).ok === true);
REPS = [rep({ Active: false })]; CACHE.store = {};
var rev = withSession({ token: tokSam }, handler);
check('a rep deactivated after logging in is cut off even with a valid token', rev.ok === false && rev.sessionExpired === true, rev);
REPS = [rep({ Active: 'FALSE' })]; CACHE.store = {};
check('the "FALSE" text counts as deactivated too', withSession({ token: tokSam }, handler).sessionExpired === true);
REPS = []; CACHE.store = {};
check('a rep removed from the sheet is cut off', withSession({ token: tokSam }, handler).sessionExpired === true);
REPS = [rep({ IsAdmin: false })]; CACHE.store = {};
var tokAdm = makeSessionToken(rep({ IsAdmin: true }));
var dem = withAdminSession({ token: tokAdm }, handler);
check('an admin who was demoted after logging in loses admin at once', dem.ok === false && dem.error === 'Admin access required.', dem);
check('a demoted admin\'s plain requests still work, as a non-admin', (function () { var seen; withSession({ token: tokAdm }, function (b, s) { seen = s; return { ok: true }; }); return seen && seen.a === false; })());
REPS = [rep({ AllAccess: true })]; CACHE.store = {};
check('all-access follows the sheet, not the old token', (function () { var seen; withSession({ token: tokSam }, function (b, s) { seen = s; return { ok: true }; }); return seen && seen.all === true; })());
check('the handler gets the live values but the token is not mutated', parseSessionToken(tokSam).all === false);

reset(); SHEET_READS = 0;
withSession({ token: tokSam }, handler); withSession({ token: tokSam }, handler); withSession({ token: tokSam }, handler);
check('three requests in a row read the sheet only once (30-second cache)', SHEET_READS === 1 && CACHE.puts === 1, { reads: SHEET_READS, puts: CACHE.puts });
check('the cache entry is kept for the stated time', REP_STATE_CACHE_SECONDS === 30);
check('a bad token never touches the sheet', (function () { var before = SHEET_READS; withSession({ token: 'junk' }, handler); return SHEET_READS === before; })());

reset(); REPS = [rep()];
withSession({ token: tokSam }, handler);
REPS = [rep({ Active: false })];
check('with a cached "active" answer the cut-off waits for the cache to expire (at most 30 seconds)', withSession({ token: tokSam }, handler).ok === true);
adminSetRepAccess({ username: 'Sam@x.com', active: false });
check('admin turning access off clears the cache at once', CACHE.removed.indexOf('repstate_sam@x.com') !== -1 && WRITES.some(function (w) { return w.col === 5 && w.value === false; }), { removed: CACHE.removed, writes: WRITES });
check('so the very next request is cut off', withSession({ token: tokSam }, handler).sessionExpired === true);
check('a broken cache never blocks anyone', (function () { var saved = CacheService; CacheService = { getScriptCache: function () { return { get: function () { throw new Error('cache down'); }, put: function () { throw new Error('cache down'); }, remove: function () {} }; } }; REPS = [rep()]; var r = withSession({ token: tokSam }, handler); CacheService = saved; return r.ok === true; })());

// ---- sign-up puzzle (captcha) ----
Math.random = function () { return 0; };
var c0 = getSignupCaptcha();
Math.random = function () { return 0.999999; };
var c1 = getSignupCaptcha();
Math.random = realRandom;
check('the puzzle target stays inside the track with room for the piece (40 to 239)', c0.targetX === 40 && c1.targetX === 239 && c0.trackWidth === 280, { c0: c0.targetX, c1: c1.targetX });
check('the puzzle expires in 5 minutes', c0.expiresAt === NOW + 300000, c0);
function answer(c, x, over) { var o = { captchaTargetX: c.targetX, captchaExpiresAt: c.expiresAt, captchaToken: c.token, captchaSubmittedX: x }; for (var k in (over || {})) o[k] = over[k]; return o; }
check('the exact spot passes', verifySignupCaptcha(answer(c0, c0.targetX)) === true);
check('14 pixels off, either side, still passes (the tolerance)', verifySignupCaptcha(answer(c0, c0.targetX + 14)) === true && verifySignupCaptcha(answer(c0, c0.targetX - 14)) === true);
check('15 pixels off fails', verifySignupCaptcha(answer(c0, c0.targetX + 15)) === false && verifySignupCaptcha(answer(c0, c0.targetX - 15)) === false);
check('an answer with the target changed fails, even if the slider matches it', verifySignupCaptcha(answer(c0, 200, { captchaTargetX: 200 })) === false);
check('an answer with a stretched expiry time fails', verifySignupCaptcha(answer(c0, c0.targetX, { captchaExpiresAt: c0.expiresAt + 1000 })) === false);
check('a wrong or missing token fails', verifySignupCaptcha(answer(c0, c0.targetX, { captchaToken: 'nope' })) === false && verifySignupCaptcha(answer(c0, c0.targetX, { captchaToken: '' })) === false);
check('missing or non-numeric fields fail', verifySignupCaptcha({}) === false && verifySignupCaptcha(answer(c0, 'abc')) === false && verifySignupCaptcha(answer(c0, c0.targetX, { captchaTargetX: 'x' })) === false);
NOW = c0.expiresAt;
check('right at the expiry time it still passes', verifySignupCaptcha(answer(c0, c0.targetX)) === true);
NOW = c0.expiresAt + 1;
check('one millisecond after the expiry it fails', verifySignupCaptcha(answer(c0, c0.targetX)) === false);
NOW = 1700000000000;
check('a puzzle signed with a different secret fails', (function () { SECRET = 'other'; var o = getSignupCaptcha(); SECRET = 'test-secret'; return verifySignupCaptcha(answer(o, o.targetX)) === false; })());

Date.now = realNow;
results;
