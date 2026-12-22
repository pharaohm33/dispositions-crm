// Runs the backend tests: pulls named functions out of backend/Code.gs and evaluates them with each tests/*_tests.js file against fake
// Google services. Shared by tests/run_node.js (Node, used by GitHub Actions) and tests/publish_driver.jxa (macOS osascript).
// host = { read(path) -> text, root }. Returns { report, failed }.
(function (host) {
  var code = host.read(host.root + '/backend/Code.gs');

  // The source of one top-level function, by brace matching. Strings, comments and regular expressions are skipped so a brace or a
  // quote inside them cannot throw the count off.
  function extract(name) {
    var i = code.indexOf('\nfunction ' + name + '(');
    if (i < 0) throw new Error('no function ' + name);
    var depth = 0, k = code.indexOf('{', i), inStr = null, esc = false;
    for (; k < code.length; k++) {
      var c = code[k];
      if (inStr) { if (esc) esc = false; else if (c === '\\') esc = true; else if (c === inStr) inStr = null; continue; }
      if (c === "'" || c === '"' || c === '`') { inStr = c; continue; }
      if (c === '/' && code[k + 1] === '/') { while (code[k] !== '\n') k++; continue; }
      if (c === '/' && code[k + 1] === '*') { k = code.indexOf('*/', k + 2) + 1; continue; }
      if (c === '/' && /(^|[(,=:\[!&|?{};+\-*%<>~^]|\breturn|\btypeof)\s*$/.test(code.slice(Math.max(0, k - 14), k))) {     // a regular expression
        var inClass = false;
        for (k++; k < code.length; k++) {
          if (code[k] === '\\') { k++; continue; }
          if (code[k] === '[') inClass = true; else if (code[k] === ']') inClass = false; else if (code[k] === '/' && !inClass) break;
        }
        continue;
      }
      if (c === '{') depth++;
      if (c === '}') { depth--; if (depth === 0) break; }
    }
    return code.slice(i + 1, k + 1);
  }

  // The real values of a few constants, so the tests follow the code. Declared with var so both runs can have them.
  var patterns = (code.match(/^const PRICE_MARKER_PATTERNS = \[[\s\S]*?^\];/m) || [''])[0].replace(/^const /, 'var ');
  var constants = (code.match(/^const (SESSION_HOURS|REP_STATE_CACHE_SECONDS|LOGIN_\w+|ARCHIVE_\w+|DEAD_LISTING_MARKERS|LIVE_CHECK_USER_AGENT|BLOCKED_CHECK_ERROR|BUYER_NUMBERS_\w+|AI_LIMIT_MESSAGE|CAPTCHA_\w+) = .*;$/gm) || []).join('\n').replace(/^const /gm, 'var ');

  function run(names, file, prefix) {
    var src = (prefix || '') + names.map(extract).join('\n') + '\n' + host.read(host.root + '/tests/' + file);
    return eval(src);
  }
  var publish = run(['parseDriveLink', 'githubSettings', 'githubCommitFiles', 'githubPutFileLegacy', 'publishFilesToGithub', 'collectDealPhotosFromDrive', 'publishDealPhotosFromDrive', 'readImageSize', 'imageSizesFromPage', 'optimizePageImages', 'publishDealPageToGithub', 'isTrue', 'isFalse', 'normUsername', 'normalizeText', 'findDealById', 'findRepByUsername', 'repCategoryList', 'repDealAreaLists', 'dealMatchesRepDealArea', 'loadAccessContext', 'canAccessDeal', 'activeRepUsernamesWithDealAccess', 'loadAssignModeData', 'applyDealAssignMode', 'adminGiveUnassignedRepsOpenPool', 'adminArchiveAllDeadDealPages', 'stepTimer', 'doPost', 'withLock', 'deleteRowsBlocks', 'windowCount', 'windowBump', 'captchaCacheKey', 'captchaUsed', 'markCaptchaUsed', 'signupCap', 'repEmailTaken', 'publicSignup', 'adminAddRep', 'dealIsActive', 'dealSourceKey', 'cleanBuyerNumbers', 'applyAddressSecrecy', 'adminAddDeal', 'findMyActiveRepPage', 'repSaveRepPage', 'clientErrorMessage', 'fetchSourceUrlWithRetry', 'checkSourceLinkDead', 'checkSourceLinkPrice', 'swapPriceInText', 'adminApplyPrice', 'adminListRepPages', 'adminRepAudience', 'recordDealView'], 'publish_tests.js', constants + '\n' + patterns + '\nvar MAX_PUBLISHED_PHOTOS_PER_DEAL = 24;\n');
  var auth = run(['isTrue', 'isFalse', 'normUsername', 'hmacHex', 'sha256Hex', 'hashPassword', 'makeSessionToken', 'parseSessionToken', 'refreshSessionToken', 'repStateCacheKey', 'currentRepState', 'liveSession', 'withSession', 'withAdminSession', 'adminSetRepAccess', 'login', 'splitCommaList', 'windowCount', 'windowBump', 'helpRateLimited', 'aiRateLimited', 'adminBulkAnalyzeBuyerCriteria', 'getSignupCaptcha', 'verifySignupCaptcha'], 'auth_tests.js', constants + '\n');
  var all = publish.concat(auth);
  var failed = all.filter(function (x) { return x.indexOf('FAIL') === 0; }).length;
  return { report: all.join('\n') + '\n' + failed + ' failed of ' + all.length, failed: failed };
})
