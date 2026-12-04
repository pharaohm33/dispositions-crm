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
function reset() { REPS = [rep()]; WRITES = []; NOW = 1700000000000; }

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
var adminTok = makeSessionToken(rep({ IsAdmin: true }));
check('withAdminSession lets an admin through and refreshes the token', (function () { var r = withAdminSession({ token: adminTok }, handler); return r.ok === true && called === 1 && !!r._token; })());
check('withAdminSession with a bad token says the session expired', withAdminSession({ token: 'bad' }, handler).sessionExpired === true);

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
