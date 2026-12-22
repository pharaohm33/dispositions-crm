/* ============================================================
   API HELPER + SESSION
   ============================================================ */

async function api(action, payload) {
  const session = getSession();
  const body = Object.assign({ action, token: session ? session.token : undefined }, payload || {});
  // Every call site checks res.ok and shows res.error, so a network failure
  // or a non-JSON response (e.g. the Apps Script deployment is down, or its
  // access setting bounced the POST to an HTML sign-in/error page instead
  // of running doPost) must resolve to that same shape -- otherwise the
  // promise rejects with nothing awaiting it, and from the user's side a
  // button click just silently does nothing forever.
  try {
    const res = await fetch(window.APP_CONFIG.APPS_SCRIPT_URL, {
      method: "POST",
      headers: { "Content-Type": "text/plain;charset=utf-8" },
      body: JSON.stringify(body)
    });
    let json;
    try {
      json = await res.json();
    } catch (parseErr) {
      return { ok: false, error: "Server returned an unexpected response (not JSON). The Apps Script deployment may be down or out of date -- ask admin to check it." };
    }
    // Sliding 1-hour inactivity window: every successful authenticated call
    // comes back with a freshly re-signed token (see withSession/
    // withAdminSession) -- swap it in so the clock keeps resetting while
    // someone's actually using the app. If a request instead comes back
    // sessionExpired (the LAST-issued token's hour finally passed with no
    // activity), log out to a clear screen immediately rather than leaving
    // a broken page up that looks like it's still logged in.
    if (json._token && session) {
      session.token = json._token;
      setSession(session);
    } else if (json.sessionExpired) {
      forceLogout("You were logged out after an hour of inactivity. Please log in again.");
    }
    return json;
  } catch (networkErr) {
    return { ok: false, error: "Could not reach the server. Check your connection and try again." };
  }
}

// Central "kick back to the login screen" -- used for the inactivity
// timeout above, and safe to call from anywhere else that needs it.
function forceLogout(message) {
  adminActingAsRep = false;
  adminActingAsBuyer = false;
  setSession(null);
  showView(null);
  if (message) {
    const errorEl = document.getElementById("login-error");
    if (errorEl) { errorEl.textContent = message; errorEl.classList.add("show"); }
  }
}

function getSession() {
  const raw = localStorage.getItem("disp_crm_session");
  if (!raw) return null;
  try { return JSON.parse(raw); } catch (err) { return null; }
}

function setSession(session) {
  if (session) localStorage.setItem("disp_crm_session", JSON.stringify(session));
  else localStorage.removeItem("disp_crm_session");
}

function statusClass(status) {
  return "status-" + String(status || "").toLowerCase().replace(/\s+/g, "-");
}

function esc(s) {
  return String(s === undefined || s === null ? "" : s).replace(/[&<>"']/g, function (c) {
    return { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c];
  });
}

// Shared by the Buyer's own Deals tab (filters the list down to matches)
// and admin's deal views (flags which Buyer accounts match a given deal,
// since there's no automated buyer-notification system yet -- this is
// what tells admin who to reach out to directly, or hand to a rep).
// State/City/Asset Category each optionally narrow the match (AND
// between dimensions, OR within a dimension's own list) -- Deal Type
// isn't matched here at all, since nothing on a deal records "Fix and
// Flip vs. Land vs. Buy and Hold" for it to check against; it's kept as
// reference info for admin to read, not something this can verify. A
// buyer who hasn't set any buy box criteria matches everything (nothing
// to narrow by), same as Nationwide explicitly checked.
function dealMatchesBuyBox(deal, buyBox) {
  if (!buyBox) return true;
  const categories = (buyBox.assetCategories || []).slice();
  if (buyBox.otherAssetClass) categories.push(buyBox.otherAssetClass);
  const dealTypes = buyBox.dealTypes || [];
  const hasAnyCriteria = buyBox.nationwide || (buyBox.states || []).length > 0 || (buyBox.cities || []).length > 0 || categories.length > 0 || dealTypes.length > 0 || (buyBox.financingTypes || []).length > 0;
  if (!hasAnyCriteria) return true;

  if (!buyBox.nationwide) {
    if ((buyBox.states || []).length > 0) {
      const states = buyBox.states.map(function (s) { return s.trim().toLowerCase(); });
      if (states.indexOf(String(deal.State || "").trim().toLowerCase()) === -1) return false;
    }
    if ((buyBox.cities || []).length > 0) {
      const cities = buyBox.cities.map(function (c) { return c.trim().toLowerCase(); });
      if (cities.indexOf(String(deal.City || "").trim().toLowerCase()) === -1) return false;
    }
  }
  if (categories.length > 0) {
    const cats = categories.map(function (c) { return c.trim().toLowerCase(); });
    if (cats.indexOf(String(deal.AssetCategory || "").trim().toLowerCase()) === -1) return false;
  }
  // Deal Type (Fix and Flip/Land/Buy and Hold) -- an OR match, same as the
  // rest of these criteria: any overlap between what the buyer wants and
  // what the deal is tagged counts. A deal with no DealTypes set at all
  // isn't excluded just because a buyer has a Strategy preference -- same
  // "no info yet, don't filter it out" treatment as an untagged AssetCategory
  // would get if a buyer had left that blank.
  if (dealTypes.length > 0) {
    const dealDealTypes = splitCommaList(deal.DealTypes).map(function (t) { return t.toLowerCase(); });
    if (dealDealTypes.length > 0) {
      const wanted = dealTypes.map(function (t) { return t.trim().toLowerCase(); });
      if (!wanted.some(function (t) { return dealDealTypes.indexOf(t) !== -1; })) return false;
    }
  }
  // Financing Type -- same "don't exclude on missing info" treatment as
  // Deal Type above: a buyer who's picked specific financing types they'll
  // consider only matches a deal whose own Financing Type is one of them;
  // a deal with no Financing Type set yet isn't excluded just because the
  // buyer has a preference.
  const financingTypes = buyBox.financingTypes || [];
  if (financingTypes.length > 0 && deal.FinancingType) {
    const wanted = financingTypes.map(function (f) { return f.trim().toLowerCase(); });
    if (wanted.indexOf(String(deal.FinancingType).trim().toLowerCase()) === -1) return false;
  }
  return true;
}

// Small colored tags for a deal's Fix and Flip/Land/Buy and Hold labels --
// shared by every place a deal shows up (rep deal card, both detail
// panels, admin deals table) so "what kind of deal is this" is visible at
// a glance without opening it, per the ask to make these tags "easily
// visible to everyone."
function dealTypeTagsHtml(dealTypesStr) {
  const types = splitCommaList(dealTypesStr);
  if (types.length === 0) return "";
  return types.map(function (t) {
    return '<span class="status-pill status-active-match" style="margin-right:4px;">' + esc(t) + '</span>';
  }).join("");
}

// Buyer-level status badges (Responsive / VIP / Top VIP Closed) -- shown to
// both reps and admin everywhere a buyer lead shows up. Accepts either a
// raw BuyerLeads row (admin/rep's own uploads, IsResponsive/IsVip/
// HasClosedDeal as sheet booleans) or a getMyPitches pitch object (already
// normalized to isResponsive/isVip/hasClosedDeal) via the isPitch flag.
// Closed always implies VIP (see updateBuyerLeadClosedStatus), so a closed
// buyer only ever shows "Top VIP Closed," never a separate "VIP" pill too.
// Small readout under the Purchase Criteria textarea on a buyer's admin
// detail page -- shows what DeepSeek actually understood from the last
// save, so admin can tell at a glance whether the analysis looks right
// (and re-save with clearer wording if not) rather than trusting a black
// box. "vague" gets called out explicitly since that's exactly the case
// (e.g. "review all NC land deals") that should only ever produce
// Potential Buyer Match, never a confident one.
// Every field DeepSeek actually extracted, laid out so admin can verify or
// catch a bad read (e.g. two different acreage/price tiers -- like a
// "10-30 acres up to $900K" minor-subdivision spec vs. a separate "25-100
// acres up to $3M" major-subdivision one -- collapsing into one flat
// range) BEFORE trusting it. Matching itself always re-reads the full raw
// text (see adminFindBuyerMatches), not this summary, so an imperfect
// extraction here doesn't silently degrade match quality -- but admin
// still has no way to catch a bad read without seeing it.
function parsedCriteriaDetailListHtml(parsed) {
  const rows = [];
  rows.push(["Area", parsed.nationwide ? "Nationwide" : (parsed.states || []).join(", ") || "—"]);
  if (parsed.counties && parsed.counties.length) rows.push(["Counties", parsed.counties.join(", ")]);
  if (parsed.radius_notes) rows.push(["Radius/drive-time", parsed.radius_notes]);
  if (parsed.min_acres || parsed.max_acres) {
    rows.push(["Acreage", (parsed.min_acres ? parsed.min_acres + "+ " : "") + (parsed.max_acres ? "up to " + parsed.max_acres : "") + " acres"]);
  }
  if (parsed.min_price || parsed.max_price) {
    rows.push(["Price", (parsed.min_price ? "$" + Number(parsed.min_price).toLocaleString() + "+ " : "") + (parsed.max_price ? "up to $" + Number(parsed.max_price).toLocaleString() : "")]);
  }
  if (parsed.asset_types && parsed.asset_types.length) rows.push(["Asset types", parsed.asset_types.join(", ")]);
  if (parsed.deal_types && parsed.deal_types.length) rows.push(["Strategy", parsed.deal_types.join(", ")]);
  return '<ul class="small-muted" style="margin:4px 0 0; padding-left:18px;">' +
    rows.map(function (r) { return "<li><strong>" + esc(r[0]) + ":</strong> " + esc(r[1]) + "</li>"; }).join("") +
    "</ul>";
}

function purchaseCriteriaSummaryHtml(lead) {
  if (!lead.PurchaseCriteriaRaw) return "";
  let parsed = null;
  try { parsed = JSON.parse(lead.PurchaseCriteriaParsed || "null"); } catch (e) {}
  if (!parsed) return '<p class="small-muted">Not analyzed yet — save to run it through DeepSeek.</p>';
  return '<p class="small-muted">' +
    '<strong>' + (parsed.specificity === "vague" ? "Vague — will only ever flag as Potential Match" : "Specific") + '.</strong> ' +
    esc(parsed.summary || "") +
    "</p>" + parsedCriteriaDetailListHtml(parsed);
}

function buyerStatusTagsHtml(obj, isPitch) {
  if (!obj) return "";
  const responsive = isPitch ? obj.isResponsive : (obj.IsResponsive === true || obj.IsResponsive === "TRUE");
  const vip = isPitch ? obj.isVip : (obj.IsVip === true || obj.IsVip === "TRUE");
  const closed = isPitch ? obj.hasClosedDeal : (obj.HasClosedDeal === true || obj.HasClosedDeal === "TRUE");
  // Independent of Responsive -- Responsive is system-tracked the moment
  // any real response ever comes in and never auto-clears; Unresponsive is
  // a separate manual call ("this one isn't panning out, stop chasing")
  // that also never auto-clears, so both can show together if a buyer
  // responded once long ago but has since gone quiet. Only an explicit
  // toggle changes either one.
  const unresponsive = isPitch ? obj.isUnresponsive : (obj.IsUnresponsive === true || obj.IsUnresponsive === "TRUE");
  const tags = [];
  if (closed) tags.push('<span class="status-pill status-vip-closed">Top VIP Closed</span>');
  else if (vip) tags.push('<span class="status-pill status-vip">VIP</span>');
  if (responsive) tags.push('<span class="status-pill status-responded">Responsive</span>');
  if (unresponsive) tags.push('<span class="status-pill status-unresponsive">Unresponsive</span>');
  return tags.join(" ");
}

// Admin-only "who brought this buyer in" tag -- never rendered in any
// rep-facing view (My Buyer List, My Pitches), even for a rep's own
// uploads, per the explicit design: reps see the status tags above but
// never the uploader tag, for themselves or anyone else. Only admin sees
// this, so admin knows exactly who to pay/credit for the relationship.
// adminReps (loaded once at admin login, see initAdminView) is the one
// reliable place with every rep's Name/Phone/Email regardless of which
// admin tab is currently active -- used to turn a bare username on any
// admin-only tag into something admin can actually act on (call/text/
// email that rep directly) without a detour through the Team tab first.
function repContactSuffix(username) {
  const rep = (typeof adminReps !== "undefined" ? adminReps : []).find(function (r) { return r.username === username; });
  if (!rep) return "";
  const bits = [rep.phone, rep.email].filter(Boolean);
  return bits.length > 0 ? " (" + bits.map(esc).join(" · ") + ")" : "";
}

function uploaderTagHtml(uploadedBy) {
  if (!uploadedBy) return "";
  return '<span class="status-pill status-uploaded-by">Uploaded by ' + esc(uploadedBy) + repContactSuffix(uploadedBy) + '</span>';
}

// Same admin-only visibility as uploaderTagHtml -- who got the FIRST real
// response out of this buyer (see addPitchContact's FirstResponsiveBy),
// distinct from "given to" on any one pitch since a buyer can have
// multiple pitches/reps across different deals over time, and this is
// specifically who actually earned the "Responsive" tag.
function firstResponsiveTagHtml(username) {
  if (!username) return "";
  return '<span class="status-pill status-uploaded-by">First response: ' + esc(username) + repContactSuffix(username) + '</span>';
}

// Admin-only, admin-curated list of every rep currently tagged onto this
// buyer for record keeping (see adminUpdateBuyerLeadRepTags) -- separate
// from UploadedBy and FirstResponsiveBy, which are both set automatically
// and never edited directly. A rep only disappears from this list when
// admin explicitly removes them (e.g. they've gone unresponsive or
// stopped working the buyer), never automatically.
function assignedRepsTagHtml(assignedReps) {
  const usernames = splitCommaList(assignedReps);
  if (usernames.length === 0) return "";
  return usernames.map(function (u) {
    return '<span class="status-pill status-uploaded-by">Tagged: ' + esc(u) + repContactSuffix(u) + '</span>';
  }).join(" ");
}

// A visible confirmation that a click actually registered -- separate from
// (and in addition to) any inline result text, since a small line of text
// under a button is easy to miss and is exactly what leads to a second,
// duplicate click "just in case."
function showToast(message, isError) {
  const container = document.getElementById("toast-container");
  if (!container) return;
  const toast = document.createElement("div");
  toast.className = "toast" + (isError ? " error" : "");
  toast.innerHTML = '<span class="toast-icon">' + (isError ? "&#10005;" : "&#10003;") + '</span><span>' + esc(message) + '</span>';
  container.appendChild(toast);
  requestAnimationFrame(function () { toast.classList.add("show"); });
  setTimeout(function () {
    toast.classList.remove("show");
    setTimeout(function () { toast.remove(); }, 200);
  }, 2800);
}

// GrossMargin/AsIsEquity come from the backend as plain numbers (or null
// if the fields behind them aren't all set yet) -- this just formats
// either for display, with a distinct message for the "not enough info
// yet" case.
function formatComputedMargin(value, missingHint) {
  if (value === null || value === undefined) return "&mdash; (needs " + missingHint + ")";
  const rounded = Math.round(value);
  return (rounded < 0 ? "-$" + Math.abs(rounded).toLocaleString() : "$" + rounded.toLocaleString());
}
function formatGrossMargin(value) {
  return formatComputedMargin(value, "ARV, Rehab Estimate, and Price");
}
function formatAsIsEquity(value) {
  return formatComputedMargin(value, "As-Is Value and Price");
}

// Plain-text version of the same "general deal info" a rep already sees
// in the deal's info banner -- same fields, same order, same "only show
// what's actually set" rule -- reformatted for pasting into a text/email
// to a buyer instead of rendering as HTML. &mdash; -> a real em dash since
// this is going into plain text, not innerHTML.
// Cuts to the nearest whole word under maxLen rather than mid-word, so a
// shortened description doesn't end on half a chopped-off word right
// before the "...".
function truncateText(text, maxLen) {
  if (text.length <= maxLen) return text;
  return text.slice(0, maxLen).replace(/\s+\S*$/, "") + "...";
}

function parseMoneyNumber(raw) {
  const cleaned = String(raw || "").replace(/[$,\s]/g, "");
  return /^\d+(\.\d+)?$/.test(cleaned) ? Number(cleaned) : null;
}

function quotedPriceWithFee(price, fee) {
  const base = parseMoneyNumber(price);
  return base === null ? null : Math.round(base + fee);
}

// repFee (optional) is the rep's own fee on top of the deal's price. When
// set, the quoted Asking Price includes it, and the Gross Margin / As-Is
// Equity lines are left out since admin's figures were computed off the
// unmarked price and would no longer be accurate.
function buildBuyerShareText(deal, shortenDescription, repFee, repLink) {
  const lines = [];
  const quotedPrice = repFee > 0 ? quotedPriceWithFee(deal.Price, repFee) : null;
  const priceMarkedUp = quotedPrice !== null;
  if (priceMarkedUp) lines.push("Asking Price: " + formatAdminMoney(String(quotedPrice)));
  else if (deal.Price) lines.push("Asking Price: " + formatAdminMoney(deal.Price));
  if (deal.ARV) lines.push("ARV: " + formatAdminMoney(deal.ARV));
  if (deal.RehabEstimate) lines.push("Rehab Estimate: " + formatAdminMoney(deal.RehabEstimate));
  if (!priceMarkedUp && (deal.ARV || deal.RehabEstimate)) lines.push("Gross Margin: " + formatGrossMargin(deal.GrossMargin).replace(/&mdash;/g, "—"));
  if (deal.AsIsValue) lines.push("As-Is Value: " + formatAdminMoney(deal.AsIsValue));
  if (!priceMarkedUp && deal.AsIsValue) lines.push("As-Is Equity: " + formatAsIsEquity(deal.AsIsEquity).replace(/&mdash;/g, "—"));
  if (deal.FinancingType) lines.push("Financing Type: " + deal.FinancingType);
  if (deal.Description) {
    let desc = shortenDescription ? truncateText(deal.Description, 220) : deal.Description;
    // Same rule as the rep's public page: any figure equal to the deal's
    // price becomes the raised price. Derived all-in / profit figures get
    // flagged below since they can't be recomputed.
    if (priceMarkedUp) {
      const basePrice = parseMoneyNumber(deal.Price);
      desc = desc.replace(/\$\s?\d{1,3}(?:,\d{3})+(?:\.\d+)?/g, function (m) {
        return Math.round(parseMoneyNumber(m.replace("$", ""))) === Math.round(basePrice) ? formatAdminMoney(String(quotedPrice)) : m;
      });
      // Profit-style figures were computed off the source price.
      desc = desc.replace(/((?:net |gross |estimated |projected |potential )?(?:profit|spread|margin|roi|return|equity|capital recovered|cash[\s-]?on[\s-]?cash)(?: of| at| is| =|:)?[^$\d%]{0,20})(~?\d+(?:\.\d+)?\s?%|~?\$\s?\d+(?:,\d{3})*(?:\.\d+)?(?:\s?(?:MM|M|K|k)\b)?)(?! \(before assignment fee\))/gi, "$1$2 (before assignment fee)");
      desc = desc.replace(/(all[\s-]?in(?: cost| basis)?|total (?:cost|investment|basis|capital|acquisition(?: cost)?)|cost basis)([^$\d]{0,30})(~?\$\s?\d+(?:,\d{3})*(?:\.\d+)?(?:\s?(?:MM|M|K|k)\b)?)(?! \+ assignment fee)/gi, "$1$2$3 + assignment fee");
    }
    lines.push(desc);
  }
  // Reads live off the deal record every time this is copied -- never
  // baked into the stored Description text itself, so it's always
  // current with no regeneration step needed if the page URL ever changes.
  if (deal.PublicPageUrl) lines.push("Full listing: " + (repLink || deal.PublicPageUrl));
  if (deal.GeneralDriveLink) lines.push("Deal Link with pictures: " + deal.GeneralDriveLink);
  return lines.join("\n");
}

// The "deal sheet" sent to a buyer who matches several deals at once --
// Deal Code/City/State/County plus Asking Price/ARV/As-Is Value only
// (whichever are actually set), same fields the buyer asked for. Never
// includes the street address, matching the existing pitch SOP (Deal
// Code/City/State/County/price to a buyer, never the address) regardless
// of whether the admin/rep viewing this screen can see it themselves.
function buildMultiDealShareText(matches) {
  return matches.map(function (m) {
    const lines = [(m.dealCode ? m.dealCode + " — " : "") + [m.city, m.state].filter(Boolean).join(", ") + (m.county ? " (" + m.county + " County)" : "")];
    if (m.price) lines.push("Asking Price: " + formatAdminMoney(m.price));
    if (m.arv) lines.push("ARV: " + formatAdminMoney(m.arv));
    if (m.asIsValue) lines.push("As-Is Value: " + formatAdminMoney(m.asIsValue));
    return lines.join("\n");
  }).join("\n\n");
}

function formatDate(iso) {
  if (!iso) return "";
  const d = new Date(iso);
  if (isNaN(d.getTime())) return String(iso);
  return d.toLocaleDateString(undefined, { month: "short", day: "numeric", year: "numeric" }) +
    " " + d.toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" });
}


/* ============================================================
   HELP CHAT (DeepSeek answers from site knowledge; unanswered
   questions go to admin by email, with a text-message option)
   ============================================================ */

const helpChatMessages = [];

function helpChatAdd(role, text) {
  const log = document.getElementById("help-chat-log");
  const div = document.createElement("div");
  div.className = "help-msg " + (role === "user" ? "user" : "bot");
  div.textContent = text;
  log.appendChild(div);
  log.scrollTop = log.scrollHeight;
  return div;
}

function setHelpChatVisible(visible) {
  document.getElementById("help-chat-btn").hidden = !visible;
  if (!visible) {
    document.getElementById("help-chat-panel").hidden = true;
    helpChatMessages.length = 0;
    document.getElementById("help-chat-log").innerHTML = "";
    document.getElementById("help-chat-admin-note").textContent = "";
  }
}

function openHelpChat() {
  document.getElementById("help-chat-panel").hidden = false;
  document.getElementById("help-chat-btn").hidden = true;
  if (!helpChatMessages.length && !document.getElementById("help-chat-log").children.length) {
    helpChatAdd("bot", "Hi! Ask me how anything on SendMyBuyer works. If I can't answer, press \"Talk to admin\" below.");
  }
  document.getElementById("help-chat-input").focus();
}

document.getElementById("help-chat-btn").addEventListener("click", openHelpChat);
document.getElementById("help-chat-close").addEventListener("click", function () {
  document.getElementById("help-chat-panel").hidden = true;
  document.getElementById("help-chat-btn").hidden = !getSession();
});

async function sendHelpChat() {
  const input = document.getElementById("help-chat-input");
  const sendBtn = document.getElementById("help-chat-send");
  const text = input.value.trim();
  if (!text || sendBtn.disabled) return;
  input.value = "";
  helpChatMessages.push({ role: "user", text: text });
  helpChatAdd("user", text);
  sendBtn.disabled = true;
  const thinking = helpChatAdd("bot", "Thinking…");
  const res = await api("helpChat", { messages: helpChatMessages.slice(-8) });
  sendBtn.disabled = false;
  if (!res.ok) { thinking.textContent = res.error || "Something went wrong. Try again or press Talk to admin."; helpChatMessages.pop(); return; }
  thinking.textContent = res.answer;
  helpChatMessages.push({ role: "assistant", text: res.answer });
  if (res.answered === false) document.getElementById("help-chat-admin-note").textContent = "Not what you needed? Press the button above to reach admin.";
}

document.getElementById("help-chat-send").addEventListener("click", sendHelpChat);
document.getElementById("help-chat-input").addEventListener("keydown", function (e) {
  if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); sendHelpChat(); }
});

document.getElementById("help-chat-admin-btn").addEventListener("click", async function () {
  const btn = this;
  const noteEl = document.getElementById("help-chat-admin-note");
  if (btn.disabled) return;
  const lastQuestion = helpChatMessages.filter(function (m) { return m.role === "user"; }).slice(-1)[0];
  btn.disabled = true;
  const res = await api("helpTalkToAdmin", { messages: helpChatMessages.slice(-12), note: lastQuestion ? lastQuestion.text : "" });
  btn.disabled = false;
  if (!res.ok) { noteEl.textContent = res.error || "Could not reach admin."; return; }
  helpChatAdd("bot", "Sent. Admin got your question and will get back to you at your account email.");
  noteEl.textContent = "";
  const phone = joinContactCache && joinContactCache.phone;
  if (phone) {
    const smsBody = "SendMyBuyer help: " + (lastQuestion ? lastQuestion.text : "I have a question") + " (" + ((getSession() || {}).name || "") + ")";
    const digits = phone.replace(/[^\d+]/g, "");
    const link = document.createElement("a");
    link.href = "sms:" + digits + "?&body=" + encodeURIComponent(smsBody);
    link.textContent = "Text admin at " + phone + " too";
    link.style.cssText = "display:inline-block;margin-top:4px;font-weight:600;";
    noteEl.appendChild(link);
  }
});

/* ============================================================
   BOOT / ROUTING
   ============================================================ */

const els = {};
["login-view", "rep-view", "admin-view", "who-label", "header-support-label", "logout-btn",
 "switch-view-rep-btn", "switch-view-buyer-btn", "switch-view-back-btn"].forEach(function (id) {
  els[id] = document.getElementById(id);
});

// Same "Want to Join?" phone number used pre-login and for the
// Wholesaler/Realtor/Other interested-buyer text-SOP -- also shown as a
// general support contact in the header once any rep is logged in, not
// just those two other places. Admin doesn't need to see it (they're the
// ones who set it). Called both from showView (session changes) and once
// loadJoinContact resolves, since whichever of the two loads last is what
// actually has the data to show.
function updateHeaderSupportLabel() {
  const session = getSession();
  if (session && !session.isAdmin && joinContactCache && joinContactCache.phone) {
    els["header-support-label"].textContent = "Support: " + joinContactCache.phone;
    els["header-support-label"].hidden = false;
  } else {
    els["header-support-label"].hidden = true;
  }
}

// Lets an admin drop into the same screens a rep (or buyer) uses -- handy
// for previewing what that category of user actually sees, or working
// deals directly without a second login. Purely a display toggle: the
// session and its permissions never change, admin just chooses which UI
// to look at, and getEffectiveSession() below is the only place that
// pretends personType is "Buyer" for rendering -- the real stored session
// (and its auth token) is never touched. Resets to the admin view on
// logout / next login rather than persisting, so it's always the default.
let adminActingAsRep = false;
let adminActingAsBuyer = false;

// Every rep-view render that branches on session.personType (build-your-
// own-list vs. Buy Box UI, etc.) should read through this instead of
// getSession() directly, so "Work as Buyer" actually changes what admin
// sees. Anything that isn't UI branching (API calls, the auth token
// itself) should keep using getSession() as normal.
function getEffectiveSession() {
  const session = getSession();
  if (session && session.isAdmin && adminActingAsBuyer) {
    return Object.assign({}, session, { personType: "Buyer" });
  }
  return session;
}

function showView(session) {
  els["login-view"].hidden = !!session;
  ["public-nav", "public-top", "public-bottom", "public-footer"].forEach(function (id) {
    var el = document.getElementById(id);
    if (el) el.hidden = !!session;
  });
  document.body.classList.toggle("is-member", !!session);
  var memberHero = document.getElementById("member-hero");
  if (memberHero) memberHero.hidden = !session;
  els["rep-view"].hidden = true;
  els["admin-view"].hidden = true;
  els["who-label"].hidden = !session;
  els["logout-btn"].hidden = !session;
  const showSwitchButtons = !!session && session.isAdmin;
  const actingAsSomeone = adminActingAsRep || adminActingAsBuyer;
  els["switch-view-rep-btn"].hidden = !showSwitchButtons || actingAsSomeone;
  els["switch-view-buyer-btn"].hidden = !showSwitchButtons || actingAsSomeone;
  els["switch-view-back-btn"].hidden = !showSwitchButtons || !actingAsSomeone;
  updateHeaderSupportLabel();
  setHelpChatVisible(!!session);

  if (!session) return;
  els["who-label"].textContent = session.name + (session.isAdmin ? " (Admin)" : "") +
    (adminActingAsBuyer ? " — viewing as Buyer" : adminActingAsRep ? " — viewing as Rep" : "");

  (function () {
    var eff = getEffectiveSession() || session;
    var first = String(session.name || "").trim().split(/\s+/)[0] || "";
    var admin = session.isAdmin && !actingAsSomeone;
    var buyer = !admin && eff.personType === "Buyer";
    var set = function (id, text) { var el = document.getElementById(id); if (el) el.textContent = text; };
    set("member-hero-eyebrow", admin ? "Admin dashboard" : buyer ? "Your private deal feed" : "Dispositions team");
    set("member-hero-title", first ? "Welcome back, " + first : "Welcome back");
    set("member-hero-sub", admin ? "Manage deals, buyers and your team from one place."
      : buyer ? "Off-market deals matched to your buy box, updated as new deals come in."
      : "Work your deals and build your buyer list. Everything you need is below.");
  })();

  if (session.isAdmin && !actingAsSomeone) {
    els["admin-view"].hidden = false;
    initAdminView();
  } else {
    els["rep-view"].hidden = false;
    initRepView();
  }
}

document.getElementById("switch-view-rep-btn").addEventListener("click", function () {
  adminActingAsRep = true;
  adminActingAsBuyer = false;
  showView(getSession());
});

document.getElementById("switch-view-buyer-btn").addEventListener("click", function () {
  adminActingAsRep = false;
  adminActingAsBuyer = true;
  showView(getSession());
});

document.getElementById("switch-view-back-btn").addEventListener("click", function () {
  adminActingAsRep = false;
  adminActingAsBuyer = false;
  showView(getSession());
});

document.getElementById("logout-btn").addEventListener("click", function () {
  adminActingAsRep = false;
  adminActingAsBuyer = false;
  setSession(null);
  showView(null);
});

document.getElementById("login-btn").addEventListener("click", doLogin);
document.getElementById("login-password").addEventListener("keydown", function (e) {
  if (e.key === "Enter") doLogin();
});

async function doLogin() {
  const username = document.getElementById("login-username").value.trim();
  const password = document.getElementById("login-password").value;
  const errorEl = document.getElementById("login-error");
  errorEl.classList.remove("show");
  if (!username || !password) {
    errorEl.textContent = "Enter both a username and password.";
    errorEl.classList.add("show");
    return;
  }
  const res = await api("login", { username: username, password: password });
  if (!res.ok) {
    errorEl.textContent = res.error || "Login failed.";
    errorEl.classList.add("show");
    return;
  }
  setSession(res);
  showView(res);
  maybeFireAddressRequestFromUrl();
}

/* ---------- Sign Up / Forgot Password (login screen) ---------- */

document.getElementById("show-signup-link").addEventListener("click", function () {
  document.getElementById("login-form-card").hidden = true;
  document.getElementById("signup-form-card").hidden = false;
  loadSignupCaptcha();
});

// A homegrown, no-dependency slider-puzzle CAPTCHA on the signup form --
// see getSignupCaptcha/verifySignupCaptcha in Code.gs for what this is
// (and isn't) meant to stop. The server picks targetX and signs it; the
// piece canvas always shows the real background art from that exact
// spot, so the puzzle only visually "completes" once the slider's value
// matches targetX (within a few px tolerance, checked again server-side
// on submit -- the client-side check is just for the on-screen feedback).
let signupCaptcha = null;

async function loadSignupCaptcha() {
  const statusEl = document.getElementById("signup-captcha-status");
  statusEl.textContent = "Loading puzzle…";
  const res = await api("getSignupCaptcha", {});
  if (!res.ok) { statusEl.textContent = "Could not load the puzzle — try reopening Sign Up."; return; }
  signupCaptcha = res;
  document.getElementById("signup-captcha-slider").max = res.trackWidth - 40;
  document.getElementById("signup-captcha-slider").value = 0;
  drawSignupCaptcha(0);
  statusEl.textContent = "Drag the slider until the piece drops into place.";
}

function drawSignupCaptcha(sliderX) {
  if (!signupCaptcha) return;
  const w = signupCaptcha.trackWidth, h = 140, pieceW = 40;
  const bgCanvas = document.getElementById("signup-captcha-canvas");
  const pieceCanvas = document.getElementById("signup-captcha-piece");
  bgCanvas.width = w;
  const bgCtx = bgCanvas.getContext("2d");
  const pieceCtx = pieceCanvas.getContext("2d");

  // Deterministic per-challenge "art" so it looks the same across
  // redraws of the same challenge (seeded off targetX+expiresAt) instead
  // of jittering every slider move.
  let seed = (signupCaptcha.targetX * 9301 + signupCaptcha.expiresAt) % 233280;
  function rand() { seed = (seed * 9301 + 49297) % 233280; return seed / 233280; }

  bgCtx.fillStyle = "#eef2ee";
  bgCtx.fillRect(0, 0, w, h);
  for (let i = 0; i < 14; i++) {
    bgCtx.fillStyle = "hsl(" + Math.floor(rand() * 360) + ", 45%, 75%)";
    bgCtx.beginPath();
    bgCtx.arc(rand() * w, rand() * h, 10 + rand() * 22, 0, Math.PI * 2);
    bgCtx.fill();
  }

  // Piece canvas shows exactly the art that sits at the true target spot,
  // cropped straight from the background -- this is what has to visually
  // "click into" the outlined notch once dragged to the right spot.
  pieceCtx.clearRect(0, 0, pieceW, h);
  pieceCtx.drawImage(bgCanvas, signupCaptcha.targetX, 0, pieceW, h, 0, 0, pieceW, h);
  pieceCanvas.style.left = sliderX + "px";

  // Notch outline at the true target spot, and a dimmed cutout so it
  // reads as "a piece is missing here" until the piece lands on it.
  bgCtx.save();
  bgCtx.globalAlpha = 0.35;
  bgCtx.fillStyle = "#1b2a22";
  bgCtx.fillRect(signupCaptcha.targetX, 0, pieceW, h);
  bgCtx.restore();
  bgCtx.strokeStyle = "#ffffff";
  bgCtx.lineWidth = 2;
  bgCtx.strokeRect(signupCaptcha.targetX + 1, 1, pieceW - 2, h - 2);
}

document.getElementById("signup-captcha-slider").addEventListener("input", function () {
  drawSignupCaptcha(Number(this.value));
});
document.getElementById("show-login-link").addEventListener("click", function () {
  document.getElementById("signup-form-card").hidden = true;
  document.getElementById("login-form-card").hidden = false;
});

// Same contact info as the "Want to Join?" card below -- support for
// forgot-password is deliberately this same admin-configurable contact,
// not a separate concept, and not a self-service reset link (there's no
// email-sending flow for that; someone has to know it's really you).
let joinContactCache = null;
document.getElementById("forgot-password-link").addEventListener("click", function () {
  const textEl = document.getElementById("forgot-password-text");
  const parts = [];
  if (joinContactCache) {
    if (joinContactCache.name) parts.push(esc(joinContactCache.name));
    if (joinContactCache.phone) parts.push(esc(joinContactCache.phone));
    if (joinContactCache.email) parts.push('<a href="mailto:' + esc(joinContactCache.email) + '">' + esc(joinContactCache.email) + '</a>');
  }
  textEl.innerHTML = parts.length > 0
    ? '<strong>Forgot your password?</strong> Contact ' + parts.join(" &middot; ") + ' to have it reset.'
    : '<strong>Forgot your password?</strong> Contact your admin to have it reset.';
  textEl.hidden = false;
});

// The signup form loads before any session exists, so this uses a
// dedicated public (unauthenticated) action rather than the normal
// getAssetCategoryOptions, which requires a logged-in session.
let signupAssetCategoriesCache = [];
const BUY_BOX_DEAL_TYPES = ["Fix and Flip", "Land", "Buy and Hold"];
// Same fixed list as backend FINANCING_TYPES (Code.gs) -- how a deal can
// be purchased, shown alongside its other financials.
const FINANCING_TYPES = ["All Cash", "Investment Loan (Ex: Hard Money, Bridge, DSCR, New Construction Loan)", "Seller Financing", "Seller Carryback/\"Stack Method\" (Seller Preferred Equity / Seller carry in 2nd Lien)"];

async function loadSignupBuyBoxOptions() {
  document.getElementById("signup-buybox-dealtypes").innerHTML = BUY_BOX_DEAL_TYPES.map(function (t) {
    return '<label class="checkbox-row" style="margin:0 12px 6px 0;"><input type="checkbox" class="signup-buybox-dealtype-checkbox" value="' + esc(t) + '"> ' + esc(t) + '</label>';
  }).join("");
  document.getElementById("signup-buybox-financingtypes").innerHTML = FINANCING_TYPES.map(function (f) {
    return '<label class="checkbox-row" style="margin:0 12px 6px 0;"><input type="checkbox" class="signup-buybox-financingtype-checkbox" value="' + esc(f) + '"> ' + esc(f) + '</label>';
  }).join("");
  const res = await api("getSignupAssetCategoryOptions", {});
  if (!res.ok) return;
  signupAssetCategoriesCache = res.categories;
  document.getElementById("signup-buybox-categories").innerHTML = signupAssetCategoriesCache.map(function (c) {
    return '<label class="checkbox-row" style="margin:0 12px 6px 0;"><input type="checkbox" class="signup-buybox-category-checkbox" value="' + esc(c) + '"> ' + esc(c) + '</label>';
  }).join("");
}

document.getElementById("signup-persontype").addEventListener("change", function () {
  const isBuyer = this.value === "Buyer";
  document.getElementById("signup-buybox-section").hidden = !isBuyer;
  if (isBuyer && signupAssetCategoriesCache.length === 0) loadSignupBuyBoxOptions();
  // Deal Area (states/cities they'd like to sell deals in) is the mirror
  // image of a Buyer's Buy Box -- shown for everyone EXCEPT a Buyer, once
  // they've picked a type at all.
  document.getElementById("signup-dealarea-section").hidden = !this.value || isBuyer;
});

function collectSignupBuyBox() {
  return {
    buyBoxNationwide: document.getElementById("signup-buybox-nationwide").checked,
    buyBoxStates: document.getElementById("signup-buybox-states").value.split(",").map(function (s) { return s.trim(); }).filter(Boolean),
    buyBoxCities: document.getElementById("signup-buybox-cities").value.split(",").map(function (s) { return s.trim(); }).filter(Boolean),
    buyBoxDealTypes: Array.from(document.querySelectorAll(".signup-buybox-dealtype-checkbox:checked")).map(function (cb) { return cb.value; }),
    buyBoxAssetCategories: Array.from(document.querySelectorAll(".signup-buybox-category-checkbox:checked")).map(function (cb) { return cb.value; }),
    buyBoxOtherAssetClass: document.getElementById("signup-buybox-other").value.trim(),
    buyBoxFinancingTypes: Array.from(document.querySelectorAll(".signup-buybox-financingtype-checkbox:checked")).map(function (cb) { return cb.value; }),
    buyBoxNotes: document.getElementById("signup-buybox-notes").value.trim()
  };
}

function collectSignupDealArea() {
  return {
    dealAreaStates: document.getElementById("signup-dealarea-states").value.split(",").map(function (s) { return s.trim(); }).filter(Boolean),
    dealAreaCities: document.getElementById("signup-dealarea-cities").value.split(",").map(function (s) { return s.trim(); }).filter(Boolean),
    paymentEntityName: document.getElementById("signup-payment-entity").value.trim(),
    paymentDriveLink: document.getElementById("signup-payment-drivelink").value.trim()
  };
}

document.getElementById("signup-btn").addEventListener("click", async function () {
  const btn = this;
  const name = document.getElementById("signup-name").value.trim();
  const email = document.getElementById("signup-email").value.trim();
  const phone = document.getElementById("signup-phone").value.trim();
  const smsConsent = document.getElementById("signup-sms-consent").checked;
  const personType = document.getElementById("signup-persontype").value;
  const password = document.getElementById("signup-password").value;
  const confirm = document.getElementById("signup-confirm").value;
  const errorEl = document.getElementById("signup-error");
  errorEl.classList.remove("show");
  if (!name || !email || !password) {
    errorEl.textContent = "Name, email, and password are required.";
    errorEl.classList.add("show");
    return;
  }
  if (!personType) {
    errorEl.textContent = "Select what best describes you.";
    errorEl.classList.add("show");
    return;
  }
  // The SMS box is optional and unchecked by default -- but if someone
  // ticks it, there has to be a real mobile number to consent for.
  if (smsConsent && phone.replace(/\D/g, "").length < 10) {
    errorEl.textContent = "Enter your full mobile number to receive text messages, or uncheck the text message box.";
    errorEl.classList.add("show");
    return;
  }
  if (password.length < 8) {
    errorEl.textContent = "Password must be at least 8 characters.";
    errorEl.classList.add("show");
    return;
  }
  if (password !== confirm) {
    errorEl.textContent = "Passwords don't match.";
    errorEl.classList.add("show");
    return;
  }
  if (!signupCaptcha) {
    errorEl.textContent = "Puzzle didn't load — try reopening Sign Up.";
    errorEl.classList.add("show");
    return;
  }
  const sliderX = Number(document.getElementById("signup-captcha-slider").value);
  if (Math.abs(sliderX - signupCaptcha.targetX) > signupCaptcha.tolerance) {
    errorEl.textContent = "Line the puzzle piece up first.";
    errorEl.classList.add("show");
    return;
  }
  if (btn.disabled) return;
  btn.disabled = true;
  const signupRes = await api("publicSignup", Object.assign({
    name: name, email: email, phone: phone, personType: personType, password: password,
    // Proof of consent: the exact wording the person saw, where, and when
    // (the server stamps the time) -- carriers can ask for this any time.
    smsConsent: smsConsent,
    smsConsentText: document.getElementById("signup-sms-consent-text").textContent.replace(/\s+/g, " ").trim(),
    smsConsentPage: location.origin + location.pathname,
    smsConsentUserAgent: navigator.userAgent || "",
    captchaTargetX: signupCaptcha.targetX, captchaExpiresAt: signupCaptcha.expiresAt,
    captchaToken: signupCaptcha.token, captchaSubmittedX: sliderX
  }, personType === "Buyer" ? collectSignupBuyBox() : collectSignupDealArea()));
  if (!signupRes.ok) {
    btn.disabled = false;
    errorEl.textContent = signupRes.error || "Could not create your account.";
    errorEl.classList.add("show");
    loadSignupCaptcha();
    return;
  }
  // Active immediately -- log straight in with the same credentials
  // instead of bouncing them back to a login form to retype everything.
  const loginRes = await api("login", { username: email, password: password });
  btn.disabled = false;
  if (!loginRes.ok) {
    document.getElementById("signup-form-card").hidden = true;
    document.getElementById("login-form-card").hidden = false;
    document.getElementById("login-username").value = email;
    showToast("Account created — log in below.");
    return;
  }
  setSession(loginRes);
  showView(loginRes);
  // Lets a new rep know right away whether their picked area already has
  // something to work, instead of finding out only after landing on
  // (possibly empty) Deals tab -- matchingDealsCount is 0 for a Buyer
  // signup (that path uses buyBox matching, not Deal Area) and for a rep
  // who left both States and Cities blank.
  if (personType !== "Buyer" && signupRes.matchingDealsCount > 0) {
    showToast("Welcome! Your account is ready — " + signupRes.matchingDealsCount + " deal" + (signupRes.matchingDealsCount === 1 ? "" : "s") + " already match" + (signupRes.matchingDealsCount === 1 ? "es" : "") + " your area.");
  } else {
    showToast("Welcome! Your account is ready.");
  }
  maybeFireAddressRequestFromUrl();
});

// Deep link from a public deal page's "Request the Address" button
// (?requestAddress=<dealId>&returnTo=<dealPageUrl>) -- already-logged-in
// returning visitors (a persisted localStorage session) get the request
// fired immediately on load; everyone else sees a banner and it fires
// right after they log in or sign up (see the call above and the one in
// doLogin). Once it fires, sends them right back to the listing they came
// from (returnTo) rather than leaving them sitting on this app -- Log In /
// Browse All Deals on that same page deliberately don't carry a returnTo,
// since picking either of those means leaving the listing on purpose.
// Clears the query params either way so a page refresh doesn't re-fire it.
async function maybeFireAddressRequestFromUrl() {
  const params = new URLSearchParams(window.location.search);
  const dealId = params.get("requestAddress");
  if (!dealId) return;
  const returnTo = params.get("returnTo");
  const session = getSession();
  if (!session) {
    document.getElementById("address-request-banner").hidden = false;
    return;
  }
  window.history.replaceState(null, "", window.location.pathname);
  const res = await api("publicRequestAddressAccess", { dealId: dealId, claim: true });
  if (!res.ok) { showToast(res.error || "Could not send the address request.", true); return; }
  showToast(res.autoGranted ? "Address granted — taking you back to the listing…" : "Request sent — admin will grant the address shortly. Taking you back to the listing…");
  if (returnTo) setTimeout(function () { window.location.href = returnTo; }, 1200);
}

showView(getSession());
maybeFireAddressRequestFromUrl();

// Shown on the login page for anyone without an account yet -- loads
// regardless of session state since it has to render before login.
(async function loadJoinContact() {
  const res = await api("getJoinContact", {});
  if (!res.ok) return;
  joinContactCache = res;
  updateHeaderSupportLabel();
  const parts = [];
  if (res.name) parts.push(esc(res.name));
  if (res.phone) parts.push(esc(res.phone));
  if (res.email) parts.push('<a href="mailto:' + esc(res.email) + '">' + esc(res.email) + '</a>');
  if (parts.length === 0) return;
  document.getElementById("join-contact-text").innerHTML = '<strong>Need help after signing up?</strong> Contact ' + parts.join(" &middot; ");
  document.getElementById("join-contact-card").hidden = false;
})();

/* ============================================================
   REP VIEW
   ============================================================ */

let repDeals = [];
let statusOptionsCache = [];

async function initRepView() {
  const loadingBanner = document.getElementById("rep-loading-banner");
  loadingBanner.hidden = false;
  try {
    // These three are independent -- fire them together instead of waiting
    // on each round trip in turn, since each Apps Script call is its own
    // (fairly slow) network hop.
    const [statusRes, catRes, res] = await Promise.all([
      api("getStatusOptions", {}),
      api("getAssetCategoryOptions", {}),
      api("getDeals", {})
    ]);
    if (statusRes.ok) statusOptionsCache = statusRes.statuses;
    if (catRes.ok) assetCategoryOptionsCache = catRes.categories;
    if (!res.ok) {
      setSession(null);
      showView(null);
      return;
    }
    repDeals = res.deals;
    populateRepDealsFilters();
    renderRepDeals();
    renderRepCsvDealOptions();
    renderMyBuyerListDealSelect();

    const session = getEffectiveSession() || {};
    // A Buyer signup isn't out hunting for buyers themselves -- the entire
    // Buyer Leads tab (how-to-work-a-lead guide, CSV/AI upload, My Buyer
    // List, My Pitches) is rep tooling for finding buyers to pitch deals
    // to, not something a buyer browsing deals for themselves needs to see
    // at all. Hide the tab outright rather than just its contents.
    const isBuyerSession = session.personType === "Buyer";
    const buyerLeadsTabBtn = document.querySelector('#rep-view .tab-btn[data-rep-tab="buyerleads"]');
    if (buyerLeadsTabBtn) buyerLeadsTabBtn.hidden = isBuyerSession;
    if (isBuyerSession) switchRepTab("deals");

    // The "How to work a deal" SOP banner above the deal list is entirely
    // rep tooling (calling buyers, logging interested buyers, Facebook
    // posting) except for the address-disclosure explanation, which
    // applies to a buyer too -- just worded for someone requesting an
    // address for themselves instead of pitching a buyer for it.
    document.getElementById("sop-banner-heading").textContent = isBuyerSession ? "Address Disclosure" : "How to work a deal:";
    document.getElementById("sop-banner-rep-content").hidden = isBuyerSession;
    document.getElementById("sop-banner-buyer-content").hidden = !isBuyerSession;

    const buildsOwnList = !isBuyerSession;
    document.getElementById("rep-buyerlist-card").hidden = !buildsOwnList;
    document.getElementById("rep-mybuyerlist-card").hidden = !buildsOwnList;
    if (buildsOwnList) loadMyBuyerLeads();
    document.getElementById("rep-buybox-edit-row").hidden = !isBuyerSession;
    // The text-in SOP is specifically for the three self-identified outside
    // contributor types, not a traditional admin-added rep (blank) or a
    // Buyer -- and only shows once there's an actual phone number to text.
    const textSopApplies = ["Wholesaler", "Realtor", "Other"].indexOf(session.personType) !== -1;
    const textSopRow = document.getElementById("rep-text-sop-row");
    if (textSopApplies && joinContactCache && joinContactCache.phone) {
      document.getElementById("rep-text-sop-phone").textContent = joinContactCache.phone;
      textSopRow.hidden = false;
    } else {
      textSopRow.hidden = true;
    }
  } finally {
    loadingBanner.hidden = true;
  }
}

document.getElementById("rep-search-input").addEventListener("input", renderRepDeals);
document.getElementById("rep-deals-filter-status").addEventListener("change", renderRepDeals);
document.getElementById("rep-deals-filter-category").addEventListener("change", renderRepDeals);

document.getElementById("edit-my-buybox-btn").addEventListener("click", function () {
  const session = getSession() || {};
  const bb = session.buyBox || {};
  document.getElementById("my-buybox-error").textContent = "";
  document.getElementById("my-buybox-nationwide").checked = !!bb.nationwide;
  document.getElementById("my-buybox-states").value = (bb.states || []).join(", ");
  document.getElementById("my-buybox-cities").value = (bb.cities || []).join(", ");
  document.getElementById("my-buybox-other").value = bb.otherAssetClass || "";
  document.getElementById("my-buybox-notes").value = bb.notes || "";
  const dealTypes = (bb.dealTypes || []).map(function (t) { return t.toLowerCase(); });
  document.getElementById("my-buybox-dealtypes").innerHTML = BUY_BOX_DEAL_TYPES.map(function (t) {
    const checked = dealTypes.indexOf(t.toLowerCase()) !== -1 ? " checked" : "";
    return '<label class="checkbox-row" style="margin:0 12px 6px 0;"><input type="checkbox" class="my-buybox-dealtype-checkbox" value="' + esc(t) + '"' + checked + '> ' + esc(t) + '</label>';
  }).join("");
  const categories = (bb.assetCategories || []).map(function (c) { return c.toLowerCase(); });
  document.getElementById("my-buybox-categories").innerHTML = assetCategoryOptionsCache.map(function (c) {
    const checked = categories.indexOf(c.toLowerCase()) !== -1 ? " checked" : "";
    return '<label class="checkbox-row" style="margin:0 12px 6px 0;"><input type="checkbox" class="my-buybox-category-checkbox" value="' + esc(c) + '"' + checked + '> ' + esc(c) + '</label>';
  }).join("");
  const financingTypes = (bb.financingTypes || []).map(function (f) { return f.toLowerCase(); });
  document.getElementById("my-buybox-financingtypes").innerHTML = FINANCING_TYPES.map(function (f) {
    const checked = financingTypes.indexOf(f.toLowerCase()) !== -1 ? " checked" : "";
    return '<label class="checkbox-row" style="margin:0 12px 6px 0;"><input type="checkbox" class="my-buybox-financingtype-checkbox" value="' + esc(f) + '"' + checked + '> ' + esc(f) + '</label>';
  }).join("");
  document.getElementById("my-buybox-modal").hidden = false;
});

document.getElementById("my-buybox-cancel").addEventListener("click", function () {
  document.getElementById("my-buybox-modal").hidden = true;
});

document.getElementById("my-buybox-save").addEventListener("click", async function () {
  const btn = this;
  if (btn.disabled) return;
  btn.disabled = true;
  const res = await api("repUpdateMyBuyBox", {
    buyBox: {
      nationwide: document.getElementById("my-buybox-nationwide").checked,
      states: document.getElementById("my-buybox-states").value.split(",").map(function (s) { return s.trim(); }).filter(Boolean),
      cities: document.getElementById("my-buybox-cities").value.split(",").map(function (s) { return s.trim(); }).filter(Boolean),
      dealTypes: Array.from(document.querySelectorAll(".my-buybox-dealtype-checkbox:checked")).map(function (cb) { return cb.value; }),
      assetCategories: Array.from(document.querySelectorAll(".my-buybox-category-checkbox:checked")).map(function (cb) { return cb.value; }),
      otherAssetClass: document.getElementById("my-buybox-other").value.trim(),
      financingTypes: Array.from(document.querySelectorAll(".my-buybox-financingtype-checkbox:checked")).map(function (cb) { return cb.value; }),
      notes: document.getElementById("my-buybox-notes").value.trim()
    }
  });
  btn.disabled = false;
  if (!res.ok) {
    document.getElementById("my-buybox-error").textContent = res.error || "Could not save.";
    return;
  }
  // Update the session in place (same shape login() returns) so the Deals
  // tab re-filters immediately without needing to log out and back in.
  const session = getSession();
  if (session) { session.buyBox = res.buyBox; setSession(session); }
  document.getElementById("my-buybox-modal").hidden = true;
  renderRepDeals();
  showToast("Buy box saved.");
});

// Defaults reps to only ever seeing active deals -- nobody wants to
// scroll past Dead (or Sold) deals just to find what's actually workable.
// "Active Only" is a synthetic filter value (not a real Status), handled
// specially in renderRepDeals; a rep can still explicitly pick "All
// Statuses" or a specific closed status from the same dropdown if they
// ever need to look one up.
const REP_DEALS_ACTIVE_FILTER_VALUE = "__active__";

function populateRepDealsFilters() {
  const statusSelect = document.getElementById("rep-deals-filter-status");
  const prevValue = statusSelect.value || REP_DEALS_ACTIVE_FILTER_VALUE;
  statusSelect.innerHTML = '<option value="' + REP_DEALS_ACTIVE_FILTER_VALUE + '">Active Only</option>' +
    '<option value="">All Statuses</option>' +
    statusOptionsCache.map(function (s) { return '<option value="' + esc(s) + '">' + esc(s) + '</option>'; }).join("");
  statusSelect.value = prevValue;
  const categorySelect = document.getElementById("rep-deals-filter-category");
  categorySelect.innerHTML = '<option value="">All Asset Categories</option>' +
    assetCategoryOptionsCache.map(function (c) { return '<option value="' + esc(c) + '">' + esc(c) + '</option>'; }).join("");
}

// Ranks a deal's Status by how close it is to actually closing, lowest
// number first: Under Contract (a buyer's already locked in, just needs to
// close) > Active (still being marketed) > On Hold (paused, not dead) >
// Sold (already closed -- done, no more action needed, but a good outcome
// worth keeping visible rather than lumped in with Dead) > Dead (fell
// through, sinks to the very bottom). Admin can rename/add statuses
// (Status Categories tab), so an unrecognized value falls back to
// somewhere in the middle rather than breaking the sort.
const DEAL_STATUS_PRIORITY = ['Under Contract', 'Active', 'On Hold', 'Sold', 'Dead'];
function dealStatusRank(status) {
  const idx = DEAL_STATUS_PRIORITY.indexOf(status);
  return idx === -1 ? 1.5 : idx;
}

function renderRepDeals() {
  const q = document.getElementById("rep-search-input").value.trim().toLowerCase();
  const statusFilter = document.getElementById("rep-deals-filter-status").value;
  const categoryFilter = document.getElementById("rep-deals-filter-category").value.trim().toLowerCase();
  const container = document.getElementById("rep-deals-container");
  const empty = document.getElementById("rep-deals-empty");

  // A Buyer sees every active deal, same as anyone else -- their own Buy
  // Box only pulls a "Matches Your Buy Box" section to the top (see
  // dealMatchesBuyBox), it never hides anything. Nothing here changes for
  // a rep (non-Buyer) session.
  const session = getEffectiveSession() || {};
  const buyBoxBanner = document.getElementById("rep-deals-buybox-banner");
  let buyerMatchIds = null;
  if (session.personType === "Buyer" && session.buyBox) {
    const bb = session.buyBox;
    const hasCriteria = bb.nationwide || (bb.states || []).length > 0 || (bb.cities || []).length > 0 || (bb.assetCategories || []).length > 0 || bb.otherAssetClass || (bb.dealTypes || []).length > 0;
    if (hasCriteria) {
      buyerMatchIds = {};
      repDeals.filter(function (d) { return dealMatchesBuyBox(d, bb); }).forEach(function (d) { buyerMatchIds[d.DealID] = true; });
      if (buyBoxBanner) buyBoxBanner.hidden = Object.keys(buyerMatchIds).length > 0 || repDeals.length === 0;
    } else if (buyBoxBanner) {
      buyBoxBanner.hidden = true;
    }
  } else if (buyBoxBanner) {
    buyBoxBanner.hidden = true;
  }

  const filtered = repDeals.filter(function (d) {
    if (q && ![d.DealCode, d.City, d.State, d.County, d.AssetType].some(function (f) { return String(f || "").toLowerCase().indexOf(q) !== -1; })) return false;
    if (statusFilter === REP_DEALS_ACTIVE_FILTER_VALUE) { if (d.Status === "Dead" || d.Status === "Sold") return false; }
    else if (statusFilter && d.Status !== statusFilter) return false;
    if (categoryFilter && String(d.AssetCategory || "").trim().toLowerCase() !== categoryFilter) return false;
    return true;
  });
  // Organized by how close to closing the deal is first (Under Contract,
  // then Active, On Hold, Sold, Dead sinks to the bottom), then State
  // alphabetically, then City within that state, then County as a final
  // tiebreaker -- so the deals actually worth working land at the top, and
  // within that a rep still sees deals in the same area clustered
  // together instead of in whatever order they happened to be added.
  filtered.sort(function (a, b) {
    return dealStatusRank(a.Status) - dealStatusRank(b.Status) ||
      String(a.State || "").localeCompare(String(b.State || "")) ||
      String(a.City || "").localeCompare(String(b.City || "")) ||
      String(a.County || "").localeCompare(String(b.County || ""));
  });
  empty.hidden = filtered.length > 0;

  // repDeals is already scoped to whatever this person has access to (their
  // assigned deals, or everything if they have all-access/are a Buyer) --
  // so this count is naturally "active deals you can see," not a raw
  // site-wide total that might include deals they can't actually open.
  const activeCountEl = document.getElementById("rep-deals-active-count");
  if (activeCountEl) {
    const activeTotal = repDeals.filter(function (d) { return d.Status !== "Dead" && d.Status !== "Sold"; }).length;
    activeCountEl.textContent = activeTotal + " active deal" + (activeTotal === 1 ? "" : "s") + " available to you right now.";
  }

  if (buyerMatchIds && Object.keys(buyerMatchIds).length > 0) {
    const matches = filtered.filter(function (d) { return buyerMatchIds[d.DealID]; });
    const rest = filtered.filter(function (d) { return !buyerMatchIds[d.DealID]; });
    container.innerHTML =
      '<div class="section-title" style="margin-top:0;">Matches Your Buy Box (' + matches.length + ')</div>' +
      matches.map(dealCardHtml).join("") +
      (rest.length > 0 ? '<div class="section-title">All Deals</div>' + rest.map(dealCardHtml).join("") : "");
  } else {
    container.innerHTML = filtered.map(dealCardHtml).join("");
  }
  Array.from(container.querySelectorAll(".deal-card")).forEach(function (card) {
    card.addEventListener("click", function () { openRepDealDetail(card.getAttribute("data-deal-id")); });
  });
}

// The listing's own buyer-profit check (verdict words and the flip / rental math), copied word for word by the browser agent into the deal's
// BuyerNumbers cell as JSON. ADMIN ONLY: the backend removes it from every non-admin response (applyAddressSecrecy), so this renders nothing
// for anyone else; every block says so, so it is never mistaken for something a rep or buyer sees.
function parseBuyerNumbers(d) {
  if (!d || !d.BuyerNumbers) return null;
  try {
    const o = JSON.parse(d.BuyerNumbers);
    return o && ((o.summary && o.flip) || o.listed) ? o : null;
  } catch (e) { return null; }
}
const ADMIN_ONLY_PILL = '<span class="status-pill status-default" title="Only an admin sees this">Admin only</span>';
// How long the deal has been on the source page, as that page says it; when the page does not say, the date the agent added the deal here.
function buyerNumbersListedText(b) {
  const l = b.listed || {};
  if (l.text) return "Listed " + l.text + " on the source page" + (b.seen ? " (read " + b.seen + ")" : "");
  return "Added to SendMyBuyer " + (b.seen || "") + " (the source page does not show how long it has been listed)";
}
function buyerNumbersRowText(row) { return row ? [row.label, row.note, row.value].filter(Boolean).join(" \u00b7 ") : ""; }
function buyerNumbersLineHtml(d) {
  const b = parseBuyerNumbers(d);
  if (!b) return "";
  const profit = ((b.flip || {}).rows || []).find(function (r) { return /^profit$/i.test(r.label); });
  const cash = ((b.rental || {}).rows || []).find(function (r) { return /^cash flow$/i.test(r.label); });
  const parts = [(b.headline || []).join(" \u00b7 ")];
  if (profit) parts.push(buyerNumbersRowText(profit) + (b.flip.result ? " \u00b7 " + b.flip.result : ""));
  if (cash) parts.push(buyerNumbersRowText(cash) + ((b.rental || {}).result ? " \u00b7 " + b.rental.result : ""));
  if (b.exit_risk && b.exit_risk.level) parts.push("Exit risk " + b.exit_risk.level);
  parts.push(buyerNumbersListedText(b));
  return '<div class="small-muted buyer-numbers-line" style="margin-top:4px;">' + ADMIN_ONLY_PILL + " " + parts.filter(Boolean).map(esc).join(" &nbsp;|&nbsp; ") + "</div>";
}
function buyerNumbersTabHtml(title, tab) {
  if (!tab || !(tab.rows || []).length) return "";
  return '<div style="margin-top:8px;"><strong>' + esc(title) + "</strong>" +
    tab.rows.map(function (r) {
      return '<div style="display:flex; justify-content:space-between; gap:12px; border-top:1px solid var(--border, #ddd); padding:3px 0;"><span>' + esc(r.label) +
        (r.note ? '<br><span class="small-muted">' + esc(r.note) + "</span>" : "") + "</span><span>" + esc(r.value) + "</span></div>";
    }).join("") +
    (tab.result ? "<div><strong>" + esc(tab.result) + "</strong></div>" : "") +
    (tab.limit ? '<div class="small-muted">' + esc(tab.limit) + "</div>" : "") + "</div>";
}
function buyerNumbersPanelHtml(d) {
  const b = parseBuyerNumbers(d);
  if (!b) return "";
  return '<div class="banner info buyer-numbers-panel" style="margin-top:12px;"><div><strong>' + (b.flip ? "Buyer profit check" : "Listing notes") + '</strong> ' + ADMIN_ONLY_PILL +
    (b.seen && b.flip ? ' <span class="small-muted">copied ' + esc(b.seen) + "</span>" : "") + "</div>" +
    '<div class="small-muted">' + esc(buyerNumbersListedText(b)) + "</div>" +
    (b.headline || []).map(function (h) { return "<div><strong>" + esc(h) + "</strong></div>"; }).join("") +
    buyerNumbersTabHtml("Flip", b.flip) + buyerNumbersTabHtml("Rental", b.rental) +
    (b.exit_risk && b.exit_risk.level ? '<div style="margin-top:8px;"><strong>Exit risk</strong> ' + esc(b.exit_risk.level) + (b.exit_risk.note ? '<br><span class="small-muted">' + esc(b.exit_risk.note) + "</span>" : "") + "</div>" : "") +
    "</div>";
}

function dealCardHtml(d) {
    // Deal Code stays visible here no matter what -- it's the one label
    // that also shows on this buyer's Buyer Leads / Pitches tab (which
    // never shows the address, disclosed or not), so it's what actually
    // lets a rep match "this pitch" to "this deal" at a glance. Without
    // it, a rep with address access sees only the street address here but
    // only "Re: AZ-3 Land" over on Buyer Leads, with nothing tying them
    // together.
    const codeTag = d.DealCode ? '<span class="status-pill status-default" style="margin-right:6px;">' + esc(d.DealCode) + '</span>' : "";
    // Full address (street, city, state, zip) once disclosed, not just
    // street+city -- with several similar deals in the same asset class on
    // screen at once, a rep scrolling this list needs enough here to tell
    // them apart and go straight into calls without opening each one just
    // to check which is which.
    const heading = d.Address
      ? esc(d.Address) + (d.City ? ", " + esc(d.City) : "") + (d.State ? ", " + esc(d.State) : "") + (d.Zip ? " " + esc(d.Zip) : "")
      : (d.City ? esc(d.City) + (d.State ? ", " + esc(d.State) : "") : "Deal");
    // County is visible to reps whether or not the address itself has been
    // disclosed (only the exact street address is ever gated) -- shown here
    // too so it's not something only the detail panel reveals.
    const countyLine = d.County ? '<div class="small-muted">' + esc(d.County) + ' County</div>' : "";
    // Only the figures actually set on this deal show up here at all --
    // no "ARV: —" filler for a field admin never filled in — so a rep can
    // size up a deal's numbers right from the list without opening it.
    const financialsLine = [
      d.Price ? "Asking Price: " + esc(formatAdminMoney(d.Price)) : "",
      d.ARV ? "ARV: " + esc(formatAdminMoney(d.ARV)) : "",
      d.RehabEstimate ? "Rehab: " + esc(formatAdminMoney(d.RehabEstimate)) : "",
      d.AsIsValue ? "As-Is Value: " + esc(formatAdminMoney(d.AsIsValue)) : "",
      d.FinancingType ? "Financing: " + esc(d.FinancingType) : ""
    ].filter(Boolean).join(" &middot; ");
    const dealTypeTags = dealTypeTagsHtml(d.DealTypes);
    return '<div class="deal-card" data-deal-id="' + esc(d.DealID) + '">' +
      '<div class="addr">' + codeTag + heading + '</div>' +
      countyLine +
      (dealTypeTags ? '<div style="margin-top:4px;">' + dealTypeTags + '</div>' : "") +
      (financialsLine ? '<div class="small-muted" style="margin-top:2px;">' + financialsLine + '</div>' : "") +
      buyerNumbersLineHtml(d) +
      '<div class="meta">' + esc(d.AssetType || "") +
      ' <span class="status-pill ' + statusClass(d.Status) + '">' + esc(d.Status || "") + '</span>' +
      (d.addressGranted ? ' <span class="status-pill status-active-match">Address disclosed</span>' : "") + '</div>' +
      '</div>';
}

document.getElementById("rep-checkall-buyermatches-btn").addEventListener("click", async function () {
  const btn = this;
  const resultEl = document.getElementById("rep-checkall-buyermatches-result");
  const listEl = document.getElementById("rep-checkall-buyermatches-list");
  if (btn.disabled) return;
  const activeDeals = repDeals.filter(function (d) { return d.Status !== "Dead" && d.Status !== "Sold"; });
  if (activeDeals.length === 0) { resultEl.textContent = " No active deals to check."; return; }
  btn.disabled = true;
  listEl.innerHTML = "";

  let dealsWithMatches = 0;
  let totalMatches = 0;
  let errorCount = 0;
  const bulkResults = [];
  for (let i = 0; i < activeDeals.length; i++) {
    resultEl.textContent = " Checking deal " + (i + 1) + " of " + activeDeals.length + "…";
    const deal = activeDeals[i];
    const res = await api("repFindMyBuyerMatchesForDeal", { dealId: deal.DealID, suppressEmail: true });
    if (!res.ok) { errorCount++; continue; }
    if (res.matches && res.matches.length > 0) {
      dealsWithMatches++;
      totalMatches += res.matches.length;
      bulkResults.push({
        deal: { DealID: deal.DealID, DealCode: deal.DealCode, City: deal.City, State: deal.State },
        matches: res.matches
      });
    }
  }

  // One combined email instead of one per deal.
  if (bulkResults.length > 0) await api("repNotifyBuyerMatchesBulk", { results: bulkResults });

  btn.disabled = false;
  resultEl.textContent = " Checked " + activeDeals.length + " deal(s) — " + totalMatches + " match(es) across " + dealsWithMatches + " deal(s)." +
    (errorCount > 0 ? " " + errorCount + " couldn't be checked." : "");
  showToast(dealsWithMatches > 0 ? "Found matches on " + dealsWithMatches + " deal(s)." : "No matches found.");

  // Shown right here, not just emailed to admin -- so a rep can act on a
  // match immediately (call the buyer, open the deal) instead of waiting
  // to hear back.
  if (bulkResults.length > 0) {
    listEl.innerHTML = bulkResults.map(function (r) {
      const deal = r.deal;
      return '<div class="item-row">' +
        '<strong>' + esc(deal.DealCode || "Deal") + '</strong> — ' + esc([deal.City, deal.State].filter(Boolean).join(", ")) +
        r.matches.map(function (m) {
          return '<div style="margin-top:6px; padding-top:6px; border-top:1px solid rgba(0,0,0,0.06);">' +
            '<strong>' + esc(m.label) + ':</strong> ' + esc(m.buyerName) +
            (m.phone ? ' &middot; ' + esc(m.phone) : "") + (m.email ? ' &middot; ' + esc(m.email) : "") +
            '<div class="small-muted">' + esc(m.reason || "") + '</div>' +
            '</div>';
        }).join("") +
        '</div>';
    }).join("");
  }
});

async function openRepDealDetail(dealId) {
  const overlay = document.getElementById("detail-overlay");
  const panel = document.getElementById("detail-panel");
  overlay.hidden = false;

  const [dealRes, buyersRes, fbRes, citiesRes] = await Promise.all([
    api("getDeal", { dealId: dealId }),
    api("getInterestedBuyers", { dealId: dealId }),
    api("getMyFbRequests", { dealId: dealId }),
    api("getVisibleBuyerCities", {})
  ]);
  if (!dealRes.ok) { overlay.hidden = true; return; }
  const deal = dealRes.deal;
  const buyers = buyersRes.ok ? buyersRes.buyers : [];
  const fbRequests = fbRes.ok ? fbRes.requests : [];
  const visibleCities = citiesRes.ok ? citiesRes.cities : [];

  // A Buyer (real, or admin previewing via Work as Buyer) is browsing
  // this deal for themselves -- everything below is tooling for finding
  // OTHER buyers to pitch it to (self-matching yourself to a lead you
  // called, pulling buyer leads to work, logging an interested buyer you
  // found, requesting a Facebook post approval). None of that belongs in
  // front of an actual buyer.
  const isBuyerView = (getEffectiveSession() || {}).personType === "Buyer";
  let repDealPageSaver = null;

  const addressBanner = deal.addressGranted && deal.Address
    ? '<div class="banner danger"><strong>Confidential &mdash; do not share.</strong> Admin has given you access to this deal\'s exact address. Only share it with a legitimate, matched buyer' +
      ' &mdash; and only with admin approval, once that buyer has expressed real interest and specifically wants to review the full address. Sharing it any earlier, or with anyone else,' +
      ' risks losing us this deal and getting paid on it, and will get you removed as a dispositions team member.</div>'
    : "";

  // Same reasoning as the deal card: keep the Deal Code visible here
  // (in the subtitle, not fighting the address for the big heading) no
  // matter whether the address is shown, since it's the only thing that
  // also appears on this rep's Buyer Leads / Pitches tab to match against.
  const codeTag = deal.DealCode ? '<span class="status-pill status-default" style="margin-right:6px;">' + esc(deal.DealCode) + '</span>' : "";
  panel.innerHTML =
    '<div style="display:flex; justify-content:space-between; align-items:flex-start;">' +
      '<div><h2 class="step-title">' + (deal.City ? esc(deal.City) : "Deal") + '</h2>' +
      '<p class="step-sub">' + codeTag + [deal.City, deal.State].filter(Boolean).join(", ") + (deal.Zip ? " " + esc(deal.Zip) : "") +
      (deal.County ? " &middot; " + esc(deal.County) + " County" : "") + '</p></div>' +
      '<button class="link-btn" id="close-detail-btn">Close</button>' +
    '</div>' +
    addressBanner +
    '<div class="banner info">' +
      '<span class="status-pill ' + statusClass(deal.Status) + '">' + esc(deal.Status || "") + '</span> ' +
      dealTypeTagsHtml(deal.DealTypes) +
      (deal.AssetType ? '<div style="margin-top:8px;"><strong>Asset Type:</strong> ' + esc(deal.AssetType) + '</div>' : "") +
      (deal.Price ? '<div><strong>Asking Price:</strong> ' + esc(formatAdminMoney(deal.Price)) + '</div>' : "") +
      (deal.ARV ? '<div><strong>ARV:</strong> ' + esc(formatAdminMoney(deal.ARV)) + '</div>' : "") +
      (deal.RehabEstimate ? '<div><strong>Rehab Estimate:</strong> ' + esc(formatAdminMoney(deal.RehabEstimate)) + '</div>' : "") +
      (deal.ARV || deal.RehabEstimate ? '<div><strong>Gross Margin:</strong> ' + formatGrossMargin(deal.GrossMargin) + '</div>' : "") +
      (deal.AsIsValue ? '<div><strong>As-Is Value:</strong> ' + esc(formatAdminMoney(deal.AsIsValue)) + '</div>' : "") +
      (deal.AsIsValue ? '<div><strong>As-Is Equity:</strong> ' + formatAsIsEquity(deal.AsIsEquity) + '</div>' : "") +
      (deal.FinancingType ? '<div><strong>Financing Type:</strong> ' + esc(deal.FinancingType) + '</div>' : "") +
      buyerNumbersPanelHtml(deal) +
      dealDescriptionWithLinkHtml(deal) +
      (deal.GeneralDriveLink ? '<div style="margin-top:8px;"><a href="' + esc(deal.GeneralDriveLink) + '" target="_blank" rel="noopener">Open Drive Folder</a></div>' : "") +
      addressRevealHtml(deal) +
      (!deal.Address ? '<div style="margin-top:10px;"><button class="btn secondary small" id="request-address-btn" data-deal-id="' + esc(deal.DealID) + '">Request Address Access</button>' +
        (isBuyerView
          ? '<div class="small-muted" style="margin-top:6px;">This just emails admin to ask for the exact address — it does not grant it automatically.</div></div>'
          : '<div class="small-muted" style="margin-top:6px;">Pitch off the general deal info first — only use this once a buyer has responded, is genuinely interested, and specifically asks you for the address. This just emails admin to ask; it does not grant it.</div></div>') : "") +
      '<div style="margin-top:10px; padding-top:10px; border-top:1px solid rgba(0,0,0,0.08);">' +
        (deal.Description && deal.Description.length > 220
          ? '<label class="checkbox-row" style="margin:0 0 6px;"><input type="checkbox" id="copy-buyer-info-shorten" checked> Shorten the long description (adds "...")</label>'
          : "") +
        '<div class="nav-row" style="justify-content:flex-start;">' +
          '<button class="btn secondary small" id="copy-buyer-info-btn">' + (isBuyerView ? "Copy Info" : "Copy Info To Send Buyer (share this with buyers)") + '</button>' +
        '</div>' +
        (isBuyerView ? "" :
          '<p class="small-muted" style="margin-top:6px;"><strong>Share this with buyers.</strong> This does <strong>not</strong> add a fee on top for them &mdash; it copies the deal at the price shown above with the normal link. <strong>Pictures are inside each deal link</strong>, so buyers can see them there. To send a price with your own fee on top, use the yellow box below.</p>') +
        (isBuyerView ? "" :
          '<p class="small-muted" style="margin-top:6px;"><strong>The moment a buyer you send this to says they\'re interested, contact admin immediately</strong> so we can get them the address — don\'t wait on it, and don\'t send the address yourself.</p>') +
      '</div>' +
    '</div>' +

    (isBuyerView ? "" :
    '<div class="banner warn" id="rep-fee-card" style="margin-top:12px;">' +
      '<strong>Add Your Own Fee On Top</strong>' +
      '<p class="small-muted" style="margin:6px 0 8px;">Enter the fee you want to earn. We add it to the deal price so you know exactly what to quote your buyer. Use the buttons in this yellow box to send it &mdash; the regular "Copy Info To Send Buyer" button above does not add your fee.</p>' +
      '<div class="row2">' +
        '<div><label class="field-label">Your fee ($)</label><input type="text" id="rep-fee-input" inputmode="numeric" placeholder="e.g. 5000"></div>' +
        '<div><label class="field-label">Price to quote your buyer</label><div id="rep-fee-quote" style="font-weight:700; font-size:18px; padding-top:6px;"></div></div>' +
      '</div>' +
      '<div class="small-muted" id="rep-fee-breakdown" style="margin-top:4px;"></div>' +
      '<div class="nav-row" style="justify-content:flex-start; margin-top:8px;"><button class="btn primary small" id="rep-fee-copy-btn">Copy Info With My Fee</button></div>' +
      '<div class="small-muted">This is the one that <strong>adds your fee on top</strong> &mdash; it quotes the raised price and uses your own page link.</div>' +
      (deal.PublicPageUrl
        ? '<div style="margin-top:12px; padding-top:10px; border-top:1px solid rgba(0,0,0,0.1);"><strong>Your own deal page link</strong>' +
          '<p class="small-muted" style="margin:4px 0 8px;">Send this link instead of the normal one. Your buyer sees the page with <strong>every price raised by your fee</strong> (where the description walks through the math it reads "+ assignment fee") and <strong>your contact info instead of ours</strong>. Change your fee any time and press Save &mdash; the same link updates. Delete your page and the link stops working.</p>' +
          '<div class="row3">' +
            '<div><label class="field-label">Your name</label><input type="text" id="rep-link-name"></div>' +
            '<div><label class="field-label">Your phone</label><input type="text" id="rep-link-phone"></div>' +
            '<div><label class="field-label">Your email</label><input type="text" id="rep-link-email"></div>' +
          '</div>' +
          '<div class="nav-row" style="justify-content:flex-start;"><button class="btn secondary small" id="rep-link-copy-btn">Save &amp; Copy My Link</button> <button class="btn danger small" id="rep-link-delete-btn" hidden>Delete My Page</button></div>' +
          '<div class="small-muted" id="rep-link-note"></div></div>'
        : '') +
      '<div class="sop-lead" style="margin-top:10px;"><strong>If your buyer comes in low,</strong> we won\'t just let the deal die. <strong>Admin will split the dispo assignment fee with you</strong> if we come to a deal, and <strong>admin stays in contact with you throughout the whole closing process.</strong> Tell admin as soon as a buyer makes an offer.</div>' +
    '</div>') +

    (isBuyerView ? "" :
    '<div class="section-title">Already Talked To A Buyer About This Deal?</div>' +
    '<p class="small-muted">If you sent someone this deal directly (e.g. the public listing link) and they\'re already on the calling list or just registered, enter what you have below to match yourself to them — no need to wait for auto-matching.</p>' +
    '<div class="row2">' +
      '<div><label class="field-label">Phone</label><input type="text" id="selfmatch-phone-input"></div>' +
      '<div><label class="field-label">Email</label><input type="text" id="selfmatch-email-input"></div>' +
    '</div>' +
    '<div class="nav-row" style="justify-content:flex-end;"><button class="btn secondary small" id="selfmatch-btn">Find &amp; Match Myself</button></div>' +
    '<div id="selfmatch-result" class="small-muted"></div>' +

    '<div class="section-title">Match My Buyer Leads To This Deal</div>' +
    '<p class="small-muted">Matches the buyers you\'ve uploaded (build your list with the guide on the Buyer Leads tab) to this deal by state/city/asset category, and gives them to yourself so they show up on your Buyer Leads tab to start calling.</p>' +
    (visibleCities.length > 0
      ? '<p class="small-muted"><strong>Or pick specific cities to cold call instead</strong> — overrides the state/city/asset category matching above entirely, pulling from exactly the city(s) you check below (grouped by state). Leave nothing checked to use the normal matching instead.</p>' +
        '<div id="give-myself-cities" class="deal-checkbox-list" style="margin-bottom:10px;"></div>'
      : "") +
    '<div class="row2">' +
      '<div><label class="field-label">How many</label><input type="number" id="give-myself-count" value="25" min="1"></div>' +
      '<div style="display:flex; align-items:flex-end;"><button class="btn secondary" id="give-myself-btn" style="width:100%;">Match &amp; Give To Myself</button></div>' +
    '</div>' +
    '<div id="give-myself-result" class="small-muted"></div>' +

    '<div class="section-title">Step 1 &middot; Interested Buyers</div>' +
    '<p class="small-muted">Log a buyer here as soon as they show interest — this emails admin immediately. Keep pasting conversation updates into their notes below as things progress, and mark the match Negotiating/Closing/Dead as it plays out. Follow up with everyone who\'s asked for more info every 1&ndash;3 days, noted each time so it\'s clear when they were last touched.</p>' +
    '<label class="field-label">Buyer name</label>' +
    '<input type="text" id="buyer-name-input">' +
    '<label class="field-label">Contact (optional)</label>' +
    '<input type="text" id="buyer-contact-input">' +
    '<div class="row2">' +
      '<div><label class="field-label">% of ARV interested at <span class="small-muted">(if known)</span></label><input type="text" id="buyer-arvpercent-input" placeholder="e.g. 70"></div>' +
      '<div><label class="field-label">% of As-Is Value <span class="small-muted">(if known)</span></label><input type="text" id="buyer-asispercent-input" placeholder="e.g. 85"></div>' +
    '</div>' +
    '<label class="field-label">Notes (optional)</label>' +
    '<textarea id="buyer-notes-input"></textarea>' +
    '<div class="error-text" id="buyer-add-error"></div>' +
    '<div class="nav-row" style="justify-content:flex-end;">' +
      '<button class="btn primary" id="buyer-add-submit">Add Interested Buyer</button>' +
    '</div>' +
    '<div id="buyer-list">' + renderBuyerMatchList(buyers) + '</div>' +

    '<div class="section-title">Optional &middot; Facebook Post (Not The Main Way We Work Deals)</div>' +
    '<p class="small-muted">Calling buyers directly from your own buyer list gets far more control than a public post, so please lead with that instead of this. Once a post is approved and shared to a bunch of groups, there\'s no way to pull it back or delete it if something turns out wrong (a bad price, the deal falling through, a typo) — so this is a secondary option for now, and every post still needs admin approval before it goes out. <strong>Facebook is not preferred:</strong> we\'ve seen more wholesalers and buyers at the bottom of the market there in most cases, and we may direct you away from using Facebook if we keep getting offers far below asking price from it. Want to cold email buyers instead? Talk to admin first — there\'s a specific approach we use so those emails don\'t land in spam.</p>' +
    '<label class="field-label">Post text</label>' +
    '<textarea id="fb-post-text"></textarea>' +
    '<label class="field-label">Groups you intend to post it to</label>' +
    '<textarea id="fb-post-groups" placeholder="e.g. Phoenix Off-Market Deals, Investor Network AZ"></textarea>' +
    '<div class="error-text" id="fb-post-error"></div>' +
    '<div class="nav-row" style="justify-content:flex-end;">' +
      '<button class="btn secondary" id="fb-post-submit">Submit for Approval</button>' +
    '</div>' +
    '<div id="fb-post-list">' + renderFbRequestList(fbRequests, false) + '</div>');

  wireRequestAddressButton();

  // withFee=false: the deal exactly as shown (original price, normal link).
  // withFee=true: the rep's raised price, pointed at their own saved page.
  async function copyDealInfo(withFee) {
    const shortenCheckbox = document.getElementById("copy-buyer-info-shorten");
    const feeInput = document.getElementById("rep-fee-input");
    const copyFee = withFee && feeInput ? (parseMoneyNumber(feeInput.value) || 0) : 0;
    if (withFee && !(copyFee > 0)) { showToast("Enter your fee in the yellow box first.", true); return; }
    let repLink = null;
    if (copyFee > 0 && deal.PublicPageUrl && repDealPageSaver) {
      repLink = await repDealPageSaver();
      if (!repLink) return;
    }
    const text = buildBuyerShareText(deal, !shortenCheckbox || shortenCheckbox.checked, copyFee, repLink);
    try {
      await navigator.clipboard.writeText(text);
      showToast(withFee ? "Copied with your fee — paste it into a text or email." : "Copied — paste it into a text or email.");
    } catch (err) {
      showToast("Could not copy — try selecting the text manually.", true);
    }
  }

  document.getElementById("copy-buyer-info-btn").addEventListener("click", function () { copyDealInfo(false); });
  const feeCopyBtn = document.getElementById("rep-fee-copy-btn");
  if (feeCopyBtn) feeCopyBtn.addEventListener("click", function () { copyDealInfo(true); });

  document.getElementById("close-detail-btn").addEventListener("click", function () { overlay.hidden = true; });

  if (!isBuyerView) {
    const feeInput = document.getElementById("rep-fee-input");
    const feeQuote = document.getElementById("rep-fee-quote");
    const feeBreakdown = document.getElementById("rep-fee-breakdown");
    const feeKey = "rep_fee_" + ((getSession() || {}).username || "") + "_" + deal.DealID;
    function renderFeeQuote() {
      const fee = parseMoneyNumber(feeInput.value) || 0;
      const base = parseMoneyNumber(deal.Price);
      if (base === null) {
        feeQuote.textContent = "—";
        feeBreakdown.textContent = "This deal's price isn't a plain number, so we can't add your fee automatically.";
        return;
      }
      feeQuote.textContent = formatAdminMoney(String(base + fee));
      feeBreakdown.textContent = formatAdminMoney(String(base)) + " deal price + " + formatAdminMoney(String(fee)) + " assignment fee. Any cost figure in the source description is the source price, + assignment fee.";
    }
    try { feeInput.value = localStorage.getItem(feeKey) || ""; } catch (e) {}
    renderFeeQuote();
    feeInput.addEventListener("input", function () {
      try { localStorage.setItem(feeKey, feeInput.value); } catch (e) {}
      renderFeeQuote();
    });

    const linkBtn = document.getElementById("rep-link-copy-btn");
    if (linkBtn) {
      const sess = getSession() || {};
      const contactKey = "rep_link_contact_" + (sess.username || "");
      let saved = {};
      try { saved = JSON.parse(localStorage.getItem(contactKey) || "{}"); } catch (e) {}
      const nameEl = document.getElementById("rep-link-name");
      const phoneEl = document.getElementById("rep-link-phone");
      const emailEl = document.getElementById("rep-link-email");
      const noteEl = document.getElementById("rep-link-note");
      const deleteBtn = document.getElementById("rep-link-delete-btn");
      nameEl.value = saved.name || sess.name || "";
      phoneEl.value = saved.phone || "";
      emailEl.value = saved.email || sess.username || "";
      [nameEl, phoneEl, emailEl].forEach(function (el) {
        el.addEventListener("input", function () {
          try { localStorage.setItem(contactKey, JSON.stringify({ name: nameEl.value, phone: phoneEl.value, email: emailEl.value })); } catch (e) {}
        });
      });

      // Saves (creates, or updates in place so the same link keeps working)
      // and returns the rep's link, or null after showing why it couldn't.
      repDealPageSaver = async function () {
        const res = await api("repSaveRepPage", {
          dealId: deal.DealID, fee: parseMoneyNumber(feeInput.value) || 0,
          name: nameEl.value, phone: phoneEl.value, email: emailEl.value
        });
        if (!res.ok) { noteEl.textContent = res.error || "Could not save your page."; showToast(res.error || "Could not save your page.", true); return null; }
        deleteBtn.hidden = false;
        noteEl.textContent = "Saved. Your link is live with your " + formatAdminMoney(String(res.fee)) + " fee added to the price.";
        return res.url;
      };

      linkBtn.addEventListener("click", async function () {
        if (linkBtn.disabled) return;
        linkBtn.disabled = true;
        const url = await repDealPageSaver();
        linkBtn.disabled = false;
        if (!url) return;
        try { await navigator.clipboard.writeText(url); showToast("Saved. Link copied."); }
        catch (err) { noteEl.textContent = url; }
      });

      deleteBtn.addEventListener("click", async function () {
        if (!confirm("Delete your page for this deal? Any link you already sent will stop working. You can make a new one later.")) return;
        const res = await api("repDeleteRepPage", { dealId: deal.DealID });
        if (!res.ok) { showToast(res.error || "Could not delete.", true); return; }
        deleteBtn.hidden = true;
        noteEl.textContent = "Your page was deleted. The old link no longer works.";
        showToast("Page deleted.");
      });

      api("repGetRepPage", { dealId: deal.DealID }).then(function (res) {
        if (!res.ok || !res.page) return;
        if (res.page.fee > 0) { feeInput.value = String(res.page.fee); renderFeeQuote(); }
        if (res.page.name) nameEl.value = res.page.name;
        if (res.page.phone) phoneEl.value = res.page.phone;
        if (res.page.email) emailEl.value = res.page.email;
        deleteBtn.hidden = false;
        noteEl.textContent = "Your page is live. Change your fee and press Save to update the same link.";
      });
    }

    document.getElementById("selfmatch-btn").addEventListener("click", async function () {
      const btn = this;
      const resultEl = document.getElementById("selfmatch-result");
      const phone = document.getElementById("selfmatch-phone-input").value.trim();
      const email = document.getElementById("selfmatch-email-input").value.trim();
      if (!phone && !email) { resultEl.textContent = "Enter at least a phone number or email."; return; }
      if (btn.disabled) return;
      btn.disabled = true;
      resultEl.textContent = "Searching…";
      const res = await api("repMatchSelfToBuyer", { dealId: deal.DealID, phone: phone, email: email });
      btn.disabled = false;
      if (!res.ok) { resultEl.textContent = res.error || "Could not match."; showToast(res.error || "Could not match.", true); return; }
      resultEl.textContent = "Matched to " + res.buyerName + " — check your Buyer Leads tab." +
        (res.hadOtherHistory ? " (Admin's been notified — this buyer has other history too.)" : "");
      showToast("Matched to " + res.buyerName + ".");
    });

    document.getElementById("give-myself-btn").addEventListener("click", async function () {
      const btn = this;
      const resultEl = document.getElementById("give-myself-result");
      const count = document.getElementById("give-myself-count").value;
      if (!count) { resultEl.textContent = "Enter how many to match."; return; }
      if (btn.disabled) return;
      btn.disabled = true;
      const cities = visibleCities.length > 0 ? checkedCityCheckboxValues("give-myself-cities") : [];
      const res = await api("giveMyBuyerLeads", { dealId: dealId, count: count, cities: cities });
      btn.disabled = false;
      if (!res.ok) { resultEl.textContent = res.error || "Could not match leads."; showToast(res.error || "Could not match leads.", true); return; }
      resultEl.textContent = "Gave yourself " + res.givenCount + " lead(s) for this deal. " + res.remainingInPool + " still unmatched for it.";
      showToast("Gave yourself " + res.givenCount + " lead(s) — check your Buyer Leads tab.");
    });

    document.getElementById("fb-post-submit").addEventListener("click", async function () {
      const postText = document.getElementById("fb-post-text").value.trim();
      const groups = document.getElementById("fb-post-groups").value.trim();
      const errorEl = document.getElementById("fb-post-error");
      errorEl.classList.remove("show");
      if (!postText) {
        errorEl.textContent = "Enter the post text you'd like approved.";
        errorEl.classList.add("show");
        return;
      }
      const res = await api("submitFbPostRequest", { dealId: dealId, postText: postText, targetGroups: groups });
      if (!res.ok) {
        errorEl.textContent = res.error || "Could not submit.";
        errorEl.classList.add("show");
        return;
      }
      document.getElementById("fb-post-text").value = "";
      document.getElementById("fb-post-groups").value = "";
      const fresh = await api("getMyFbRequests", { dealId: dealId });
      document.getElementById("fb-post-list").innerHTML = renderFbRequestList(fresh.ok ? fresh.requests : [], false);
      showToast("Post submitted for approval.");
    });

    document.getElementById("buyer-add-submit").addEventListener("click", async function () {
    const buyerName = document.getElementById("buyer-name-input").value.trim();
    const contact = document.getElementById("buyer-contact-input").value.trim();
    const arvPercent = document.getElementById("buyer-arvpercent-input").value.trim();
    const asIsPercent = document.getElementById("buyer-asispercent-input").value.trim();
    const notes = document.getElementById("buyer-notes-input").value.trim();
    const errorEl = document.getElementById("buyer-add-error");
    errorEl.classList.remove("show");
    if (!buyerName) {
      errorEl.textContent = "Enter the buyer's name.";
      errorEl.classList.add("show");
      return;
    }
    const res = await api("addInterestedBuyer", { dealId: dealId, buyerName: buyerName, buyerContact: contact, arvPercent: arvPercent, asIsPercent: asIsPercent, notes: notes });
    if (!res.ok) {
      errorEl.textContent = res.error || "Could not add buyer.";
      errorEl.classList.add("show");
      return;
    }
    document.getElementById("buyer-name-input").value = "";
    document.getElementById("buyer-contact-input").value = "";
    document.getElementById("buyer-arvpercent-input").value = "";
    document.getElementById("buyer-asispercent-input").value = "";
    document.getElementById("buyer-notes-input").value = "";
    await refreshBuyerMatchList(dealId);
    showToast("Buyer added.");
  });
  }
}

async function refreshBuyerMatchList(dealId, containerId) {
  const fresh = await api("getInterestedBuyers", { dealId: dealId });
  const container = document.getElementById(containerId || "buyer-list");
  if (!container) return;
  container.innerHTML = renderBuyerMatchList(fresh.ok ? fresh.buyers : []);
  wireBuyerMatchListHandlers(container, function () { return refreshBuyerMatchList(dealId, containerId); });
}

function renderFbRequestList(requests, showAuthor) {
  if (requests.length === 0) return '<p class="small-muted">No post requests submitted yet.</p>';
  return requests.slice().reverse().map(function (r) {
    const pillClass = r.Status === "Approved" ? "status-active" : r.Status === "Rejected" ? "status-dead" : "status-onhold";
    return '<div class="item-row">' +
      '<span class="ts">' + formatDate(r.CreatedAt) + (showAuthor ? " &middot; " + esc(r.Username) : "") + '</span>' +
      '<span class="status-pill ' + pillClass + '">' + esc(r.Status) + '</span>' +
      '<div style="margin-top:6px;">' + esc(r.PostText) + '</div>' +
      (r.TargetGroups ? '<div class="small-muted" style="margin-top:4px;">Groups: ' + esc(r.TargetGroups) + '</div>' : "") +
      (r.AdminNote ? '<div class="small-muted" style="margin-top:4px;">Admin note: ' + esc(r.AdminNote) + '</div>' : "") +
      '</div>';
  }).join("");
}

const MATCH_STATUSES = ["Active Match", "Negotiating", "Closing", "Dead Match"];

// Shared by both the rep's deal detail and the admin's deal detail /
// Buyer Matches tab -- the backend enforces who's actually allowed to save
// (admin, or any rep with access to the deal), so the same markup and
// handlers work for both; the Admin Note field only renders for admin.
function renderBuyerMatchList(buyers) {
  if (buyers.length === 0) return '<p class="small-muted">No interested buyers logged yet.</p>';
  const session = getSession();
  const isAdmin = !!(session && session.isAdmin);
  return buyers.slice().reverse().map(function (b) {
    return '<div class="item-row">' +
      '<span class="ts">' + formatDate(b.CreatedAt) + ' &middot; added by ' + esc(b.Username) + '</span>' +
      '<div style="margin-top:6px;"><strong>' + esc(b.BuyerName) + '</strong>' +
      (b.BuyerContact ? ' &mdash; ' + esc(b.BuyerContact) : "") + '</div>' +
      '<div style="margin-top:8px; display:flex; gap:8px; align-items:center;">' +
        '<select class="match-status-select" data-buyer-id="' + esc(b.BuyerID) + '" style="flex:1;">' +
          MATCH_STATUSES.map(function (s) { return '<option value="' + esc(s) + '"' + (s === b.MatchStatus ? " selected" : "") + '>' + esc(s) + '</option>'; }).join("") +
        '</select>' +
        '<button class="btn secondary small match-status-save-btn" data-buyer-id="' + esc(b.BuyerID) + '">Update</button>' +
      '</div>' +
      '<div class="row2" style="margin-top:8px;">' +
        '<div><label class="field-label">% of ARV</label><input type="text" class="match-arvpercent-input" data-buyer-id="' + esc(b.BuyerID) + '" value="' + esc(b.ARVPercent || "") + '" placeholder="e.g. 70"></div>' +
        '<div><label class="field-label">% of As-Is Value</label><input type="text" class="match-asispercent-input" data-buyer-id="' + esc(b.BuyerID) + '" value="' + esc(b.AsIsPercent || "") + '" placeholder="e.g. 85"></div>' +
      '</div>' +
      '<p class="small-muted" style="margin:2px 0 0;">Saved along with Update above.</p>' +
      '<label class="field-label">Conversation Notes</label>' +
      '<textarea class="match-notes-input" data-buyer-id="' + esc(b.BuyerID) + '">' + esc(b.Notes || "") + '</textarea>' +
      '<div class="nav-row" style="justify-content:flex-end; margin-top:6px;">' +
        '<button class="btn secondary small match-notes-save-btn" data-buyer-id="' + esc(b.BuyerID) + '">Save Notes</button>' +
      '</div>' +
      (isAdmin
        ? '<label class="field-label">Admin Note</label>' +
          '<input type="text" class="match-adminnote-input" data-buyer-id="' + esc(b.BuyerID) + '" value="' + esc(b.AdminNote || "") + '">'
        : (b.AdminNote ? '<div class="small-muted" style="margin-top:4px;">Admin note: ' + esc(b.AdminNote) + '</div>' : "")) +
      '</div>';
  }).join("");
}

// Caller passes the container element that just had renderBuyerMatchList's
// output set as its innerHTML, plus a refresh callback to re-render after a
// save. Kept separate from rendering so callers wire it explicitly, same
// pattern as every other list in this file.
function wireBuyerMatchListHandlers(container, onSaved) {
  Array.from(container.querySelectorAll(".match-status-save-btn")).forEach(function (btn) {
    btn.addEventListener("click", async function () {
      const buyerId = btn.getAttribute("data-buyer-id");
      const select = container.querySelector('.match-status-select[data-buyer-id="' + buyerId + '"]');
      const adminNoteInput = container.querySelector('.match-adminnote-input[data-buyer-id="' + buyerId + '"]');
      const arvInput = container.querySelector('.match-arvpercent-input[data-buyer-id="' + buyerId + '"]');
      const asIsInput = container.querySelector('.match-asispercent-input[data-buyer-id="' + buyerId + '"]');
      const payload = { buyerId: buyerId, matchStatus: select.value };
      if (adminNoteInput) payload.adminNote = adminNoteInput.value.trim();
      if (arvInput) payload.arvPercent = arvInput.value.trim();
      if (asIsInput) payload.asIsPercent = asIsInput.value.trim();
      btn.disabled = true;
      await api("updateInterestedBuyerMatchStatus", payload);
      showToast("Match updated.");
      await onSaved();
    });
  });
  Array.from(container.querySelectorAll(".match-notes-save-btn")).forEach(function (btn) {
    btn.addEventListener("click", async function () {
      const buyerId = btn.getAttribute("data-buyer-id");
      const textarea = container.querySelector('.match-notes-input[data-buyer-id="' + buyerId + '"]');
      btn.disabled = true;
      await api("updateInterestedBuyerNotes", { buyerId: buyerId, notes: textarea.value.trim() });
      btn.disabled = false;
      showToast("Notes saved.");
    });
  });
}

/* ============================================================
   REP VIEW — BUYER LEADS
   ============================================================ */

let myPitches = [];

Array.from(document.querySelectorAll("#rep-view .tab-btn")).forEach(function (btn) {
  btn.addEventListener("click", function () { switchRepTab(btn.getAttribute("data-rep-tab")); });
});

function switchRepTab(tab) {
  Array.from(document.querySelectorAll("#rep-view .tab-btn")).forEach(function (btn) {
    btn.classList.toggle("active", btn.getAttribute("data-rep-tab") === tab);
  });
  document.getElementById("rep-tab-deals").hidden = tab !== "deals";
  document.getElementById("rep-tab-buyerleads").hidden = tab !== "buyerleads";
  if (tab === "buyerleads") { loadMyPitches(); refreshRepDealsForBuyerList(); }
}

/* Copy buttons on the "How to Build a Buyer List" guides (rep card + Buyer Leads tab) */
Array.from(document.querySelectorAll(".bl-copy-btn")).forEach(function (btn) {
  btn.addEventListener("click", async function () {
    const target = document.getElementById(btn.getAttribute("data-copy-target"));
    if (!target) return;
    try {
      await navigator.clipboard.writeText(target.textContent);
      showToast("Prompt copied.");
    } catch (e) {
      showToast("Couldn't copy automatically -- select the text and copy it.", true);
    }
  });
});

/* "Your deal's price" calculator in the buyer-list guides: shows the 2x-3x Owner's Portfolio Value to filter on in Propwire */
Array.from(document.querySelectorAll(".bl-price-input")).forEach(function (input) {
  const out = document.getElementById(input.getAttribute("data-out"));
  const fmt = function (n) { return "$" + Math.round(n).toLocaleString("en-US"); };
  input.addEventListener("input", function () {
    const price = Number(String(input.value).replace(/[^0-9.]/g, ""));
    if (!out) return;
    if (!price) { out.textContent = "Enter the price to see the Portfolio Value to filter on."; return; }
    out.innerHTML = "In Propwire set <strong>Owner's Portfolio Value &gt;= " + fmt(price * 2) + "</strong> (2x) &mdash; or " + fmt(price * 3) + " (3x) for a stronger buyer pool.";
  });
});

const LEAD_STATUS_PRIORITY = ["Follow-Up Due", "Follow-Up In Progress", "Awaiting Response", "Not Contacted", "Responded", "Fully Worked"];
let myPitchesCurrentPage = 1;
function myPitchesPageSize() {
  return Number(document.getElementById("mypitches-page-size").value) || 50;
}
// Purely a local "don't lose my place" bookmark while scrolling through a
// long list and cross-checking a deal open elsewhere -- not saved to the
// backend or tied to anything about the pitch itself, so it's fine that it
// resets on reload. A rep can mark more than one row at a time (e.g.
// tracking a couple of names while working down the list).
let markedPitchIds = new Set();

async function loadMyPitches() {
  const loadingBanner = document.getElementById("rep-buyerleads-loading-banner");
  loadingBanner.hidden = false;
  try {
    const res = await api("getMyPitches", {});
    if (!res.ok) return;
    myPitches = res.pitches;
    populateMyPitchesDealFilter();
    renderMyPitches();
  } finally {
    loadingBanner.hidden = true;
  }
}

// Rebuilds the Deal filter's options from whatever deals this rep actually
// has pitches on right now -- lets them scroll straight to just the buyer
// leads matched for one specific deal instead of the whole list. Preserves
// the current selection across a reload as long as that deal still exists.
function populateMyPitchesDealFilter() {
  const select = document.getElementById("mypitches-filter-deal");
  const prevValue = select.value;
  const seen = {};
  const deals = [];
  myPitches.forEach(function (p) {
    if (seen[p.DealID]) return;
    seen[p.DealID] = true;
    deals.push({ id: p.DealID, label: p.dealCode || "Deal" });
  });
  deals.sort(function (a, b) { return a.label.localeCompare(b.label); });
  select.innerHTML = '<option value="">All Deals</option>' +
    deals.map(function (d) { return '<option value="' + esc(d.id) + '">' + esc(d.label) + '</option>'; }).join("");
  if (deals.some(function (d) { return d.id === prevValue; })) select.value = prevValue;
}

function getFilteredSortedMyPitches() {
  const q = document.getElementById("mypitches-search").value.trim().toLowerCase();
  const activeOnly = document.getElementById("mypitches-active-only").checked;
  const dealId = document.getElementById("mypitches-filter-deal").value;
  const status = document.getElementById("mypitches-filter-status").value;
  const sortMode = document.getElementById("mypitches-sort").value;

  const filtered = myPitches.filter(function (p) {
    if (q && ![p.buyerName, p.phone, p.city, p.state, p.dealCode].some(function (f) { return String(f || "").toLowerCase().indexOf(q) !== -1; })) return false;
    // dealStillActive is false once the deal's gone Dead or Sold -- checked
    // by default so a rep isn't stuck scrolling past buyer leads pitched
    // for a deal that's already gone nowhere. Uncheck to see everything,
    // including closed deals, same as before.
    if (activeOnly && !p.dealStillActive) return false;
    if (dealId && p.DealID !== dealId) return false;
    if (status && p.status !== status) return false;
    return true;
  });

  const comparator =
    sortMode === "deal" ? function (a, b) { return String(a.dealCode || "").localeCompare(String(b.dealCode || "")); } :
    sortMode === "newest" ? function (a, b) { return new Date(b.GivenAt || 0) - new Date(a.GivenAt || 0); } :
    sortMode === "oldest" ? function (a, b) { return new Date(a.GivenAt || 0) - new Date(b.GivenAt || 0); } :
    function (a, b) {
      if (a.dealStillActive !== b.dealStillActive) return a.dealStillActive ? -1 : 1;
      return LEAD_STATUS_PRIORITY.indexOf(a.status) - LEAD_STATUS_PRIORITY.indexOf(b.status);
    };

  // A Do Not Contact buyer needs no further action -- sink them to the
  // bottom no matter which sort is chosen (same idea as dealStillActive
  // already sinking closed-deal pitches within the default sort), instead
  // of leaving them mixed in among buyers still worth calling.
  const active = filtered.filter(function (p) { return !p.doNotContact; }).sort(comparator);
  const dnc = filtered.filter(function (p) { return p.doNotContact; }).sort(comparator);
  return active.concat(dnc);
}

function renderMyPitches() {
  const tbody = document.getElementById("mypitches-tbody");
  const empty = document.getElementById("buyerleads-empty");
  const filtered = getFilteredSortedMyPitches();
  empty.hidden = filtered.length > 0;

  const pageSize = myPitchesPageSize();
  const totalPages = Math.max(1, Math.ceil(filtered.length / pageSize));
  if (myPitchesCurrentPage > totalPages) myPitchesCurrentPage = totalPages;
  const pageStart = (myPitchesCurrentPage - 1) * pageSize;
  const pageItems = filtered.slice(pageStart, pageStart + pageSize);

  document.getElementById("mypitches-page-indicator").textContent =
    filtered.length === 0 ? "No results" :
    "Page " + myPitchesCurrentPage + " of " + totalPages + " (" + filtered.length + " total)";
  document.getElementById("mypitches-prev-page-btn").disabled = myPitchesCurrentPage <= 1;
  document.getElementById("mypitches-next-page-btn").disabled = myPitchesCurrentPage >= totalPages;

  tbody.innerHTML = pageItems.map(function (p) {
    const typeHint = p.phoneType === "Landline" ? "Landline" : p.phoneType === "Mobile" ? "Mobile" : (p.phoneType || "");
    const statusCell = p.dealStillActive
      ? '<span class="status-pill ' + statusClass(p.status) + '">' + esc(p.status) + '</span>'
      : '<span class="status-pill status-fully-worked">Deal ' + esc((p.dealStatus || "closed").toLowerCase()) + '</span>';
    const isMarked = markedPitchIds.has(p.PitchID);
    return '<tr class="clickable' + (isMarked ? " row-marked" : "") + '" data-pitch-id="' + esc(p.PitchID) + '">' +
      '<td><button type="button" class="row-marker-btn' + (isMarked ? " active" : "") + '" data-marker-pitch-id="' + esc(p.PitchID) + '" title="Mark this row so you don\'t lose your place while scrolling">' + (isMarked ? "&#9654;" : "&#9675;") + '</button>' + esc(p.buyerName) +
        (buyerStatusTagsHtml(p, true) ? '<div style="margin-top:2px;">' + buyerStatusTagsHtml(p, true) + '</div>' : "") + '</td>' +
      '<td>' + esc(p.phone) + (typeHint ? '<div class="small-muted">' + esc(typeHint) + '</div>' : "") + '</td>' +
      '<td>' + esc(p.dealCode || "Deal") + '</td>' +
      '<td>' + [p.city, p.state].filter(Boolean).join(", ") + '</td>' +
      '<td class="small-muted">' + (p.portfolioValue ? esc(p.portfolioValue) : "&mdash;") + '</td>' +
      '<td>' + statusCell + '</td>' +
      '<td class="small-muted">' + (p.GivenAt ? formatDate(p.GivenAt) : "") + '</td>' +
      '</tr>';
  }).join("");
  Array.from(tbody.querySelectorAll("tr")).forEach(function (row) {
    row.addEventListener("click", function () { openPitchDetail(row.getAttribute("data-pitch-id")); });
  });
  Array.from(tbody.querySelectorAll(".row-marker-btn")).forEach(function (btn) {
    btn.addEventListener("click", function (e) {
      e.stopPropagation();
      const id = btn.getAttribute("data-marker-pitch-id");
      if (markedPitchIds.has(id)) markedPitchIds.delete(id); else markedPitchIds.add(id);
      renderMyPitches();
    });
  });
}

document.getElementById("mypitches-search").addEventListener("input", function () { myPitchesCurrentPage = 1; renderMyPitches(); });
document.getElementById("mypitches-active-only").addEventListener("change", function () { myPitchesCurrentPage = 1; renderMyPitches(); });
document.getElementById("mypitches-filter-deal").addEventListener("change", function () { myPitchesCurrentPage = 1; renderMyPitches(); });
document.getElementById("mypitches-filter-status").addEventListener("change", function () { myPitchesCurrentPage = 1; renderMyPitches(); });
document.getElementById("mypitches-sort").addEventListener("change", function () { myPitchesCurrentPage = 1; renderMyPitches(); });
document.getElementById("mypitches-page-size").addEventListener("change", function () { myPitchesCurrentPage = 1; renderMyPitches(); });
document.getElementById("mypitches-prev-page-btn").addEventListener("click", function () {
  if (myPitchesCurrentPage > 1) { myPitchesCurrentPage--; renderMyPitches(); }
});
document.getElementById("mypitches-next-page-btn").addEventListener("click", function () {
  myPitchesCurrentPage++; renderMyPitches();
});

// Returns [{slot, number, type}] for every phone number a pitch's buyer
// actually has on file (Phone is always first if present, then Phone2/3).
function pitchPhoneSlots(pitch) {
  const slots = [];
  if (pitch.phone) slots.push({ slot: "Phone", number: pitch.phone, type: pitch.phoneType });
  if (pitch.phone2) slots.push({ slot: "Phone2", number: pitch.phone2, type: pitch.phone2Type });
  if (pitch.phone3) slots.push({ slot: "Phone3", number: pitch.phone3, type: pitch.phone3Type });
  return slots;
}

function updateContactMethodOptions(slots) {
  const slotSelect = document.getElementById("contact-phone-select");
  const methodSelect = document.getElementById("contact-method-input");
  if (!slotSelect || !methodSelect) return;
  const chosen = slots.find(function (s) { return s.slot === slotSelect.value; }) || slots[0];
  const canTextThisSlot = chosen && chosen.type !== "Landline" && window.__pitchHasResponded;
  methodSelect.innerHTML = '<option value="Call">Call</option>' + (canTextThisSlot ? '<option value="Text">Text</option>' : '');
  updateVoicemailRowVisibility();
}

// A voicemail only makes sense to log on a Call, not a Text -- hides the
// checkbox (and un-checks it, so a stale check from a prior Call selection
// can't silently ride along into a Text log) whenever Method isn't Call.
function updateVoicemailRowVisibility() {
  const methodSelect = document.getElementById("contact-method-input");
  const row = document.getElementById("contact-voicemail-row");
  if (!methodSelect || !row) return;
  const isCall = methodSelect.value === "Call";
  row.hidden = !isCall;
  if (!isCall) document.getElementById("contact-voicemail-input").checked = false;
}

// Shared by openRepDealDetail and openPitchDetail -- both render a
// "Request Address Access" button with the same id/data attribute when the
// deal's Address isn't visible yet, so this just needs to be called once
// after either one sets panel.innerHTML.
function wireRequestAddressButton() {
  const btn = document.getElementById("request-address-btn");
  if (!btn) return;
  btn.addEventListener("click", async function () {
    if (btn.disabled) return;
    btn.disabled = true;
    const res = await api("requestAddressAccess", { dealId: btn.getAttribute("data-deal-id") });
    btn.disabled = false;
    if (!res.ok) { showToast(res.error || "Could not send the request.", true); return; }
    // Auto-Disclose Address is set to grant instantly on request (see
    // admin's Team tab setting) -- close and reopen this panel so the
    // just-granted address actually shows, instead of a stale "request
    // sent" state that needs a manual refresh to catch up.
    if (res.autoGranted) {
      showToast("Address granted instantly.");
      document.getElementById("detail-overlay").hidden = true;
      await Promise.all([loadMyPitches(), initRepView()]);
      return;
    }
    showToast("Address requested — admin has been notified.");
  });
}

// Same fields/wording as the rep's deal-detail confidentiality banner
// (openRepDealDetail) -- shown here too since a rep can reach this same
// deal context from a matched buyer's pitch without ever opening the deal
// itself. For a real rep session, deal.Address only arrives here at all if
// applyAddressSecrecy (backend, getMyPitches) let it through -- so simply
// checking deal.Address is enough, no need to also check addressGranted.
// An admin session skips applyAddressSecrecy entirely (same as
// getDeal/getDeals), so deal.Address is always present there and
// addressGranted is never set -- the grant-specific warning banner is
// skipped in that case since admin always has full access, not a
// specifically-granted one.
// Address is never printed directly into the page -- it's stashed in a
// data attribute and only ever written into the DOM once the visitor has
// checked the agreement AND clicked through, both required. Company name
// resolves per-deal (see resolveDealContactInfo/ResolvedCompanyName) so a
// deal running under a different entity shows the right name here too.
// Wired once, globally, via the delegated listeners below -- every call
// site gets working checkbox/button behavior for free, no per-render wiring.
// The public deal page link, appended directly under the description
// text itself (not a separate labeled row elsewhere on the page) -- reads
// live off the deal record every render, so it's always current with no
// regeneration step needed if the page URL ever changes.
function dealDescriptionWithLinkHtml(deal) {
  if (!deal.Description && !deal.PublicPageUrl) return "";
  const linkHtml = deal.PublicPageUrl
    ? '<div style="margin-top:8px;"><a href="' + esc(deal.PublicPageUrl) + '" target="_blank" rel="noopener">View full listing page</a> <span class="small-muted">(share this with buyers)</span></div>'
    : "";
  return '<div style="margin-top:8px;">' + (deal.Description ? esc(deal.Description) : "") + linkHtml + '</div>';
}

function addressRevealHtml(deal) {
  if (!deal.Address) return "";
  const company = esc(deal.ResolvedCompanyName || "the Disposition Manager");
  return '<div class="address-reveal" data-address="' + esc(deal.Address) + '" style="margin-top:8px;">' +
    '<label class="checkbox-row" style="align-items:flex-start;">' +
    '<input type="checkbox" class="address-reveal-agree">' +
    '<span class="small-muted">I agree to conduct all inquiries into and discussions about this property solely through ' +
    company + ' and will not directly contact the seller. Any unauthorized contact with the seller will be considered ' +
    'intentional interference with a contract, and I agree to pay damages of $100,000 to ' + company + ' if I attempt to ' +
    'circumvent or interfere with it.</span>' +
    '</label>' +
    '<button class="btn secondary small address-reveal-btn" disabled>View Full Address</button>' +
    '<div class="address-reveal-value" hidden style="margin-top:6px;"><strong>Address:</strong> <span></span></div>' +
    '</div>';
}

document.addEventListener("change", function (e) {
  if (!e.target.classList || !e.target.classList.contains("address-reveal-agree")) return;
  const wrap = e.target.closest(".address-reveal");
  wrap.querySelector(".address-reveal-btn").disabled = !e.target.checked;
});

document.addEventListener("click", function (e) {
  const btn = e.target.closest(".address-reveal-btn");
  if (!btn || btn.disabled) return;
  const wrap = btn.closest(".address-reveal");
  const valueEl = wrap.querySelector(".address-reveal-value");
  valueEl.querySelector("span").textContent = wrap.getAttribute("data-address");
  valueEl.hidden = false;
  btn.hidden = true;
  wrap.querySelector("label").hidden = true;
});

function renderPitchDealInfo(deal) {
  if (!deal) return "";
  const addressBanner = deal.addressGranted && deal.Address
    ? '<div class="banner danger"><strong>Confidential &mdash; do not share.</strong> Admin has given you access to this deal\'s exact address. Only share it with a legitimate, matched buyer' +
      ' &mdash; and only with admin approval, once that buyer has expressed real interest and specifically wants to review the full address. Sharing it any earlier, or with anyone else,' +
      ' risks losing us this deal and getting paid on it, and will get you removed as a dispositions team member.</div>'
    : "";
  return (
    '<div class="section-title">Deal Info</div>' +
    addressBanner +
    '<div class="banner info">' +
      addressRevealHtml(deal) +
      (deal.AssetType ? '<div style="margin-top:8px;"><strong>Asset Type:</strong> ' + esc(deal.AssetType) + '</div>' : "") +
      (deal.Price ? '<div><strong>Asking Price:</strong> ' + esc(formatAdminMoney(deal.Price)) + '</div>' : "") +
      (deal.ARV ? '<div><strong>ARV:</strong> ' + esc(formatAdminMoney(deal.ARV)) + '</div>' : "") +
      (deal.RehabEstimate ? '<div><strong>Rehab Estimate:</strong> ' + esc(formatAdminMoney(deal.RehabEstimate)) + '</div>' : "") +
      (deal.ARV || deal.RehabEstimate ? '<div><strong>Gross Margin:</strong> ' + formatGrossMargin(deal.GrossMargin) + '</div>' : "") +
      (deal.AsIsValue ? '<div><strong>As-Is Value:</strong> ' + esc(formatAdminMoney(deal.AsIsValue)) + '</div>' : "") +
      (deal.AsIsValue ? '<div><strong>As-Is Equity:</strong> ' + formatAsIsEquity(deal.AsIsEquity) + '</div>' : "") +
      (deal.FinancingType ? '<div><strong>Financing Type:</strong> ' + esc(deal.FinancingType) + '</div>' : "") +
      (deal.GeneralDriveLink ? '<div style="margin-top:8px;"><strong>Deal Documents:</strong> <a href="' + esc(deal.GeneralDriveLink) + '" target="_blank" rel="noopener">Open Drive Folder</a></div>' : "") +
      (!deal.Address ? '<div style="margin-top:10px;"><button class="btn secondary small" id="request-address-btn" data-deal-id="' + esc(deal.DealID) + '">Request Address Access</button>' +
        '<div class="small-muted" style="margin-top:6px;">Pitch off the general deal info first — only use this once a buyer has responded, is genuinely interested, and specifically asks you for the address. This just emails admin to ask; it does not grant it.</div></div>' : "") +
    '</div>' +
    (deal.Description
      ? '<details open style="margin-top:10px;"><summary style="cursor:pointer; font-weight:600;">Description / Notes <span class="small-muted">(click to collapse)</span></summary>' +
        '<div style="margin-top:6px; white-space:pre-wrap;">' + esc(deal.Description) + '</div>' +
        (deal.PublicPageUrl ? '<div style="margin-top:8px;"><a href="' + esc(deal.PublicPageUrl) + '" target="_blank" rel="noopener">View full listing page</a> <span class="small-muted">(share this with buyers)</span></div>' : "") +
        '</details>'
      : (deal.PublicPageUrl ? '<div style="margin-top:10px;"><a href="' + esc(deal.PublicPageUrl) + '" target="_blank" rel="noopener">View full listing page</a> <span class="small-muted">(share this with buyers)</span></div>' : "")
    )
  );
}

async function openPitchDetail(pitchId) {
  const pitch = myPitches.find(function (p) { return p.PitchID === pitchId; });
  if (!pitch) return;

  const overlay = document.getElementById("detail-overlay");
  const panel = document.getElementById("detail-panel");
  overlay.hidden = false;

  const contactsRes = await api("getPitchContacts", { pitchId: pitchId });
  const contacts = contactsRes.ok ? contactsRes.contacts : [];
  const slots = pitchPhoneSlots(pitch);
  window.__pitchHasResponded = pitch.hasResponded;
  const hours = pitch.callingHours;

  let hoursBanner = "";
  if (hours) {
    hoursBanner = hours.withinCallingHours
      ? '<div class="banner info">Within calling hours &mdash; it\'s currently ' + hours.hour + ':00 for this buyer.</div>'
      : '<div class="banner warn"><strong>Outside typical calling hours</strong> &mdash; it\'s currently ' + hours.hour + ':00 for this buyer. Contact hours are usually 8am&ndash;7pm their time for a first outreach; go ahead if the buyer reached out to you, or if you\'re just working a little earlier or later.</div>';
  }

  const dncBanner = pitch.doNotContact
    ? '<div class="banner danger"><strong>Do Not Contact.</strong> This buyer has asked not to be contacted again — no further calls or texts can be logged for them.</div>'
    : "";

  panel.innerHTML =
    '<div style="display:flex; justify-content:space-between; align-items:flex-start;">' +
      '<div><h2 class="step-title">' + esc(pitch.buyerName) + '</h2>' +
      '<p class="step-sub">' + slots.map(function (s) { return esc(s.number) + (s.type ? " (" + esc(s.type) + ")" : ""); }).join(" &middot; ") +
      (pitch.city ? ' &middot; ' + esc(pitch.city) + (pitch.state ? ", " + esc(pitch.state) : "") : "") + '</p></div>' +
      '<button class="link-btn" id="close-detail-btn">Close</button>' +
    '</div>' +
    (buyerStatusTagsHtml(pitch, true) ? '<div style="margin-bottom:8px;">' + buyerStatusTagsHtml(pitch, true) + '</div>' : "") +
    dncBanner +
    (pitch.doNotContact ? "" : hoursBanner) +
    '<div class="banner info">' +
      (pitch.dealStillActive
        ? '<span class="status-pill ' + statusClass(pitch.status) + '">' + esc(pitch.status) + '</span>'
        : '<span class="status-pill status-fully-worked">Deal ' + esc((pitch.dealStatus || "closed").toLowerCase()) + '</span>') +
      '<div style="margin-top:8px;"><strong>Re:</strong> ' + esc(pitch.dealCode || "Deal") + '</div>' +
      '<div style="margin-top:8px;">' + (pitch.hasResponded
        ? 'They\'ve responded, so texting is available on any mobile number below.'
        : 'Call first on every number — texting unlocks once they respond to a call (high-volume texting with no reply history gets numbers blocked from texting).') + '</div>' +
      (pitch.email ? '<div style="margin-top:8px;"><strong>Email:</strong> <a href="mailto:' + esc(pitch.email) + '">' + esc(pitch.email) + '</a></div>' : "") +
      (pitch.driveLink ? '<div style="margin-top:8px;"><strong>Documents:</strong> <a href="' + esc(pitch.driveLink) + '" target="_blank" rel="noopener">Open Drive Folder</a></div>' : "") +
    '</div>' +

    renderPitchDealInfo(pitch.deal) +

    '<div class="section-title">Buyer Info</div>' +
    '<p class="small-muted">Fill in anything missing — asset types they buy, price range, last known purchase price, extra numbers — so this buyer is easier to match and pitch next time.</p>' +
    (pitch.leadProfile ? renderBuyerProfileFields(pitch.leadProfile, "rep") : "") +

    '<div class="section-title">General Buyer Notes</div>' +
    '<p class="small-muted">Shared across every deal this buyer is ever pitched — ARV%, price range, areas of interest, cash vs. financed, etc.</p>' +
    '<textarea id="general-notes-input">' + esc(pitch.generalNotes || "") + '</textarea>' +
    '<div class="nav-row" style="justify-content:flex-end;">' +
      '<button class="btn secondary" id="general-notes-save-btn">Save Notes</button>' +
    '</div>' +

    (pitch.doNotContact ? "" :
    '<div class="section-title">Log a Contact</div>' +
    '<label class="field-label">Which number?</label>' +
    '<select id="contact-phone-select">' +
      slots.map(function (s) { return '<option value="' + s.slot + '">' + esc(s.number) + (s.type ? " (" + esc(s.type) + ")" : "") + '</option>'; }).join("") +
    '</select>' +
    '<label class="field-label">Method</label>' +
    '<select id="contact-method-input"></select>' +
    '<label class="checkbox-row"><input type="checkbox" id="contact-responded-input"> Buyer responded during this contact</label>' +
    '<label class="checkbox-row" id="contact-voicemail-row"><input type="checkbox" id="contact-voicemail-input"> Left a voicemail</label>' +
    '<div class="row2">' +
      '<div><label class="field-label">% of ARV interested at <span class="small-muted">(if mentioned)</span></label><input type="text" id="contact-arvpercent-input" placeholder="e.g. 70"></div>' +
      '<div><label class="field-label">% of As-Is Value <span class="small-muted">(if mentioned)</span></label><input type="text" id="contact-asispercent-input" placeholder="e.g. 85"></div>' +
    '</div>' +
    '<label class="field-label">Notes (buyer feedback on this deal specifically)</label>' +
    '<textarea id="contact-notes-input"></textarea>' +
    '<div class="error-text" id="contact-add-error"></div>' +
    '<div class="nav-row" style="justify-content:space-between; align-items:center;">' +
      '<span class="small-muted" style="max-width:260px;">Mainly for landline-only buyers with no mobile to text, but use it however\'s useful — logs a quick "Skipped" note (doesn\'t count toward the two-touch follow-up) and jumps straight to the next lead.</span>' +
      '<div style="display:flex; gap:8px;">' +
        '<button class="btn secondary" id="contact-skip-btn">Skip &amp; Next</button>' +
        '<button class="btn primary" id="contact-add-submit">Log Contact</button>' +
      '</div>' +
    '</div>') +

    '<div class="section-title">Contact History</div>' +
    '<div id="contact-history-list">' + renderContactHistory(contacts) + '</div>' +

    '<div class="section-title">VIP Buyer</div>' +
    '<p class="small-muted">Flag this buyer as VIP once they seem like a serious buyer — responsive when you send them deals, and/or they\'ve shared real investment criteria. You should follow up with them yourself and loop in admin to help close: if they don\'t come in at full asking price, work with admin on getting a serious offer instead (not every deal has room below asking, but it\'s always worth a try), and/or coordinate a time for them to visit the property if access needs it to be scheduled — e.g. a house with a lockbox, not vacant land.</p>' +
    '<button class="btn ' + (pitch.isVip ? "secondary" : "primary") + ' small" id="vip-toggle-btn">' + (pitch.isVip ? "Remove VIP Flag" : "Mark as VIP") + '</button>' +

    '<div class="section-title">Unresponsive</div>' +
    '<p class="small-muted">Mark this buyer Unresponsive once it\'s clear they\'re not worth continuing to chase. This is independent of Do Not Contact — you can still log calls/texts — and doesn\'t remove any tag on their record; only admin removing a tag does that.</p>' +
    '<button class="btn ' + (pitch.isUnresponsive ? "secondary" : "danger") + ' small" id="unresponsive-toggle-btn">' + (pitch.isUnresponsive ? "Remove Unresponsive Flag" : "Mark Unresponsive") + '</button>' +

    '<div class="section-title">Do Not Contact</div>' +
    '<p class="small-muted">If this buyer has asked not to be contacted again, mark it here — it stops any further calls or texts from being logged for them, on any number, and admin won\'t be able to pitch them a new deal.</p>' +
    '<button class="btn ' + (pitch.doNotContact ? "secondary" : "danger") + ' small" id="dnc-toggle-btn">' + (pitch.doNotContact ? "Allow Contact Again" : "Mark Do Not Contact") + '</button>';

  document.getElementById("close-detail-btn").addEventListener("click", function () { overlay.hidden = true; loadMyPitches(); });

  document.getElementById("general-notes-save-btn").addEventListener("click", async function () {
    const btn = this;
    btn.disabled = true;
    await api("updateBuyerLeadNotes", { buyerLeadId: pitch.BuyerLeadID, notes: document.getElementById("general-notes-input").value.trim() });
    btn.disabled = false;
    showToast("Notes saved.");
  });

  if (pitch.leadProfile) {
    wireBuyerProfileFieldsHandlers("rep", pitch.BuyerLeadID, async function () {
      await loadMyPitches();
      openPitchDetail(pitchId);
    });
  }

  document.getElementById("dnc-toggle-btn").addEventListener("click", async function () {
    const willBeDnc = !pitch.doNotContact;
    await api("updateBuyerLeadDoNotContact", { buyerLeadId: pitch.BuyerLeadID, doNotContact: willBeDnc });
    await loadMyPitches();
    openPitchDetail(pitchId);
    showToast(willBeDnc ? "Marked Do Not Contact." : "Contact allowed again.");
  });

  document.getElementById("vip-toggle-btn").addEventListener("click", async function () {
    const willBeVip = !pitch.isVip;
    await api("updateBuyerLeadVipStatus", { buyerLeadId: pitch.BuyerLeadID, isVip: willBeVip });
    await loadMyPitches();
    openPitchDetail(pitchId);
    showToast(willBeVip ? "Marked as VIP." : "VIP flag removed.");
  });

  document.getElementById("unresponsive-toggle-btn").addEventListener("click", async function () {
    const willBeUnresponsive = !pitch.isUnresponsive;
    await api("updateBuyerLeadUnresponsiveStatus", { buyerLeadId: pitch.BuyerLeadID, isUnresponsive: willBeUnresponsive });
    await loadMyPitches();
    openPitchDetail(pitchId);
    showToast(willBeUnresponsive ? "Marked Unresponsive." : "Unresponsive flag removed.");
  });

  wireRequestAddressButton();

  const phoneSelect = document.getElementById("contact-phone-select");
  if (phoneSelect) {
    updateContactMethodOptions(slots);
    phoneSelect.addEventListener("change", function () { updateContactMethodOptions(slots); });
    document.getElementById("contact-method-input").addEventListener("change", updateVoicemailRowVisibility);

    document.getElementById("contact-add-submit").addEventListener("click", async function () {
      const phoneSlot = phoneSelect.value;
      const method = document.getElementById("contact-method-input").value;
      const responded = document.getElementById("contact-responded-input").checked;
      const voicemailLeft = document.getElementById("contact-voicemail-input").checked;
      const arvPercent = document.getElementById("contact-arvpercent-input").value.trim();
      const asIsPercent = document.getElementById("contact-asispercent-input").value.trim();
      const notes = document.getElementById("contact-notes-input").value.trim();
      const errorEl = document.getElementById("contact-add-error");
      errorEl.classList.remove("show");
      const res = await api("addPitchContact", { pitchId: pitchId, phoneSlot: phoneSlot, method: method, responded: responded, voicemailLeft: voicemailLeft, arvPercent: arvPercent, asIsPercent: asIsPercent, notes: notes });
      if (!res.ok) {
        errorEl.textContent = res.error || "Could not log contact.";
        errorEl.classList.add("show");
        showToast(res.error || "Could not log contact.", true);
        return;
      }
      document.getElementById("contact-notes-input").value = "";
      document.getElementById("contact-arvpercent-input").value = "";
      document.getElementById("contact-asispercent-input").value = "";
      document.getElementById("contact-responded-input").checked = false;
      document.getElementById("contact-voicemail-input").checked = false;
      const fresh = await api("getPitchContacts", { pitchId: pitchId });
      document.getElementById("contact-history-list").innerHTML = renderContactHistory(fresh.ok ? fresh.contacts : []);
      showToast("Contact logged.");
      if (responded) { await loadMyPitches(); openPitchDetail(pitchId); }
    });

    document.getElementById("contact-skip-btn").addEventListener("click", async function () {
      const phoneSlot = phoneSelect.value;
      const notes = document.getElementById("contact-notes-input").value.trim();
      const errorEl = document.getElementById("contact-add-error");
      errorEl.classList.remove("show");
      // Logged the same way as a Call/Text (so it's on record and admin can
      // see it in Contact History), but Method "Skipped" is filtered out of
      // computeLeadStatus's follow-up math server-side -- it never counts
      // as a real touch or moves the two-touch SOP forward.
      const res = await api("addPitchContact", { pitchId: pitchId, phoneSlot: phoneSlot, method: "Skipped", notes: notes });
      if (!res.ok) {
        errorEl.textContent = res.error || "Could not skip this lead.";
        errorEl.classList.add("show");
        showToast(res.error || "Could not skip this lead.", true);
        return;
      }
      showToast("Skipped — moving to next lead.");
      await openNextPitchAfter(pitchId);
    });
  }
}

// Advances straight to the next lead in the rep's current filtered/sorted
// list after a Skip, instead of dumping them back at the full table to
// re-find their place. Reads myPitches as it stands right now (not
// reloaded from the backend first) so the list order stays stable and
// matches exactly what the rep was just looking at.
async function openNextPitchAfter(pitchId) {
  const list = getFilteredSortedMyPitches();
  const idx = list.findIndex(function (p) { return p.PitchID === pitchId; });
  const next = idx !== -1 ? list[idx + 1] : null;
  if (next) {
    await openPitchDetail(next.PitchID);
  } else {
    document.getElementById("detail-overlay").hidden = true;
    await loadMyPitches();
    showToast("That was the last one in your current list.");
  }
}

function renderContactHistory(contacts) {
  if (contacts.length === 0) return '<p class="small-muted">No contact logged yet.</p>';
  return contacts.slice().reverse().map(function (c) {
    return '<div class="item-row">' +
      '<span class="ts">' + formatDate(c.ContactedAt) + ' &middot; ' + esc(c.Username) + ' &middot; ' + esc(c.Method) +
      (c.PhoneSlot && c.PhoneSlot !== "Phone" ? ' (' + esc(c.PhoneSlot) + ')' : '') +
      (c.Responded === true || c.Responded === "TRUE" ? ' &middot; <strong>Responded</strong>' : '') +
      (c.VoicemailLeft === true || c.VoicemailLeft === "TRUE" ? ' &middot; Left voicemail' : '') + '</span>' +
      (c.ARVPercent || c.AsIsPercent ? '<div class="small-muted" style="margin-top:4px;">' +
        [c.ARVPercent ? esc(c.ARVPercent) + "% of ARV" : "", c.AsIsPercent ? esc(c.AsIsPercent) + "% of As-Is Value" : ""].filter(Boolean).join(" &middot; ") +
        '</div>' : "") +
      (c.Notes ? '<div style="margin-top:4px;">' + esc(c.Notes) + '</div>' : "") +
      '</div>';
  }).join("");
}

// Admin-only, whole-buyer version of renderContactHistory above -- spans
// every pitch/rep/deal at once (see adminGetBuyerLeadContactLog) instead
// of one pitch's own history, and names which rep and which deal each
// entry was for since that's ambiguous once more than one rep has worked
// this buyer. Already sorted newest-first by the backend.
function renderAdminBuyerLeadContactLog(contacts) {
  if (contacts.length === 0) return '<p class="small-muted">No contact logged yet.</p>';
  return contacts.map(function (c) {
    const repContact = [c.repPhone, c.repEmail].filter(Boolean).join(" · ");
    return '<div class="item-row">' +
      '<span class="ts">' + formatDate(c.ContactedAt) + ' &middot; ' + esc(c.repName) + (repContact ? ' (' + esc(repContact) + ')' : '') +
        ' &middot; Re: ' + esc(c.dealLabel) + ' &middot; ' + esc(c.Method) +
      (c.PhoneSlot && c.PhoneSlot !== "Phone" ? ' (' + esc(c.PhoneSlot) + ')' : '') +
      (c.Responded === true || c.Responded === "TRUE" ? ' &middot; <strong>Responded</strong>' : '') +
      (c.VoicemailLeft === true || c.VoicemailLeft === "TRUE" ? ' &middot; Left voicemail' : '') + '</span>' +
      (c.ARVPercent || c.AsIsPercent ? '<div class="small-muted" style="margin-top:4px;">' +
        [c.ARVPercent ? esc(c.ARVPercent) + "% of ARV" : "", c.AsIsPercent ? esc(c.AsIsPercent) + "% of As-Is Value" : ""].filter(Boolean).join(" &middot; ") +
        '</div>' : "") +
      (c.Notes ? '<div style="margin-top:4px;">' + esc(c.Notes) + '</div>' : "") +
      '</div>';
  }).join("");
}

/* ============================================================
   REP VIEW — BUILD YOUR OWN BUYER LIST
   Deliberately a separate, simpler module from admin's CSV importer below
   (no per-column mapping-override table -- just auto-guessed columns) so
   the two don't share DOM ids or mutable module state. Reuses the same
   pure parsing/formatting helpers (parseCsvText, guessCsvField,
   normalizePhoneType, formatMoneyish, formatPercentish, formatWholeNumber,
   formatAdminMoney, normalizeAssetCategoryValue), which are all defined
   further down but hoisted, since none of them touch the DOM themselves.
   ============================================================ */

let repCsvRows = [];
let repCsvHeaders = [];

document.getElementById("rep-csv-file-input").addEventListener("change", function (e) {
  const file = e.target.files[0];
  const errorEl = document.getElementById("rep-csv-parse-error");
  errorEl.classList.remove("show");
  document.getElementById("rep-csv-import-result").textContent = "";
  document.getElementById("rep-csv-import-error").classList.remove("show");
  document.getElementById("rep-csv-portfolio-min-input").value = "";
  document.getElementById("rep-csv-portfolio-max-input").value = "";
  if (!file) return;
  const reader = new FileReader();
  reader.onload = function () {
    const parsed = parseCsvText(String(reader.result || ""));
    if (parsed.length === 0) {
      errorEl.textContent = "Couldn't find any rows in that file.";
      errorEl.classList.add("show");
      return;
    }
    const hasHeader = document.getElementById("rep-csv-has-header").checked;
    repCsvHeaders = hasHeader ? parsed[0] : parsed[0].map(function (_, i) { return "Column " + (i + 1); });
    repCsvRows = hasHeader ? parsed.slice(1) : parsed;
    if (repCsvRows.length === 0) {
      errorEl.textContent = "That file only has a header row — no buyer rows to import.";
      errorEl.classList.add("show");
      return;
    }
    renderRepCsvPreview();
  };
  reader.onerror = function () {
    errorEl.textContent = "Could not read that file.";
    errorEl.classList.add("show");
  };
  reader.readAsText(file);
});

document.getElementById("rep-csv-has-header").addEventListener("change", function () {
  const fileInput = document.getElementById("rep-csv-file-input");
  if (fileInput.files[0]) fileInput.dispatchEvent(new Event("change"));
});

["rep-csv-portfolio-min-input", "rep-csv-portfolio-max-input"].forEach(function (id) {
  document.getElementById(id).addEventListener("input", function () {
    if (!document.getElementById("rep-csv-preview-section").hidden) renderRepCsvPreview();
  });
});

// No manual override dropdowns for reps -- first column that guesses to a
// given field wins, same "most specific wins" behavior as guessCsvField
// itself already provides per-column.
function repAutoMapping() {
  const mapping = {};
  repCsvHeaders.forEach(function (h, i) {
    const field = guessCsvField(h);
    if (field && mapping[field] === undefined) mapping[field] = i;
  });
  return mapping;
}

function repCsvPortfolioOverrideValue() {
  const minEl = document.getElementById("rep-csv-portfolio-min-input");
  const maxEl = document.getElementById("rep-csv-portfolio-max-input");
  const min = formatAdminMoney(minEl ? minEl.value : "");
  const max = formatAdminMoney(maxEl ? maxEl.value : "");
  if (min && max) return min + " – " + max;
  if (min) return min + "+";
  if (max) return "Up to " + max;
  return "";
}

function repMappedCsvRows() {
  const mapping = repAutoMapping();
  return repCsvRows
    .filter(function (row) { return row.some(function (cell) { return String(cell || "").trim() !== ""; }); })
    .map(function (row) {
      const get = function (field) { return mapping[field] !== undefined ? String(row[mapping[field]] || "").trim() : ""; };
      const purchasePrice = formatMoneyish(get("lastKnownPurchasePrice"));
      const purchaseDateHint = get("lastPurchaseDateHint");
      const lastKnownPurchasePrice = purchasePrice && purchaseDateHint ? purchasePrice + " (" + purchaseDateHint + ")" :
        purchasePrice ? purchasePrice :
        purchaseDateHint ? "Unknown price (sold " + purchaseDateHint + ")" : "";
      const estimatedBase = formatMoneyish(get("estimatedPropertyValue"));
      const equityHint = formatPercentish(get("equityHint"));
      const estimatedPropertyValue = estimatedBase && equityHint ? estimatedBase + " (" + equityHint + " equity)" : (estimatedBase || (equityHint ? equityHint + " equity" : ""));
      const portfolioValue = repCsvPortfolioOverrideValue();
      return {
        buyerName: get("buyerName"), phone: get("phone"), phoneType: normalizePhoneType(get("phoneType")),
        phone2: get("phone2"), phone2Type: normalizePhoneType(get("phone2Type")),
        phone3: get("phone3"), phone3Type: normalizePhoneType(get("phone3Type")),
        city: get("city"), state: get("state"), zip: get("zip"), county: get("county"), email: get("email"),
        assetCategories: normalizeAssetCategoryValue(get("assetCategories")), lastKnownPurchasePrice: lastKnownPurchasePrice,
        estimatedPropertyValue: estimatedPropertyValue,
        portfolioValue: portfolioValue,
        ownershipLengthMonths: formatWholeNumber(get("ownershipLengthMonths")),
        propertyUrl: get("propertyUrl"),
        priceRangeMin: get("priceRangeMin"), priceRangeMax: get("priceRangeMax")
      };
    });
}

// A "which deal(s) is this for" picker used on all three buyer-list
// import screens (rep's own upload, admin's CSV upload, admin's
// paste-rows) -- checkboxes rather than a native multi-select so picking
// (or skipping) individual deals never needs Ctrl/Cmd-click, and grouped
// by State (sorted, blank last) so a long deal list is actually
// navigable instead of whatever order deals happened to be added in.
function renderDealCheckboxList(containerId, deals, labelFn) {
  const container = document.getElementById(containerId);
  if (!container) return;
  const current = checkedDealCheckboxIds(containerId);
  const sorted = deals.slice().sort(function (a, b) {
    return String(a.State || "￿").localeCompare(String(b.State || "￿")) ||
      String(a.City || "").localeCompare(String(b.City || ""));
  });
  let lastGroup = null;
  const parts = [];
  sorted.forEach(function (d) {
    const group = d.State || "Other";
    if (group !== lastGroup) {
      parts.push('<div class="deal-checkbox-group-label">' + esc(group) + '</div>');
      lastGroup = group;
    }
    parts.push(
      '<label class="checkbox-row"><input type="checkbox" class="deal-checkbox-item" value="' + esc(d.DealID) + '"' +
      (current.indexOf(d.DealID) !== -1 ? " checked" : "") + '> ' + esc(labelFn(d)) + '</label>'
    );
  });
  container.innerHTML = parts.length > 0 ? parts.join("") : '<p class="deal-checkbox-empty">No deals available.</p>';
}

function checkedDealCheckboxIds(containerId) {
  const container = document.getElementById(containerId);
  if (!container) return [];
  return Array.from(container.querySelectorAll(".deal-checkbox-item:checked")).map(function (cb) { return cb.value; });
}

function clearDealCheckboxList(containerId) {
  const container = document.getElementById(containerId);
  if (!container) return;
  Array.from(container.querySelectorAll(".deal-checkbox-item")).forEach(function (cb) { cb.checked = false; });
}

// Same grouped-by-state checkbox list as renderDealCheckboxList, but for
// picking one or more (city, state) pairs (used for the "cold call these
// cities instead" override on Match My Buyer Leads To This Deal) rather
// than deal ids. Each checkbox carries its state in data-state, and
// checkedCityCheckboxValues reads city+state back out as a pair -- two
// different states can have a same-named city (a "Springfield, IL" and a
// "Springfield, OH"), so matching on city name alone would silently pull
// the wrong one in; grouping by state visually is not enough by itself.
function renderCityCheckboxList(containerId, cities) {
  const container = document.getElementById(containerId);
  if (!container) return;
  const sorted = cities.slice().sort(function (a, b) {
    return String(a.state || "￿").localeCompare(String(b.state || "￿")) ||
      String(a.city || "").localeCompare(String(b.city || ""));
  });
  let lastGroup = null;
  const parts = [];
  sorted.forEach(function (c) {
    const group = c.state || "Other";
    if (group !== lastGroup) {
      // Collapsed by default -- with several states' worth of cities in
      // one list, showing every city under every state at once is exactly
      // the "super long list to scroll through" this is meant to avoid.
      // Clicking the state name (anywhere except the Full State button)
      // expands or collapses just that state's cities.
      parts.push(
        '<div class="deal-checkbox-group-label city-group-header" data-group="' + esc(group) + '" style="display:flex; justify-content:space-between; align-items:center; cursor:pointer;">' +
          '<span><span class="city-group-arrow">&#9656;</span> ' + esc(group) + '</span>' +
          '<button type="button" class="link-btn city-fullstate-btn" data-state="' + esc(group) + '" style="font-size:11px; text-transform:none; letter-spacing:normal; font-weight:600;">Full State</button>' +
        '</div>'
      );
      lastGroup = group;
    }
    parts.push(
      '<label class="checkbox-row city-group-item" data-group="' + esc(group) + '" style="display:none;"><input type="checkbox" class="city-checkbox-item" value="' + esc(c.city) + '" data-state="' + esc(c.state || "") + '"> ' +
      esc(c.city) + '</label>'
    );
  });
  container.innerHTML = parts.length > 0 ? parts.join("") : '<p class="deal-checkbox-empty">No cities available yet.</p>';

  function expandGroup(group) {
    Array.from(container.querySelectorAll('.city-group-item[data-group="' + CSS.escape(group) + '"]')).forEach(function (item) { item.style.display = ""; });
    const arrow = container.querySelector('.city-group-header[data-group="' + CSS.escape(group) + '"] .city-group-arrow');
    if (arrow) arrow.innerHTML = "&#9662;";
  }

  Array.from(container.querySelectorAll(".city-group-header")).forEach(function (header) {
    header.addEventListener("click", function (e) {
      if (e.target.closest(".city-fullstate-btn")) return; // Full State has its own handler below
      const group = header.getAttribute("data-group");
      const items = Array.from(container.querySelectorAll('.city-group-item[data-group="' + CSS.escape(group) + '"]'));
      const arrow = header.querySelector(".city-group-arrow");
      const isCollapsed = items.length > 0 && items[0].style.display === "none";
      items.forEach(function (item) { item.style.display = isCollapsed ? "" : "none"; });
      if (arrow) arrow.innerHTML = isCollapsed ? "&#9662;" : "&#9656;";
    });
  });

  Array.from(container.querySelectorAll(".city-fullstate-btn")).forEach(function (btn) {
    btn.addEventListener("click", function (e) {
      e.stopPropagation();
      const state = btn.getAttribute("data-state");
      expandGroup(state); // show the result of this click instead of hiding it behind a collapsed group
      const stateCheckboxes = Array.from(container.querySelectorAll('.city-checkbox-item[data-state="' + CSS.escape(state) + '"]'));
      // A second click on the same state's button is a toggle, not just an
      // "always check" -- if every city in this state is already checked
      // (from clicking it before, or from checking them by hand), clicking
      // again unchecks the whole state instead of doing nothing.
      const allChecked = stateCheckboxes.every(function (cb) { return cb.checked; });
      stateCheckboxes.forEach(function (cb) { cb.checked = !allChecked; });
    });
  });
}

function checkedCityCheckboxValues(containerId) {
  const container = document.getElementById(containerId);
  if (!container) return [];
  return Array.from(container.querySelectorAll(".city-checkbox-item:checked")).map(function (cb) {
    return { city: cb.value, state: cb.getAttribute("data-state") || "" };
  });
}

// Lets a rep tag an uploaded buyer list with one or more of their own
// deals (purely a label -- see importBuyerLeads' PendingDealID handling).
// Only offers deals this rep can actually see, same list as their Deals
// tab, so it can't be used to name a deal they don't have access to.
function renderRepCsvDealOptions() {
  renderDealCheckboxList("rep-csv-dealid-input", repDeals, function (d) {
    return (d.DealCode ? d.DealCode + " — " : "") + [d.City, d.State].filter(Boolean).join(", ") + (d.AssetType ? " (" + d.AssetType + ")" : "");
  });
  document.getElementById("rep-csv-dealtypes").innerHTML = BUY_BOX_DEAL_TYPES.map(function (t) {
    return '<label class="checkbox-row" style="margin:0 12px 6px 0;"><input type="checkbox" class="rep-csv-dealtype-checkbox" value="' + esc(t) + '"> ' + esc(t) + '</label>';
  }).join("");
}

function renderRepCsvPreview() {
  document.getElementById("rep-csv-preview-section").hidden = false;
  const rows = repMappedCsvRows();
  const tbody = document.querySelector("#rep-csv-preview-table tbody");
  tbody.innerHTML = rows.slice(0, 5).map(function (r) {
    return '<tr>' +
      '<td>' + esc(r.buyerName) + '</td>' + '<td>' + esc(r.phone) + '</td>' + '<td>' + esc(r.phoneType) + '</td>' +
      '<td>' + esc(r.city) + '</td>' + '<td>' + esc(r.state) + '</td>' +
      '<td>' + esc(r.assetCategories) + '</td>' +
      '<td>' + esc(r.estimatedPropertyValue) + '</td>' +
      '<td>' + esc(r.portfolioValue) + '</td>' +
      '</tr>';
  }).join("");
  const missingBuyerNameOrPhone = rows.filter(function (r) { return !r.buyerName || !r.phone; }).length;
  document.getElementById("rep-csv-preview-note").textContent =
    "Showing " + Math.min(5, rows.length) + " of " + rows.length + " row(s)." +
    (missingBuyerNameOrPhone > 0 ? " " + missingBuyerNameOrPhone + " row(s) are missing a Buyer Name or Phone and will be skipped." : "");
}

document.getElementById("rep-csv-import-btn").addEventListener("click", async function () {
  const btn = this;
  const errorEl = document.getElementById("rep-csv-import-error");
  const resultEl = document.getElementById("rep-csv-import-result");
  errorEl.classList.remove("show");
  const rows = repMappedCsvRows().filter(function (r) { return r.buyerName && r.phone; });
  if (rows.length === 0) {
    errorEl.textContent = "No rows have both a Buyer Name and a Phone — nothing to import.";
    errorEl.classList.add("show");
    return;
  }
  if (btn.disabled) return;
  btn.disabled = true;
  const dealIds = checkedDealCheckboxIds("rep-csv-dealid-input");
  const dealTypes = Array.from(document.querySelectorAll(".rep-csv-dealtype-checkbox:checked")).map(function (cb) { return cb.value; });
  const res = await api("importBuyerLeads", { rows: rows, dealIds: dealIds, dealTypes: dealTypes });
  btn.disabled = false;
  if (!res.ok) {
    errorEl.textContent = res.error || "Import failed.";
    errorEl.classList.add("show");
    showToast(res.error || "Import failed.", true);
    return;
  }
  resultEl.textContent = "Imported " + res.imported + " buyer(s) — private to you." +
    (res.skippedDuplicates ? " Skipped " + res.skippedDuplicates + " repeated row(s) within this file." : "");
  document.getElementById("rep-csv-file-input").value = "";
  repCsvRows = []; repCsvHeaders = [];
  document.getElementById("rep-csv-preview-section").hidden = true;
  clearDealCheckboxList("rep-csv-dealid-input");
  Array.from(document.querySelectorAll(".rep-csv-dealtype-checkbox:checked")).forEach(function (cb) { cb.checked = false; });
  showToast("Imported " + res.imported + " buyer(s).");
  loadMyBuyerLeads();
});

/* ---------- My Buyer List (rep's own uploaded leads) ---------- */

let repMyBuyerLeads = [];
let repMyBuyerLeadsSelectedIds = new Set();

async function loadMyBuyerLeads() {
  const res = await api("getMyBuyerLeads", {});
  if (!res.ok) return;
  repMyBuyerLeads = res.leads;
  repMyBuyerLeadsSelectedIds = new Set();
  renderMyBuyerLeadsList();
}

// repDeals only ever holds deals this rep can see, which is exactly the
// set a rep could have picked from the "Which Deal(s)" multi-select on
// import, so any tag here is guaranteed to resolve -- falls back to the
// raw id only if a deal was later removed from their access entirely.
function repDealLabelFor(dealId) {
  const deal = repDeals.find(function (d) { return d.DealID === dealId; });
  if (!deal) return dealId;
  return (deal.DealCode ? deal.DealCode + " — " : "") + [deal.City, deal.State].filter(Boolean).join(", ");
}

let repMyBuyerLeadsCurrentPage = 1;
function repMyBuyerLeadsPageSize() {
  return Number(document.getElementById("rep-mybuyerlist-page-size").value) || 50;
}

function renderMyBuyerLeadsList() {
  const q = document.getElementById("rep-mybuyerlist-search").value.trim().toLowerCase();
  const filtered = repMyBuyerLeads.filter(function (l) {
    if (!q) return true;
    return [l.BuyerName, l.Phone, l.City, l.State].some(function (f) { return String(f || "").toLowerCase().indexOf(q) !== -1; });
  });
  // Most recent activity first by default -- newest uploaded leads lead,
  // same convention as the admin Buyer Leads table.
  filtered.sort(function (a, b) { return new Date(b.CreatedAt || 0) - new Date(a.CreatedAt || 0); });

  document.getElementById("rep-mybuyerlist-empty").hidden = repMyBuyerLeads.length > 0;
  document.querySelector("#rep-mybuyerlist-table").hidden = repMyBuyerLeads.length === 0;

  const pageSize = repMyBuyerLeadsPageSize();
  const totalPages = Math.max(1, Math.ceil(filtered.length / pageSize));
  if (repMyBuyerLeadsCurrentPage > totalPages) repMyBuyerLeadsCurrentPage = totalPages;
  const pageStart = (repMyBuyerLeadsCurrentPage - 1) * pageSize;
  const pageItems = filtered.slice(pageStart, pageStart + pageSize);
  document.getElementById("rep-mybuyerlist-page-indicator").textContent =
    filtered.length === 0 ? "No results" :
    "Page " + repMyBuyerLeadsCurrentPage + " of " + totalPages + " (" + filtered.length + " total)";
  document.getElementById("rep-mybuyerlist-prev-page-btn").disabled = repMyBuyerLeadsCurrentPage <= 1;
  document.getElementById("rep-mybuyerlist-next-page-btn").disabled = repMyBuyerLeadsCurrentPage >= totalPages;

  const tbody = document.querySelector("#rep-mybuyerlist-table tbody");
  tbody.innerHTML = pageItems.map(function (l) {
    const isDnc = !!(l.DoNotContact === true || l.DoNotContact === "TRUE");
    const dealTags = String(l.PendingDealID || "").split(",").map(function (v) { return v.trim(); }).filter(Boolean);
    const checked = repMyBuyerLeadsSelectedIds.has(l.BuyerLeadID) ? " checked" : "";
    return '<tr>' +
      '<td><input type="checkbox" class="mybuyerlist-select-checkbox" data-lead-id="' + esc(l.BuyerLeadID) + '"' + checked + '></td>' +
      '<td>' + esc(l.BuyerName) + (buyerStatusTagsHtml(l, false) ? '<div style="margin-top:2px;">' + buyerStatusTagsHtml(l, false) + '</div>' : "") + '</td>' +
      '<td>' + esc(l.Phone) + '</td>' +
      '<td>' + [l.City, l.State].filter(Boolean).join(", ") + '</td>' +
      '<td class="small-muted">' + esc(l.AssetCategories || "") + '</td>' +
      '<td class="small-muted">' + (dealTags.length > 0 ? esc(dealTags.map(repDealLabelFor).join(", ")) : "&mdash;") + (dealTypeTagsHtml(l.DealTypes) ? '<div style="margin-top:4px;">' + dealTypeTagsHtml(l.DealTypes) + '</div>' : "") + '</td>' +
      '<td><input type="text" class="mybuyerlist-notes-input" data-lead-id="' + esc(l.BuyerLeadID) + '" value="' + esc(l.GeneralNotes || "") + '" placeholder="Add a note..." style="width:100%;"></td>' +
      '<td>' +
        '<input type="text" class="mybuyerlist-criteria-input" data-lead-id="' + esc(l.BuyerLeadID) + '" value="' + esc(l.PurchaseCriteriaRaw || "") + '" placeholder="e.g. Land within 1hr of Greensboro NC, 1+ acre" style="width:100%;">' +
        (l.PurchaseCriteriaRaw ? '<div class="small-muted" style="margin-top:2px;">' + (l.PurchaseCriteriaParsed ? "Analyzed" : "Save to analyze") + '</div>' : "") +
      '</td>' +
      '<td><label class="toggle-row"><input type="checkbox" class="mybuyerlist-dnc-toggle" data-lead-id="' + esc(l.BuyerLeadID) + '"' + (isDnc ? " checked" : "") + '></label></td>' +
      '</tr>';
  }).join("");

  Array.from(tbody.querySelectorAll(".mybuyerlist-select-checkbox")).forEach(function (cb) {
    cb.addEventListener("change", function () {
      const id = cb.getAttribute("data-lead-id");
      if (cb.checked) repMyBuyerLeadsSelectedIds.add(id);
      else repMyBuyerLeadsSelectedIds.delete(id);
    });
  });
  Array.from(tbody.querySelectorAll(".mybuyerlist-notes-input")).forEach(function (input) {
    input.addEventListener("change", async function () {
      await api("updateBuyerLeadNotes", { buyerLeadId: input.getAttribute("data-lead-id"), notes: input.value.trim() });
      showToast("Note saved.");
    });
  });
  Array.from(tbody.querySelectorAll(".mybuyerlist-dnc-toggle")).forEach(function (cb) {
    cb.addEventListener("change", async function () {
      await api("updateBuyerLeadDoNotContact", { buyerLeadId: cb.getAttribute("data-lead-id"), doNotContact: cb.checked });
      const lead = repMyBuyerLeads.find(function (l) { return l.BuyerLeadID === cb.getAttribute("data-lead-id"); });
      if (lead) lead.DoNotContact = cb.checked;
      showToast(cb.checked ? "Marked Do Not Contact." : "Do Not Contact removed.");
    });
  });
  Array.from(tbody.querySelectorAll(".mybuyerlist-criteria-input")).forEach(function (input) {
    input.addEventListener("change", async function () {
      const leadId = input.getAttribute("data-lead-id");
      const res = await api("repSetBuyerPurchaseCriteria", { buyerLeadId: leadId, rawText: input.value.trim() });
      if (!res.ok) { showToast(res.error || "Could not save purchase criteria.", true); return; }
      const lead = repMyBuyerLeads.find(function (l) { return l.BuyerLeadID === leadId; });
      if (lead) { lead.PurchaseCriteriaRaw = input.value.trim(); lead.PurchaseCriteriaParsed = res.parsed ? JSON.stringify(res.parsed) : ""; }
      showToast("Purchase criteria saved.");
      renderMyBuyerLeadsList();
    });
  });
}

document.getElementById("rep-mybuyerlist-search").addEventListener("input", function () { repMyBuyerLeadsCurrentPage = 1; renderMyBuyerLeadsList(); });
document.getElementById("rep-mybuyerlist-page-size").addEventListener("change", function () { repMyBuyerLeadsCurrentPage = 1; renderMyBuyerLeadsList(); });
document.getElementById("rep-mybuyerlist-prev-page-btn").addEventListener("click", function () {
  if (repMyBuyerLeadsCurrentPage > 1) { repMyBuyerLeadsCurrentPage--; renderMyBuyerLeadsList(); }
});
document.getElementById("rep-mybuyerlist-next-page-btn").addEventListener("click", function () {
  repMyBuyerLeadsCurrentPage++; renderMyBuyerLeadsList();
});

document.getElementById("rep-mybuyerlist-select-all-btn").addEventListener("click", function () {
  repMyBuyerLeadsSelectedIds = new Set(repMyBuyerLeads.map(function (l) { return l.BuyerLeadID; }));
  renderMyBuyerLeadsList();
});
document.getElementById("rep-mybuyerlist-clear-selection-btn").addEventListener("click", function () {
  repMyBuyerLeadsSelectedIds = new Set();
  renderMyBuyerLeadsList();
});

// Shared by both "Delete This Buyer" (the currently-open lead itself) and
// "Delete This Duplicate" (a different lead found via Check For
// Duplicates) on the admin buyer lead detail page -- one modal, one typed-
// DELETE confirm, either target. reopenBuyerLeadId is which buyer detail
// to refresh afterward: the one just deleted's own page closes instead
// (it no longer exists), a duplicate's page reopens the original so its
// duplicate list reflects the removal.
let pendingAdminDeleteBuyerLeadIds = [];
let pendingAdminDeleteReopenId = null;
// Reusable "someone else already has this buyer" confirmation -- shows who
// (uploader and/or active reps), how long since each last actually did
// anything with this buyer, and the 3-day-grace recommendation, before
// admin can override. `onConfirmApiCall` is a function returning the
// actual api() promise to retry WITH confirmOverride already set (the
// caller knows its own action's exact params); `onSuccess` runs after that
// retry actually succeeds.
let pendingGiveOwnershipConfirm = null;
function openGiveOwnershipWarningModal(ownership, onConfirmApiCall, onSuccess) {
  pendingGiveOwnershipConfirm = { onConfirmApiCall: onConfirmApiCall, onSuccess: onSuccess };
  document.getElementById("give-ownership-warning-details").innerHTML = ownership.details.map(function (d) {
    return '<p class="small-muted"><strong>' + esc(d.name) + '</strong>' + (d.isUploader ? " (uploaded this buyer)" : " (has an open pitch)") +
      " — " + (d.daysSinceActivity === null ? "no logged contact yet" : d.daysSinceActivity + " day(s) since last contact") + "</p>";
  }).join("");
  document.getElementById("give-ownership-warning-recommendation").textContent = ownership.recommendation;
  document.getElementById("give-ownership-warning-modal").hidden = false;
}

document.getElementById("give-ownership-warning-cancel").addEventListener("click", function () {
  document.getElementById("give-ownership-warning-modal").hidden = true;
  pendingGiveOwnershipConfirm = null;
});

document.getElementById("give-ownership-warning-confirm").addEventListener("click", async function () {
  const btn = this;
  if (btn.disabled || !pendingGiveOwnershipConfirm) return;
  btn.disabled = true;
  const pending = pendingGiveOwnershipConfirm;
  const res = await pending.onConfirmApiCall();
  btn.disabled = false;
  document.getElementById("give-ownership-warning-modal").hidden = true;
  pendingGiveOwnershipConfirm = null;
  if (!res.ok) { showToast(res.error || "Could not give this buyer lead.", true); return; }
  pending.onSuccess();
});

function openDeleteBuyerLeadModal(buyerLeadIds, name, reopenBuyerLeadId) {
  pendingAdminDeleteBuyerLeadIds = buyerLeadIds;
  pendingAdminDeleteReopenId = reopenBuyerLeadId;
  const modal = document.getElementById("admin-delete-buyerlead-modal");
  document.getElementById("admin-delete-buyerlead-warning").textContent =
    "You're about to permanently delete " + (name ? '"' + name + '"' : "this buyer") + ".";
  document.getElementById("admin-delete-buyerlead-confirm-input").value = "";
  document.getElementById("admin-delete-buyerlead-error").textContent = "";
  document.getElementById("admin-delete-buyerlead-confirm").disabled = true;
  modal.hidden = false;
}

document.getElementById("admin-delete-buyerlead-cancel").addEventListener("click", function () {
  document.getElementById("admin-delete-buyerlead-modal").hidden = true;
});

document.getElementById("admin-delete-buyerlead-confirm-input").addEventListener("input", function () {
  document.getElementById("admin-delete-buyerlead-confirm").disabled = this.value.trim() !== "DELETE";
});

document.getElementById("admin-delete-buyerlead-confirm").addEventListener("click", async function () {
  const btn = this;
  if (document.getElementById("admin-delete-buyerlead-confirm-input").value.trim() !== "DELETE") return;
  if (btn.disabled) return;
  btn.disabled = true;
  const res = await api("adminDeleteBuyerLeads", { buyerLeadIds: pendingAdminDeleteBuyerLeadIds });
  btn.disabled = false;
  if (!res.ok) {
    document.getElementById("admin-delete-buyerlead-error").textContent = res.error || "Could not delete.";
    showToast(res.error || "Could not delete.", true);
    return;
  }
  document.getElementById("admin-delete-buyerlead-modal").hidden = true;
  showToast("Deleted " + res.deletedCount + " buyer(s).");
  await loadBuyerLeadsAdmin();
  if (pendingAdminDeleteReopenId) {
    openAdminBuyerLeadDetail(pendingAdminDeleteReopenId);
  } else {
    document.getElementById("detail-overlay").hidden = true;
  }
});

document.getElementById("rep-mybuyerlist-delete-btn").addEventListener("click", function () {
  if (repMyBuyerLeadsSelectedIds.size === 0) {
    showToast("Select at least one buyer first.", true);
    return;
  }
  const modal = document.getElementById("delete-mybuyers-modal");
  const count = repMyBuyerLeadsSelectedIds.size;
  document.getElementById("delete-mybuyers-warning").textContent =
    "You're about to permanently delete " + count + " buyer" + (count === 1 ? "" : "s") + " from your list.";
  document.getElementById("delete-mybuyers-confirm-input").value = "";
  document.getElementById("delete-mybuyers-error").textContent = "";
  document.getElementById("delete-mybuyers-confirm").disabled = true;
  modal.hidden = false;
});

document.getElementById("delete-mybuyers-cancel").addEventListener("click", function () {
  document.getElementById("delete-mybuyers-modal").hidden = true;
});

document.getElementById("delete-mybuyers-confirm-input").addEventListener("input", function () {
  document.getElementById("delete-mybuyers-confirm").disabled = this.value.trim() !== "DELETE";
});

document.getElementById("delete-mybuyers-confirm").addEventListener("click", async function () {
  const btn = this;
  if (document.getElementById("delete-mybuyers-confirm-input").value.trim() !== "DELETE") return;
  if (btn.disabled) return;
  btn.disabled = true;
  const buyerLeadIds = Array.from(repMyBuyerLeadsSelectedIds);
  const res = await api("deleteMyBuyerLeads", { buyerLeadIds: buyerLeadIds });
  btn.disabled = false;
  if (!res.ok) {
    document.getElementById("delete-mybuyers-error").textContent = res.error || "Could not delete.";
    showToast(res.error || "Could not delete.", true);
    return;
  }
  document.getElementById("delete-mybuyers-modal").hidden = true;
  showToast("Deleted " + res.deletedCount + " buyer(s).");
  await loadMyBuyerLeads();
});

// Lets a rep point specific buyers from My Buyer List at any deal they
// can see, including one added long after those buyers were uploaded --
// the auto-matcher on the deal detail page only runs at the moment it's
// clicked, so there was previously no way to come back later and hand-pick
// an old buyer for a new deal.
function renderMyBuyerListDealSelect() {
  const select = document.getElementById("rep-mybuyerlist-give-deal-select");
  if (!select) return;
  const current = select.value;
  // Active deals only (not Dead/Sold) -- the backend refuses to give leads to a
  // closed deal anyway, so offering one here just sets up a dead-end error.
  const activeRepDeals = repDeals.filter(function (d) { return d.Status !== "Dead" && d.Status !== "Sold"; });
  select.innerHTML = '<option value="">Select a deal…</option>' +
    activeRepDeals.map(function (d) {
      const label = (d.DealCode ? d.DealCode + " — " : "") + [d.City, d.State].filter(Boolean).join(", ") + (d.AssetType ? " (" + d.AssetType + ")" : "");
      return '<option value="' + esc(d.DealID) + '">' + esc(label) + '</option>';
    }).join("");
  if (activeRepDeals.some(function (d) { return d.DealID === current; })) select.value = current;
}

// Re-pulls the deal list when a rep opens the Buyer Leads tab so the "give to
// a deal" dropdown drops deals that went Dead/Sold (and picks up brand-new
// ones) since the page loaded. Throttled -- each Apps Script call is slow.
let repDealsRefreshedAt = 0;
async function refreshRepDealsForBuyerList() {
  if (Date.now() - repDealsRefreshedAt < 30000) return;
  repDealsRefreshedAt = Date.now();
  const res = await api("getDeals", {});
  if (!res.ok) return;
  repDeals = res.deals;
  renderMyBuyerListDealSelect();
}

document.getElementById("rep-mybuyerlist-give-btn").addEventListener("click", async function () {
  const btn = this;
  const resultEl = document.getElementById("rep-mybuyerlist-give-result");
  const dealId = document.getElementById("rep-mybuyerlist-give-deal-select").value;
  if (!dealId || repMyBuyerLeadsSelectedIds.size === 0) {
    resultEl.textContent = "Pick a deal and at least one buyer above.";
    return;
  }
  if (btn.disabled) return;
  btn.disabled = true;
  const res = await api("giveMySelectedBuyerLeads", { dealId: dealId, buyerLeadIds: Array.from(repMyBuyerLeadsSelectedIds) });
  btn.disabled = false;
  if (!res.ok) {
    resultEl.textContent = res.error || "Could not give these buyers.";
    showToast(res.error || "Could not give these buyers.", true);
    return;
  }
  resultEl.textContent = "Gave " + res.givenCount + " buyer(s) to yourself for this deal" +
    (res.skipped ? " (" + res.skipped + " skipped — already pitched, Do Not Contact, or not visible to you)." : ".");
  repMyBuyerLeadsSelectedIds = new Set();
  renderMyBuyerLeadsList();
  showToast("Gave " + res.givenCount + " buyer(s) — check your Buyer Leads tab.");
});

/* ============================================================
   ADMIN VIEW
   ============================================================ */

let adminDeals = [];
let adminReps = [];

Array.from(document.querySelectorAll("#admin-view .tabs .tab-btn")).forEach(function (btn) {
  btn.addEventListener("click", function () { switchAdminTab(btn.getAttribute("data-tab")); });
});

function switchAdminTab(tab) {
  Array.from(document.querySelectorAll("#admin-view .tabs .tab-btn")).forEach(function (btn) {
    btn.classList.toggle("active", btn.getAttribute("data-tab") === tab);
  });
  ["deals", "team", "fb", "buyers", "buyerleads", "pitches", "statuses", "assetcategories"].forEach(function (t) {
    document.getElementById("tab-" + t).hidden = t !== tab;
  });
  if (tab === "team") loadReps();
  if (tab === "fb") loadFbRequests();
  if (tab === "buyers") loadBuyerRequests();
  if (tab === "buyerleads") initBuyerLeadsAdminTab();
  if (tab === "pitches") initAdminPitchesTab();
  if (tab === "statuses") loadStatusOptions();
  if (tab === "assetcategories") loadAssetCategoryOptions();
}

async function initAdminView() {
  // Independent reads -- run together rather than one after another.
  // adminGetReps here (not just when the Team tab is opened) is what lets
  // the Deals tab flag which Buyer accounts' buy box matches each deal
  // right away, without needing a detour through Team first.
  const [, , , repsRes] = await Promise.all([loadStatusOptions(), loadAssetCategoryOptions(), loadAdminDeals(), api("adminGetReps", {})]);
  if (repsRes.ok) adminReps = repsRes.reps;
  populateAdminDealsFilters();
  renderAdminDeals();
}

function populateAdminDealsFilters() {
  const statusSelect = document.getElementById("admin-deals-filter-status");
  statusSelect.innerHTML = '<option value="">All Statuses</option>' +
    statusOptionsCache.map(function (s) { return '<option value="' + esc(s) + '">' + esc(s) + '</option>'; }).join("");
  const categorySelect = document.getElementById("admin-deals-filter-category");
  categorySelect.innerHTML = '<option value="">All Asset Categories</option>' +
    assetCategoryOptionsCache.map(function (c) { return '<option value="' + esc(c) + '">' + esc(c) + '</option>'; }).join("");
}

/* ---------- Deals tab ---------- */

async function loadAdminDeals() {
  const res = await api("getDeals", {});
  if (!res.ok) return;
  adminDeals = res.deals;
  renderAdminDeals();
}

document.getElementById("admin-deal-search").addEventListener("input", renderAdminDeals);
document.getElementById("admin-deals-filter-status").addEventListener("change", renderAdminDeals);
document.getElementById("admin-deals-filter-category").addEventListener("change", renderAdminDeals);
document.getElementById("admin-deals-filter-state").addEventListener("input", renderAdminDeals);

// No automated buyer-notification system exists yet, so this is what
// tells admin who to reach out to directly (or hand to a rep) for a given
// deal -- every active Buyer account whose own buy box matches it. A
// Buyer who's never set any buy box criteria is excluded here (an unset
// buy box would otherwise "match" literally every deal, which is just
// noise, not a real signal).
function matchingBuyersForDeal(deal) {
  return adminReps.filter(function (r) {
    if (r.personType !== "Buyer" || !r.active) return false;
    const bb = {
      nationwide: r.buyBoxNationwide,
      states: splitCommaList(r.buyBoxStates),
      cities: splitCommaList(r.buyBoxCities),
      assetCategories: splitCommaList(r.buyBoxAssetCategories),
      otherAssetClass: r.buyBoxOtherAssetClass,
      dealTypes: splitCommaList(r.buyBoxDealTypes),
      financingTypes: splitCommaList(r.buyBoxFinancingTypes)
    };
    const hasCriteria = bb.nationwide || bb.states.length > 0 || bb.cities.length > 0 || bb.assetCategories.length > 0 || bb.otherAssetClass || bb.dealTypes.length > 0 || bb.financingTypes.length > 0;
    return hasCriteria && dealMatchesBuyBox(deal, bb);
  });
}

function splitCommaList(s) {
  return String(s || "").split(",").map(function (v) { return v.trim(); }).filter(Boolean);
}

function renderAdminDeals() {
  const q = document.getElementById("admin-deal-search").value.trim().toLowerCase();
  const statusFilter = document.getElementById("admin-deals-filter-status").value;
  const categoryFilter = document.getElementById("admin-deals-filter-category").value.trim().toLowerCase();
  const stateFilter = document.getElementById("admin-deals-filter-state").value.trim().toLowerCase();
  const tbody = document.getElementById("admin-deals-tbody");
  const empty = document.getElementById("admin-deals-empty");
  const filtered = adminDeals.filter(function (d) {
    if (q && ![d.DealCode, d.Address, d.City, d.AssetType, d.Status].some(function (f) { return String(f || "").toLowerCase().indexOf(q) !== -1; })) return false;
    if (statusFilter && d.Status !== statusFilter) return false;
    if (categoryFilter && String(d.AssetCategory || "").trim().toLowerCase() !== categoryFilter) return false;
    if (stateFilter && String(d.State || "").trim().toLowerCase() !== stateFilter) return false;
    return true;
  });
  // Same organization as the rep's Deals tab: closest to closing first
  // (Under Contract, Active, On Hold, Sold, then Dead at the bottom), State
  // alphabetically behind that, then City/County as tiebreakers.
  filtered.sort(function (a, b) {
    return dealStatusRank(a.Status) - dealStatusRank(b.Status) ||
      String(a.State || "").localeCompare(String(b.State || "")) ||
      String(a.City || "").localeCompare(String(b.City || "")) ||
      String(a.County || "").localeCompare(String(b.County || ""));
  });
  empty.hidden = filtered.length > 0;
  tbody.innerHTML = filtered.map(function (d) {
    const matchingBuyers = matchingBuyersForDeal(d);
    return '<tr class="clickable" data-deal-id="' + esc(d.DealID) + '">' +
      '<td>' + (d.DealCode ? esc(d.DealCode) : "&mdash;") + ((d.Locked === true || d.Locked === "TRUE") ? ' <span class="status-pill status-dead-match" title="Bulk sweeps skip this deal">Locked</span>' : "") +
        (matchingBuyers.length > 0 ? ' <span class="status-pill status-active-match" title="' + esc(matchingBuyers.map(function (r) { return r.name; }).join(", ")) + '">' + matchingBuyers.length + ' buyer' + (matchingBuyers.length === 1 ? "" : "s") + ' match</span>' : "") + '</td>' +
      '<td>' + esc(d.Address) + (d.City ? ", " + esc(d.City) : "") + (dealTypeTagsHtml(d.DealTypes) ? '<div style="margin-top:4px;">' + dealTypeTagsHtml(d.DealTypes) + '</div>' : "") + buyerNumbersLineHtml(d) + '</td>' +
      '<td>' + esc(d.AssetType || "") + '</td>' +
      '<td>' + esc(d.Price ? formatAdminMoney(d.Price) : "") +
        (function () {
          const extra = [
            d.ARV ? "ARV: " + esc(formatAdminMoney(d.ARV)) : "",
            d.RehabEstimate ? "Rehab: " + esc(formatAdminMoney(d.RehabEstimate)) : "",
            d.AsIsValue ? "As-Is: " + esc(formatAdminMoney(d.AsIsValue)) : "",
            d.FinancingType ? esc(d.FinancingType) : ""
          ].filter(Boolean);
          return extra.length > 0 ? '<div class="small-muted" style="margin-top:4px;">' + extra.join("<br>") + '</div>' : "";
        })() + '</td>' +
      '<td><span class="status-pill ' + statusClass(d.Status) + '">' + esc(d.Status || "") + '</span></td>' +
      '<td>' + (d.repsWithAccessCount === undefined ? "&mdash;" :
        d.currentAdminHasAccess ? "Admin" + (d.repsWithAccessCount > 0 ? " + " + d.repsWithAccessCount : "") :
        (d.repsWithAccessCount === 0 ? '<span class="status-pill status-dead">0 reps</span>' : d.repsWithAccessCount + " rep" + (d.repsWithAccessCount === 1 ? "" : "s"))
      ) + '</td>' +
      '<td class="small-muted">Manage &rarr;</td>' +
      '</tr>';
  }).join("");
  Array.from(tbody.querySelectorAll("tr")).forEach(function (row) {
    row.addEventListener("click", function () { openAdminDealDetail(row.getAttribute("data-deal-id")); });
  });
}

document.getElementById("add-deal-btn").addEventListener("click", function () { openDealModal(); });

document.getElementById("check-all-deals-live-btn").addEventListener("click", async function () {
  const btn = this;
  const resultEl = document.getElementById("check-all-deals-live-result");
  if (btn.disabled) return;
  btn.disabled = true;
  resultEl.textContent = " Checking every deal with a Source Link — this can take a bit…";
  const res = await api("adminCheckAllDealsLive", {});
  btn.disabled = false;
  if (!res.ok) { resultEl.textContent = " " + (res.error || "Could not run the check."); showToast(res.error || "Could not run the check.", true); return; }
  resultEl.textContent = " Checked " + (res.checkedCount - res.errors.length) + " of " + res.checkedCount + " deal(s), marked " + res.markedDeadCount + " Dead." +
    (res.errors.length > 0 ? " " + res.errors.length + " couldn't be checked: " + res.errors[0] : "");
  showToast("Marked " + res.markedDeadCount + " deal(s) Dead.");
  await loadAdminDeals();
});

// A bulk sync is now several small round trips instead of one big one, so
// a large portfolio doesn't time out the browser waiting on a single huge
// request -- each batch call only has a few deals' worth of Claude/GitHub
// work to do. This only ever skips deals based on LastAutoPriceSyncAt (set
// exclusively by this batch flow), never by a manual single-deal sync or
// a Create Deal Artifact Page run -- see the comment on
// getDealsPendingAutoPriceSync in Code.gs.
const PRICE_SYNC_BATCH_SIZE = 3;

document.getElementById("sync-all-deal-pricing-btn").addEventListener("click", async function () {
  const btn = this;
  const resultEl = document.getElementById("sync-all-deal-pricing-result");
  if (btn.disabled) return;
  btn.disabled = true;

  resultEl.textContent = " Finding deals due for an auto price check…";
  const pending = await api("adminGetDealsPendingPriceSync", {});
  if (!pending.ok) { btn.disabled = false; resultEl.textContent = " " + (pending.error || "Could not start the sync."); showToast(pending.error || "Could not start the sync.", true); return; }

  const dealIds = pending.dealIds;
  if (dealIds.length === 0) {
    btn.disabled = false;
    resultEl.textContent = " Nothing to do — all " + pending.totalEligible + " deal(s) with a Source Link were auto-synced in the last 3 hours.";
    return;
  }

  let checkedCount = 0;
  let changedCount = 0;
  const errors = [];
  for (let i = 0; i < dealIds.length; i += PRICE_SYNC_BATCH_SIZE) {
    const batch = dealIds.slice(i, i + PRICE_SYNC_BATCH_SIZE);
    resultEl.textContent = " Syncing " + Math.min(i + PRICE_SYNC_BATCH_SIZE, dealIds.length) + " of " + dealIds.length + "…";
    const res = await api("adminSyncDealPricingBatch", { dealIds: batch });
    if (!res.ok) { errors.push(res.error || "A batch failed."); continue; }
    checkedCount += res.checkedCount;
    changedCount += res.changedCount;
    errors.push.apply(errors, res.errors);
  }

  btn.disabled = false;
  resultEl.textContent = " Checked " + checkedCount + " deal(s), " + changedCount + " price(s) changed and republished." +
    (pending.skippedRecentCount > 0 ? " Skipped " + pending.skippedRecentCount + " already auto-synced in the last 3 hours." : "") +
    (errors.length > 0 ? " " + errors.length + " couldn't be synced: " + errors.slice(0, 5).join("; ") + (errors.length > 5 ? " …" : "") : "");
  showToast(changedCount + " deal price(s) updated.");
  await loadAdminDeals();
});

// Full re-pull, no gating at all -- ignores LastAutoPriceSyncAt and
// whether the price changed, so every active deal's Source Link
// description gets re-fetched and its page rebuilt under whatever the
// current generateDealPageHtml prompt says. Meant for catching every deal
// up after a formatting/prompt change, not routine upkeep.
document.getElementById("archive-dead-pages-btn").addEventListener("click", async function () {
  const btn = this;
  const resultEl = document.getElementById("archive-dead-pages-result");
  if (btn.disabled) return;
  if (!confirm("This overwrites the public page for every Dead/Sold deal with a plain \"no longer available\" placeholder. Safe to run any time. Continue?")) return;
  btn.disabled = true;
  resultEl.textContent = " Archiving…";
  const res = await api("adminArchiveAllDeadDealPages", {});
  btn.disabled = false;
  if (!res.ok) { resultEl.textContent = " " + (res.error || "Could not archive pages."); showToast(res.error || "Could not archive pages.", true); return; }
  resultEl.textContent = " Archived " + res.archivedCount + " page(s)." + (res.errors.length ? " " + res.errors.length + " error(s): " + res.errors.join("; ") : "");
  showToast("Archived " + res.archivedCount + " dead/sold deal page(s).");
});

document.getElementById("checkall-buyermatches-btn").addEventListener("click", async function () {
  const btn = this;
  const resultEl = document.getElementById("checkall-buyermatches-result");
  if (btn.disabled) return;
  const activeDeals = adminDeals.filter(function (d) { return d.Status !== "Dead" && d.Status !== "Sold"; });
  if (activeDeals.length === 0) { resultEl.textContent = " No active deals to check."; return; }
  if (!confirm("This runs AI Buyer Matches across all " + activeDeals.length + " active deal(s), one DeepSeek call per deal with candidates. This can take a while and uses AI balance. Continue?")) return;
  btn.disabled = true;

  let dealsWithMatches = 0;
  let totalMatches = 0;
  let errorCount = 0;
  const bulkResults = [];
  for (let i = 0; i < activeDeals.length; i++) {
    resultEl.textContent = " Checking deal " + (i + 1) + " of " + activeDeals.length + "…";
    const deal = activeDeals[i];
    const res = await api("adminFindBuyerMatches", { dealId: deal.DealID, suppressEmail: true });
    if (!res.ok) { errorCount++; continue; }
    if (res.matches && res.matches.length > 0) {
      dealsWithMatches++;
      totalMatches += res.matches.length;
      bulkResults.push({
        deal: { DealID: deal.DealID, DealCode: deal.DealCode, City: deal.City, State: deal.State },
        matches: res.matches
      });
    }
  }

  // One combined email instead of one per deal -- suppressEmail above
  // held off every individual notification, this sends them all at once.
  if (bulkResults.length > 0) await api("adminNotifyBuyerMatchesBulk", { results: bulkResults });

  btn.disabled = false;
  resultEl.textContent = " Checked " + activeDeals.length + " deal(s) — " + totalMatches + " match(es) across " + dealsWithMatches + " deal(s)." +
    (errorCount > 0 ? " " + errorCount + " couldn't be checked." : "");
  showToast(dealsWithMatches > 0 ? "Found matches on " + dealsWithMatches + " deal(s) — check your email." : "No matches found across any active deal.");
});


// Master deal list: every active deal as of today, with the full address and
// SendMyBuyer link, behind a confidentiality disclaimer. Built entirely from
// what admin's Deals tab already holds -- nothing is sent anywhere.
function csvCell(v) {
  let s = String(v === undefined || v === null ? "" : v);
  if (/^[=+\-@]/.test(s)) s = "'" + s;
  return '"' + s.replace(/"/g, '""') + '"';
}

document.getElementById("export-master-deals-btn").addEventListener("click", async function () {
  const btn = this;
  const resultEl = document.getElementById("export-master-deals-result");
  if (btn.disabled) return;
  btn.disabled = true;
  resultEl.textContent = " Building…";
  const defaults = await api("adminGetContactDefaults", {});
  const now = new Date();
  const today = now.getFullYear() + "-" + String(now.getMonth() + 1).padStart(2, "0") + "-" + String(now.getDate()).padStart(2, "0");
  const active = adminDeals.filter(function (d) { return d.Status !== "Dead" && d.Status !== "Sold"; })
    .sort(function (x, y) {
      return String(x.State || "").localeCompare(String(y.State || "")) || String(x.City || "").localeCompare(String(y.City || ""));
    });
  if (active.length === 0) { btn.disabled = false; resultEl.textContent = " No active deals to export."; return; }

  const company = (defaults.ok && defaults.company) || "us";
  const phone = defaults.ok ? defaults.phone : "";
  const email = defaults.ok ? defaults.email : "";
  const contactLine = [company, phone, email].filter(Boolean).join(" / ");
  const disclaimer = [
    "CONFIDENTIAL - MASTER DEAL LIST AS OF " + today,
    "These full addresses are shared with you in confidence. Do NOT post, publish or advertise any of these addresses online anywhere (social media, groups, listing sites, ads). Do NOT share them with other wholesalers, and do not forward this file.",
    "This list is VIEW ONLY once shared with you. Use it to find buyers; do not copy it into other lists or posts.",
    "It is fine to give the address to a buyer who is genuinely interested in that deal. When any buyer has an inquiry about a deal, contact us right away: " + contactLine + ".",
    "Want to add your own fee on top? At SendMyBuyer.com you can make your own page for any deal that adds your fee to the price and shows your own contact info. Send buyers that link instead of ours."
  ];
  const header = ["Deal Code", "Asset Category", "Deal Type", "Asset Details", "City", "State", "Full Address", "Purchase Price", "Rehab Estimate", "ARV", "SendMyBuyer Link", "Contact", "Contact Phone", "Contact Email"];
  const rows = active.map(function (d) {
    return [
      d.DealCode || "", d.AssetCategory || d.AssetType || "", splitCommaList(d.DealTypes).join(" / "), d.AssetType || "", d.City || "", d.State || "", d.Address || "",
      d.Price ? formatAdminMoney(d.Price) : "", d.RehabEstimate ? formatAdminMoney(d.RehabEstimate) : "", d.ARV ? formatAdminMoney(d.ARV) : "",
      d.PublicPageUrl || "", d.CompanyName || (defaults.ok ? defaults.company : ""),
      d.ContactPhone || (defaults.ok ? defaults.phone : ""), d.ContactEmail || (defaults.ok ? defaults.email : "")
    ];
  });
  const lines = disclaimer.map(function (t) { return csvCell(t); }).concat([""], [header.map(csvCell).join(",")], rows.map(function (r) { return r.map(csvCell).join(","); }));
  const blob = new Blob(["\ufeff" + lines.join("\r\n")], { type: "text/csv;charset=utf-8" });
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = "master-deal-list-" + today + ".csv";
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
  setTimeout(function () { URL.revokeObjectURL(url); }, 2000);
  btn.disabled = false;
  resultEl.textContent = " Exported " + active.length + " active deal(s) as of " + today + ".";
  showToast("Exported " + active.length + " deals.");
});


document.getElementById("address-history-btn").addEventListener("click", async function () {
  const btn = this;
  const resultEl = document.getElementById("address-history-result");
  const panel = document.getElementById("address-history-panel");
  if (btn.disabled) return;
  btn.disabled = true;
  resultEl.textContent = " Loading…";
  const res = await api("adminGetAddressRequestHistory", {});
  btn.disabled = false;
  if (!res.ok) { resultEl.textContent = " " + (res.error || "Could not load."); return; }
  resultEl.textContent = "";
  const s = res.summary;
  const problems = s.emailsFailed + s.autoGrantsMissingGrantRow;
  const sourceLabel = { public_page_button: "Public page button", deal_detail_button: "Deal detail" };
  const outcomeLabel = { auto_granted: "Auto-granted", request_emailed: "Requested (emailed)", request_failed: "Requested (email FAILED)" };
  function dt(iso) { return iso ? formatDate(iso) : ""; }
  panel.innerHTML =
    '<div class="banner ' + (problems > 0 ? "warn" : "info") + '">' +
      '<strong>' + s.totalLogged + '</strong> request(s) logged &middot; <strong>' + s.autoGranted + '</strong> auto-granted &middot; ' +
      '<strong>' + s.emailsSent + '</strong> admin email(s) sent &middot; <strong>' + s.emailsFailed + '</strong> failed' +
      (s.autoGrantsMissingGrantRow > 0 ? ' &middot; <strong>' + s.autoGrantsMissingGrantRow + '</strong> auto-grant(s) with no grant row (revoked since, or a problem)' : "") +
      (s.remainingEmailQuota !== null && s.remainingEmailQuota !== undefined ? '<br>Emails left in today\'s Google sending quota: <strong>' + s.remainingEmailQuota + '</strong>' : "") +
      '<br>' + s.totalGrantRows + ' total grant(s) on file, ' + s.grantsWithoutLogCount + ' with no log entry (granted before logging started, or by hand in the admin panel).' +
    '</div>' +
    (res.rows.length ? '<div style="overflow-x:auto;"><table class="crm-table"><thead><tr><th>When</th><th>Who</th><th>Deal</th><th>How</th><th>Result</th><th>Admin email</th></tr></thead><tbody>' +
      res.rows.map(function (r) {
        const bad = r.emailStatus !== "sent";
        return '<tr' + (bad ? ' style="background:#fdecea;"' : "") + '><td>' + esc(dt(r.at)) + '</td><td>' + esc(r.name || r.username) +
          '<div class="small-muted">' + esc(r.role) + " &middot; " + esc(r.username) + '</div></td><td>' + esc(r.dealCode) + '</td><td>' + esc(sourceLabel[r.source] || r.source) +
          '</td><td>' + esc(outcomeLabel[r.outcome] || r.outcome) + (r.outcome === "auto_granted" && !r.grantRowPresent ? '<div class="small-muted">grant row missing</div>' : "") +
          '</td><td>' + esc(r.emailStatus || "—") + (r.emailError ? '<div class="small-muted">' + esc(r.emailError) + '</div>' : "") + '</td></tr>';
      }).join("") + '</tbody></table></div>'
      : '<p class="small-muted">No address requests have been logged yet. Logging started with this update, so earlier grants appear below instead.</p>') +
    (res.grantsWithoutLog.length ? '<details style="margin-top:10px;"><summary style="cursor:pointer;font-weight:600;">' + res.grantsWithoutLog.length +
      ' grant(s) with no log entry &mdash; check these against your inbox</summary><div style="overflow-x:auto;"><table class="crm-table"><thead><tr><th>Granted</th><th>Who</th><th>Deal</th></tr></thead><tbody>' +
      res.grantsWithoutLog.map(function (g) {
        return '<tr><td>' + esc(dt(g.grantedAt)) + '</td><td>' + esc(g.name || g.username) + '<div class="small-muted">' + esc(g.username) + '</div></td><td>' + esc(g.dealCode) + '</td></tr>';
      }).join("") + '</tbody></table></div></details>' : "");
});

document.getElementById("regenerate-all-pages-btn").addEventListener("click", async function () {
  const btn = this;
  const resultEl = document.getElementById("regenerate-all-pages-result");
  if (btn.disabled) return;
  if (!confirm("This re-pulls the source description and rebuilds the public page for every active deal with a Source Link, regardless of price or recent syncs. This can take a while for a large portfolio. Continue?")) return;
  btn.disabled = true;

  resultEl.textContent = " Finding all active deals with a Source Link…";
  const all = await api("adminGetAllActiveDealIdsWithSourceLink", {});
  if (!all.ok) { btn.disabled = false; resultEl.textContent = " " + (all.error || "Could not start."); showToast(all.error || "Could not start.", true); return; }

  const dealIds = all.dealIds;
  if (dealIds.length === 0) {
    btn.disabled = false;
    resultEl.textContent = " No active deals have a Source Link set.";
    return;
  }

  let checkedCount = 0;
  const errors = [];
  for (let i = 0; i < dealIds.length; i += PRICE_SYNC_BATCH_SIZE) {
    const batch = dealIds.slice(i, i + PRICE_SYNC_BATCH_SIZE);
    resultEl.textContent = " Regenerating " + Math.min(i + PRICE_SYNC_BATCH_SIZE, dealIds.length) + " of " + dealIds.length + "…";
    const res = await api("adminSyncDealPricingBatch", { dealIds: batch, force: true });
    if (!res.ok) { errors.push(res.error || "A batch failed."); continue; }
    checkedCount += res.checkedCount;
    errors.push.apply(errors, res.errors);
  }

  btn.disabled = false;
  resultEl.textContent = " Regenerated " + checkedCount + " of " + dealIds.length + " deal page(s)." +
    (errors.length > 0 ? " " + errors.length + " couldn't be rebuilt: " + errors.slice(0, 5).join("; ") + (errors.length > 5 ? " …" : "") : "");
  showToast("Regenerated " + checkedCount + " deal page(s).");
  await loadAdminDeals();
});

function openDealModal() {
  document.getElementById("deal-buyer-numbers-input").value = "";
  document.getElementById("deal-code-input").value = "";
  document.getElementById("deal-address-input").value = "";
  document.getElementById("deal-city-input").value = "";
  document.getElementById("deal-state-input").value = "";
  document.getElementById("deal-zip-input").value = "";
  document.getElementById("deal-county-input").value = "";
  document.getElementById("deal-matchcities-input").value = "";
  document.getElementById("deal-assettype-input").value = "";
  document.getElementById("deal-price-input").value = "";
  document.getElementById("deal-arv-input").value = "";
  document.getElementById("deal-rehab-input").value = "";
  document.getElementById("deal-asisvalue-input").value = "";
  document.getElementById("deal-financingtype-input").innerHTML = '<option value="">&mdash; none &mdash;</option>' +
    FINANCING_TYPES.map(function (f) { return '<option value="' + esc(f) + '">' + esc(f) + '</option>'; }).join("");
  document.getElementById("deal-description-input").value = "";
  document.getElementById("deal-general-drive-input").value = "";
  document.getElementById("deal-sensitive-drive-input").value = "";
  document.getElementById("deal-admin-notes-input").value = "";
  document.getElementById("deal-source-link-input").value = "";
  document.getElementById("deal-pictureslink-input").value = "";
  document.getElementById("deal-companyname-input").value = "";
  document.getElementById("deal-contactphone-input").value = "";
  document.getElementById("deal-contactemail-input").value = "";
  document.getElementById("deal-assignmode-input").value = "";
  const statusSelect = document.getElementById("deal-status-input");
  statusSelect.innerHTML = statusOptionsCache.map(function (s) { return '<option value="' + esc(s) + '">' + esc(s) + '</option>'; }).join("");
  const categorySelect = document.getElementById("deal-assetcategory-input");
  categorySelect.innerHTML = '<option value="">&mdash; none &mdash;</option>' +
    assetCategoryOptionsCache.map(function (c) { return '<option value="' + esc(c) + '">' + esc(c) + '</option>'; }).join("");
  document.getElementById("deal-dealtypes").innerHTML = BUY_BOX_DEAL_TYPES.map(function (t) {
    return '<label class="checkbox-row" style="margin:0 12px 6px 0;"><input type="checkbox" class="deal-dealtype-checkbox" value="' + esc(t) + '"> ' + esc(t) + '</label>';
  }).join("");
  document.getElementById("deal-modal-error").classList.remove("show");
  document.getElementById("deal-modal").hidden = false;
}

document.getElementById("deal-modal-cancel").addEventListener("click", function () {
  document.getElementById("deal-modal").hidden = true;
});

document.getElementById("deal-modal-save").addEventListener("click", async function () {
  const btn = this;
  const address = document.getElementById("deal-address-input").value.trim();
  const price = document.getElementById("deal-price-input").value.trim();
  const errorEl = document.getElementById("deal-modal-error");
  errorEl.classList.remove("show");
  if (!address) {
    errorEl.textContent = "Address is required.";
    errorEl.classList.add("show");
    return;
  }
  if (!price) {
    errorEl.textContent = "Asking Price is required.";
    errorEl.classList.add("show");
    return;
  }
  if (btn.disabled) return;
  btn.disabled = true;
  const data = {
    dealCode: document.getElementById("deal-code-input").value.trim(),
    address: address,
    city: document.getElementById("deal-city-input").value.trim(),
    state: document.getElementById("deal-state-input").value.trim(),
    zip: document.getElementById("deal-zip-input").value.trim(),
    county: document.getElementById("deal-county-input").value.trim(),
    matchCities: document.getElementById("deal-matchcities-input").value.trim(),
    dealTypes: Array.from(document.querySelectorAll(".deal-dealtype-checkbox:checked")).map(function (cb) { return cb.value; }),
    assetCategory: document.getElementById("deal-assetcategory-input").value,
    assetType: document.getElementById("deal-assettype-input").value.trim(),
    price: formatAdminMoney(document.getElementById("deal-price-input").value.trim()),
    arv: formatAdminMoney(document.getElementById("deal-arv-input").value.trim()),
    rehabEstimate: formatAdminMoney(document.getElementById("deal-rehab-input").value.trim()),
    asIsValue: formatAdminMoney(document.getElementById("deal-asisvalue-input").value.trim()),
    financingType: document.getElementById("deal-financingtype-input").value,
    status: document.getElementById("deal-status-input").value,
    description: document.getElementById("deal-description-input").value.trim(),
    generalDriveLink: document.getElementById("deal-general-drive-input").value.trim(),
    sensitiveDriveLink: document.getElementById("deal-sensitive-drive-input").value.trim(),
    adminPrivateNotes: document.getElementById("deal-admin-notes-input").value.trim(),
    buyerNumbers: document.getElementById("deal-buyer-numbers-input").value.trim(),
    sourceLink: document.getElementById("deal-source-link-input").value.trim(),
    picturesLink: document.getElementById("deal-pictureslink-input").value.trim(),
    companyName: document.getElementById("deal-companyname-input").value.trim(),
    contactPhone: document.getElementById("deal-contactphone-input").value.trim(),
    contactEmail: document.getElementById("deal-contactemail-input").value.trim()
  };
  const assignMode = document.getElementById("deal-assignmode-input").value;
  const res = await api("adminAddDeal", { data: data, assignMode: assignMode });
  btn.disabled = false;
  if (!res.ok) {
    errorEl.textContent = res.error || "Could not save deal.";
    errorEl.classList.add("show");
    showToast(res.error || "Could not save deal.", true);
    return;
  }
  document.getElementById("deal-modal").hidden = true;
  await loadAdminDeals();
  let msg = assignMode ? "Deal added and assigned to " + res.assignedCount + " rep(s)." : "Deal added.";
  if (res.publicPageUrl) msg += " Public page published" + (res.photoCount ? " with " + res.photoCount + " photo(s)." : ".") + " GitHub Pages takes a few minutes to put it live: open the deal and press Check If Live.";
  else if (res.pageGenError) msg += " Public page could not be built yet (" + res.pageGenError + ") — try Create Deal Artifact Page from the deal detail once Script Properties are set.";
  showToast(msg, !!res.pageGenError && !res.publicPageUrl && !!data.sourceLink);
});

async function openAdminDealDetail(dealId) {
  const deal = adminDeals.find(function (d) { return d.DealID === dealId; });
  if (!deal) return;

  const overlay = document.getElementById("detail-overlay");
  const panel = document.getElementById("detail-panel");
  overlay.hidden = false;

  const [repsRes, assignRes, buyersRes, fbRes, grantsRes, dealPitchesRes] = await Promise.all([
    api("adminGetReps", {}),
    api("adminGetAssignments", { dealId: dealId }),
    api("getInterestedBuyers", { dealId: dealId }),
    api("adminGetFbRequests", { dealId: dealId }),
    api("adminGetAddressGrants", { dealId: dealId }),
    api("adminGetPitchesForDeal", { dealId: dealId })
  ]);
  const activeReps = repsRes.ok ? repsRes.reps.filter(function (r) { return r.active && !r.isAdmin; }) : [];
  const allReps = activeReps.filter(function (r) { return !r.allAccess; });
  const assignedUsernames = assignRes.ok ? assignRes.usernames : [];
  const buyers = buyersRes.ok ? buyersRes.buyers : [];
  const fbRequests = fbRes.ok ? fbRes.requests : [];
  const grantedUsernames = grantsRes.ok ? grantsRes.usernames : [];
  const dealPitches = dealPitchesRes.ok ? dealPitchesRes.pitches : [];

  renderAdminDealDetail(deal, allReps, assignedUsernames, buyers, fbRequests, activeReps, grantedUsernames, dealPitches);
}

function renderAdminDealDetail(deal, allReps, assignedUsernames, buyers, fbRequests, activeReps, grantedUsernames, dealPitches) {
  const overlay = document.getElementById("detail-overlay");
  const panel = document.getElementById("detail-panel");

  // Reps who have standing access to this deal via its Asset Category
  // (see the Team tab's "Deals They're Specifically Told To Work On"
  // checkboxes) -- read-only here, since that's managed per-rep in the
  // Team tab, not per-deal. Excluded from the "Add Access" dropdown below
  // since they already have it, and folded into who's eligible for an
  // address grant, same as anyone directly assigned.
  const isLocked = deal.Locked === true || deal.Locked === "TRUE";
  const dealCategoryNorm = String(deal.AssetCategory || "").trim().toLowerCase();
  const categoryAccessReps = dealCategoryNorm
    ? allReps.filter(function (r) {
        return String(r.categoryAccess || "").split(",").map(function (c) { return c.trim().toLowerCase(); }).indexOf(dealCategoryNorm) !== -1;
      })
    : [];
  const categoryAccessUsernames = categoryAccessReps.map(function (r) { return r.username; });

  const availableReps = allReps.filter(function (r) { return assignedUsernames.indexOf(r.username) === -1 && categoryAccessUsernames.indexOf(r.username) === -1; });

  // Admin already has full access to every deal regardless of assignment,
  // so this is purely an organizational "I'm personally on this one too"
  // marker, not a permission change -- same ASSIGNMENTS_SHEET rows a
  // regular rep gets, just excluded from the dropdown above (allReps is
  // built from non-admin reps only) since it deserves its own one-click
  // toggle rather than being buried in that list.
  const currentUsername = String((getSession() || {}).username || "").trim().toLowerCase();
  const adminIsAssigned = assignedUsernames.map(function (u) { return String(u).toLowerCase(); }).indexOf(currentUsername) !== -1;

  // Only reps who can actually work this deal (all-access, specifically
  // assigned, or via category) are eligible to be granted its address --
  // granting it to someone with no deal access at all wouldn't make sense.
  const repsWithDealAccess = activeReps.filter(function (r) { return r.allAccess || assignedUsernames.indexOf(r.username) !== -1 || categoryAccessUsernames.indexOf(r.username) !== -1; });
  const ungrantedReps = repsWithDealAccess.filter(function (r) { return grantedUsernames.indexOf(r.username) === -1; });

  panel.innerHTML =
    '<div style="display:flex; justify-content:space-between; align-items:flex-start;">' +
      '<div><h2 class="step-title">' + esc(deal.Address) + '</h2>' +
      '<p class="step-sub">' + (deal.DealCode ? '<strong>' + esc(deal.DealCode) + '</strong> &middot; ' : "") +
        esc(deal.City || "") + (deal.State ? ", " + esc(deal.State) : "") + ' ' + esc(deal.Zip || "") +
        (deal.County ? ' &middot; ' + esc(deal.County) + ' County' : "") + '</p></div>' +
      '<button class="link-btn" id="close-detail-btn">Close</button>' +
    '</div>' +
    (dealTypeTagsHtml(deal.DealTypes) ? '<div style="margin-bottom:8px;">' + dealTypeTagsHtml(deal.DealTypes) + '</div>' : "") +

    '<label class="field-label">Status</label>' +
    '<select id="deal-status-select">' +
      statusOptionsCache.map(function (s) { return '<option value="' + esc(s) + '"' + (s === deal.Status ? " selected" : "") + '>' + esc(s) + '</option>'; }).join("") +
    '</select>' +

    '<div class="section-title">Location</div>' +
    '<label class="field-label">Address</label>' +
    '<input type="text" id="deal-address-edit" value="' + esc(deal.Address || "") + '">' +
    '<div class="row3">' +
      '<div><label class="field-label">City</label><input type="text" id="deal-city-edit" value="' + esc(deal.City || "") + '"></div>' +
      '<div><label class="field-label">State</label><input type="text" id="deal-state-edit" value="' + esc(deal.State || "") + '"></div>' +
      '<div><label class="field-label">Zip</label><input type="text" id="deal-zip-edit" value="' + esc(deal.Zip || "") + '"></div>' +
    '</div>' +
    '<div class="error-text" id="deal-location-error"></div>' +
    '<div class="nav-row" style="justify-content:flex-end;">' +
      '<button class="btn secondary small" id="save-location-btn">Save Location</button>' +
    '</div>' +

    '<div class="row3">' +
      '<div><label class="field-label">Deal Code <span class="small-muted">(shown to reps instead of the address)</span></label><input type="text" id="deal-code-edit" value="' + esc(deal.DealCode || "") + '" placeholder="e.g. A-1"></div>' +
      '<div><label class="field-label">County</label><input type="text" id="deal-county-edit" value="' + esc(deal.County || "") + '"></div>' +
      '<div><label class="field-label">Asset Category <span class="small-muted">(for buyer matching)</span></label><select id="deal-assetcategory-edit">' +
        '<option value="">&mdash; none &mdash;</option>' +
        assetCategoryOptionsCache.map(function (c) { return '<option value="' + esc(c) + '"' + (c === deal.AssetCategory ? " selected" : "") + '>' + esc(c) + '</option>'; }).join("") +
      '</select></div>' +
    '</div>' +
    '<label class="field-label">Also Match These Cities <span class="small-muted">(same state, comma separated, in addition to ' + esc(deal.City || "the city above") + ')</span></label>' +
    '<input type="text" id="deal-matchcities-edit" value="' + esc(deal.MatchCities || "") + '" placeholder="e.g. Tempe, Mesa, Scottsdale">' +
    '<label class="field-label">Deal Type <span class="small-muted">(for buyer matching &amp; shown as tags everywhere this deal appears)</span></label>' +
    '<div>' + BUY_BOX_DEAL_TYPES.map(function (t) {
      const checked = String(deal.DealTypes || "").split(",").map(function (s) { return s.trim(); }).indexOf(t) !== -1 ? " checked" : "";
      return '<label class="checkbox-row" style="margin:0 12px 6px 0;"><input type="checkbox" class="deal-dealtype-edit-checkbox" value="' + esc(t) + '"' + checked + '> ' + esc(t) + '</label>';
    }).join("") + '</div>' +
    '<div class="nav-row" style="justify-content:flex-end;">' +
      '<button class="btn secondary small" id="save-code-btn">Save Deal Code / County / Matching</button>' +
    '</div>' +

    '<div class="section-title">Financials</div>' +
    '<div class="row3">' +
      '<div><label class="field-label">ARV <span class="small-muted">(after-repair value)</span></label><input type="text" id="deal-arv-edit" value="' + esc(deal.ARV || "") + '"></div>' +
      '<div><label class="field-label">Rehab Estimate</label><input type="text" id="deal-rehab-edit" value="' + esc(deal.RehabEstimate || "") + '"></div>' +
      '<div><label class="field-label">Asking Price</label><input type="text" id="deal-price-edit" value="' + esc(deal.Price || "") + '"></div>' +
    '</div>' +
    '<label class="field-label">As-Is Value <span class="small-muted">(optional — current value with no repairs done; the selling point for a deal that\'s undervalued as-is rather than a rehab spread)</span></label>' +
    '<input type="text" id="deal-asisvalue-edit" value="' + esc(deal.AsIsValue || "") + '">' +
    '<label class="field-label">Financing Type</label>' +
    '<select id="deal-financingtype-edit"><option value="">&mdash; none &mdash;</option>' +
      FINANCING_TYPES.map(function (f) { return '<option value="' + esc(f) + '"' + (f === deal.FinancingType ? " selected" : "") + '>' + esc(f) + '</option>'; }).join("") +
    '</select>' +
    '<p class="small-muted">Gross Margin (ARV &minus; Rehab Estimate &minus; Price): <strong>' + formatGrossMargin(deal.GrossMargin) + '</strong></p>' +
    '<p class="small-muted">As-Is Equity (As-Is Value &minus; Price): <strong>' + formatAsIsEquity(deal.AsIsEquity) + '</strong></p>' +
    '<div class="nav-row" style="justify-content:flex-end;">' +
      '<button class="btn secondary small" id="save-financials-btn">Save Financials</button>' +
    '</div>' +
    buyerNumbersPanelHtml(deal) +

    '<div class="section-title">Deals They\'re Specifically Told To Work On</div>' +
    '<p class="small-muted">Team members with "all-deal access" can already see every deal and don\'t need to be listed here. Admin already has access to every deal regardless of this list — assigning yourself here is just a marker for the team that you\'re personally on this one too, reflected as "Admin" (plus however many other reps) in the deals table.</p>' +
    '<div class="nav-row" style="justify-content:flex-start; margin-bottom:10px;">' +
      '<button class="btn ' + (adminIsAssigned ? "secondary" : "primary") + ' small" id="assign-myself-btn">' + (adminIsAssigned ? "Remove Myself From This Deal" : "Assign Myself To This Deal") + '</button>' +
    '</div>' +
    '<div class="chip-list" id="assigned-chip-list">' +
      assignedUsernames.map(function (u) {
        const isMe = String(u).toLowerCase() === currentUsername;
        return '<span class="chip">' + (isMe ? "Admin (You)" : esc(u)) + '<button data-username="' + esc(u) + '" class="unassign-btn">&times;</button></span>';
      }).join("") +
    '</div>' +
    (availableReps.length > 0
      ? '<div style="display:flex; gap:8px; margin-top:10px;">' +
          '<select id="assign-rep-select" style="flex:1;">' +
            availableReps.map(function (r) { return '<option value="' + esc(r.username) + '">' + esc(r.name) + ' (' + esc(r.username) + ')</option>'; }).join("") +
          '</select>' +
          '<button class="btn secondary small" id="assign-rep-btn">Add Access</button>' +
        '</div>'
      : '<p class="small-muted" style="margin-top:8px;">Every non all-access team member is already assigned.</p>') +
    (categoryAccessReps.length > 0
      ? '<p class="small-muted" style="margin-top:10px;">Also have standing access via the <strong>' + esc(deal.AssetCategory) + '</strong> category (every deal in it, not just this one) — manage this per-rep from Team &rarr; Edit Details: ' +
        categoryAccessReps.map(function (r) { return esc(r.name) + ' (' + esc(r.username) + ')'; }).join(", ") + '</p>'
      : "") +

    '<div style="margin-top:14px; padding-top:14px; border-top:1px solid var(--border);">' +
      '<div style="font-weight:600; margin-bottom:6px;">Tell These Reps To Work This Deal' + (isLocked ? ' <span class="status-pill status-dead-match" title="Locked deals skip this — use Add Access above, or unlock it below">Locked</span>' : '') + '</div>' +
      '<select id="deal-detail-bulk-assignmode-select"' + (isLocked ? ' disabled' : '') + '>' +
        '<option value="all">All Users</option>' +
        '<option value="unassigned">All Users With No Assigned Deals Right Now</option>' +
      '</select>' +
      '<p class="small-muted">"No assigned deals right now" only counts deals given to a rep one-by-one (via Add Access or Assign Myself above) — deals a rep received from a previous batch like this one, or via standing category access, don\'t disqualify them. Give someone the "Bulk Override" toggle on the Team tab to always sweep them into these batches regardless.' +
        (isLocked ? ' <strong>This deal is locked, so this is disabled</strong> — unlock it below, or use Add Access above to add someone individually without unlocking.' : '') + '</p>' +
      '<div class="nav-row" style="justify-content:flex-start;">' +
        '<button class="btn secondary small" id="deal-detail-bulk-assign-btn"' + (isLocked ? ' disabled' : '') + '>Assign Now</button>' +
      '</div>' +
    '</div>' +

    '<div style="margin-top:14px; padding-top:14px; border-top:1px solid var(--border);">' +
      '<div style="font-weight:600; margin-bottom:6px;">Lock This Deal</div>' +
      '<p class="small-muted">Locking keeps this deal off-limits to the bulk sweep above — whoever\'s already assigned keeps working it, and you can still add someone individually with Add Access. Unlocking is always manual, never automatic.</p>' +
      '<button class="btn ' + (isLocked ? "secondary" : "danger") + ' small" id="deal-detail-lock-btn">' + (isLocked ? "Unlock This Deal" : "Lock This Deal") + '</button>' +
    '</div>' +

    '<div style="margin-top:14px; padding-top:14px; border-top:1px solid var(--border);">' +
      '<div style="font-weight:600; margin-bottom:6px;">Auto-Assign By Target Market</div>' +
      '<p class="small-muted">Finds active reps whose Target Market (set on the Team tab\'s Edit Details) includes this deal\'s state (' + esc(deal.State || "—") + ') — a matching aid, not automatic on its own. If nobody\'s claimed this market yet, nothing comes back and the deal stays open to everyone as usual.</p>' +
      '<button class="btn secondary small" id="deal-detail-find-targetmarket-btn">Find Matching Reps</button>' +
      '<label class="checkbox-row" style="margin-top:8px;"><input type="checkbox" id="deal-detail-targetmarket-lock-checkbox"> Also lock this deal once I assign someone below</label>' +
      '<div id="deal-detail-targetmarket-results" style="margin-top:8px;"></div>' +
    '</div>' +

    '<div style="margin-top:14px; padding-top:14px; border-top:1px solid var(--border);">' +
      '<div style="font-weight:600; margin-bottom:6px;">AI Buyer Matches (Purchase Criteria)</div>' +
      '<p class="small-muted">Reads every buyer lead\'s Purchase Criteria against this deal — DeepSeek flags a confident <strong>Buyer Purchase Criteria Match</strong> or, when their stated criteria is too vague or only partly fits, a <strong>Potential Buyer Match</strong>. Separate from the self-signup Matching Buyers above; nothing here is sent automatically.</p>' +
      '<button class="btn secondary small" id="deal-detail-find-purchase-matches-btn">Find Buyer Matches</button>' +
      '<div id="deal-detail-purchase-matches-results" style="margin-top:8px;"></div>' +
    '</div>' +

    (function () {
      // No automated buyer-notification system exists yet -- this is what
      // tells admin who to reach out to directly (or hand to a rep) for
      // this deal, since nothing emails a matching Buyer on its own.
      const matchingBuyers = matchingBuyersForDeal(deal);
      if (matchingBuyers.length === 0) return "";
      return '<div style="margin-top:14px; padding-top:14px; border-top:1px solid var(--border);">' +
        '<div style="font-weight:600; margin-bottom:6px;">Matching Buyers (' + matchingBuyers.length + ')</div>' +
        '<p class="small-muted">Active Buyer accounts whose own buy box matches this deal — reach out yourself, or assign a rep to contact them. Nothing here happens automatically.</p>' +
        '<div style="max-height:260px; overflow-y:auto; border:1px solid var(--border); border-radius:6px; padding:4px 10px;">' +
          matchingBuyers.map(function (r) {
            return '<div class="item-row">' +
              '<strong>' + esc(r.name) + '</strong> (' + esc(r.username) + ')' +
              (r.phone ? ' &middot; ' + esc(r.phone) : "") + (r.email ? ' &middot; ' + esc(r.email) : "") +
              (dealTypeTagsHtml(r.buyBoxDealTypes) ? '<div style="margin-top:4px;">' + dealTypeTagsHtml(r.buyBoxDealTypes) + '</div>' : "") +
              (r.buyBoxNotes ? '<div class="small-muted" style="margin-top:2px;">' + esc(r.buyBoxNotes) + '</div>' : "") +
              '</div>';
          }).join("") +
        '</div>' +
      '</div>';
    })() +

    (function () {
      // The calling-list side of "who's interested in this deal" -- every
      // buyer lead actually pitched for it, with its VIP/Responsive/
      // Unresponsive/Closed tags right here, so admin can spot a
      // responsive or VIP buyer on THIS deal without a detour through the
      // whole-team Pitches tab or opening each buyer separately. Each row
      // opens straight into that buyer's own page (Contact Log, tags,
      // rep info, everything).
      if (dealPitches.length === 0) return "";
      return '<div style="margin-top:14px; padding-top:14px; border-top:1px solid var(--border);">' +
        '<div style="font-weight:600; margin-bottom:6px;">Buyer Leads Pitched For This Deal (' + dealPitches.length + ')</div>' +
        '<p class="small-muted">From the calling list, not the Matching Buyers section above. Click any buyer to open their full page.</p>' +
        '<div style="max-height:260px; overflow-y:auto; border:1px solid var(--border); border-radius:6px; padding:4px 10px;">' +
          dealPitches.map(function (p) {
            const tags = buyerStatusTagsHtml(p, true);
            return '<div class="item-row clickable deal-pitch-row" data-buyer-lead-id="' + esc(p.BuyerLeadID) + '">' +
              '<strong>' + esc(p.buyerName) + '</strong>' + (p.buyerPhone ? ' &middot; ' + esc(p.buyerPhone) : "") +
              ' &middot; given to ' + esc(p.Username) + repContactSuffix(p.Username) +
              (tags ? '<div style="margin-top:4px;">' + tags + '</div>' : "") +
              '</div>';
          }).join("") +
        '</div>' +
      '</div>';
    })() +

    '<div class="section-title">Address Access</div>' +
    '<p class="small-muted">Nobody sees this deal\'s exact address by default. Grant it to a specific team member once you\'ve seen they can be trusted to work correctly, and revoke it any time.</p>' +
    '<div class="chip-list" id="address-grant-chip-list">' +
      grantedUsernames.map(function (u) {
        return '<span class="chip">' + esc(u) + '<button data-username="' + esc(u) + '" class="revoke-address-btn">&times;</button></span>';
      }).join("") +
    '</div>' +
    (ungrantedReps.length > 0
      ? '<div style="display:flex; gap:8px; margin-top:10px;">' +
          '<select id="grant-address-select" style="flex:1;">' +
            ungrantedReps.map(function (r) { return '<option value="' + esc(r.username) + '">' + esc(r.name) + ' (' + esc(r.username) + ')</option>'; }).join("") +
          '</select>' +
          '<button class="btn secondary small" id="grant-address-btn">Disclose Address</button>' +
        '</div>'
      : (repsWithDealAccess.length === 0
          ? '<p class="small-muted" style="margin-top:8px;">No team member has access to this deal yet — add someone under Access above first.</p>'
          : '<p class="small-muted" style="margin-top:8px;">Everyone with access to this deal already has the address.</p>')) +

    '<div class="section-title">Facebook Post Requests</div>' +
    '<div id="admin-fb-list">' + renderAdminFbList(fbRequests) + '</div>' +

    '<div class="section-title">Interested Buyers &mdash; Matches</div>' +
    '<div id="admin-buyer-list">' + renderBuyerMatchList(buyers) + '</div>' +

    '<label class="field-label" style="margin-top:24px;">Description / Notes</label>' +
    '<textarea id="deal-desc-edit">' + esc(deal.Description || "") + '</textarea>' +
    '<div class="nav-row" style="justify-content:flex-end;">' +
      '<button class="btn secondary" id="save-desc-btn">Save Notes</button>' +
    '</div>' +

    '<div class="section-title">Documents (Google Drive)</div>' +
    '<label class="field-label">General Drive Link <span class="small-muted">(visible to your team)</span></label>' +
    '<input type="text" id="deal-general-drive-edit" value="' + esc(deal.GeneralDriveLink || "") + '" placeholder="https://drive.google.com/...">' +
    '<label class="field-label">Sensitive Drive Link <span class="small-muted">(admin only)</span></label>' +
    '<input type="text" id="deal-sensitive-drive-edit" value="' + esc(deal.SensitiveDriveLink || "") + '" placeholder="https://drive.google.com/...">' +
    '<div class="nav-row" style="justify-content:flex-end;">' +
      '<button class="btn secondary" id="save-drive-links-btn">Save Drive Links</button>' +
    '</div>' +

    '<div class="section-title">Private Admin Notes</div>' +
    '<div class="banner danger">Only you (admin) can see anything in this section &mdash; no rep ever receives it, in the UI or the API.</div>' +
    '<label class="field-label">Source Link <span class="small-muted">(where you found this deal online)</span></label>' +
    '<input type="text" id="deal-source-link-edit" value="' + esc(deal.SourceLink || "") + '" placeholder="https://...">' +
    '<div class="section-title" style="margin-top:16px;">Contact / Company Override <span class="small-muted">(optional — blank uses the site default)</span></div>' +
    '<label class="field-label">Company Name</label>' +
    '<input type="text" id="deal-companyname-edit" value="' + esc(deal.CompanyName || "") + '" placeholder="Uses site default">' +
    '<div class="row2">' +
      '<div><label class="field-label">Contact Phone</label><input type="text" id="deal-contactphone-edit" value="' + esc(deal.ContactPhone || "") + '" placeholder="Uses site default"></div>' +
      '<div><label class="field-label">Contact Email</label><input type="text" id="deal-contactemail-edit" value="' + esc(deal.ContactEmail || "") + '" placeholder="Uses site default"></div>' +
    '</div>' +
    (deal.SourceLink
      ? '<div class="nav-row" style="justify-content:flex-start; margin-top:6px;"><button class="btn secondary small" id="check-deal-live-btn">Check If Still Live</button><span class="small-muted" id="check-deal-live-result"></span></div>' +
        '<p class="small-muted">Fetches the Source Link and looks for the specific "property not found" marker InvestorLift shows on a pulled listing — if it\'s there, this deal\'s Status is set to Dead automatically. Only works for InvestorLift links today, and will need updating if InvestorLift changes that page.</p>' +
        '<div class="nav-row" style="justify-content:flex-start; margin-top:6px;"><button class="btn secondary small" id="sync-deal-pricing-btn">Sync Price From Source &amp; Republish Page</button><span class="small-muted" id="sync-deal-pricing-result"></span></div>' +
        '<p class="small-muted">Reads the current asking price off the Source Link. If it doesn\'t match Price below, updates Price here and regenerates + republishes this deal\'s public page at the same sendmybuyer.com link every time — so a link already shared with a buyer keeps showing the current price with nothing to reissue.</p>' +
        (deal.PublicPageUrl
          ? '<p class="small-muted">Public page: <a href="' + esc(deal.PublicPageUrl) + '" target="_blank" rel="noopener">' + esc(deal.PublicPageUrl) + '</a>' + (deal.LastPriceSyncAt ? ' &mdash; last synced ' + esc(new Date(deal.LastPriceSyncAt).toLocaleString()) : "") + ' <span id="page-live-chip" class="status-pill"></span> <button class="link-btn" id="page-live-btn" type="button">Check If Live</button></p>'
          : "") +
        '<div class="section-title" style="margin-top:22px;">Create Deal Link <span class="small-muted">(Admin Facing Only)</span></div>' +
        '<label class="field-label">Pictures Link <span class="small-muted">(Google Drive folder or file — leave blank to keep what\'s already saved)</span></label>' +
        '<input type="text" id="deal-artifact-pictures-edit" value="' + esc(deal.ArtifactPicturesLink || "") + '" placeholder="https://drive.google.com/drive/folders/...">' +
        '<p class="small-muted">Source Link: uses the link above — already inside the page.</p>' +
        '<p class="small-muted">Contact Information: auto-filled from template — +1 520-633-6437, info@sendmybuyer.com. Any contact info found on the source page gets replaced with this everywhere.' +
          (deal.ArtifactPhotoPaths ? ' &mdash; ' + String(deal.ArtifactPhotoPaths).split(',').filter(Boolean).length + ' photo(s) currently published.' : '') + '</p>' +
        '<div class="nav-row" style="justify-content:flex-start; margin-top:6px;"><button class="btn primary small" id="create-deal-artifact-btn">Create Deal Artifact Page</button><span class="small-muted" id="create-deal-artifact-result"></span></div>' +
        '<p class="small-muted">Pulls the full listing off the Source Link and every photo from the Pictures Link, cleans and reformats all of it into one page without dropping any information, swaps in the contact template above, and publishes it to this deal\'s permanent sendmybuyer.com link. Safe to re-run any time — e.g. after adding more photos to the Drive folder.</p>'
      : "") +
    '<label class="field-label">Private Notes</label>' +
    '<textarea id="deal-admin-notes-edit">' + esc(deal.AdminPrivateNotes || "") + '</textarea>' +
    '<div class="nav-row" style="justify-content:flex-end;">' +
      '<button class="btn secondary" id="save-admin-notes-btn">Save Private Notes</button>' +
    '</div>';

  document.getElementById("close-detail-btn").addEventListener("click", function () { overlay.hidden = true; loadAdminDeals(); });

  wireBuyerMatchListHandlers(document.getElementById("admin-buyer-list"), function () {
    return refreshBuyerMatchList(deal.DealID, "admin-buyer-list");
  });

  document.getElementById("save-location-btn").addEventListener("click", async function () {
    const btn = this;
    const errorEl = document.getElementById("deal-location-error");
    errorEl.classList.remove("show");
    const address = document.getElementById("deal-address-edit").value.trim();
    if (!address) {
      errorEl.textContent = "Address is required.";
      errorEl.classList.add("show");
      return;
    }
    if (btn.disabled) return;
    btn.disabled = true;
    const res = await api("adminUpdateDeal", {
      dealId: deal.DealID,
      data: {
        Address: address,
        City: document.getElementById("deal-city-edit").value.trim(),
        State: document.getElementById("deal-state-edit").value.trim(),
        Zip: document.getElementById("deal-zip-edit").value.trim()
      }
    });
    if (!res.ok) {
      btn.disabled = false;
      errorEl.textContent = res.error || "Could not save location.";
      errorEl.classList.add("show");
      showToast(res.error || "Could not save location.", true);
      return;
    }
    await loadAdminDeals();
    openAdminDealDetail(deal.DealID);
    showToast("Location saved.");
  });

  document.getElementById("save-code-btn").addEventListener("click", async function () {
    const btn = this;
    btn.disabled = true;
    await api("adminUpdateDeal", {
      dealId: deal.DealID,
      data: {
        DealCode: document.getElementById("deal-code-edit").value.trim(),
        County: document.getElementById("deal-county-edit").value.trim(),
        AssetCategory: document.getElementById("deal-assetcategory-edit").value,
        MatchCities: document.getElementById("deal-matchcities-edit").value.trim(),
        DealTypes: Array.from(document.querySelectorAll(".deal-dealtype-edit-checkbox:checked")).map(function (cb) { return cb.value; })
      }
    });
    await loadAdminDeals();
    openAdminDealDetail(deal.DealID);
    showToast("Deal code / matching info saved.");
  });

  document.getElementById("save-financials-btn").addEventListener("click", async function () {
    const btn = this;
    btn.disabled = true;
    await api("adminUpdateDeal", {
      dealId: deal.DealID,
      data: {
        ARV: formatAdminMoney(document.getElementById("deal-arv-edit").value.trim()),
        RehabEstimate: formatAdminMoney(document.getElementById("deal-rehab-edit").value.trim()),
        Price: formatAdminMoney(document.getElementById("deal-price-edit").value.trim()),
        AsIsValue: formatAdminMoney(document.getElementById("deal-asisvalue-edit").value.trim()),
        FinancingType: document.getElementById("deal-financingtype-edit").value
      }
    });
    await loadAdminDeals();
    openAdminDealDetail(deal.DealID);
    showToast("Financials saved.");
  });

  document.getElementById("save-admin-notes-btn").addEventListener("click", async function () {
    const btn = this;
    btn.disabled = true;
    await api("adminUpdateDeal", {
      dealId: deal.DealID,
      data: {
        SourceLink: document.getElementById("deal-source-link-edit").value.trim(),
        AdminPrivateNotes: document.getElementById("deal-admin-notes-edit").value.trim(),
        CompanyName: document.getElementById("deal-companyname-edit").value.trim(),
        ContactPhone: document.getElementById("deal-contactphone-edit").value.trim(),
        ContactEmail: document.getElementById("deal-contactemail-edit").value.trim()
      }
    });
    btn.disabled = false;
    showToast("Private notes saved.");
  });

  // Is the public page reachable yet? GitHub Pages deploys a minute or more after the commit;
  // until then the link answers 404 even though the page is saved. Checked once on open and on demand.
  const pageLiveBtn = document.getElementById("page-live-btn");
  if (pageLiveBtn) {
    const chip = document.getElementById("page-live-chip");
    const checkPageLive = async function () {
      pageLiveBtn.disabled = true; chip.textContent = "checking…"; chip.className = "status-pill";
      const res = await api("adminCheckPageLive", { dealId: deal.DealID });
      pageLiveBtn.disabled = false;
      if (!res.ok) { chip.textContent = "could not check"; return; }
      if (res.live) { chip.textContent = "live"; chip.className = "status-pill status-active"; pageLiveBtn.hidden = true; }
      else { chip.textContent = "deploying (usually 1–5 min)"; chip.className = "status-pill status-on-hold"; pageLiveBtn.textContent = "Check again"; }
    };
    pageLiveBtn.addEventListener("click", checkPageLive);
    checkPageLive();
  }

  const checkLiveBtn = document.getElementById("check-deal-live-btn");
  if (checkLiveBtn) {
    checkLiveBtn.addEventListener("click", async function () {
      const btn = this;
      const resultEl = document.getElementById("check-deal-live-result");
      btn.disabled = true;
      resultEl.textContent = " Checking…";
      const res = await api("adminCheckDealLive", { dealId: deal.DealID });
      btn.disabled = false;
      if (!res.ok) { resultEl.textContent = " " + (res.error || "Could not check."); showToast(res.error || "Could not check.", true); return; }
      if (res.markedDead) {
        resultEl.textContent = " Marked Dead — listing shows as removed.";
        showToast("Marked Dead — source listing no longer found.");
        openAdminDealDetail(deal.DealID);
      } else if (res.isDead) {
        resultEl.textContent = " Listing shows as removed (deal already " + deal.Status + ", left as-is).";
      } else {
        resultEl.textContent = " Still appears live.";
        showToast("Still appears live.");
      }
    });
  }

  const syncPricingBtn = document.getElementById("sync-deal-pricing-btn");
  if (syncPricingBtn) {
    syncPricingBtn.addEventListener("click", async function () {
      const btn = this;
      const resultEl = document.getElementById("sync-deal-pricing-result");
      btn.disabled = true;
      resultEl.textContent = " Checking source price…";
      const res = await api("adminSyncDealPricing", { dealId: deal.DealID });
      btn.disabled = false;
      if (!res.ok) { resultEl.textContent = " " + (res.error || "Could not sync pricing."); showToast(res.error || "Could not sync pricing.", true); return; }
      if (!res.priceFound) {
        resultEl.textContent = " Couldn't find a price on the source page — left Price as-is.";
        showToast("Couldn't find a price on the source page.", true);
      } else if (!res.priceChanged) {
        resultEl.textContent = " Already up to date (" + formatAdminMoney(res.newPrice) + ").";
      } else if (res.pageError) {
        resultEl.textContent = " Price updated to " + formatAdminMoney(res.newPrice) + ", but the public page failed to publish: " + res.pageError;
        showToast("Price updated, but page publish failed — see details.", true);
        openAdminDealDetail(deal.DealID);
      } else {
        resultEl.textContent = " Price updated: " + formatAdminMoney(res.oldPrice) + " → " + formatAdminMoney(res.newPrice) + ". Page republished.";
        showToast("Price synced and page republished.");
        openAdminDealDetail(deal.DealID);
      }
    });
  }

  const createArtifactBtn = document.getElementById("create-deal-artifact-btn");
  if (createArtifactBtn) {
    createArtifactBtn.addEventListener("click", async function () {
      const btn = this;
      const resultEl = document.getElementById("create-deal-artifact-result");
      const picturesLink = document.getElementById("deal-artifact-pictures-edit").value.trim();
      btn.disabled = true;
      resultEl.textContent = " Pulling source listing and photos, generating page…";
      const res = await api("adminCreateDealArtifactPage", { dealId: deal.DealID, picturesLink: picturesLink });
      btn.disabled = false;
      if (!res.ok) { resultEl.textContent = " " + (res.error || "Could not create the page."); showToast(res.error || "Could not create the page.", true); return; }
      resultEl.textContent = " Published with " + res.photoCount + " photo(s)" +
        (res.photoTotalFound > res.photoCount ? " (" + res.photoTotalFound + " found in Drive — page links to the full folder for the rest)" : "") +
        (res.priceChanged ? ", price updated to " + formatAdminMoney(res.price) : "") + ".";
      showToast("Deal artifact page published.");
      openAdminDealDetail(deal.DealID);
    });
  }

  document.getElementById("deal-status-select").addEventListener("change", async function (e) {
    e.target.disabled = true;
    await api("adminUpdateDealStatus", { dealId: deal.DealID, status: e.target.value });
    deal.Status = e.target.value;
    e.target.disabled = false;
    showToast("Status updated to " + e.target.value + ".");
  });

  Array.from(panel.querySelectorAll(".unassign-btn")).forEach(function (btn) {
    btn.addEventListener("click", async function () {
      btn.disabled = true;
      await api("adminUnassignRep", { dealId: deal.DealID, username: btn.getAttribute("data-username") });
      openAdminDealDetail(deal.DealID);
      showToast("Access removed.");
    });
  });

  const assignBtn = document.getElementById("assign-rep-btn");
  if (assignBtn) {
    assignBtn.addEventListener("click", async function () {
      assignBtn.disabled = true;
      const username = document.getElementById("assign-rep-select").value;
      await api("adminAssignRep", { dealId: deal.DealID, username: username });
      openAdminDealDetail(deal.DealID);
      showToast("Access granted.");
    });
  }

  document.getElementById("assign-myself-btn").addEventListener("click", async function () {
    const btn = this;
    btn.disabled = true;
    await api(adminIsAssigned ? "adminUnassignRep" : "adminAssignRep", { dealId: deal.DealID, username: currentUsername });
    openAdminDealDetail(deal.DealID);
    showToast(adminIsAssigned ? "Removed yourself from this deal." : "You're now assigned to this deal.");
  });

  document.getElementById("deal-detail-bulk-assign-btn").addEventListener("click", async function () {
    const btn = this;
    btn.disabled = true;
    const assignMode = document.getElementById("deal-detail-bulk-assignmode-select").value;
    const res = await api("adminBulkAssignDeal", { dealId: deal.DealID, assignMode: assignMode });
    if (!res.ok) {
      btn.disabled = false;
      showToast(res.error || "Could not assign reps.", true);
      return;
    }
    openAdminDealDetail(deal.DealID);
    showToast("Assigned to " + res.assignedCount + " rep(s).");
  });

  document.getElementById("deal-detail-lock-btn").addEventListener("click", async function () {
    const btn = this;
    btn.disabled = true;
    const res = await api("adminSetDealLocked", { dealId: deal.DealID, locked: !isLocked });
    btn.disabled = false;
    if (!res.ok) { showToast(res.error || "Could not update lock.", true); return; }
    openAdminDealDetail(deal.DealID);
    showToast(isLocked ? "Deal unlocked." : "Deal locked — bulk sweeps will skip it.");
  });

  document.getElementById("deal-detail-find-targetmarket-btn").addEventListener("click", async function () {
    const btn = this;
    const resultsEl = document.getElementById("deal-detail-targetmarket-results");
    btn.disabled = true;
    resultsEl.innerHTML = '<p class="small-muted">Searching…</p>';
    const res = await api("adminFindRepsByTargetMarket", { dealId: deal.DealID });
    btn.disabled = false;
    if (!res.ok) { resultsEl.innerHTML = ""; showToast(res.error || "Could not search reps.", true); return; }
    if (res.matches.length === 0) {
      resultsEl.innerHTML = '<p class="small-muted">No active rep has "' + esc(deal.State || "") + '" set as a Target Market yet.</p>';
      return;
    }
    resultsEl.innerHTML = res.matches.map(function (m) {
      return '<div class="item-row" style="display:flex; justify-content:space-between; align-items:center; gap:8px;">' +
        '<span>' + esc(m.name) + ' (' + esc(m.username) + ') — Target Market: ' + esc(m.targetMarket) + '</span>' +
        '<button class="btn secondary small targetmarket-assign-btn" data-username="' + esc(m.username) + '">Assign</button>' +
        '</div>';
    }).join("");
    Array.from(resultsEl.querySelectorAll(".targetmarket-assign-btn")).forEach(function (assignBtn) {
      assignBtn.addEventListener("click", async function () {
        assignBtn.disabled = true;
        const username = assignBtn.getAttribute("data-username");
        const assignRes = await api("adminAssignRep", { dealId: deal.DealID, username: username });
        if (!assignRes.ok) {
          assignBtn.disabled = false;
          showToast(assignRes.error || "Could not assign.", true);
          return;
        }
        if (document.getElementById("deal-detail-targetmarket-lock-checkbox").checked) {
          await api("adminSetDealLocked", { dealId: deal.DealID, locked: true });
        }
        openAdminDealDetail(deal.DealID);
        showToast("Assigned " + username + (document.getElementById("deal-detail-targetmarket-lock-checkbox").checked ? " and locked the deal." : "."));
      });
    });
  });

  document.getElementById("deal-detail-find-purchase-matches-btn").addEventListener("click", async function () {
    const btn = this;
    const resultsEl = document.getElementById("deal-detail-purchase-matches-results");
    if (btn.disabled) return;
    btn.disabled = true;
    resultsEl.innerHTML = '<p class="small-muted">Analyzing with DeepSeek…</p>';
    const res = await api("adminFindBuyerMatches", { dealId: deal.DealID });
    btn.disabled = false;
    if (!res.ok) { resultsEl.innerHTML = ""; showToast(res.error || "Could not run buyer matching.", true); return; }

    const sb = res.statusBreakdown;
    const breakdownHtml = sb && sb.total > 0
      ? '<p class="small-muted">Of ' + sb.total + ' buyer' + (sb.total === 1 ? "" : "s") + ' with purchase criteria on file: ' +
        sb.closed + ' closed with before, ' + sb.vip + ' VIP, ' + sb.responsive + ' responsive, ' +
        sb.unresponsive + ' unresponsive, ' + sb.notYetResponsive + ' not yet responsive.</p>'
      : '';

    if (!res.matches || res.matches.length === 0) {
      resultsEl.innerHTML = breakdownHtml + '<p class="small-muted">No buyer\'s purchase criteria matches this deal' +
        (sb && sb.total === 0 ? " — no buyer leads have purchase criteria saved yet (add it from a buyer's own detail page)." : ".") + '</p>';
      return;
    }

    if (buyerLeadsActiveReps.length === 0) await populateBulkGiveSelects();
    const repOptionsHtml = buyerLeadsActiveReps.map(function (r) { return '<option value="' + esc(r.username) + '">' + esc(r.name) + '</option>'; }).join("");

    resultsEl.innerHTML = breakdownHtml +
      '<div style="max-height:400px; overflow-y:auto; border:1px solid var(--border); border-radius:6px; padding:4px 10px;">' +
        res.matches.map(function (m) {
          const engagementTags = buyerStatusTagsHtml({
            IsResponsive: m.isResponsive, IsVip: m.isVip, IsUnresponsive: m.isUnresponsive, HasClosedDeal: m.hasClosedDeal
          }, false);
          return '<div class="item-row purchase-match-row" data-buyer-lead-id="' + esc(m.buyerLeadId) + '">' +
            '<span class="clickable purchase-match-open" data-buyer-lead-id="' + esc(m.buyerLeadId) + '">' +
            '<span class="status-pill ' + (m.verdict === "criteria_match" ? "status-vip-closed" : "status-vip") + '">' + esc(m.label) + '</span> ' +
            '<strong>' + esc(m.buyerName) + '</strong>' +
            (m.phone ? ' &middot; ' + esc(m.phone) : "") + (m.email ? ' &middot; ' + esc(m.email) : "") +
            (m.uploadedBy ? ' ' + uploaderTagHtml(m.uploadedBy) : "") +
            '</span>' +
            (engagementTags ? '<div style="margin-top:4px;">' + engagementTags + '</div>' : "") +
            '<div class="small-muted" style="margin-top:2px;">' + esc(m.reason) + '</div>' +
            '<div class="nav-row" style="margin-top:6px; justify-content:flex-start; gap:8px;">' +
              '<select class="purchase-match-rep-select" style="max-width:200px;">' + repOptionsHtml + '</select>' +
              '<button class="btn secondary small purchase-match-give-btn" data-buyer-lead-id="' + esc(m.buyerLeadId) + '">Give to Rep</button>' +
              '<button class="btn secondary small purchase-match-give-all-btn" data-buyer-lead-id="' + esc(m.buyerLeadId) + '">Give to All Reps With Access</button>' +
            '</div>' +
            '<div class="small-muted purchase-match-give-result"></div>' +
            '</div>';
        }).join("") +
      '</div>';

    Array.from(resultsEl.querySelectorAll(".purchase-match-open")).forEach(function (el) {
      el.addEventListener("click", function () { openAdminBuyerLeadDetail(el.getAttribute("data-buyer-lead-id")); });
    });

    Array.from(resultsEl.querySelectorAll(".purchase-match-give-btn")).forEach(function (giveBtn) {
      giveBtn.addEventListener("click", async function () {
        const row = giveBtn.closest(".purchase-match-row");
        const buyerLeadId = giveBtn.getAttribute("data-buyer-lead-id");
        const username = row.querySelector(".purchase-match-rep-select").value;
        const resultEl = row.querySelector(".purchase-match-give-result");
        if (giveBtn.disabled) return;
        giveBtn.disabled = true;
        const giveRes = await api("adminGiveBuyerLeadToRep", { buyerLeadId: buyerLeadId, dealId: deal.DealID, username: username, source: "ai-match" });
        giveBtn.disabled = false;
        if (!giveRes.ok && giveRes.needsConfirmation) {
          openGiveOwnershipWarningModal(giveRes.ownership, function () {
            return api("adminGiveBuyerLeadToRep", { buyerLeadId: buyerLeadId, dealId: deal.DealID, username: username, source: "ai-match", confirmOverride: true });
          }, function () {
            resultEl.textContent = "Given to " + username + ".";
            showToast("Buyer given.");
          });
          return;
        }
        if (!giveRes.ok) { showToast(giveRes.error || "Could not give this buyer.", true); return; }
        resultEl.textContent = "Given to " + username + ".";
        showToast("Buyer given.");
      });
    });

    Array.from(resultsEl.querySelectorAll(".purchase-match-give-all-btn")).forEach(function (giveAllBtn) {
      giveAllBtn.addEventListener("click", async function () {
        const row = giveAllBtn.closest(".purchase-match-row");
        const buyerLeadId = giveAllBtn.getAttribute("data-buyer-lead-id");
        const resultEl = row.querySelector(".purchase-match-give-result");
        if (giveAllBtn.disabled) return;
        giveAllBtn.disabled = true;
        const giveRes = await api("adminGiveBuyerLeadToAllReps", { buyerLeadId: buyerLeadId, dealId: deal.DealID, source: "ai-match" });
        giveAllBtn.disabled = false;
        if (!giveRes.ok) { showToast(giveRes.error || "Could not give this buyer to all reps.", true); return; }
        resultEl.textContent = "Opened to " + giveRes.givenCount + " rep(s) with access to this deal.";
        showToast("Opened to all reps with access.");
      });
    });
  });

  Array.from(panel.querySelectorAll(".deal-pitch-row")).forEach(function (row) {
    row.addEventListener("click", function () { openAdminBuyerLeadDetail(row.getAttribute("data-buyer-lead-id")); });
  });

  Array.from(panel.querySelectorAll(".revoke-address-btn")).forEach(function (btn) {
    btn.addEventListener("click", async function () {
      btn.disabled = true;
      await api("adminRevokeAddressAccess", { dealId: deal.DealID, username: btn.getAttribute("data-username") });
      openAdminDealDetail(deal.DealID);
      showToast("Address access revoked.");
    });
  });

  const grantAddressBtn = document.getElementById("grant-address-btn");
  if (grantAddressBtn) {
    grantAddressBtn.addEventListener("click", async function () {
      grantAddressBtn.disabled = true;
      const username = document.getElementById("grant-address-select").value;
      await api("adminGrantAddressAccess", { dealId: deal.DealID, username: username });
      openAdminDealDetail(deal.DealID);
      showToast("Address access granted.");
    });
  }

  document.getElementById("save-desc-btn").addEventListener("click", async function () {
    const btn = this;
    btn.disabled = true;
    await api("adminUpdateDeal", { dealId: deal.DealID, data: { Description: document.getElementById("deal-desc-edit").value.trim() } });
    await loadAdminDeals();
    btn.disabled = false;
    showToast("Notes saved.");
  });

  document.getElementById("save-drive-links-btn").addEventListener("click", async function () {
    const btn = this;
    btn.disabled = true;
    await api("adminUpdateDeal", {
      dealId: deal.DealID,
      data: {
        GeneralDriveLink: document.getElementById("deal-general-drive-edit").value.trim(),
        SensitiveDriveLink: document.getElementById("deal-sensitive-drive-edit").value.trim()
      }
    });
    await loadAdminDeals();
    btn.disabled = false;
    showToast("Drive links saved.");
  });

  Array.from(panel.querySelectorAll(".fb-decide-btn")).forEach(function (btn) {
    btn.addEventListener("click", async function () {
      const requestId = btn.getAttribute("data-request-id");
      const decision = btn.getAttribute("data-decision");
      const note = document.getElementById("fb-note-" + requestId).value.trim();
      btn.disabled = true;
      await api("adminDecideFbRequest", { requestId: requestId, decision: decision, note: note });
      openAdminDealDetail(deal.DealID);
      showToast("Post " + decision.toLowerCase() + ".");
    });
  });
}

function renderAdminFbList(requests) {
  if (requests.length === 0) return '<p class="small-muted">No Facebook post requests for this deal yet.</p>';
  return requests.slice().reverse().map(function (r) {
    const pillClass = r.Status === "Approved" ? "status-active" : r.Status === "Rejected" ? "status-dead" : "status-onhold";
    return '<div class="item-row">' +
      '<span class="ts">' + formatDate(r.CreatedAt) + " &middot; " + esc(r.Username) + '</span>' +
      '<span class="status-pill ' + pillClass + '">' + esc(r.Status) + '</span>' +
      '<div style="margin-top:6px;">' + esc(r.PostText) + '</div>' +
      (r.TargetGroups ? '<div class="small-muted" style="margin-top:4px;">Groups: ' + esc(r.TargetGroups) + '</div>' : "") +
      (r.Status === "Pending"
        ? '<div style="margin-top:8px;">' +
            '<input type="text" id="fb-note-' + esc(r.RequestID) + '" placeholder="Optional note" style="margin-bottom:6px;">' +
            '<div class="actions">' +
              '<button class="btn small primary fb-decide-btn" data-request-id="' + esc(r.RequestID) + '" data-decision="Approved">Approve</button>' +
              '<button class="btn small danger fb-decide-btn" data-request-id="' + esc(r.RequestID) + '" data-decision="Rejected">Reject</button>' +
            '</div>' +
          '</div>'
        : (r.AdminNote ? '<div class="small-muted" style="margin-top:4px;">Admin note: ' + esc(r.AdminNote) + '</div>' : "")) +
      '</div>';
  }).join("");
}

/* ---------- Team tab ---------- */

async function loadReps() {
  const [repsRes, joinRes, autoApproveRes, autoDiscloseRes, buyerAutoDiscloseRes, contactDefaultsRes] = await Promise.all([
    api("adminGetReps", {}), api("getJoinContact", {}), api("adminGetAutoApproveSettings", {}), api("adminGetAutoDiscloseAddressSettings", {}), api("adminGetBuyerAddressAutoDiscloseSettings", {}), api("adminGetContactDefaults", {})
  ]);
  if (repsRes.ok) { adminReps = repsRes.reps; renderReps(); }
  if (joinRes.ok) {
    document.getElementById("join-contact-name-input").value = joinRes.name || "";
    document.getElementById("join-contact-phone-input").value = joinRes.phone || "";
    document.getElementById("join-contact-email-input").value = joinRes.email || "";
  }
  if (autoApproveRes.ok) {
    document.getElementById("autoapprove-enabled-input").checked = autoApproveRes.enabled;
  }
  if (autoDiscloseRes.ok) {
    document.getElementById("autodisclose-mode-input").value = autoDiscloseRes.mode;
    document.getElementById("publicbutton-mode-input").value = autoDiscloseRes.publicButton || "on";
  }
  if (buyerAutoDiscloseRes.ok) {
    document.getElementById("buyerautodisclose-mode-input").value = buyerAutoDiscloseRes.mode;
  }
  if (contactDefaultsRes.ok) {
    document.getElementById("contactdefaults-company-input").value = contactDefaultsRes.company || "";
    document.getElementById("contactdefaults-phone-input").value = contactDefaultsRes.phone || "";
    document.getElementById("contactdefaults-email-input").value = contactDefaultsRes.email || "";
  }
}

document.getElementById("contactdefaults-save-btn").addEventListener("click", async function () {
  const btn = this;
  const resultEl = document.getElementById("contactdefaults-result");
  btn.disabled = true;
  const res = await api("adminSetContactDefaults", {
    company: document.getElementById("contactdefaults-company-input").value.trim(),
    phone: document.getElementById("contactdefaults-phone-input").value.trim(),
    email: document.getElementById("contactdefaults-email-input").value.trim()
  });
  btn.disabled = false;
  if (!res.ok) { resultEl.textContent = res.error || "Could not save."; showToast(res.error || "Could not save.", true); return; }
  resultEl.textContent = "Saved — only applies to deals created from now on, never retroactively.";
  showToast("Contact template saved.");
});

document.getElementById("contactdefaults-snapshot-btn").addEventListener("click", async function () {
  const btn = this;
  const resultEl = document.getElementById("contactdefaults-snapshot-result");
  if (btn.disabled) return;
  btn.disabled = true;
  resultEl.textContent = "Working…";
  const res = await api("adminSnapshotContactInfoForAllDeals", {});
  btn.disabled = false;
  if (!res.ok) { resultEl.textContent = res.error || "Could not run this."; showToast(res.error || "Could not run this.", true); return; }
  resultEl.textContent = "Locked in current template for " + res.updatedCount + " deal(s) that were missing it.";
  showToast("Done.");
});

document.getElementById("autoapprove-save-btn").addEventListener("click", async function () {
  const btn = this;
  btn.disabled = true;
  const res = await api("adminSetAutoApprove", { enabled: document.getElementById("autoapprove-enabled-input").checked });
  btn.disabled = false;
  if (!res.ok) { showToast(res.error || "Could not save.", true); return; }
  showToast("Saved.");
});

document.getElementById("autodisclose-save-btn").addEventListener("click", async function () {
  const btn = this;
  btn.disabled = true;
  const res = await api("adminSetAutoDiscloseAddress", { mode: document.getElementById("autodisclose-mode-input").value });
  btn.disabled = false;
  if (!res.ok) { showToast(res.error || "Could not save.", true); return; }
  showToast("Saved.");
});

document.getElementById("publicbutton-save-btn").addEventListener("click", async function () {
  const btn = this;
  btn.disabled = true;
  const res = await api("adminSetPublicPageButtonAutoGrant", { mode: document.getElementById("publicbutton-mode-input").value });
  btn.disabled = false;
  if (!res.ok) { showToast(res.error || "Could not save.", true); return; }
  showToast("Saved.");
});

document.getElementById("buyerautodisclose-save-btn").addEventListener("click", async function () {
  const btn = this;
  btn.disabled = true;
  const res = await api("adminSetBuyerAddressAutoDisclose", { mode: document.getElementById("buyerautodisclose-mode-input").value });
  btn.disabled = false;
  if (!res.ok) { showToast(res.error || "Could not save.", true); return; }
  showToast("Saved.");
});

document.getElementById("join-contact-save-btn").addEventListener("click", async function () {
  const btn = this;
  if (btn.disabled) return;
  btn.disabled = true;
  await api("adminSetJoinContact", {
    name: document.getElementById("join-contact-name-input").value.trim(),
    phone: document.getElementById("join-contact-phone-input").value.trim(),
    email: document.getElementById("join-contact-email-input").value.trim()
  });
  btn.disabled = false;
  showToast("Join contact saved.");
});

function renderReps() {
  const tbody = document.getElementById("reps-tbody");
  const empty = document.getElementById("reps-empty");
  empty.hidden = adminReps.length > 0;
  tbody.innerHTML = adminReps.map(function (r) {
    return '<tr>' +
      '<td>' + esc(r.name) + (r.bulkAssignOverride ? ' <span class="status-pill status-negotiating" title="Always included in a future \'All Users With No Assigned Deals\' batch, even though they already have a deal manually given to them">Bulk Override</span>' : "") + '</td>' +
      '<td>' + esc(r.username) + '</td>' +
      '<td>' + esc(r.phone || "") + '</td>' +
      '<td>' + esc(r.email || "") + '</td>' +
      '<td class="small-muted">' + (r.personType ? esc(r.personType) : "&mdash;") + '</td>' +
      '<td class="small-muted" title="' + (r.smsConsent ? "Opted in to texts at sign-up: " + esc(r.smsConsentPhone || "") + (r.smsConsentAt ? " on " + esc(formatDate(r.smsConsentAt)) : "") : "No text consent on file -- do not text this number from the Buyer Outreach campaign") + '">' + (r.smsConsent ? '<span class="status-pill status-negotiating">Opted in</span>' : "&mdash;") + '</td>' +
      '<td><label class="toggle-row"><input type="checkbox" class="rep-toggle" data-username="' + esc(r.username) + '" data-field="allAccess"' + (r.allAccess ? " checked" : "") + '></label></td>' +
      '<td><label class="toggle-row"><input type="checkbox" class="rep-toggle" data-username="' + esc(r.username) + '" data-field="isAdmin"' + (r.isAdmin ? " checked" : "") + '></label></td>' +
      '<td><label class="toggle-row"><input type="checkbox" class="rep-toggle" data-username="' + esc(r.username) + '" data-field="active"' + (r.active ? " checked" : "") + '></label></td>' +
      '<td>' + (r.dealsAssignedCount || 0) + (r.allAccess ? ' <span class="small-muted">(all)</span>' : "") + '</td>' +
      '<td><label class="toggle-row"><input type="checkbox" class="rep-toggle" data-username="' + esc(r.username) + '" data-field="bulkOverride"' + (r.bulkAssignOverride ? " checked" : "") + '></label></td>' +
      '<td class="small-muted">' + (r.lastActive ? formatDate(r.lastActive) : "Never") + '</td>' +
      '<td class="small-muted">' + [r.preferredCity, r.preferredState, r.preferredZip].filter(Boolean).join(", ") + '</td>' +
      '<td style="white-space:nowrap;">' +
        '<button class="btn secondary small reset-pw-btn" data-username="' + esc(r.username) + '" data-name="' + esc(r.name) + '">Reset Password</button> ' +
        '<button class="btn secondary small area-btn" data-username="' + esc(r.username) + '">Edit Details</button>' +
      '</td>' +
      '</tr>';
  }).join("");

  Array.from(tbody.querySelectorAll(".rep-toggle")).forEach(function (cb) {
    cb.addEventListener("change", async function () {
      cb.disabled = true;
      const payload = { username: cb.getAttribute("data-username") };
      payload[cb.getAttribute("data-field")] = cb.checked;
      await api("adminSetRepAccess", payload);
      cb.disabled = false;
      showToast("Updated.");
    });
  });

  Array.from(tbody.querySelectorAll(".reset-pw-btn")).forEach(function (btn) {
    btn.addEventListener("click", function () { openResetModal(btn.getAttribute("data-username"), btn.getAttribute("data-name")); });
  });

  Array.from(tbody.querySelectorAll(".area-btn")).forEach(function (btn) {
    btn.addEventListener("click", function () {
      const rep = adminReps.find(function (r) { return r.username === btn.getAttribute("data-username"); });
      if (rep) openAreaModal(rep);
    });
  });
}

function renderAreaBuyBoxCheckboxes(rep) {
  const dealTypes = splitCommaList(rep.buyBoxDealTypes).map(function (t) { return t.toLowerCase(); });
  document.getElementById("area-buybox-dealtypes").innerHTML = BUY_BOX_DEAL_TYPES.map(function (t) {
    const checked = dealTypes.indexOf(t.toLowerCase()) !== -1 ? " checked" : "";
    return '<label class="checkbox-row" style="margin:0 12px 6px 0;"><input type="checkbox" class="area-buybox-dealtype-checkbox" value="' + esc(t) + '"' + checked + '> ' + esc(t) + '</label>';
  }).join("");
  const checkedCategories = splitCommaList(rep.buyBoxAssetCategories).map(function (c) { return c.toLowerCase(); });
  document.getElementById("area-buybox-categories").innerHTML = assetCategoryOptionsCache.map(function (c) {
    const checked = checkedCategories.indexOf(c.toLowerCase()) !== -1 ? " checked" : "";
    return '<label class="checkbox-row" style="margin:0 12px 6px 0;"><input type="checkbox" class="area-buybox-category-checkbox" value="' + esc(c) + '"' + checked + '> ' + esc(c) + '</label>';
  }).join("");
  const checkedFinancingTypes = splitCommaList(rep.buyBoxFinancingTypes).map(function (f) { return f.toLowerCase(); });
  document.getElementById("area-buybox-financingtypes").innerHTML = FINANCING_TYPES.map(function (f) {
    const checked = checkedFinancingTypes.indexOf(f.toLowerCase()) !== -1 ? " checked" : "";
    return '<label class="checkbox-row" style="margin:0 12px 6px 0;"><input type="checkbox" class="area-buybox-financingtype-checkbox" value="' + esc(f) + '"' + checked + '> ' + esc(f) + '</label>';
  }).join("");
}

function openAreaModal(rep) {
  document.getElementById("area-modal-who").textContent = rep.name + " (" + rep.username + ")";
  document.getElementById("area-phone-input").value = rep.phone || "";
  document.getElementById("area-email-input").value = rep.email || "";
  document.getElementById("area-city-input").value = rep.preferredCity || "";
  document.getElementById("area-state-input").value = rep.preferredState || "";
  document.getElementById("area-zip-input").value = rep.preferredZip || "";
  document.getElementById("area-persontype-input").value = rep.personType || "";
  document.getElementById("area-targetmarket-input").value = rep.targetMarket || "";
  const checkedCategories = splitCommaList(rep.categoryAccess).map(function (c) { return c.toLowerCase(); });
  document.getElementById("area-categoryaccess-list").innerHTML = assetCategoryOptionsCache.map(function (c) {
    const checked = checkedCategories.indexOf(c.toLowerCase()) !== -1 ? " checked" : "";
    return '<label class="checkbox-row" style="margin:0 12px 6px 0;"><input type="checkbox" class="area-categoryaccess-checkbox" value="' + esc(c) + '"' + checked + '> ' + esc(c) + '</label>';
  }).join("");

  document.getElementById("area-buybox-nationwide").checked = !!rep.buyBoxNationwide;
  document.getElementById("area-buybox-states").value = rep.buyBoxStates || "";
  document.getElementById("area-buybox-cities").value = rep.buyBoxCities || "";
  document.getElementById("area-buybox-other").value = rep.buyBoxOtherAssetClass || "";
  document.getElementById("area-buybox-notes").value = rep.buyBoxNotes || "";
  document.getElementById("area-buyercontactconfirmed").checked = !!rep.buyerContactConfirmed;
  renderAreaBuyBoxCheckboxes(rep);
  document.getElementById("area-buybox-section").hidden = rep.personType !== "Buyer";

  // Deal Area (states/cities this rep wants to sell deals in) -- the mirror
  // image of Buy Box above, so shown for everyone EXCEPT a Buyer instead of
  // only for one. Grants standing deal access the moment it's saved (see
  // canAccessDeal/accessibleDealIds), same as Category Access above.
  document.getElementById("area-dealarea-states").value = rep.dealAreaStates || "";
  document.getElementById("area-dealarea-cities").value = rep.dealAreaCities || "";
  document.getElementById("area-dealarea-section").hidden = rep.personType === "Buyer";
  document.getElementById("area-payment-entity").value = rep.paymentEntityName || "";
  document.getElementById("area-payment-drivelink").value = rep.paymentDriveLink || "";

  document.getElementById("area-modal").hidden = false;
  document.getElementById("area-modal-save").setAttribute("data-username", rep.username);
}

document.getElementById("area-persontype-input").addEventListener("change", function () {
  document.getElementById("area-buybox-section").hidden = this.value !== "Buyer";
  document.getElementById("area-dealarea-section").hidden = this.value === "Buyer";
});

document.getElementById("area-modal-cancel").addEventListener("click", function () {
  document.getElementById("area-modal").hidden = true;
});

document.getElementById("area-modal-save").addEventListener("click", async function () {
  const btn = this;
  if (btn.disabled) return;
  btn.disabled = true;
  const username = btn.getAttribute("data-username");
  await api("adminSetRepPreferredArea", {
    username: username,
    phone: document.getElementById("area-phone-input").value.trim(),
    email: document.getElementById("area-email-input").value.trim(),
    city: document.getElementById("area-city-input").value.trim(),
    state: document.getElementById("area-state-input").value.trim(),
    zip: document.getElementById("area-zip-input").value.trim(),
    personType: document.getElementById("area-persontype-input").value,
    categoryAccess: Array.from(document.querySelectorAll(".area-categoryaccess-checkbox:checked")).map(function (cb) { return cb.value; }),
    targetMarket: document.getElementById("area-targetmarket-input").value.trim(),
    dealAreaStates: document.getElementById("area-dealarea-states").value.split(",").map(function (s) { return s.trim(); }).filter(Boolean),
    dealAreaCities: document.getElementById("area-dealarea-cities").value.split(",").map(function (s) { return s.trim(); }).filter(Boolean),
    paymentEntityName: document.getElementById("area-payment-entity").value.trim(),
    paymentDriveLink: document.getElementById("area-payment-drivelink").value.trim(),
    buyerContactConfirmed: document.getElementById("area-buyercontactconfirmed").checked,
    buyBox: {
      nationwide: document.getElementById("area-buybox-nationwide").checked,
      states: document.getElementById("area-buybox-states").value.split(",").map(function (s) { return s.trim(); }).filter(Boolean),
      cities: document.getElementById("area-buybox-cities").value.split(",").map(function (s) { return s.trim(); }).filter(Boolean),
      dealTypes: Array.from(document.querySelectorAll(".area-buybox-dealtype-checkbox:checked")).map(function (cb) { return cb.value; }),
      assetCategories: Array.from(document.querySelectorAll(".area-buybox-category-checkbox:checked")).map(function (cb) { return cb.value; }),
      otherAssetClass: document.getElementById("area-buybox-other").value.trim(),
      financingTypes: Array.from(document.querySelectorAll(".area-buybox-financingtype-checkbox:checked")).map(function (cb) { return cb.value; }),
      notes: document.getElementById("area-buybox-notes").value.trim()
    }
  });
  btn.disabled = false;
  document.getElementById("area-modal").hidden = true;
  await loadReps();
  showToast("Details saved.");
});

document.getElementById("give-open-pool-btn").addEventListener("click", async function () {
  const btn = this;
  const resultEl = document.getElementById("give-open-pool-result");
  if (btn.disabled) return;
  btn.disabled = true;
  resultEl.textContent = "Sweeping every open deal…";
  const res = await api("adminGiveUnassignedRepsOpenPool", {});
  btn.disabled = false;
  if (!res.ok) { resultEl.textContent = res.error || "Could not run this."; showToast(res.error || "Could not run this.", true); return; }
  resultEl.textContent = res.totalAssignments === 0
    ? "Nobody needed adding — everyone eligible is already on the open pool deals."
    : "Added " + res.totalAssignments + " assignment(s) across " + res.dealsTouched + " of " + res.dealsConsidered + " open deal(s).";
  showToast(res.totalAssignments === 0 ? "Already up to date." : "Added " + res.totalAssignments + " assignment(s).");
  await loadReps();
});

document.getElementById("add-rep-btn").addEventListener("click", function () {
  document.getElementById("rep-name-input").value = "";
  document.getElementById("rep-phone-input").value = "";
  document.getElementById("rep-email-input").value = "";
  document.getElementById("rep-username-input").value = "";
  document.getElementById("rep-password-input").value = "";
  document.getElementById("rep-allaccess-input").checked = false;
  document.getElementById("rep-isadmin-input").checked = false;
  document.getElementById("rep-modal-error").classList.remove("show");
  document.getElementById("rep-modal").hidden = false;
});

document.getElementById("rep-modal-cancel").addEventListener("click", function () {
  document.getElementById("rep-modal").hidden = true;
});

document.getElementById("rep-modal-save").addEventListener("click", async function () {
  const btn = this;
  const errorEl = document.getElementById("rep-modal-error");
  errorEl.classList.remove("show");
  const data = {
    name: document.getElementById("rep-name-input").value.trim(),
    phone: document.getElementById("rep-phone-input").value.trim(),
    email: document.getElementById("rep-email-input").value.trim(),
    username: document.getElementById("rep-username-input").value.trim(),
    password: document.getElementById("rep-password-input").value,
    allAccess: document.getElementById("rep-allaccess-input").checked,
    isAdmin: document.getElementById("rep-isadmin-input").checked
  };
  if (!data.name || !data.username || !data.password) {
    errorEl.textContent = "Name, username, and password are all required.";
    errorEl.classList.add("show");
    return;
  }
  if (btn.disabled) return;
  btn.disabled = true;
  const res = await api("adminAddRep", { data: data });
  btn.disabled = false;
  if (!res.ok) {
    errorEl.textContent = res.error || "Could not add team member.";
    errorEl.classList.add("show");
    showToast(res.error || "Could not add team member.", true);
    return;
  }
  document.getElementById("rep-modal").hidden = true;
  await loadReps();
  showToast("Team member added.");
});

function openResetModal(username, name) {
  document.getElementById("reset-modal-who").textContent = "New password for " + name + " (" + username + ")";
  document.getElementById("reset-password-input").value = "";
  document.getElementById("reset-modal-error").classList.remove("show");
  document.getElementById("reset-modal").hidden = false;
  document.getElementById("reset-modal-save").setAttribute("data-username", username);
}

document.getElementById("reset-modal-cancel").addEventListener("click", function () {
  document.getElementById("reset-modal").hidden = true;
});

document.getElementById("reset-modal-save").addEventListener("click", async function () {
  const username = this.getAttribute("data-username");
  const newPassword = document.getElementById("reset-password-input").value;
  const errorEl = document.getElementById("reset-modal-error");
  errorEl.classList.remove("show");
  if (!newPassword) {
    errorEl.textContent = "Enter a new password.";
    errorEl.classList.add("show");
    return;
  }
  this.disabled = true;
  const res = await api("adminResetPassword", { username: username, newPassword: newPassword });
  this.disabled = false;
  if (!res.ok) {
    errorEl.textContent = res.error || "Could not reset password.";
    errorEl.classList.add("show");
    showToast(res.error || "Could not reset password.", true);
    return;
  }
  document.getElementById("reset-modal").hidden = true;
  showToast("Password reset.");
});

/* ---------- Facebook Approvals tab ---------- */

async function loadFbRequests() {
  const res = await api("adminGetFbRequests", {});
  const list = document.getElementById("fb-list");
  const empty = document.getElementById("fb-empty");
  if (!res.ok) return;
  const requests = res.requests.slice().sort(function (a, b) {
    if (a.Status === "Pending" && b.Status !== "Pending") return -1;
    if (a.Status !== "Pending" && b.Status === "Pending") return 1;
    return new Date(b.CreatedAt) - new Date(a.CreatedAt);
  });
  empty.hidden = requests.length > 0;
  list.innerHTML = requests.map(function (r) {
    const pillClass = r.Status === "Approved" ? "status-active" : r.Status === "Rejected" ? "status-dead" : "status-onhold";
    return '<div class="item-row">' +
      '<span class="ts">' + formatDate(r.CreatedAt) + " &middot; " + esc(r.Username) + " &middot; " + esc(r.address) + '</span>' +
      '<span class="status-pill ' + pillClass + '">' + esc(r.Status) + '</span>' +
      '<div style="margin-top:6px;">' + esc(r.PostText) + '</div>' +
      (r.TargetGroups ? '<div class="small-muted" style="margin-top:4px;">Groups: ' + esc(r.TargetGroups) + '</div>' : "") +
      (r.Status === "Pending"
        ? '<div style="margin-top:8px;">' +
            '<input type="text" id="fbtab-note-' + esc(r.RequestID) + '" placeholder="Optional note" style="margin-bottom:6px;">' +
            '<div class="actions">' +
              '<button class="btn small primary fbtab-decide-btn" data-request-id="' + esc(r.RequestID) + '" data-decision="Approved">Approve</button>' +
              '<button class="btn small danger fbtab-decide-btn" data-request-id="' + esc(r.RequestID) + '" data-decision="Rejected">Reject</button>' +
            '</div>' +
          '</div>'
        : (r.AdminNote ? '<div class="small-muted" style="margin-top:4px;">Admin note: ' + esc(r.AdminNote) + '</div>' : "")) +
      '</div>';
  }).join("");

  Array.from(list.querySelectorAll(".fbtab-decide-btn")).forEach(function (btn) {
    btn.addEventListener("click", async function () {
      const requestId = btn.getAttribute("data-request-id");
      const decision = btn.getAttribute("data-decision");
      const note = document.getElementById("fbtab-note-" + requestId).value.trim();
      await api("adminDecideFbRequest", { requestId: requestId, decision: decision, note: note });
      loadFbRequests();
    });
  });
}

/* ---------- Buyer Approvals tab ---------- */

const BUYER_MATCH_PRIORITY = ["Negotiating", "Closing", "Active Match", "Dead Match"];

async function loadBuyerRequests() {
  const res = await api("adminGetBuyerRequests", {});
  const list = document.getElementById("buyers-list");
  const empty = document.getElementById("buyers-empty");
  if (!res.ok) return;
  const requests = res.requests.slice().sort(function (a, b) {
    const diff = BUYER_MATCH_PRIORITY.indexOf(a.MatchStatus) - BUYER_MATCH_PRIORITY.indexOf(b.MatchStatus);
    if (diff !== 0) return diff;
    return new Date(b.CreatedAt) - new Date(a.CreatedAt);
  });
  empty.hidden = requests.length > 0;
  list.innerHTML = requests.map(function (b) {
    return '<div class="item-row">' +
      '<span class="ts">' + formatDate(b.CreatedAt) + " &middot; logged by " + esc(b.Username) + " &middot; " +
        (b.dealCode ? esc(b.dealCode) : esc(b.address)) + '</span>' +
      '<div style="margin-top:6px;"><strong>' + esc(b.BuyerName) + '</strong>' +
      (b.BuyerContact ? ' &mdash; ' + esc(b.BuyerContact) : "") + '</div>' +
      '<div style="margin-top:8px; display:flex; gap:8px; align-items:center;">' +
        '<select class="match-status-select" data-buyer-id="' + esc(b.BuyerID) + '" style="flex:1;">' +
          MATCH_STATUSES.map(function (s) { return '<option value="' + esc(s) + '"' + (s === b.MatchStatus ? " selected" : "") + '>' + esc(s) + '</option>'; }).join("") +
        '</select>' +
        '<button class="btn secondary small match-status-save-btn" data-buyer-id="' + esc(b.BuyerID) + '">Update</button>' +
      '</div>' +
      '<div class="row2" style="margin-top:8px;">' +
        '<div><input type="text" class="match-arvpercent-input" data-buyer-id="' + esc(b.BuyerID) + '" value="' + esc(b.ARVPercent || "") + '" placeholder="% of ARV"></div>' +
        '<div><input type="text" class="match-asispercent-input" data-buyer-id="' + esc(b.BuyerID) + '" value="' + esc(b.AsIsPercent || "") + '" placeholder="% of As-Is Value"></div>' +
      '</div>' +
      (b.Notes ? '<div style="margin-top:8px;">' + esc(b.Notes) + '</div>' : "") +
      '<input type="text" class="match-adminnote-input" data-buyer-id="' + esc(b.BuyerID) + '" value="' + esc(b.AdminNote || "") + '" placeholder="Admin note" style="margin-top:8px;">' +
      '</div>';
  }).join("");

  wireBuyerMatchListHandlers(list, loadBuyerRequests);
}

/* ---------- Buyer Leads tab ---------- */

let adminBuyerLeads = [];
let buyerLeadsActiveDeals = [];
let buyerLeadsActiveReps = [];

async function initBuyerLeadsAdminTab() {
  await Promise.all([loadBuyerLeadsAdmin(), loadAutoFeedSettings(), populateBulkGiveSelects()]);
  renderMassEditCategories();
}

function renderMassEditCategories() {
  document.getElementById("mass-edit-categories-list").innerHTML = assetCategoryOptionsCache.map(function (c) {
    return '<label class="checkbox-row" style="margin:0 12px 6px 0;"><input type="checkbox" class="mass-edit-category-checkbox" value="' + esc(c) + '"> ' + esc(c) + '</label>';
  }).join("");
}

// Just re-pulls the active-deal list (no select re-render, so it can't reset
// anything admin has already picked on the page) -- used when the buyer detail
// panel opens so its "give to a deal" list never offers a deal that has since
// gone Dead/Sold.
async function refreshBuyerLeadsActiveDeals() {
  const res = await api("getDeals", {});
  if (res.ok) buyerLeadsActiveDeals = res.deals.filter(function (d) { return d.Status !== "Sold" && d.Status !== "Dead"; });
}

async function populateBulkGiveSelects() {
  const [repsRes, dealsRes] = await Promise.all([api("adminGetReps", {}), api("getDeals", {})]);
  if (repsRes.ok) {
    // Admins can be given buyer leads too (not just reps) -- lets an admin
    // hand themselves a lead and work it via "Work as Rep" while the rep
    // side is still getting built out / the team is still small.
    buyerLeadsActiveReps = repsRes.reps.filter(function (r) { return r.active; });
    const repOptions = buyerLeadsActiveReps.map(function (r) {
      return '<option value="' + esc(r.username) + '">' + esc(r.name) + ' (' + esc(r.username) + ')' + (r.isAdmin ? " — Admin" : "") + '</option>';
    }).join("");
    document.getElementById("bulk-give-rep-select").innerHTML = repOptions;
    // "give-selected" keeps an extra leading option (see index.html) so
    // admin can tag a batch for a deal without picking anyone yet.
    document.getElementById("give-selected-rep-select").innerHTML =
      '<option value="">— Tag for this deal only, pick a rep later —</option>' + repOptions;
  }
  if (dealsRes.ok) {
    buyerLeadsActiveDeals = dealsRes.deals.filter(function (d) { return d.Status !== "Sold" && d.Status !== "Dead"; });
    const dealOptions = buyerLeadsActiveDeals.map(function (d) {
      return '<option value="' + esc(d.DealID) + '">' + esc(d.DealCode ? d.DealCode + " — " + d.Address : d.Address) + '</option>';
    }).join("");
    document.getElementById("bulk-give-deal-select").innerHTML = dealOptions;
    document.getElementById("give-selected-deal-select").innerHTML = dealOptions;
    // Deal-tag checkbox lists on the two import screens (see
    // importBuyerLeads' PendingDealID handling) -- admin isn't restricted
    // to their own deals the way a rep is, so this offers every non-closed
    // deal, grouped by state.
    ["csv-dealid-input", "buyerleads-import-dealid-input"].forEach(function (id) {
      renderDealCheckboxList(id, buyerLeadsActiveDeals, function (d) {
        return d.DealCode ? d.DealCode + " — " + d.Address : d.Address;
      });
    });
    ["csv-dealtypes", "buyerleads-import-dealtypes"].forEach(function (id) {
      document.getElementById(id).innerHTML = BUY_BOX_DEAL_TYPES.map(function (t) {
        return '<label class="checkbox-row" style="margin:0 12px 6px 0;"><input type="checkbox" class="' + id + '-checkbox" value="' + esc(t) + '"> ' + esc(t) + '</label>';
      }).join("");
    });
  }
}

/* ---------- CSV import with auto column matching ---------- */

const CSV_FIELD_OPTIONS = [
  { value: "", label: "Don't import" },
  { value: "buyerName", label: "Buyer / LLC Name" },
  { value: "phone", label: "Phone" },
  { value: "phoneType", label: "Phone Type (Mobile/Landline)" },
  { value: "phone2", label: "Phone 2" },
  { value: "phone2Type", label: "Phone 2 Type" },
  { value: "phone3", label: "Phone 3" },
  { value: "phone3Type", label: "Phone 3 Type" },
  { value: "city", label: "City" },
  { value: "state", label: "State" },
  { value: "zip", label: "Zip" },
  { value: "county", label: "County" },
  { value: "email", label: "Email" },
  { value: "assetCategories", label: "Asset Categories (comma-separated)" },
  { value: "lastKnownPurchasePrice", label: "Last Known Purchase Price" },
  { value: "lastPurchaseDateHint", label: "Last Purchase/Sale Date (folded into Last Known Purchase Price)" },
  { value: "estimatedPropertyValue", label: "Estimated Value (this one property, not their whole portfolio)" },
  { value: "equityHint", label: "Estimated Equity % (folded into Estimated Value)" },
  { value: "ownershipLengthMonths", label: "Ownership Length (in months)" },
  { value: "propertyUrl", label: "Property Listing URL" },
  { value: "priceRangeMin", label: "Price Range Min" },
  { value: "priceRangeMax", label: "Price Range Max" }
];

// Minimal RFC4180-ish CSV parser: handles quoted fields, commas and
// newlines inside quotes, and "" as an escaped quote. Good enough for
// exports from Excel/Sheets/most CRMs without pulling in a library.
function parseCsvText(text) {
  const rows = [];
  let row = [], field = "", inQuotes = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (inQuotes) {
      if (c === '"') {
        if (text[i + 1] === '"') { field += '"'; i++; }
        else inQuotes = false;
      } else {
        field += c;
      }
    } else if (c === '"') {
      inQuotes = true;
    } else if (c === ",") {
      row.push(field); field = "";
    } else if (c === "\n" || c === "\r") {
      if (c === "\r" && text[i + 1] === "\n") i++;
      row.push(field); field = "";
      if (row.length > 1 || row[0] !== "") rows.push(row);
      row = [];
    } else {
      field += c;
    }
  }
  if (field !== "" || row.length > 0) { row.push(field); rows.push(row); }
  return rows;
}

// Best-effort guess at which of our fields a CSV column header represents,
// checked in order from most to least specific so e.g. "Phone Type" matches
// phoneType rather than phone. Returns "" (Don't import) if nothing matches
// -- admin picks manually for anything we can't confidently guess.
function guessCsvField(header) {
  const h = String(header || "").toLowerCase().trim();
  // Skip-trace exports (Propwire and similar) bundle third-party columns
  // alongside the actual owner/buyer info -- a listing agent's or lender's
  // name/phone/email would otherwise pattern-match right along with the
  // owner's own, and silently win the mapping since later columns
  // overwrite earlier guesses for the same field. Never guess these.
  if (/listing\s*agent|listing\s*brokerage|\blender\b|\bmls\b/.test(h)) return "";
  // Same idea for "Owner Mailing" address -- often an out-of-state LLC
  // registered-agent address, not where the owner actually invests. The
  // property's own City/State/Zip/County (unprefixed, checked below) is
  // the signal that actually belongs in buyer-matching.
  if (/mailing/.test(h)) return "";
  if (/e-?mail/.test(h)) return "email";
  const isPhoneRelated = /phone|cell|mobile|tel(ephone)?|number|line/.test(h);
  const isTypeRelated = /type/.test(h) || /^(mobile|landline)$/.test(h);
  const isSecond = /\b2(nd)?\b|second|secondary|alt(ernate)?/.test(h);
  const isThird = /\b3(rd)?\b|third/.test(h);
  if (isPhoneRelated && isSecond) return isTypeRelated ? "phone2Type" : "phone2";
  if (isPhoneRelated && isThird) return isTypeRelated ? "phone3Type" : "phone3";
  if (isPhoneRelated && isTypeRelated) return "phoneType";
  if (isPhoneRelated) return "phone";
  if (/zip|postal/.test(h)) return "zip";
  if (/county/.test(h)) return "county";
  if (/^st$|state/.test(h)) return "state";
  if (/city|town/.test(h)) return "city";
  if (/category|categories|asset\s*type|property\s*type|land\s*use/.test(h)) return "assetCategories";
  // "Last Sale Date" / "Purchase Date" etc -- checked before the price rule
  // below so a *_date column doesn't get mistaken for the price itself
  // (skip-trace exports like Propwire split "Last Sale Amount" and "Last
  // Sale Date" into two separate columns; this lets the date get folded
  // back into the price text on import instead of just being dropped).
  if (/(purchase|sale|sold).*date|date.*(purchase|sale|sold)/.test(h)) return "lastPurchaseDateHint";
  if (/(last|past|prior|known).*(purchase|bought|paid|sale\s*(amount|price))|purchase.*price/.test(h)) return "lastKnownPurchasePrice";
  // Equity is a sharper "how well-capitalized / how liquid is this buyer"
  // signal than raw estimated value alone (100% equity means free and
  // clear -- a stronger cash-buyer signal than a high value with a big
  // mortgage against it), so fold it in as a suffix on Estimated Value
  // rather than just discarding it. Checked before the plain "estimated
  // value" rule below so "Estimated Equity Percent" doesn't get claimed by
  // it instead (both contain "estimated").
  if (/equity.*percent|percent.*equity/.test(h)) return "equityHint";
  // NOTE: this is the value of the *one property* in this row, not the
  // buyer's whole portfolio -- skip-trace exports like Propwire only ever
  // report on a single property even though the underlying owner may hold
  // several. There's deliberately no per-row mapping for the buyer's actual
  // Portfolio Value; Propwire doesn't export that at all, so it's entered
  // once for the whole batch instead (see the Portfolio Value For This
  // Batch box on the import screen).
  if (/estimated\s*value|market\s*value/.test(h)) return "estimatedPropertyValue";
  // How long the owner has held this one property -- a long hold on vacant
  // land often signals an inherited or otherwise low-priority parcel,
  // useful for dispositions outreach. Checked before the generic "county"
  // rule can't apply here anyway, but kept in this general area alongside
  // the other single-property signals above.
  if (/ownership.*length|length.*ownership|months?\s*owned|owned.*months?/.test(h)) return "ownershipLengthMonths";
  if (/property\s*url|listing\s*url/.test(h)) return "propertyUrl";
  if (/price.*(min|low)|(min|low).*price/.test(h)) return "priceRangeMin";
  if (/price.*(max|high)|(max|high).*price/.test(h)) return "priceRangeMax";
  if (/name|buyer|llc|company|contact/.test(h)) return "buyerName";
  return "";
}

let csvRows = [];
let csvHeaders = [];

document.getElementById("csv-file-input").addEventListener("change", function (e) {
  const file = e.target.files[0];
  const errorEl = document.getElementById("csv-parse-error");
  errorEl.classList.remove("show");
  document.getElementById("csv-import-result").textContent = "";
  document.getElementById("csv-import-error").classList.remove("show");
  // A new file means a new batch -- don't silently carry over a portfolio
  // value range typed in for a previous, unrelated upload.
  document.getElementById("csv-portfolio-min-input").value = "";
  document.getElementById("csv-portfolio-max-input").value = "";
  if (!file) return;
  const reader = new FileReader();
  reader.onload = function () {
    const parsed = parseCsvText(String(reader.result || ""));
    if (parsed.length === 0) {
      errorEl.textContent = "Couldn't find any rows in that file.";
      errorEl.classList.add("show");
      return;
    }
    const hasHeader = document.getElementById("csv-has-header").checked;
    csvHeaders = hasHeader ? parsed[0] : parsed[0].map(function (_, i) { return "Column " + (i + 1); });
    csvRows = hasHeader ? parsed.slice(1) : parsed;
    if (csvRows.length === 0) {
      errorEl.textContent = "That file only has a header row — no buyer rows to import.";
      errorEl.classList.add("show");
      return;
    }
    renderCsvMapping();
  };
  reader.onerror = function () {
    errorEl.textContent = "Could not read that file.";
    errorEl.classList.add("show");
  };
  reader.readAsText(file);
});

["csv-portfolio-min-input", "csv-portfolio-max-input"].forEach(function (id) {
  document.getElementById(id).addEventListener("input", function () {
    if (!document.getElementById("csv-mapping-section").hidden) renderCsvPreview();
  });
});

document.getElementById("csv-has-header").addEventListener("change", function () {
  const fileInput = document.getElementById("csv-file-input");
  if (fileInput.files[0]) fileInput.dispatchEvent(new Event("change"));
});

function renderCsvMapping() {
  document.getElementById("csv-mapping-section").hidden = false;
  const tbody = document.querySelector("#csv-mapping-table tbody");
  tbody.innerHTML = csvHeaders.map(function (header, colIndex) {
    const guess = guessCsvField(header);
    const sample = (csvRows[0] && csvRows[0][colIndex]) || "";
    return '<tr>' +
      '<td>' + esc(header) + '</td>' +
      '<td class="small-muted">' + esc(sample) + '</td>' +
      '<td><select class="csv-col-map" data-col="' + colIndex + '">' +
        CSV_FIELD_OPTIONS.map(function (opt) { return '<option value="' + opt.value + '"' + (opt.value === guess ? " selected" : "") + '>' + esc(opt.label) + '</option>'; }).join("") +
      '</select></td>' +
      '</tr>';
  }).join("");

  Array.from(tbody.querySelectorAll(".csv-col-map")).forEach(function (select) {
    select.addEventListener("change", renderCsvPreview);
  });

  renderCsvPreview();
}

function currentCsvMapping() {
  const mapping = {}; // field -> column index
  Array.from(document.querySelectorAll(".csv-col-map")).forEach(function (select) {
    if (select.value) mapping[select.value] = Number(select.getAttribute("data-col"));
  });
  return mapping;
}

function normalizePhoneType(raw) {
  const r = String(raw || "").toLowerCase();
  return r === "mobile" ? "Mobile" : r === "landline" ? "Landline" : (raw || "");
}

// Skip-trace exports (Propwire and similar) tend to dump dollar figures as
// raw decimals like "21200000.000000000" -- turns that into "$21,200,000"
// for anything that's purely numeric, and leaves anything already
// formatted (or not a number at all) alone.
function formatMoneyish(raw) {
  const trimmed = String(raw || "").trim();
  if (!trimmed) return "";
  if (!/^-?\d+(\.\d+)?$/.test(trimmed)) return trimmed;
  return "$" + Math.round(Number(trimmed)).toLocaleString();
}

// Same idea as formatMoneyish but for a raw decimal percent like
// "100.000000000" -- rounds to "100%".
function formatPercentish(raw) {
  const trimmed = String(raw || "").trim();
  if (!trimmed) return "";
  if (!/^-?\d+(\.\d+)?%?$/.test(trimmed)) return trimmed;
  return Math.round(Number(trimmed.replace("%", ""))) + "%";
}

// Same idea as formatMoneyish/formatPercentish but with no unit -- rounds a
// raw decimal like "237.000000000" down to a clean integer string "237",
// leaving anything non-numeric untouched. Used for Ownership Length
// (months), stored as a plain number so it stays filterable rather than
// baked into a formatted sentence.
function formatWholeNumber(raw) {
  const trimmed = String(raw || "").trim();
  if (!trimmed) return "";
  if (!/^-?\d+(\.\d+)?$/.test(trimmed)) return trimmed;
  return String(Math.round(Number(trimmed)));
}

// Same idea as formatMoneyish, but also strips "$" and "," first since this
// one reads an admin's own typed-in number (e.g. "500,000" or "$500000"),
// not a raw skip-trace decimal.
function formatAdminMoney(raw) {
  const trimmed = String(raw || "").trim();
  if (!trimmed) return "";
  const cleaned = trimmed.replace(/[$,]/g, "");
  if (!/^\d+(\.\d+)?$/.test(cleaned)) return trimmed;
  return "$" + Math.round(Number(cleaned)).toLocaleString();
}

// Propwire (and similar) let you filter a search by portfolio/estimated
// value, but don't export that value in the CSV -- so there's no per-row
// column to map. This reads the admin's own manually-entered range for the
// whole batch, to use as a fallback wherever a row doesn't already have a
// real per-row Portfolio Value.
function csvPortfolioOverrideValue() {
  const minEl = document.getElementById("csv-portfolio-min-input");
  const maxEl = document.getElementById("csv-portfolio-max-input");
  const min = formatAdminMoney(minEl ? minEl.value : "");
  const max = formatAdminMoney(maxEl ? maxEl.value : "");
  if (min && max) return min + " – " + max;
  if (min) return min + "+";
  if (max) return "Up to " + max;
  return "";
}

// A skip-trace/MLS "Property Type" column ("Multi-Family 5+ Units",
// "Single Family Residence") won't literally match this app's own Asset
// Category vocabulary ("Multifamily (4+ Units)", "Single Family") --
// buyer-matching against a deal's Asset Category is exact-after-
// normalizing-case/whitespace, not fuzzy, so an unmapped value would just
// silently never match anything. Translates the common phrasings; anything
// not recognized (including a genuinely new category name) passes through
// unchanged rather than being dropped, so it's still visible for admin to
// fix or add as its own category.
const ASSET_CATEGORY_ALIASES = [
  { pattern: /single\s*family/i, value: "Single Family" },
  { pattern: /condo|townhouse|town\s*home/i, value: "Condominium / Townhouse" },
  { pattern: /multi.?family.*(5\+|five|5\s*or\s*more)|5\+.*unit/i, value: "Multifamily (4+ Units)" },
  { pattern: /multi.?family.*(2-4|two.*four)|duplex|triplex|fourplex/i, value: "Multifamily (1-4 Units)" },
  { pattern: /vacant\s*land|^land$/i, value: "Residential Vacant Land" },
  { pattern: /commercial/i, value: "Commercial" }
];
function normalizeAssetCategoryValue(raw) {
  const trimmed = String(raw || "").trim();
  if (!trimmed) return "";
  return trimmed.split(",").map(function (part) {
    const p = part.trim();
    const alias = ASSET_CATEGORY_ALIASES.find(function (a) { return a.pattern.test(p); });
    return alias ? alias.value : p;
  }).join(", ");
}

function mappedCsvRows() {
  const mapping = currentCsvMapping();
  return csvRows
    .filter(function (row) { return row.some(function (cell) { return String(cell || "").trim() !== ""; }); })
    .map(function (row) {
      const get = function (field) { return mapping[field] !== undefined ? String(row[mapping[field]] || "").trim() : ""; };
      // "Last Known Purchase Price" is one free-text field, but a
      // skip-trace export often splits the amount and the date into two
      // columns -- fold the date back in as "$X (date)" (same shape as the
      // field's own placeholder example) instead of losing it.
      const purchasePrice = formatMoneyish(get("lastKnownPurchasePrice"));
      const purchaseDateHint = get("lastPurchaseDateHint");
      // Many skip-trace exports (e.g. Propwire on vacant land) populate the
      // sale date but leave the sale amount blank. Falling back to a bare
      // date here would read as a price in this $-labeled column, so make
      // the "no amount" case explicit instead.
      const lastKnownPurchasePrice = purchasePrice && purchaseDateHint ? purchasePrice + " (" + purchaseDateHint + ")" :
        purchasePrice ? purchasePrice :
        purchaseDateHint ? "Unknown price (sold " + purchaseDateHint + ")" : "";
      // Same fold-in pattern as the purchase price/date above -- equity is
      // a stronger "how liquid is this buyer" signal than raw value alone,
      // so it rides along as "$X (Y% equity)" instead of needing its own
      // separate field. This is the value of the one property in this row
      // (see the CSV_FIELD_OPTIONS note), not the buyer's whole portfolio.
      const estimatedBase = formatMoneyish(get("estimatedPropertyValue"));
      const equityHint = formatPercentish(get("equityHint"));
      const estimatedPropertyValue = estimatedBase && equityHint ? estimatedBase + " (" + equityHint + " equity)" : (estimatedBase || (equityHint ? equityHint + " equity" : ""));
      // Portfolio Value has no per-row CSV source at all -- Propwire and
      // similar tools let you filter a search by it but never export it, so
      // this is always the admin's own manually-entered batch-wide range.
      const portfolioValue = csvPortfolioOverrideValue();
      return {
        buyerName: get("buyerName"), phone: get("phone"), phoneType: normalizePhoneType(get("phoneType")),
        phone2: get("phone2"), phone2Type: normalizePhoneType(get("phone2Type")),
        phone3: get("phone3"), phone3Type: normalizePhoneType(get("phone3Type")),
        city: get("city"), state: get("state"), zip: get("zip"), county: get("county"), email: get("email"),
        assetCategories: normalizeAssetCategoryValue(get("assetCategories")), lastKnownPurchasePrice: lastKnownPurchasePrice,
        estimatedPropertyValue: estimatedPropertyValue,
        portfolioValue: portfolioValue,
        ownershipLengthMonths: formatWholeNumber(get("ownershipLengthMonths")),
        propertyUrl: get("propertyUrl"),
        priceRangeMin: get("priceRangeMin"), priceRangeMax: get("priceRangeMax")
      };
    });
}

// Display-only: "237" months -> "19 yrs". Kept separate from the stored
// raw number (formatWholeNumber above) so the sheet/filter always works off
// the exact figure and this rounding is only ever cosmetic.
function formatOwnershipLengthLabel(monthsRaw) {
  const months = Number(monthsRaw);
  if (!monthsRaw || isNaN(months)) return "";
  const years = Math.floor(months / 12);
  return years >= 1 ? years + (years === 1 ? " yr" : " yrs") : Math.round(months) + " mo";
}

function renderCsvPreview() {
  const rows = mappedCsvRows();
  const tbody = document.querySelector("#csv-preview-table tbody");
  tbody.innerHTML = rows.slice(0, 5).map(function (r) {
    return '<tr>' +
      '<td>' + esc(r.buyerName) + '</td>' + '<td>' + esc(r.phone) + '</td>' + '<td>' + esc(r.phoneType) + '</td>' +
      '<td>' + esc(r.phone2) + (r.phone2 && r.phone2Type ? ' (' + esc(r.phone2Type) + ')' : '') + '</td>' +
      '<td>' + esc(r.phone3) + (r.phone3 && r.phone3Type ? ' (' + esc(r.phone3Type) + ')' : '') + '</td>' +
      '<td>' + esc(r.city) + '</td>' + '<td>' + esc(r.state) + '</td>' + '<td>' + esc(r.zip) + '</td>' +
      '<td>' + esc(r.county) + '</td>' + '<td>' + esc(r.email) + '</td>' + '<td>' + esc(r.assetCategories) + '</td>' +
      '<td>' + esc(r.lastKnownPurchasePrice) + '</td>' +
      '<td>' + esc(r.estimatedPropertyValue) + '</td>' +
      '<td>' + esc(r.portfolioValue) + '</td>' +
      '<td>' + esc(formatOwnershipLengthLabel(r.ownershipLengthMonths)) + '</td>' +
      '<td>' + [r.priceRangeMin, r.priceRangeMax].filter(Boolean).join(" – ") + '</td>' +
      '</tr>';
  }).join("");
  const missingBuyerNameOrPhone = rows.filter(function (r) { return !r.buyerName || !r.phone; }).length;
  const withPropertyUrl = rows.filter(function (r) { return r.propertyUrl; }).length;
  document.getElementById("csv-preview-note").textContent =
    "Showing " + Math.min(5, rows.length) + " of " + rows.length + " row(s)." +
    (missingBuyerNameOrPhone > 0 ? " " + missingBuyerNameOrPhone + " row(s) are missing a Buyer Name or Phone and will be skipped — make sure those are mapped correctly above." : "") +
    (withPropertyUrl > 0 ? " " + withPropertyUrl + " row(s) include a source Property URL that will be saved (not shown in this preview)." : "");
}

// Tracks whichever buyer leads came from the most recent import (CSV or
// paste) so the Filter & Mass-Select bar can offer a "just show what I
// uploaded" view -- otherwise a fresh batch gets lost in however many
// leads were already in the sheet, making it tedious to select just the
// new ones for a deal.
let lastImportedBuyerLeadIds = null;

function markLastImportedBuyerLeads(ids, count, importedAt) {
  lastImportedBuyerLeadIds = new Set(ids || []);
  const row = document.getElementById("buyerleads-lastupload-row");
  const label = document.getElementById("buyerleads-lastupload-label");
  const checkbox = document.getElementById("buyerleads-filter-lastupload");
  if (lastImportedBuyerLeadIds.size === 0) { row.hidden = true; return; }
  // Exact timestamp (not just "the last one"), since it's the same value
  // stored as each lead's own CreatedAt -- with the Uploaded column and the
  // newest/oldest sort, this is what actually lets a dead deal's timeframe
  // get matched back to whichever upload batch the buyers for it came from.
  label.textContent = "Show only the " + count + " lead(s) uploaded " + (importedAt ? formatDate(importedAt) : "just now");
  row.hidden = false;
  checkbox.checked = true;
}

// Rows that duplicated an existing lead by phone/email AND had at least
// one field the existing lead didn't already have a value for -- held
// back from adminImportBuyerLeads for review instead of being written
// automatically, per the "ask before adding, never silently overwrite"
// rule. Field-name -> value pairs on each entry are always a fill-in-the-
// blank operation (see BUYER_LEAD_ENRICHABLE_FIELDS server-side), never a
// conflicting overwrite of something that already has a value.
let pendingMergesCache = [];

function renderMergeReview(pendingMerges) {
  pendingMergesCache = pendingMerges || [];
  const card = document.getElementById("csv-merge-review-card");
  document.getElementById("csv-merge-review-result").textContent = "";
  if (pendingMergesCache.length === 0) { card.hidden = true; return; }
  card.hidden = false;
  document.getElementById("csv-merge-review-list").innerHTML = pendingMergesCache.map(function (m, i) {
    const fieldSummary = Object.keys(m.fields).map(function (f) { return f + ": " + m.fields[f]; }).join(", ");
    return '<div class="item-row">' +
      '<label class="checkbox-row" style="margin:0;"><input type="checkbox" class="csv-merge-item-checkbox" data-index="' + i + '" checked> ' +
        '<strong>' + esc(m.existingName) + '</strong> (' + esc(m.existingPhone) + ') &mdash; matched your upload row for "' + esc(m.newBuyerName) + '"</label>' +
      '<div class="small-muted" style="margin-left:24px; margin-top:2px;">New: ' + esc(fieldSummary) + '</div>' +
      '</div>';
  }).join("");
}

document.getElementById("csv-merge-dismiss-btn").addEventListener("click", function () {
  renderMergeReview([]);
});

document.getElementById("csv-merge-apply-btn").addEventListener("click", async function () {
  const btn = this;
  const checked = Array.from(document.querySelectorAll(".csv-merge-item-checkbox:checked")).map(function (cb) { return pendingMergesCache[Number(cb.getAttribute("data-index"))]; });
  const resultEl = document.getElementById("csv-merge-review-result");
  if (checked.length === 0) { renderMergeReview([]); return; }
  if (btn.disabled) return;
  btn.disabled = true;
  const res = await api("importBuyerLeads", { confirmMerges: checked.map(function (m) { return { buyerLeadId: m.buyerLeadId, fields: m.fields }; }) });
  btn.disabled = false;
  if (!res.ok) { resultEl.textContent = res.error || "Could not add that data."; showToast(res.error || "Could not add that data.", true); return; }
  renderMergeReview([]);
  await loadBuyerLeadsAdmin();
  showToast("Added new data to " + res.mergedCount + " existing lead(s).");
});

document.getElementById("csv-import-btn").addEventListener("click", async function () {
  const btn = this;
  const errorEl = document.getElementById("csv-import-error");
  const resultEl = document.getElementById("csv-import-result");
  errorEl.classList.remove("show");
  resultEl.textContent = "";
  const mapping = currentCsvMapping();
  if (mapping.buyerName === undefined || mapping.phone === undefined) {
    errorEl.textContent = "At least one column must be mapped to Buyer / LLC Name and one to Phone.";
    errorEl.classList.add("show");
    return;
  }
  const rows = mappedCsvRows().filter(function (r) { return r.buyerName && r.phone; });
  if (rows.length === 0) {
    errorEl.textContent = "No rows have both a Buyer Name and a Phone — nothing to import.";
    errorEl.classList.add("show");
    return;
  }
  if (btn.disabled) return;
  btn.disabled = true;
  const dealIds = checkedDealCheckboxIds("csv-dealid-input");
  const dealTypes = Array.from(document.querySelectorAll(".csv-dealtypes-checkbox:checked")).map(function (cb) { return cb.value; });
  const res = await api("importBuyerLeads", { rows: rows, dealIds: dealIds, dealTypes: dealTypes });
  btn.disabled = false;
  if (!res.ok) {
    errorEl.textContent = res.error || "Import failed.";
    errorEl.classList.add("show");
    showToast(res.error || "Import failed.", true);
    return;
  }
  resultEl.textContent = "Imported " + res.imported + " buyer(s)." +
    (res.skippedDuplicates ? " Skipped " + res.skippedDuplicates + " duplicate(s) with nothing new to add." : "") +
    (res.pendingMerges && res.pendingMerges.length > 0 ? " " + res.pendingMerges.length + " duplicate(s) below have new data — review them." : "");
  document.getElementById("csv-file-input").value = "";
  csvRows = []; csvHeaders = [];
  clearDealCheckboxList("csv-dealid-input");
  Array.from(document.querySelectorAll(".csv-dealtypes-checkbox:checked")).forEach(function (cb) { cb.checked = false; });
  markLastImportedBuyerLeads(res.importedIds, res.imported, res.importedAt);
  renderMergeReview(res.pendingMerges);
  await loadBuyerLeadsAdmin();
  showToast("Imported " + res.imported + " buyer(s).");
});

document.getElementById("buyerleads-import-btn").addEventListener("click", async function () {
  const btn = this;
  const text = document.getElementById("buyerleads-import-text").value;
  const errorEl = document.getElementById("buyerleads-import-error");
  const resultEl = document.getElementById("buyerleads-import-result");
  errorEl.classList.remove("show");
  resultEl.textContent = "";
  if (!text.trim()) {
    errorEl.textContent = "Paste at least one row first.";
    errorEl.classList.add("show");
    return;
  }
  if (btn.disabled) return;
  btn.disabled = true;
  const dealIds = checkedDealCheckboxIds("buyerleads-import-dealid-input");
  const dealTypes = Array.from(document.querySelectorAll(".buyerleads-import-dealtypes-checkbox:checked")).map(function (cb) { return cb.value; });
  const res = await api("importBuyerLeads", { pasteText: text, dealIds: dealIds, dealTypes: dealTypes });
  btn.disabled = false;
  if (!res.ok) {
    errorEl.textContent = res.error || "Import failed.";
    errorEl.classList.add("show");
    showToast(res.error || "Import failed.", true);
    return;
  }
  resultEl.textContent = "Imported " + res.imported + " buyer(s)." +
    (res.skippedDuplicates ? " Skipped " + res.skippedDuplicates + " duplicate(s) with nothing new to add." : "") +
    (res.pendingMerges && res.pendingMerges.length > 0 ? " " + res.pendingMerges.length + " duplicate(s) below have new data — review them." : "");
  document.getElementById("buyerleads-import-text").value = "";
  Array.from(document.querySelectorAll(".buyerleads-import-dealtypes-checkbox:checked")).forEach(function (cb) { cb.checked = false; });
  clearDealCheckboxList("buyerleads-import-dealid-input");
  markLastImportedBuyerLeads(res.importedIds, res.imported, res.importedAt);
  renderMergeReview(res.pendingMerges);
  await loadBuyerLeadsAdmin();
  showToast("Imported " + res.imported + " buyer(s).");
});

document.getElementById("bulk-give-btn").addEventListener("click", async function () {
  const btn = this;
  const resultEl = document.getElementById("bulk-give-result");
  const dealId = document.getElementById("bulk-give-deal-select").value;
  const username = document.getElementById("bulk-give-rep-select").value;
  const count = document.getElementById("bulk-give-count").value;
  if (!dealId || !username || !count) { resultEl.textContent = "Pick a deal, a team member, and a count."; return; }
  if (btn.disabled) return;
  btn.disabled = true;
  const res = await api("adminGiveBuyerLeadsBulk", {
    dealId: dealId, username: username, count: count,
    city: document.getElementById("bulk-give-city").value.trim(),
    state: document.getElementById("bulk-give-state").value.trim(),
    zip: document.getElementById("bulk-give-zip").value.trim()
  });
  btn.disabled = false;
  if (!res.ok) { resultEl.textContent = res.error || "Could not give leads."; showToast(res.error || "Could not give leads.", true); return; }
  resultEl.textContent = "Gave " + res.givenCount + " lead(s) for this deal. " + res.remainingInPool + " still unpitched for it matching that filter.";
  await loadBuyerLeadsAdmin();
  showToast("Gave " + res.givenCount + " lead(s).");
});

async function loadAutoFeedSettings() {
  const res = await api("adminGetAutoFeedSettings", {});
  if (!res.ok) return;
  document.getElementById("autofeed-enabled-input").checked = res.enabled;
  document.getElementById("autofeed-batchsize-input").value = res.batchSize;
}

// Powers both the admin "Bulk Add Buyers From Purchase Criteria (AI)"
// tool and the rep-facing equivalent on My Buyer List -- same paste/
// analyze/review/save flow, just pointed at different API actions and
// (for the rep version) saving private to that rep instead of the
// shared pool. cfg: { inputId, analyzeBtnId, errId, reviewId, saveBtnId,
// saveResultId, analyzeAction, saveAction, afterSave }.
function wireBulkCriteriaTool(cfg) {
  document.getElementById(cfg.analyzeBtnId).addEventListener("click", async function () {
    const btn = this;
    const errEl = document.getElementById(cfg.errId);
    const reviewEl = document.getElementById(cfg.reviewId);
    const blob = document.getElementById(cfg.inputId).value.trim();
    errEl.classList.remove("show");
    if (!blob) { errEl.textContent = "Paste some text first."; errEl.classList.add("show"); return; }
    if (btn.disabled) return;
    btn.disabled = true;
    btn.textContent = "Analyzing…";
    reviewEl.innerHTML = "";
    const res = await api(cfg.analyzeAction, { blob: blob });
    btn.disabled = false;
    btn.textContent = "Analyze With AI";
    if (!res.ok) { errEl.textContent = res.error || "Could not analyze that text."; errEl.classList.add("show"); return; }
    if (!res.buyers || res.buyers.length === 0) {
      reviewEl.innerHTML = '<p class="small-muted">Nothing that looked like a buyer contact was found in that text.</p>';
      return;
    }
    renderBulkCriteriaReview(cfg, res.buyers);
  });
}

// Editable review before anything saves -- AI segmentation of a messy
// paste (like several buyers separated by "***") can misread a name or
// miss a phone number, so this is a real edit pass, not just a confirm
// dialog. Each buyer's full parsed object travels along in a data
// attribute (JSON) so Save All doesn't need to re-derive it from the
// visible fields alone.
function renderBulkCriteriaReview(cfg, buyers) {
  const reviewEl = document.getElementById(cfg.reviewId);
  reviewEl.innerHTML =
    '<p class="small-muted">Review before saving — nothing below is in the system yet. Fix any name/email/phone AI got wrong, remove any row that\'s not really a buyer, then Save All.</p>' +
    buyers.map(function (b, i) {
      return '<div class="item-row bulk-criteria-row" data-index="' + i + '" data-parsed=\'' + esc(JSON.stringify(b)) + '\'>' +
        '<div class="row3">' +
        '<div><label class="field-label">Name</label><input type="text" class="bulk-criteria-name" value="' + esc(b.name || "") + '"></div>' +
        '<div><label class="field-label">Email</label><input type="text" class="bulk-criteria-email" value="' + esc(b.email || "") + '"></div>' +
        '<div><label class="field-label">Phone</label><input type="text" class="bulk-criteria-phone" value="' + esc(b.phone || "") + '"></div>' +
        '</div>' +
        '<label class="field-label">Website</label>' +
        '<input type="text" class="bulk-criteria-website" value="' + esc(b.website || "") + '" placeholder="https://...">' +
        '<p class="small-muted" style="margin-top:6px;"><strong>' + (b.specificity === "vague" ? "Vague" : "Specific") + '.</strong> ' + esc(b.summary || "") + '</p>' +
        parsedCriteriaDetailListHtml(b) +
        '<details style="margin-top:6px;"><summary class="small-muted" style="cursor:pointer;">Original text AI read</summary><p class="small-muted">' + esc(b.raw_criteria || "") + '</p></details>' +
        '<button class="link-btn bulk-criteria-remove-btn" data-index="' + i + '">Remove this one</button>' +
        '</div>';
    }).join("") +
    '<div class="nav-row" style="justify-content:flex-end; margin-top:10px;">' +
      '<button class="btn primary" id="' + cfg.saveBtnId + '">Save All</button>' +
    '</div>' +
    '<div id="' + cfg.saveResultId + '" class="small-muted"></div>';

  Array.from(reviewEl.querySelectorAll(".bulk-criteria-remove-btn")).forEach(function (removeBtn) {
    removeBtn.addEventListener("click", function () {
      removeBtn.closest(".bulk-criteria-row").remove();
    });
  });

  document.getElementById(cfg.saveBtnId).addEventListener("click", async function () {
    const saveBtn = this;
    const resultEl = document.getElementById(cfg.saveResultId);
    if (saveBtn.disabled) return;
    const rows = Array.from(reviewEl.querySelectorAll(".bulk-criteria-row"));
    if (rows.length === 0) { resultEl.textContent = "Nothing left to save."; return; }
    const entries = rows.map(function (row) {
      const parsed = JSON.parse(row.getAttribute("data-parsed"));
      parsed.name = row.querySelector(".bulk-criteria-name").value.trim();
      parsed.email = row.querySelector(".bulk-criteria-email").value.trim();
      parsed.phone = row.querySelector(".bulk-criteria-phone").value.trim();
      parsed.website = row.querySelector(".bulk-criteria-website").value.trim();
      return parsed;
    });
    saveBtn.disabled = true;
    resultEl.textContent = "Saving…";
    const res = await api(cfg.saveAction, { entries: entries });
    saveBtn.disabled = false;
    if (!res.ok) { resultEl.textContent = res.error || "Could not save."; showToast(res.error || "Could not save.", true); return; }
    document.getElementById(cfg.inputId).value = "";
    showToast(res.count + " buyer" + (res.count === 1 ? "" : "s") + " added.");
    // Confirms exactly what's now in the system for each buyer -- not just
    // a count -- so the user doesn't have to reopen every one individually
    // to check a multi-tier spec (like Morgan Development Co's) actually
    // saved the way it looked in the review step above.
    reviewEl.innerHTML = '<p><strong>Exact Specific Info Saved and summarized as following:</strong></p>' +
      (res.saved || []).map(function (s) {
        return '<div class="item-row">' +
          '<strong>' + esc(s.name) + '</strong>' +
          (s.phone ? ' &middot; ' + esc(s.phone) : "") + (s.email ? ' &middot; ' + esc(s.email) : "") + (s.website ? ' &middot; ' + esc(s.website) : "") +
          parsedCriteriaDetailListHtml(s.parsed) +
          '</div>';
      }).join("");
    if (cfg.afterSave) await cfg.afterSave();
  });
}

wireBulkCriteriaTool({
  inputId: "bulk-criteria-input", analyzeBtnId: "bulk-criteria-analyze-btn", errId: "bulk-criteria-error",
  reviewId: "bulk-criteria-review", saveBtnId: "bulk-criteria-save-btn", saveResultId: "bulk-criteria-save-result",
  analyzeAction: "adminBulkAnalyzeBuyerCriteria", saveAction: "adminSaveBulkBuyerCriteria",
  afterSave: loadBuyerLeadsAdmin
});

wireBulkCriteriaTool({
  inputId: "rep-bulk-criteria-input", analyzeBtnId: "rep-bulk-criteria-analyze-btn", errId: "rep-bulk-criteria-error",
  reviewId: "rep-bulk-criteria-review", saveBtnId: "rep-bulk-criteria-save-btn", saveResultId: "rep-bulk-criteria-save-result",
  analyzeAction: "repBulkAnalyzeBuyerCriteria", saveAction: "repSaveBulkBuyerCriteria",
  afterSave: loadMyBuyerLeads
});

document.getElementById("autofeed-save-btn").addEventListener("click", async function () {
  const btn = this;
  const resultEl = document.getElementById("autofeed-result");
  btn.disabled = true;
  await api("adminSetAutoFeed", {
    enabled: document.getElementById("autofeed-enabled-input").checked,
    batchSize: document.getElementById("autofeed-batchsize-input").value
  });
  btn.disabled = false;
  resultEl.textContent = "Settings saved.";
  showToast("Auto-feed settings saved.");
});

document.getElementById("autofeed-run-btn").addEventListener("click", async function () {
  const btn = this;
  const resultEl = document.getElementById("autofeed-result");
  if (btn.disabled) return;
  btn.disabled = true;
  resultEl.textContent = "Running…";
  const res = await api("adminRunAutoFeedNow", {});
  btn.disabled = false;
  if (!res.ok) { resultEl.textContent = res.error || "Could not run auto-feed."; showToast(res.error || "Could not run auto-feed.", true); return; }
  if (res.reason) { resultEl.textContent = res.reason; showToast(res.reason); return; }
  resultEl.textContent = res.fed.length === 0
    ? "Nobody needed more leads right now."
    : res.fed.map(function (f) { return f.name + " (" + f.dealAddress + "): +" + f.count; }).join(", ");
  showToast(res.fed.length === 0 ? "Auto-feed ran — nobody needed more leads." : "Auto-feed ran.");
  await loadBuyerLeadsAdmin();
});

document.getElementById("beehiiv-digest-run-btn").addEventListener("click", async function () {
  const btn = this;
  const resultEl = document.getElementById("beehiiv-digest-result");
  if (btn.disabled) return;
  btn.disabled = true;
  resultEl.textContent = "Creating draft in beehiiv…";
  const res = await api("adminSendWeeklyDigestNow", {});
  btn.disabled = false;
  if (!res.ok) { resultEl.textContent = res.error || "Could not create the draft."; showToast(res.error || "Could not create the draft.", true); return; }
  resultEl.innerHTML = res.beehiivDraftUrl
    ? 'Draft created — <a href="' + res.beehiivDraftUrl + '" target="_blank" rel="noopener">open it in beehiiv</a>.'
    : "Draft created — check the Posts tab in beehiiv.";
  showToast("Weekly digest draft created in beehiiv.");
});

document.getElementById("new-deals-digest-run-btn").addEventListener("click", async function () {
  const btn = this;
  const resultEl = document.getElementById("new-deals-digest-result");
  if (btn.disabled) return;
  btn.disabled = true;
  resultEl.textContent = "Creating draft in beehiiv…";
  const res = await api("adminSendNewDealsDigestNow", {});
  btn.disabled = false;
  if (!res.ok) { resultEl.textContent = res.error || "Could not create the draft."; showToast(res.error || "Could not create the draft.", true); return; }
  resultEl.innerHTML = res.beehiivDraftUrl
    ? (res.dealCount + " deal(s) — Draft created — <a href=\"" + res.beehiivDraftUrl + "\" target=\"_blank\" rel=\"noopener\">open it in beehiiv</a>.")
    : (res.dealCount + " deal(s) — Draft created — check the Posts tab in beehiiv.");
  showToast("New deals digest draft created in beehiiv.");
});

document.getElementById("deepseek-balance-check-btn").addEventListener("click", async function () {
  const btn = this;
  const resultEl = document.getElementById("deepseek-balance-result");
  if (btn.disabled) return;
  btn.disabled = true;
  resultEl.textContent = "Checking…";
  const res = await api("adminCheckDeepSeekBalanceNow", {});
  btn.disabled = false;
  if (!res.ok) { resultEl.textContent = res.error || "Could not check balance."; showToast(res.error || "Could not check balance.", true); return; }
  const b = res.balance;
  resultEl.textContent = b.currency + " " + b.totalBalance.toFixed(2) +
    (b.isAvailable ? " available." : " — too low to run AI features. Top up at platform.deepseek.com.");
});

// Debounces a typed-input handler so a fast typist doesn't fire a server
// round trip on every keystroke -- waits for a short pause before actually
// reloading. Dropdowns/checkboxes below don't use this since a "change"
// event already only fires once per deliberate pick.
function debounce(fn, delayMs) {
  let timer = null;
  return function () {
    clearTimeout(timer);
    timer = setTimeout(fn, delayMs);
  };
}

const buyerLeadsReloadDebounced = debounce(function () { buyerLeadsCurrentPage = 1; loadBuyerLeadsAdmin(); }, 350);
function buyerLeadsReloadNow() { buyerLeadsCurrentPage = 1; loadBuyerLeadsAdmin(); }

document.getElementById("buyerleads-search").addEventListener("input", buyerLeadsReloadDebounced);
document.getElementById("buyerleads-filter-category").addEventListener("change", buyerLeadsReloadNow);
document.getElementById("buyerleads-filter-state").addEventListener("input", buyerLeadsReloadDebounced);
document.getElementById("buyerleads-filter-cities").addEventListener("input", buyerLeadsReloadDebounced);
document.getElementById("buyerleads-filter-exclude-cities").addEventListener("input", buyerLeadsReloadDebounced);
document.getElementById("buyerleads-filter-lastupload").addEventListener("change", buyerLeadsReloadNow);
document.getElementById("buyerleads-filter-pendingdeal").addEventListener("change", buyerLeadsReloadNow);
document.getElementById("buyerleads-sort").addEventListener("change", buyerLeadsReloadNow);
document.getElementById("buyerleads-filter-ownertype").addEventListener("change", buyerLeadsReloadNow);
document.getElementById("buyerleads-filter-minequity").addEventListener("input", buyerLeadsReloadDebounced);
document.getElementById("buyerleads-filter-minheldyears").addEventListener("input", buyerLeadsReloadDebounced);
document.getElementById("buyerleads-filter-hideduplicates").addEventListener("change", buyerLeadsReloadNow);
document.getElementById("buyerleads-filter-tag").addEventListener("change", buyerLeadsReloadNow);
document.getElementById("buyerleads-page-size").addEventListener("change", buyerLeadsReloadNow);

// Reads every filter control into the shape adminGetBuyerLeads/
// adminGetBuyerLeadIdsForFilters expect -- the single source of truth for
// "what does the admin Buyer Leads table currently have set," used by the
// main load, "Select First N (Filtered)," and nothing else needs it since
// "Select All On This Page" only touches what's already rendered.
function currentBuyerLeadsFilters() {
  const lastUploadOnly = !document.getElementById("buyerleads-lastupload-row").hidden &&
    document.getElementById("buyerleads-filter-lastupload").checked;
  return {
    q: document.getElementById("buyerleads-search").value.trim(),
    category: document.getElementById("buyerleads-filter-category").value,
    state: document.getElementById("buyerleads-filter-state").value.trim(),
    cities: document.getElementById("buyerleads-filter-cities").value,
    excludeCities: document.getElementById("buyerleads-filter-exclude-cities").value,
    pendingDeal: document.getElementById("buyerleads-filter-pendingdeal").value,
    ownerType: document.getElementById("buyerleads-filter-ownertype").value,
    minEquity: document.getElementById("buyerleads-filter-minequity").value.trim(),
    minHeldYears: document.getElementById("buyerleads-filter-minheldyears").value.trim(),
    hideDuplicates: document.getElementById("buyerleads-filter-hideduplicates").checked,
    tag: document.getElementById("buyerleads-filter-tag").value,
    onlyIds: lastUploadOnly && lastImportedBuyerLeadIds ? Array.from(lastImportedBuyerLeadIds) : undefined
  };
}

let buyerLeadsCurrentPage = 1;
let buyerLeadsTotalCount = 0;
let buyerLeadsSelectedIds = new Set();

function buyerLeadsPageSize() {
  return Number(document.getElementById("buyerleads-page-size").value) || 50;
}

// A skip-trace/company-owned property is often held by a more active,
// sophisticated investor than an individual owner -- useful to filter on
// for dispositions outreach. Derived on the fly from BuyerName rather than
// stored as its own field, since the name itself is already the source of
// truth (an LLC name doesn't stop being an LLC name). Only used here for
// the "Co" badge -- the actual company/individual filtering now happens
// server-side (see Code.gs's identically-named function).
function isCompanyBuyerName(name) {
  return /\b(llc|inc|incorporated|corp|corporation|trust|lp|llp|ltd|company|co\.?|holdings|group|partners|properties|investments|capital)\b/i.test(String(name || ""));
}

// adminDeals (loaded once at admin login, see initAdminView) covers every
// deal regardless of status, so a lead tagged for a deal that's since sold
// or gone dead still shows a real label here instead of just its raw ID.
function dealLabelFor(dealId) {
  const deal = adminDeals.find(function (d) { return d.DealID === dealId; });
  if (!deal) return dealId;
  return deal.DealCode ? deal.DealCode + " — " + deal.Address : deal.Address;
}

// PendingDealID is stored comma-separated (see importBuyerLeads) since a
// buyer list can be earmarked for more than one deal at once.
function pendingDealIdList(lead) {
  return String(lead.PendingDealID || "").split(",").map(function (v) { return v.trim(); }).filter(Boolean);
}

// Fetches only the current page of leads matching whatever filters are
// currently set (see currentBuyerLeadsFilters) -- previously this loaded
// and filtered the ENTIRE buyer leads sheet in the browser on every load
// and every filter change, which got slower as the list grew (now in the
// thousands). The server does the filtering/sorting/pagination instead,
// so only ~50 rows are ever actually transferred and rendered.
async function loadBuyerLeadsAdmin() {
  const tbody = document.getElementById("buyerleads-tbody");
  tbody.innerHTML = '<tr><td colspan="14" class="small-muted" style="padding:16px; text-align:center;">Loading…</td></tr>';
  const res = await api("adminGetBuyerLeads", {
    filters: currentBuyerLeadsFilters(),
    sort: document.getElementById("buyerleads-sort").value,
    page: buyerLeadsCurrentPage,
    pageSize: buyerLeadsPageSize()
  });
  if (!res.ok) { tbody.innerHTML = ''; showToast(res.error || "Could not load buyer leads.", true); return; }
  adminBuyerLeads = res.leads;
  buyerLeadsTotalCount = res.totalCount;
  populatePendingDealFilter(res.pendingDealIds);
  renderBuyerLeadsAdmin();
}

function populatePendingDealFilter(pendingDealIds) {
  const select = document.getElementById("buyerleads-filter-pendingdeal");
  const prevValue = select.value;
  select.innerHTML = '<option value="">Any Pending Deal Tag</option>' +
    pendingDealIds.map(function (id) { return '<option value="' + esc(id) + '">' + esc(dealLabelFor(id)) + '</option>'; }).join("");
  if (pendingDealIds.indexOf(prevValue) !== -1) select.value = prevValue;
}

function renderBuyerLeadsAdmin() {
  const tbody = document.getElementById("buyerleads-tbody");
  const empty = document.getElementById("buyerleads-admin-empty");
  empty.hidden = buyerLeadsTotalCount > 0;

  const totalPages = Math.max(1, Math.ceil(buyerLeadsTotalCount / buyerLeadsPageSize()));
  document.getElementById("buyerleads-page-indicator").textContent =
    buyerLeadsTotalCount === 0 ? "No results" :
    "Page " + buyerLeadsCurrentPage + " of " + totalPages + " (" + buyerLeadsTotalCount + " total)";
  document.getElementById("buyerleads-prev-page-btn").disabled = buyerLeadsCurrentPage <= 1;
  document.getElementById("buyerleads-next-page-btn").disabled = buyerLeadsCurrentPage >= totalPages;

  tbody.innerHTML = adminBuyerLeads.map(function (l) {
    const notesPreview = l.GeneralNotes ? (l.GeneralNotes.length > 60 ? l.GeneralNotes.slice(0, 60) + "…" : l.GeneralNotes) : "";
    const isDnc = !!(l.DoNotContact === true || l.DoNotContact === "TRUE");
    const checked = buyerLeadsSelectedIds.has(l.BuyerLeadID) ? " checked" : "";
    return '<tr>' +
      '<td><input type="checkbox" class="buyerlead-select-checkbox" data-lead-id="' + esc(l.BuyerLeadID) + '"' + checked + (isDnc ? " disabled" : "") + '></td>' +
      '<td>' + esc(l.BuyerName) + (isCompanyBuyerName(l.BuyerName) ? ' <span class="status-pill status-fully-worked">Co</span>' : "") +
        (l.DuplicateOfBuyerLeadID ? ' <span class="status-pill status-onhold" title="Same phone/email as an existing lead">Possible Dup</span>' : "") +
        (isDnc ? ' <span class="status-pill status-dead-match">DNC</span>' : "") +
        (buyerStatusTagsHtml(l, false) ? '<div style="margin-top:2px;">' + buyerStatusTagsHtml(l, false) + '</div>' : "") + '</td>' +
      '<td>' + esc(l.Phone) + '</td>' +
      '<td>' + esc(l.Email || "") + '</td>' +
      '<td>' + esc(l.PhoneType || "") + '</td>' +
      '<td>' + [l.City, l.State, l.Zip, l.County ? l.County + " County" : ""].filter(Boolean).join(", ") + '</td>' +
      '<td class="small-muted">' + (l.PortfolioValue ? esc(l.PortfolioValue) : "&mdash;") + '</td>' +
      '<td class="small-muted">' + esc(l.AssetCategories || "") + '</td>' +
      '<td class="small-muted">' + esc(notesPreview) + '</td>' +
      '<td class="small-muted">' + (pendingDealIdList(l).length > 0 ? esc(pendingDealIdList(l).map(dealLabelFor).join(", ")) : "&mdash;") + (dealTypeTagsHtml(l.DealTypes) ? '<div style="margin-top:4px;">' + dealTypeTagsHtml(l.DealTypes) + '</div>' : "") + '</td>' +
      '<td class="small-muted">' + (l.CreatedAt ? formatDate(l.CreatedAt) : "&mdash;") + '</td>' +
      '<td class="small-muted">' + (l.UploadedBy ? uploaderTagHtml(l.UploadedBy) : "&mdash;") +
        (l.FirstResponsiveBy ? '<div style="margin-top:2px;">' + firstResponsiveTagHtml(l.FirstResponsiveBy) + '</div>' : "") +
        (assignedRepsTagHtml(l.AssignedReps) ? '<div style="margin-top:2px;">' + assignedRepsTagHtml(l.AssignedReps) + '</div>' : "") + '</td>' +
      '<td>' + (l.openPitches.length || "&mdash;") + '</td>' +
      '<td style="white-space:nowrap;"><button class="btn secondary small view-buyer-btn" data-lead-id="' + esc(l.BuyerLeadID) + '">View / Give</button></td>' +
      '</tr>';
  }).join("");

  Array.from(tbody.querySelectorAll(".view-buyer-btn")).forEach(function (btn) {
    btn.addEventListener("click", function () { openAdminBuyerLeadDetail(btn.getAttribute("data-lead-id")); });
  });
  Array.from(tbody.querySelectorAll(".buyerlead-select-checkbox")).forEach(function (cb) {
    cb.addEventListener("change", function () {
      const id = cb.getAttribute("data-lead-id");
      if (cb.checked) buyerLeadsSelectedIds.add(id); else buyerLeadsSelectedIds.delete(id);
      updateBuyerLeadsSelectionUI();
    });
  });
  updateBuyerLeadsSelectionUI();
}

function updateBuyerLeadsSelectionUI() {
  const count = buyerLeadsSelectedIds.size;
  document.getElementById("buyerleads-selection-count").textContent = count + " selected";
  document.getElementById("buyerleads-give-selected-row").hidden = count === 0;
  document.getElementById("buyerleads-mass-edit-card").hidden = count === 0;
  document.getElementById("mass-edit-count").textContent = count;
}

document.getElementById("buyerleads-prev-page-btn").addEventListener("click", function () {
  if (buyerLeadsCurrentPage > 1) { buyerLeadsCurrentPage--; loadBuyerLeadsAdmin(); }
});
document.getElementById("buyerleads-next-page-btn").addEventListener("click", function () {
  buyerLeadsCurrentPage++; loadBuyerLeadsAdmin();
});

document.getElementById("buyerleads-select-page-btn").addEventListener("click", function () {
  Array.from(document.querySelectorAll(".buyerlead-select-checkbox:not(:disabled)")).forEach(function (cb) {
    buyerLeadsSelectedIds.add(cb.getAttribute("data-lead-id"));
  });
  updateBuyerLeadsSelectionUI();
});

document.getElementById("buyerleads-select-first-n-btn").addEventListener("click", async function () {
  const btn = this;
  const n = Number(document.getElementById("buyerleads-select-n").value) || 0;
  if (btn.disabled) return;
  btn.disabled = true;
  const res = await api("adminGetBuyerLeadIdsForFilters", {
    filters: currentBuyerLeadsFilters(),
    sort: document.getElementById("buyerleads-sort").value
  });
  btn.disabled = false;
  if (!res.ok) { showToast(res.error || "Could not select leads.", true); return; }
  buyerLeadsSelectedIds = new Set(res.buyerLeadIds.slice(0, n));
  updateBuyerLeadsSelectionUI();
  // Re-render (not reload) so the just-selected checkboxes reflect
  // immediately on whatever page is currently showing.
  renderBuyerLeadsAdmin();
});

document.getElementById("buyerleads-clear-selection-btn").addEventListener("click", function () {
  buyerLeadsSelectedIds = new Set();
  renderBuyerLeadsAdmin();
});

document.getElementById("give-selected-btn").addEventListener("click", async function () {
  const btn = this;
  const resultEl = document.getElementById("give-selected-result");
  const dealId = document.getElementById("give-selected-deal-select").value;
  const username = document.getElementById("give-selected-rep-select").value;
  if (!dealId || buyerLeadsSelectedIds.size === 0) {
    resultEl.textContent = "Pick a deal and at least one buyer.";
    return;
  }
  if (btn.disabled) return;
  btn.disabled = true;

  // Leaving the rep dropdown on "tag only" just earmarks the selection for
  // this deal (adminTagBuyerLeadsForDeal) -- no pitch, nobody's queue
  // changes. Picking an actual team member gives them a real pitch right
  // away, same as before.
  if (!username) {
    const res = await api("adminTagBuyerLeadsForDeal", { dealId: dealId, buyerLeadIds: Array.from(buyerLeadsSelectedIds) });
    btn.disabled = false;
    if (!res.ok) { resultEl.textContent = res.error || "Could not tag leads."; showToast(res.error || "Could not tag leads.", true); return; }
    resultEl.textContent = "Tagged " + res.taggedCount + " lead(s) for " + dealLabelFor(dealId) + ".";
    buyerLeadsSelectedIds = new Set();
    await loadBuyerLeadsAdmin();
    showToast("Tagged " + res.taggedCount + " lead(s).");
    return;
  }

  const res = await api("adminGiveSelectedBuyerLeads", { dealId: dealId, username: username, buyerLeadIds: Array.from(buyerLeadsSelectedIds) });
  btn.disabled = false;
  if (!res.ok) { resultEl.textContent = res.error || "Could not give leads."; showToast(res.error || "Could not give leads.", true); return; }
  resultEl.textContent = "Gave " + res.givenCount + " lead(s)." + (res.skipped ? " Skipped " + res.skipped + " (Do Not Contact or already pitched for this deal)." : "");
  buyerLeadsSelectedIds = new Set();
  await loadBuyerLeadsAdmin();
  showToast("Gave " + res.givenCount + " lead(s).");
});

document.getElementById("mass-edit-apply-btn").addEventListener("click", async function () {
  const btn = this;
  const resultEl = document.getElementById("mass-edit-result");
  if (buyerLeadsSelectedIds.size === 0) { resultEl.textContent = "No leads selected."; return; }

  const data = {};
  if (document.getElementById("mass-edit-apply-categories").checked) {
    data.assetCategories = Array.from(document.querySelectorAll(".mass-edit-category-checkbox:checked")).map(function (cb) { return cb.value; }).join(", ");
  }
  if (document.getElementById("mass-edit-apply-county").checked) {
    data.county = document.getElementById("mass-edit-county-input").value.trim();
  }
  if (document.getElementById("mass-edit-apply-lastpurchase").checked) {
    data.lastKnownPurchasePrice = document.getElementById("mass-edit-lastpurchase-input").value.trim();
  }
  if (document.getElementById("mass-edit-apply-estimatedvalue").checked) {
    data.estimatedPropertyValue = document.getElementById("mass-edit-estimatedvalue-input").value.trim();
  }
  if (document.getElementById("mass-edit-apply-portfolio").checked) {
    data.portfolioValue = document.getElementById("mass-edit-portfolio-input").value.trim();
  }
  if (document.getElementById("mass-edit-apply-pricerange").checked) {
    data.priceRangeMin = document.getElementById("mass-edit-pricemin-input").value.trim();
    data.priceRangeMax = document.getElementById("mass-edit-pricemax-input").value.trim();
  }
  if (Object.keys(data).length === 0) { resultEl.textContent = "Check at least one field to apply."; return; }

  if (btn.disabled) return;
  btn.disabled = true;
  const res = await api("adminBulkUpdateBuyerLeads", { buyerLeadIds: Array.from(buyerLeadsSelectedIds), data: data });
  btn.disabled = false;
  if (!res.ok) { resultEl.textContent = res.error || "Could not apply changes."; showToast(res.error || "Could not apply changes.", true); return; }
  resultEl.textContent = "Updated " + res.updatedCount + " lead(s).";
  await loadBuyerLeadsAdmin();
  showToast("Updated " + res.updatedCount + " lead(s).");
});

/* ---------- Duplicate buyers (find + merge) ---------- */

document.getElementById("find-duplicates-btn").addEventListener("click", async function () {
  const btn = this;
  const resultEl = document.getElementById("duplicates-result");
  if (btn.disabled) return;
  btn.disabled = true;
  resultEl.textContent = "Scanning…";
  const res = await api("adminFindDuplicateBuyerLeads", {});
  btn.disabled = false;
  if (!res.ok) { resultEl.textContent = res.error || "Could not scan for duplicates."; return; }
  renderDuplicateGroups(res.groups);
  resultEl.textContent = res.groups.length === 0
    ? "No duplicates found — every lead has a unique phone and email."
    : "Found " + res.groups.length + " group(s) sharing a phone or email.";
});

function renderDuplicateGroups(groups) {
  const container = document.getElementById("duplicates-groups");
  if (groups.length === 0) { container.innerHTML = ""; return; }

  container.innerHTML = groups.map(function (group, groupIndex) {
    // Default to keeping whichever lead has the most work already logged
    // against it (pitches + contacts), tie-broken by whichever was created
    // first -- the one most likely to be the "real" record worth keeping.
    const defaultKeepId = group.slice().sort(function (a, b) {
      const scoreDiff = (b.pitchCount + b.contactCount) - (a.pitchCount + a.contactCount);
      if (scoreDiff !== 0) return scoreDiff;
      return new Date(a.createdAt || 0) - new Date(b.createdAt || 0);
    })[0].buyerLeadId;

    return '<div class="item-row" data-group-index="' + groupIndex + '" style="margin-top:12px;">' +
      '<div style="margin-bottom:6px;"><strong>' + group.length + ' possible duplicates</strong> — pick which one to keep:</div>' +
      group.map(function (l) {
        return '<label class="checkbox-row" style="align-items:flex-start;">' +
          '<input type="radio" name="dup-keep-' + groupIndex + '" value="' + esc(l.buyerLeadId) + '"' + (l.buyerLeadId === defaultKeepId ? " checked" : "") + '>' +
          '<span>' +
            '<strong>' + esc(l.buyerName || "(no name)") + '</strong>' +
            (l.doNotContact ? ' <span class="status-pill status-dead-match">DNC</span>' : "") +
            '<div class="small-muted">' +
              [l.phone, l.email].filter(Boolean).join(" &middot; ") +
              ([l.city, l.state].filter(Boolean).length ? ' &middot; ' + [l.city, l.state].filter(Boolean).join(", ") : "") +
              ' &middot; ' + l.pitchCount + ' pitch(es), ' + l.contactCount + ' contact(s) logged' +
              (l.createdAt ? ' &middot; added ' + formatDate(l.createdAt) : "") +
            '</div>' +
          '</span>' +
        '</label>';
      }).join("") +
      '<div class="nav-row" style="justify-content:flex-end; margin-top:6px;">' +
        '<button class="btn primary small dup-merge-btn" data-group-index="' + groupIndex + '">Merge This Group</button>' +
      '</div>' +
    '</div>';
  }).join("");

  window.__duplicateGroups = groups;

  Array.from(container.querySelectorAll(".dup-merge-btn")).forEach(function (btn) {
    btn.addEventListener("click", async function () {
      const groupIndex = Number(btn.getAttribute("data-group-index"));
      const group = window.__duplicateGroups[groupIndex];
      const selected = container.querySelector('input[name="dup-keep-' + groupIndex + '"]:checked');
      if (!selected) { showToast("Pick which lead to keep first.", true); return; }
      const keepId = selected.value;
      const mergeIds = group.map(function (l) { return l.buyerLeadId; }).filter(function (id) { return id !== keepId; });

      if (btn.disabled) return;
      btn.disabled = true;
      const res = await api("adminMergeBuyerLeads", { keepId: keepId, mergeIds: mergeIds });
      if (!res.ok) { btn.disabled = false; showToast(res.error || "Could not merge this group.", true); return; }
      const groupEl = container.querySelector('.item-row[data-group-index="' + groupIndex + '"]');
      if (groupEl) groupEl.remove();
      await loadBuyerLeadsAdmin();
      showToast("Merged " + res.mergedCount + " duplicate(s).");
    });
  });
}

// Shared by the admin buyer detail panel and the rep's pitch detail panel
// -- both edit the exact same set of fields via updateBuyerLeadProfile,
// which the backend now permits for either an admin or a rep with an open
// pitch on this one buyer (one lead at a time; mass-editing many at once
// is admin-only, see the Buyer Leads tab's Mass Edit section). `prefix`
// keeps element ids distinct between the two contexts (e.g. "admin" vs
// "rep") so both can exist in the DOM without colliding.
function renderBuyerProfileFields(lead, prefix) {
  const leadCats = (lead.AssetCategories || "").split(",").map(function (c) { return c.trim().toLowerCase(); });
  return (
    '<div class="section-title" style="margin-top:0;">Phone Numbers</div>' +
    '<div class="row2">' +
      '<div><label class="field-label">Phone</label><input type="text" id="' + prefix + '-buyer-phone-input" value="' + esc(lead.Phone || "") + '"></div>' +
      '<div><label class="field-label">Type</label><select id="' + prefix + '-buyer-phonetype-input"><option value="Mobile"' + (lead.PhoneType === "Mobile" ? " selected" : "") + '>Mobile</option><option value="Landline"' + (lead.PhoneType === "Landline" ? " selected" : "") + '>Landline</option></select></div>' +
    '</div>' +
    '<div class="row2">' +
      '<div><label class="field-label">Phone 2</label><input type="text" id="' + prefix + '-buyer-phone2-input" value="' + esc(lead.Phone2 || "") + '"></div>' +
      '<div><label class="field-label">Type</label><select id="' + prefix + '-buyer-phone2type-input"><option value="">&mdash;</option><option value="Mobile"' + (lead.Phone2Type === "Mobile" ? " selected" : "") + '>Mobile</option><option value="Landline"' + (lead.Phone2Type === "Landline" ? " selected" : "") + '>Landline</option></select></div>' +
    '</div>' +
    '<div class="row2">' +
      '<div><label class="field-label">Phone 3</label><input type="text" id="' + prefix + '-buyer-phone3-input" value="' + esc(lead.Phone3 || "") + '"></div>' +
      '<div><label class="field-label">Type</label><select id="' + prefix + '-buyer-phone3type-input"><option value="">&mdash;</option><option value="Mobile"' + (lead.Phone3Type === "Mobile" ? " selected" : "") + '>Mobile</option><option value="Landline"' + (lead.Phone3Type === "Landline" ? " selected" : "") + '>Landline</option></select></div>' +
    '</div>' +
    '<div class="row2">' +
      '<div><label class="field-label">Email</label><input type="text" id="' + prefix + '-buyer-email-input" value="' + esc(lead.Email || "") + '" placeholder="buyer@example.com"></div>' +
      '<div><label class="field-label">County</label><input type="text" id="' + prefix + '-buyer-county-input" value="' + esc(lead.County || "") + '"></div>' +
    '</div>' +
    '<label class="field-label">Website</label>' +
    '<input type="text" id="' + prefix + '-buyer-website-input" value="' + esc(lead.Website || "") + '" placeholder="https://...">' +
    '<label class="field-label">Buyer Documents Drive Link <span class="small-muted">(proof of funds, signed agreements, etc.)</span></label>' +
    '<input type="text" id="' + prefix + '-buyer-drivelink-input" value="' + esc(lead.DriveLink || "") + '" placeholder="https://drive.google.com/...">' +
    '<label class="field-label">Last Known Purchase Price <span class="small-muted">(informational — an asset we found they bought, suggests a similar price range)</span></label>' +
    '<input type="text" id="' + prefix + '-buyer-lastpurchase-input" value="' + esc(lead.LastKnownPurchasePrice || "") + '" placeholder="e.g. $180,000 (Phoenix, 2023)">' +
    '<label class="field-label">Estimated Value <span class="small-muted">(informational — current estimated value of one specific property we found they own)</span></label>' +
    '<input type="text" id="' + prefix + '-buyer-estimatedvalue-input" value="' + esc(lead.EstimatedPropertyValue || "") + '" placeholder="e.g. $180,000 (100% equity)">' +
    '<label class="field-label">Portfolio Value <span class="small-muted">(informational — total value of real estate we believe they own across their whole portfolio, a signal of how well-capitalized they are)</span></label>' +
    '<input type="text" id="' + prefix + '-buyer-portfolio-input" value="' + esc(lead.PortfolioValue || "") + '" placeholder="e.g. $500,000 – $1,000,000">' +
    '<div class="row2">' +
      '<div><label class="field-label">Ownership Length <span class="small-muted">(months, on the one property above — a long hold on vacant land can signal an inherited or low-priority parcel)</span></label><input type="text" id="' + prefix + '-buyer-ownershiplength-input" value="' + esc(lead.OwnershipLengthMonths || "") + '" placeholder="e.g. 237"></div>' +
      // Source Listing URL is admin-only -- not shown to reps. See
      // ADMIN_ONLY_PROFILE_FIELDS in Code.gs, which backs this up
      // server-side too (a rep can't write it even via a direct API call).
      (prefix === "admin" ? '<div><label class="field-label">Source Listing URL</label><input type="text" id="' + prefix + '-buyer-propertyurl-input" value="' + esc(lead.PropertyURL || "") + '" placeholder="https://propwire.com/..."></div>' : '<div></div>') +
    '</div>' +
    '<label class="field-label">Price Range Buyer Has Told Us They Want <span class="small-muted">(if known — used for matching)</span></label>' +
    '<div class="row2">' +
      '<div><input type="text" id="' + prefix + '-buyer-pricemin-input" value="' + esc(lead.PriceRangeMin || "") + '" placeholder="Min"></div>' +
      '<div><input type="text" id="' + prefix + '-buyer-pricemax-input" value="' + esc(lead.PriceRangeMax || "") + '" placeholder="Max"></div>' +
    '</div>' +
    '<label class="field-label">Asset Categories <span class="small-muted">(what this buyer wants — used for matching; leave all unchecked to match any deal)</span></label>' +
    '<div class="chip-list">' +
      assetCategoryOptionsCache.map(function (c) {
        const checked = leadCats.indexOf(c.toLowerCase()) !== -1 ? " checked" : "";
        return '<label class="checkbox-row" style="margin:0 12px 6px 0;"><input type="checkbox" class="' + prefix + '-buyer-category-checkbox" value="' + esc(c) + '"' + checked + '> ' + esc(c) + '</label>';
      }).join("") +
    '</div>' +
    '<div class="nav-row" style="justify-content:flex-end;">' +
      '<button class="btn secondary" id="' + prefix + '-buyer-profile-save-btn">Save Buyer Info</button>' +
    '</div>'
  );
}

function wireBuyerProfileFieldsHandlers(prefix, buyerLeadId, onSaved) {
  const btn = document.getElementById(prefix + "-buyer-profile-save-btn");
  btn.addEventListener("click", async function () {
    if (btn.disabled) return;
    btn.disabled = true;
    const payload = {
      buyerLeadId: buyerLeadId,
      phone: document.getElementById(prefix + "-buyer-phone-input").value.trim(),
      phoneType: document.getElementById(prefix + "-buyer-phonetype-input").value,
      phone2: document.getElementById(prefix + "-buyer-phone2-input").value.trim(),
      phone2Type: document.getElementById(prefix + "-buyer-phone2type-input").value,
      phone3: document.getElementById(prefix + "-buyer-phone3-input").value.trim(),
      phone3Type: document.getElementById(prefix + "-buyer-phone3type-input").value,
      email: document.getElementById(prefix + "-buyer-email-input").value.trim(),
      website: document.getElementById(prefix + "-buyer-website-input").value.trim(),
      driveLink: document.getElementById(prefix + "-buyer-drivelink-input").value.trim(),
      county: document.getElementById(prefix + "-buyer-county-input").value.trim(),
      lastKnownPurchasePrice: document.getElementById(prefix + "-buyer-lastpurchase-input").value.trim(),
      estimatedPropertyValue: document.getElementById(prefix + "-buyer-estimatedvalue-input").value.trim(),
      portfolioValue: document.getElementById(prefix + "-buyer-portfolio-input").value.trim(),
      ownershipLengthMonths: document.getElementById(prefix + "-buyer-ownershiplength-input").value.trim(),
      priceRangeMin: document.getElementById(prefix + "-buyer-pricemin-input").value.trim(),
      priceRangeMax: document.getElementById(prefix + "-buyer-pricemax-input").value.trim(),
      assetCategories: Array.from(document.querySelectorAll("." + prefix + "-buyer-category-checkbox:checked")).map(function (cb) { return cb.value; }).join(", ")
    };
    // Source Listing URL field only exists in the DOM for admin -- see the
    // matching prefix === "admin" gate in renderBuyerProfileFields.
    const propertyUrlInput = document.getElementById(prefix + "-buyer-propertyurl-input");
    if (propertyUrlInput) payload.propertyUrl = propertyUrlInput.value.trim();
    const res = await api("updateBuyerLeadProfile", payload);
    if (!res.ok) { btn.disabled = false; showToast(res.error || "Could not save buyer info.", true); return; }
    showToast("Buyer info saved.");
    await onSaved();
  });
}

// Renders a scrollable rep checklist in batches instead of every row at
// once -- the first REP_CHECKLIST_BATCH_SIZE render immediately, and more
// only render as the container is actually scrolled near its bottom.
// Reuses the already-fetched reps list (no extra network calls -- the
// team roster is small enough in raw data terms that fetching isn't the
// cost here, building/laying out hundreds of checkbox rows up front is),
// so this is about not paying that DOM cost until it's actually needed.
const REP_CHECKLIST_BATCH_SIZE = 25;
function renderIncrementalRepChecklist(container, reps, checkedUsernames) {
  if (!container) return;
  let rendered = 0;
  function renderNextBatch() {
    const batch = reps.slice(rendered, rendered + REP_CHECKLIST_BATCH_SIZE);
    if (batch.length === 0) return;
    const wrapper = document.createElement("div");
    wrapper.innerHTML = batch.map(function (r) {
      const checked = checkedUsernames.indexOf(r.username) !== -1 ? " checked" : "";
      return '<label class="checkbox-row" style="margin:0 12px 6px 0;"><input type="checkbox" class="assigned-rep-checkbox" value="' + esc(r.username) + '"' + checked + '> ' + esc(r.name) + (r.isAdmin ? " — Admin" : "") + '</label>';
    }).join("");
    while (wrapper.firstChild) container.appendChild(wrapper.firstChild);
    rendered += batch.length;
  }
  renderNextBatch();
  container.onscroll = function () {
    if (container.scrollTop + container.clientHeight >= container.scrollHeight - 40) renderNextBatch();
  };
}

async function openAdminBuyerLeadDetail(buyerLeadId) {
  let lead = adminBuyerLeads.find(function (l) { return l.BuyerLeadID === buyerLeadId; });
  // Opened from somewhere other than the Buyer Leads tab (e.g. a deal's
  // own "Buyer Leads Pitched For This Deal" list) -- adminBuyerLeads may
  // not have this lead loaded yet (it's paginated/filtered), so fetch it
  // directly by id instead of failing silently.
  if (!lead) {
    const res = await api("adminGetBuyerLeads", { filters: { onlyIds: [buyerLeadId] }, page: 1, pageSize: 1 });
    if (res.ok && res.leads.length > 0) lead = res.leads[0];
  }
  if (!lead) return;

  const overlay = document.getElementById("detail-overlay");
  const panel = document.getElementById("detail-panel");
  overlay.hidden = false;

  const needsSelects = buyerLeadsActiveReps.length === 0 || buyerLeadsActiveDeals.length === 0;
  const [pitchesRes, contactLogRes] = await Promise.all([
    api("adminGetPitchesForBuyerLead", { buyerLeadId: buyerLeadId }),
    api("adminGetBuyerLeadContactLog", { buyerLeadId: buyerLeadId }),
    needsSelects ? populateBulkGiveSelects() : refreshBuyerLeadsActiveDeals()
  ]);
  const pitches = pitchesRes.ok ? pitchesRes.pitches : [];
  const contactLog = contactLogRes.ok ? contactLogRes.contacts : [];

  // Every active deal is givable, even ones this buyer already has a pitch
  // on -- multiple reps can share a buyer+deal (e.g. two people covering
  // the same market), so the only real restriction is giving the exact
  // same rep the exact same buyer+deal twice, which the backend rejects
  // with a clear error rather than this list needing to guess it in advance.
  const givableDeals = buyerLeadsActiveDeals;

  const isDnc = !!(lead.DoNotContact === true || lead.DoNotContact === "TRUE");

  panel.innerHTML =
    '<div style="display:flex; justify-content:space-between; align-items:flex-start;">' +
      '<div><h2 class="step-title">' + esc(lead.BuyerName) + '</h2>' +
      '<p class="step-sub">' + esc(lead.Phone) + ' &middot; ' + esc(lead.PhoneType || "") +
      ([lead.City, lead.State, lead.Zip].filter(Boolean).length ? ' &middot; ' + [lead.City, lead.State, lead.Zip].filter(Boolean).join(", ") : "") + '</p></div>' +
      '<button class="link-btn" id="close-detail-btn">Close</button>' +
    '</div>' +
    '<div style="margin-bottom:8px;">' + buyerStatusTagsHtml(lead, false) + (lead.UploadedBy ? ' ' + uploaderTagHtml(lead.UploadedBy) : "") + (lead.FirstResponsiveBy ? ' ' + firstResponsiveTagHtml(lead.FirstResponsiveBy) : "") + (assignedRepsTagHtml(lead.AssignedReps) ? ' ' + assignedRepsTagHtml(lead.AssignedReps) : "") + '</div>' +

    (function () {
      // Who currently has an open pitch on this buyer (out of the reps),
      // deduped, each with when they were given it -- so opening a buyer
      // profile tells you at a glance who else besides you already knows
      // about them, not just the uploader/first-responder tags above.
      const seen = {};
      const repsWithAccess = [];
      pitches.forEach(function (p) {
        const u = String(p.Username || "").toLowerCase();
        if (!u || seen[u]) return;
        seen[u] = true;
        repsWithAccess.push({ username: p.Username, givenAt: p.GivenAt });
      });
      if (repsWithAccess.length === 0) return "";
      return '<p class="small-muted"><strong>Reps with access to this buyer:</strong> ' +
        repsWithAccess.map(function (r) { return esc(r.username) + (r.givenAt ? ' (since ' + esc(formatDate(r.givenAt)) + ')' : ""); }).join(", ") +
        '</p>';
    })() +

    (isDnc ? '<div class="banner danger"><strong>Do Not Contact.</strong> No rep can log a new call/text for this buyer, and they can\'t be given a new pitch.</div>' : "") +

    renderBuyerProfileFields(lead, "admin") +

    '<div class="section-title">General Buyer Notes</div>' +
    '<p class="small-muted">Shared across every deal this buyer is ever pitched — ARV%, price range, areas of interest, cash vs. financed, etc.</p>' +
    '<textarea id="admin-general-notes-input">' + esc(lead.GeneralNotes || "") + '</textarea>' +
    '<div class="nav-row" style="justify-content:flex-end;">' +
      '<button class="btn secondary" id="admin-general-notes-save-btn">Save Notes</button>' +
    '</div>' +

    '<div class="section-title">Purchase Criteria (AI-Analyzed)</div>' +
    '<p class="small-muted">Paste what this buyer told you they buy, in your own words — DeepSeek reads it once and uses that read every time you click "Find Buyer Matches" on a deal. Re-save any time their criteria changes.</p>' +
    '<p class="small-muted"><strong>Keep it short and plain — one or two sentences.</strong> If different asset types have different rules (e.g. "zoned residential for single family, zoned commercial for multifamily"), write each as its own short sentence instead of combining them into one — stacked conditions like that are what confuse the matching AI most.</p>' +
    '<textarea id="purchase-criteria-input" placeholder="e.g. Land has to be within 1 hour drive of Greensboro NC and 1+ acre.">' + esc(lead.PurchaseCriteriaRaw || "") + '</textarea>' +
    (purchaseCriteriaSummaryHtml(lead)) +
    '<div class="nav-row" style="justify-content:flex-end;">' +
      '<button class="btn secondary" id="purchase-criteria-save-btn">Save &amp; Analyze</button>' +
    '</div>' +

    (lead.PurchaseCriteriaRaw ?
      '<div class="section-title">Matching Deals (Deal Sheet)</div>' +
      '<p class="small-muted">Checks this buyer\'s criteria against every active deal — pick the ones that fit, then Copy to Send. The copied text never includes the street address, matching the normal SOP (Deal Code/City/State/County/price only).</p>' +
      '<button class="btn secondary small" id="find-deals-for-buyer-btn">Find Matching Deals</button>' +
      '<div id="find-deals-for-buyer-results" style="margin-top:8px;"></div>'
      : '') +

    (isDnc ? '' :
    '<div class="section-title">Give For a Deal</div>' +
    '<p class="small-muted">Works even for a deal this buyer\'s already been given for — picks a different team member, not a different lead, so more than one person can cover the same deal.</p>' +
    (givableDeals.length > 0
      ? '<div class="row2">' +
          '<div><select id="give-new-deal-select">' + givableDeals.map(function (d) { return '<option value="' + esc(d.DealID) + '">' + esc(d.DealCode ? d.DealCode + " — " + d.Address : d.Address) + '</option>'; }).join("") + '</select></div>' +
          '<div><select id="give-new-rep-select">' + buyerLeadsActiveReps.map(function (r) { return '<option value="' + esc(r.username) + '">' + esc(r.name) + (r.isAdmin ? " — Admin" : "") + '</option>'; }).join("") + '</select></div>' +
        '</div>' +
        '<div class="nav-row" style="justify-content:flex-end;"><button class="btn primary small" id="give-new-pitch-btn">Give This Buyer Lead To</button></div>'
      : '<p class="small-muted">No active deals yet.</p>')) +

    '<div class="section-title">Pitches</div>' +
    '<div id="pitches-list">' + renderAdminPitchesList(pitches) + '</div>' +

    '<div class="section-title">Full Contact Log</div>' +
    '<p class="small-muted">Every call/text logged for this buyer across every pitch, rep, and deal, newest first — so it\'s clear who actually contacted them and when, without opening each pitch\'s own history separately.</p>' +
    '<div style="max-height:320px; overflow-y:auto; border:1px solid var(--border); border-radius:6px; padding:4px 10px;">' +
      renderAdminBuyerLeadContactLog(contactLog) +
    '</div>' +

    '<div class="section-title">VIP Buyer</div>' +
    '<p class="small-muted">Flag once this buyer seems like a serious buyer — responsive when sent deals, and/or they\'ve shared real investment criteria. "Responsive" itself is tracked automatically the moment any rep logs a response on any pitch.</p>' +
    '<button class="btn ' + (lead.IsVip === true || lead.IsVip === "TRUE" ? "secondary" : "primary") + ' small" id="admin-vip-toggle-btn">' + (lead.IsVip === true || lead.IsVip === "TRUE" ? "Remove VIP Flag" : "Mark as VIP") + '</button>' +

    '<div class="section-title">Closed Deal</div>' +
    '<p class="small-muted">Mark once this buyer has actually closed a deal — always implies VIP too, shown as "Top VIP Closed" everywhere this buyer appears, so whoever brought them in gets reached out to first for future deals.</p>' +
    '<button class="btn ' + (lead.HasClosedDeal === true || lead.HasClosedDeal === "TRUE" ? "secondary" : "primary") + ' small" id="admin-closed-toggle-btn">' + (lead.HasClosedDeal === true || lead.HasClosedDeal === "TRUE" ? "Remove Closed Flag" : "Mark as Closed") + '</button>' +

    '<div class="section-title">Unresponsive</div>' +
    '<p class="small-muted">Mark once it\'s clear this buyer isn\'t worth continuing to chase. Independent of Responsive (both can be set at once) and never auto-clears — only an explicit toggle here changes it, and it never touches Uploaded By, First Response, or the rep tags below.</p>' +
    '<button class="btn ' + (lead.IsUnresponsive === true || lead.IsUnresponsive === "TRUE" ? "secondary" : "danger") + ' small" id="admin-unresponsive-toggle-btn">' + (lead.IsUnresponsive === true || lead.IsUnresponsive === "TRUE" ? "Remove Unresponsive Flag" : "Mark Unresponsive") + '</button>' +

    '<div class="section-title">Reps Tagged On This Buyer</div>' +
    '<p class="small-muted">Uploaded By and First Response are automatic and can\'t be edited here — this is a separate, freely-editable list for clean record keeping: add a rep who\'s now working this buyer, or remove one who\'s gone unresponsive or stopped working it. Removing someone here only removes their tag, not any pitch or contact history.</p>' +
    '<div id="assigned-rep-list" style="max-height:260px; overflow-y:auto; border:1px solid var(--border); border-radius:6px; padding:6px 10px;"></div>' +
    '<div class="nav-row" style="justify-content:flex-end;"><button class="btn secondary small" id="admin-save-rep-tags-btn">Save Rep Tags</button></div>' +

    '<div class="section-title">Do Not Contact</div>' +
    '<p class="small-muted">Blocks any rep from logging a new call/text against this buyer and stops them from being given a new pitch. Existing pitch history is kept.</p>' +
    '<button class="btn ' + (isDnc ? "secondary" : "danger") + ' small" id="admin-dnc-toggle-btn">' + (isDnc ? "Allow Contact Again" : "Mark Do Not Contact") + '</button>' +

    '<div class="section-title">Duplicates</div>' +
    '<p class="small-muted">Checks the whole buyer database for other leads sharing this one\'s phone or email. Merge folds a duplicate\'s pitches, contact history, and tags into this buyer (nothing is lost) and removes the duplicate row; Delete just removes it outright.</p>' +
    '<button class="btn secondary small" id="admin-check-duplicates-btn">Check For Duplicates</button>' +
    '<div id="admin-duplicates-result" style="margin-top:8px;"></div>' +

    '<div class="section-title">Delete This Buyer</div>' +
    '<p class="small-muted">Permanently removes this buyer, including all pitch and contact history on them, from the database. Cannot be undone — use Merge above instead if there\'s any data on this record worth keeping.</p>' +
    '<button class="btn danger small" id="admin-delete-buyerlead-btn">Delete This Buyer</button>';

  renderIncrementalRepChecklist(document.getElementById("assigned-rep-list"), buyerLeadsActiveReps, splitCommaList(lead.AssignedReps));

  document.getElementById("close-detail-btn").addEventListener("click", function () { overlay.hidden = true; loadBuyerLeadsAdmin(); });

  document.getElementById("admin-general-notes-save-btn").addEventListener("click", async function () {
    const btn = this;
    if (btn.disabled) return;
    btn.disabled = true;
    await api("updateBuyerLeadNotes", { buyerLeadId: buyerLeadId, notes: document.getElementById("admin-general-notes-input").value.trim() });
    await loadBuyerLeadsAdmin();
    showToast("Notes saved.");
  });

  document.getElementById("purchase-criteria-save-btn").addEventListener("click", async function () {
    const btn = this;
    if (btn.disabled) return;
    btn.disabled = true;
    btn.textContent = "Analyzing…";
    const rawText = document.getElementById("purchase-criteria-input").value.trim();
    const res = await api("adminSetBuyerPurchaseCriteria", { buyerLeadId: buyerLeadId, rawText: rawText });
    btn.disabled = false;
    btn.textContent = "Save & Analyze";
    if (!res.ok) { showToast(res.error || "Could not save purchase criteria.", true); return; }
    await loadBuyerLeadsAdmin();
    openAdminBuyerLeadDetail(buyerLeadId);
    showToast("Purchase criteria saved.");
  });

  const findDealsBtn = document.getElementById("find-deals-for-buyer-btn");
  if (findDealsBtn) {
    findDealsBtn.addEventListener("click", async function () {
      const resultsEl = document.getElementById("find-deals-for-buyer-results");
      if (findDealsBtn.disabled) return;
      findDealsBtn.disabled = true;
      resultsEl.innerHTML = '<p class="small-muted">Analyzing with DeepSeek…</p>';
      const res = await api("adminFindDealsForBuyer", { buyerLeadId: buyerLeadId });
      findDealsBtn.disabled = false;
      if (!res.ok) { resultsEl.innerHTML = ""; showToast(res.error || "Could not run deal matching.", true); return; }
      if (!res.matches || res.matches.length === 0) {
        resultsEl.innerHTML = '<p class="small-muted">No active deal matches this buyer\'s criteria right now.</p>';
        return;
      }
      resultsEl.innerHTML =
        res.matches.map(function (m, i) {
          return '<label class="checkbox-row" style="align-items:flex-start;">' +
            '<input type="checkbox" class="deal-sheet-checkbox" data-index="' + i + '" checked>' +
            '<span><span class="status-pill ' + (m.verdict === "criteria_match" ? "status-vip-closed" : "status-vip") + '">' + esc(m.label) + '</span> ' +
            '<strong>' + esc(m.dealCode || m.dealId) + '</strong> — ' + esc([m.city, m.state].filter(Boolean).join(", ")) +
            (m.county ? " (" + esc(m.county) + " County)" : "") +
            (m.price ? " · Asking " + esc(formatAdminMoney(m.price)) : "") +
            (m.arv ? " · ARV " + esc(formatAdminMoney(m.arv)) : "") +
            (m.asIsValue ? " · As-Is " + esc(formatAdminMoney(m.asIsValue)) : "") +
            '<div class="small-muted">' + esc(m.reason) + '</div></span>' +
            '</label>';
        }).join("") +
        '<div class="nav-row" style="justify-content:flex-end; margin-top:8px;">' +
          '<button class="btn secondary small" id="deal-sheet-copy-btn">Copy Selected to Send</button>' +
        '</div>';

      document.getElementById("deal-sheet-copy-btn").addEventListener("click", async function () {
        const selected = Array.from(resultsEl.querySelectorAll(".deal-sheet-checkbox:checked"))
          .map(function (cb) { return res.matches[Number(cb.getAttribute("data-index"))]; });
        if (selected.length === 0) { showToast("Select at least one deal first.", true); return; }
        const text = buildMultiDealShareText(selected);
        try {
          await navigator.clipboard.writeText(text);
          showToast("Copied — paste it into a text or email.");
        } catch (err) {
          showToast("Could not copy — try selecting the text manually.", true);
        }
      });
    });
  }

  wireBuyerProfileFieldsHandlers("admin", buyerLeadId, async function () {
    await loadBuyerLeadsAdmin();
    openAdminBuyerLeadDetail(buyerLeadId);
  });

  document.getElementById("admin-dnc-toggle-btn").addEventListener("click", async function () {
    const btn = this;
    if (btn.disabled) return;
    btn.disabled = true;
    const willBeDnc = !isDnc;
    await api("updateBuyerLeadDoNotContact", { buyerLeadId: buyerLeadId, doNotContact: willBeDnc });
    await loadBuyerLeadsAdmin();
    openAdminBuyerLeadDetail(buyerLeadId);
    showToast(willBeDnc ? "Marked Do Not Contact." : "Contact allowed again.");
  });

  document.getElementById("admin-vip-toggle-btn").addEventListener("click", async function () {
    const btn = this;
    if (btn.disabled) return;
    btn.disabled = true;
    const willBeVip = !(lead.IsVip === true || lead.IsVip === "TRUE");
    await api("updateBuyerLeadVipStatus", { buyerLeadId: buyerLeadId, isVip: willBeVip });
    await loadBuyerLeadsAdmin();
    openAdminBuyerLeadDetail(buyerLeadId);
    showToast(willBeVip ? "Marked as VIP." : "VIP flag removed.");
  });

  document.getElementById("admin-closed-toggle-btn").addEventListener("click", async function () {
    const btn = this;
    if (btn.disabled) return;
    btn.disabled = true;
    const willBeClosed = !(lead.HasClosedDeal === true || lead.HasClosedDeal === "TRUE");
    await api("updateBuyerLeadClosedStatus", { buyerLeadId: buyerLeadId, hasClosedDeal: willBeClosed });
    await loadBuyerLeadsAdmin();
    openAdminBuyerLeadDetail(buyerLeadId);
    showToast(willBeClosed ? "Marked as Closed — tagged Top VIP Closed." : "Closed flag removed.");
  });

  document.getElementById("admin-unresponsive-toggle-btn").addEventListener("click", async function () {
    const btn = this;
    if (btn.disabled) return;
    btn.disabled = true;
    const willBeUnresponsive = !(lead.IsUnresponsive === true || lead.IsUnresponsive === "TRUE");
    await api("updateBuyerLeadUnresponsiveStatus", { buyerLeadId: buyerLeadId, isUnresponsive: willBeUnresponsive });
    await loadBuyerLeadsAdmin();
    openAdminBuyerLeadDetail(buyerLeadId);
    showToast(willBeUnresponsive ? "Marked Unresponsive." : "Unresponsive flag removed.");
  });

  document.getElementById("admin-save-rep-tags-btn").addEventListener("click", async function () {
    const btn = this;
    if (btn.disabled) return;
    btn.disabled = true;
    const repUsernames = Array.from(document.querySelectorAll(".assigned-rep-checkbox:checked")).map(function (cb) { return cb.value; });
    const res = await api("adminUpdateBuyerLeadRepTags", { buyerLeadId: buyerLeadId, repUsernames: repUsernames });
    if (!res.ok) { btn.disabled = false; showToast(res.error || "Could not save rep tags.", true); return; }
    await loadBuyerLeadsAdmin();
    openAdminBuyerLeadDetail(buyerLeadId);
    showToast("Rep tags saved.");
  });

  document.getElementById("admin-check-duplicates-btn").addEventListener("click", async function () {
    const btn = this;
    const resultEl = document.getElementById("admin-duplicates-result");
    if (btn.disabled) return;
    btn.disabled = true;
    btn.textContent = "Checking…";
    const res = await api("adminFindDuplicateBuyerLeads", {});
    btn.disabled = false;
    btn.textContent = "Check For Duplicates";
    if (!res.ok) { showToast(res.error || "Could not check for duplicates.", true); return; }
    const group = res.groups.find(function (g) { return g.some(function (l) { return l.buyerLeadId === buyerLeadId; }); });
    const others = group ? group.filter(function (l) { return l.buyerLeadId !== buyerLeadId; }) : [];
    if (others.length === 0) {
      resultEl.innerHTML = '<p class="small-muted">No duplicates found (same phone or email as another lead).</p>';
      return;
    }
    resultEl.innerHTML = others.map(function (l) {
      return '<div class="item-row">' +
        '<strong>' + esc(l.buyerName || "(no name)") + '</strong>' +
        (l.doNotContact ? ' <span class="status-pill status-dead-match">DNC</span>' : "") +
        '<div class="small-muted">' + [l.phone, l.email].filter(Boolean).join(" &middot; ") +
          ([l.city, l.state].filter(Boolean).length ? ' &middot; ' + [l.city, l.state].filter(Boolean).join(", ") : "") +
          ' &middot; ' + l.pitchCount + ' pitch(es), ' + l.contactCount + ' contact(s) logged' +
        '</div>' +
        '<div class="nav-row" style="justify-content:flex-start; gap:8px; margin-top:6px;">' +
          '<button class="btn primary small dup-merge-into-this-btn" data-dup-id="' + esc(l.buyerLeadId) + '">Merge Into This Buyer</button>' +
          '<button class="btn danger small dup-delete-btn" data-dup-id="' + esc(l.buyerLeadId) + '" data-dup-name="' + esc(l.buyerName || "") + '">Delete This Duplicate</button>' +
        '</div>' +
        '</div>';
    }).join("");
    Array.from(resultEl.querySelectorAll(".dup-merge-into-this-btn")).forEach(function (mergeBtn) {
      mergeBtn.addEventListener("click", async function () {
        if (mergeBtn.disabled) return;
        mergeBtn.disabled = true;
        const mergeRes = await api("adminMergeBuyerLeads", { keepId: buyerLeadId, mergeIds: [mergeBtn.getAttribute("data-dup-id")] });
        if (!mergeRes.ok) { mergeBtn.disabled = false; showToast(mergeRes.error || "Could not merge.", true); return; }
        await loadBuyerLeadsAdmin();
        openAdminBuyerLeadDetail(buyerLeadId);
        showToast("Merged — pitches, contact history, and tags carried over.");
      });
    });
    Array.from(resultEl.querySelectorAll(".dup-delete-btn")).forEach(function (delBtn) {
      delBtn.addEventListener("click", function () { openDeleteBuyerLeadModal([delBtn.getAttribute("data-dup-id")], delBtn.getAttribute("data-dup-name"), buyerLeadId); });
    });
  });

  document.getElementById("admin-delete-buyerlead-btn").addEventListener("click", function () {
    openDeleteBuyerLeadModal([buyerLeadId], lead.BuyerName, null);
  });

  const giveBtn = document.getElementById("give-new-pitch-btn");
  if (giveBtn) {
    giveBtn.addEventListener("click", async function () {
      if (giveBtn.disabled) return;
      giveBtn.disabled = true;
      giveBtn.textContent = "Giving…";
      const dealId = document.getElementById("give-new-deal-select").value;
      const username = document.getElementById("give-new-rep-select").value;
      const res = await api("adminGiveBuyerLeadToRep", { buyerLeadId: buyerLeadId, dealId: dealId, username: username });
      giveBtn.disabled = false;
      giveBtn.textContent = "Give This Buyer Lead To";
      if (!res.ok && res.needsConfirmation) {
        openGiveOwnershipWarningModal(res.ownership, function () {
          return api("adminGiveBuyerLeadToRep", { buyerLeadId: buyerLeadId, dealId: dealId, username: username, confirmOverride: true });
        }, function () {
          openAdminBuyerLeadDetail(buyerLeadId);
          showToast("Buyer given.");
        });
        return;
      }
      if (!res.ok) { showToast(res.error || "Could not give this buyer lead.", true); return; }
      openAdminBuyerLeadDetail(buyerLeadId);
      showToast("Buyer given.");
    });
  }

  wireAdminPitchActions(buyerLeadId);
}

function renderAdminPitchesList(pitches) {
  if (pitches.length === 0) return '<p class="small-muted">No pitches given yet.</p>';
  return pitches.slice().reverse().map(function (p) {
    return '<div class="item-row">' +
      '<span class="ts">' + formatDate(p.GivenAt) + ' &middot; given to ' + esc(p.Username) + repContactSuffix(p.Username) + '</span>' +
      '<div style="margin-top:4px;"><strong>Re:</strong> ' + esc(p.dealAddress) + '</div>' +
      '<div style="margin-top:6px;">' +
        (p.dealStillActive
          ? '<span class="status-pill ' + statusClass(p.status) + '">' + esc(p.status) + '</span>'
          : '<span class="status-pill status-fully-worked">Deal ' + esc((p.dealStatus || "closed").toLowerCase()) + '</span>') +
      '</div>' +
      '<div style="display:flex; gap:8px; margin-top:8px;">' +
        '<select class="pitch-reassign-select" data-pitch-id="' + esc(p.PitchID) + '" style="flex:1;">' +
          buyerLeadsActiveReps.map(function (r) { return '<option value="' + esc(r.username) + '"' + (r.username === p.Username ? " selected" : "") + '>' + esc(r.name) + (r.isAdmin ? " — Admin" : "") + '</option>'; }).join("") +
        '</select>' +
        '<button class="btn secondary small pitch-reassign-btn" data-pitch-id="' + esc(p.PitchID) + '">Give to</button>' +
        '<button class="btn secondary small pitch-withdraw-btn" data-pitch-id="' + esc(p.PitchID) + '">Withdraw</button>' +
        '<button class="btn secondary small pitch-history-btn" data-pitch-id="' + esc(p.PitchID) + '">History</button>' +
      '</div>' +
      '<div class="pitch-history-container" data-pitch-id="' + esc(p.PitchID) + '" hidden></div>' +
      '</div>';
  }).join("");
}

function wireAdminPitchActions(buyerLeadId) {
  const panel = document.getElementById("detail-panel");
  Array.from(panel.querySelectorAll(".pitch-reassign-btn")).forEach(function (btn) {
    btn.addEventListener("click", async function () {
      if (btn.disabled) return;
      btn.disabled = true;
      const pitchId = btn.getAttribute("data-pitch-id");
      const select = panel.querySelector('.pitch-reassign-select[data-pitch-id="' + pitchId + '"]');
      const res = await api("adminReassignPitch", { pitchId: pitchId, username: select.value });
      if (!res.ok) { btn.disabled = false; showToast(res.error || "Could not reassign.", true); return; }
      openAdminBuyerLeadDetail(buyerLeadId);
      showToast("Pitch reassigned.");
    });
  });
  Array.from(panel.querySelectorAll(".pitch-withdraw-btn")).forEach(function (btn) {
    btn.addEventListener("click", async function () {
      if (btn.disabled) return;
      btn.disabled = true;
      const res = await api("adminWithdrawPitch", { pitchId: btn.getAttribute("data-pitch-id") });
      if (!res.ok) { btn.disabled = false; showToast(res.error || "Could not withdraw.", true); return; }
      openAdminBuyerLeadDetail(buyerLeadId);
      showToast("Pitch withdrawn.");
    });
  });
  Array.from(panel.querySelectorAll(".pitch-history-btn")).forEach(function (btn) {
    btn.addEventListener("click", async function () {
      const pitchId = btn.getAttribute("data-pitch-id");
      const container = panel.querySelector('.pitch-history-container[data-pitch-id="' + pitchId + '"]');
      if (!container.hidden) { container.hidden = true; return; }
      const res = await api("adminGetPitchContacts", { pitchId: pitchId });
      container.innerHTML = renderContactHistory(res.ok ? res.contacts : []);
      container.hidden = false;
    });
  });
}

/* ---------- Pitches tab (whole-team view; find & pull back any rep's
   leads without hunting through each buyer's detail panel first) ---------- */

let adminAllPitches = [];
let adminPitchesSelectedIds = new Set();
let pitchesFilterRepsCache = [];
let pitchesFilterDealsCache = [];
let pitchesCurrentPage = 1;

async function initAdminPitchesTab() {
  const [repsRes, dealsRes] = await Promise.all([api("adminGetReps", {}), api("getDeals", {})]);
  if (repsRes.ok) pitchesFilterRepsCache = repsRes.reps;
  // Dead deals have no pitches left in this table to filter down to (see
  // adminGetAllPitches on the backend), so leaving them in this dropdown
  // just adds dead-end options. Sold stays since Sold pitches are kept.
  if (dealsRes.ok) {
    pitchesFilterDealsCache = dealsRes.deals
      .filter(function (d) { return d.Status !== "Dead"; })
      .sort(function (a, b) { return String(a.DealCode || a.Address || "").localeCompare(String(b.DealCode || b.Address || "")); });
  }

  document.getElementById("pitches-filter-rep").innerHTML = '<option value="">All Team Members</option>' +
    pitchesFilterRepsCache.map(function (r) { return '<option value="' + esc(r.username) + '">' + esc(r.name) + (r.isAdmin ? " — Admin" : "") + '</option>'; }).join("");
  document.getElementById("pitches-filter-deal").innerHTML = '<option value="">All Deals</option>' +
    pitchesFilterDealsCache.map(function (d) { return '<option value="' + esc(d.DealID) + '">' + esc(d.DealCode ? d.DealCode + " — " + d.Address : d.Address) + '</option>'; }).join("");
  document.getElementById("pitches-reassign-selected-select").innerHTML =
    pitchesFilterRepsCache.map(function (r) { return '<option value="' + esc(r.username) + '">' + esc(r.name) + (r.isAdmin ? " — Admin" : "") + '</option>'; }).join("");

  await loadAdminPitches();
}

async function loadAdminPitches() {
  const res = await api("adminGetAllPitches", {});
  if (!res.ok) return;
  adminAllPitches = res.pitches;
  renderAdminPitchesTable();
}

function getFilteredAdminPitches() {
  const q = document.getElementById("pitches-search").value.trim().toLowerCase();
  const rep = document.getElementById("pitches-filter-rep").value;
  const dealId = document.getElementById("pitches-filter-deal").value;
  const filtered = adminAllPitches.filter(function (p) {
    if (rep && p.Username !== rep) return false;
    if (dealId && p.DealID !== dealId) return false;
    if (q && ![p.buyerName, p.buyerPhone, p.dealCode, p.dealAddress].some(function (f) { return String(f || "").toLowerCase().indexOf(q) !== -1; })) return false;
    return true;
  });
  // Most recent activity first, by default -- most recently given pitch
  // (the only recency timestamp this list has) leads.
  filtered.sort(function (a, b) { return new Date(b.GivenAt || 0) - new Date(a.GivenAt || 0); });
  return filtered;
}

function adminPitchesPageSize() {
  return Number(document.getElementById("pitches-page-size").value) || 50;
}

function repNameFor(username) {
  const rep = pitchesFilterRepsCache.find(function (r) { return r.username === username; });
  return rep ? rep.name : username;
}

function renderAdminPitchesTable() {
  const tbody = document.getElementById("pitches-tbody");
  const empty = document.getElementById("pitches-empty");
  const filtered = getFilteredAdminPitches();
  empty.hidden = filtered.length > 0;

  const pageSize = adminPitchesPageSize();
  const totalPages = Math.max(1, Math.ceil(filtered.length / pageSize));
  if (pitchesCurrentPage > totalPages) pitchesCurrentPage = totalPages;
  const pageStart = (pitchesCurrentPage - 1) * pageSize;
  const pageItems = filtered.slice(pageStart, pageStart + pageSize);
  document.getElementById("pitches-page-indicator").textContent =
    filtered.length === 0 ? "No results" :
    "Page " + pitchesCurrentPage + " of " + totalPages + " (" + filtered.length + " total)";
  document.getElementById("pitches-prev-page-btn").disabled = pitchesCurrentPage <= 1;
  document.getElementById("pitches-next-page-btn").disabled = pitchesCurrentPage >= totalPages;

  tbody.innerHTML = pageItems.map(function (p) {
    const checked = adminPitchesSelectedIds.has(p.PitchID) ? " checked" : "";
    const tags = buyerStatusTagsHtml(p, true);
    const adminTags = (p.uploadedBy ? uploaderTagHtml(p.uploadedBy) : "") + (p.firstResponsiveBy ? " " + firstResponsiveTagHtml(p.firstResponsiveBy) : "") + (assignedRepsTagHtml(p.assignedReps) ? " " + assignedRepsTagHtml(p.assignedReps) : "");
    return '<tr>' +
      '<td><input type="checkbox" class="pitch-select-checkbox" data-pitch-id="' + esc(p.PitchID) + '"' + checked + '></td>' +
      '<td>' + esc(p.buyerName) +
        (tags ? '<div style="margin-top:2px;">' + tags + '</div>' : "") +
        (adminTags ? '<div style="margin-top:2px;">' + adminTags + '</div>' : "") + '</td>' +
      '<td>' + esc(p.buyerPhone || "") + '</td>' +
      '<td>' + (p.dealCode ? esc(p.dealCode) + " — " : "") + esc(p.dealAddress) + '</td>' +
      '<td>' + esc(repNameFor(p.Username)) + repContactSuffix(p.Username) + '</td>' +
      '<td>' + (p.dealStillActive
        ? '<span class="status-pill ' + statusClass(p.status) + '">' + esc(p.status) + '</span>'
        : '<span class="status-pill status-fully-worked">Deal ' + esc((p.dealStatus || "closed").toLowerCase()) + '</span>') + '</td>' +
      '<td class="small-muted">' + formatDate(p.GivenAt) + '</td>' +
      '<td style="white-space:nowrap;">' +
        '<select class="pitch-row-reassign-select" data-pitch-id="' + esc(p.PitchID) + '">' +
          pitchesFilterRepsCache.map(function (r) { return '<option value="' + esc(r.username) + '"' + (r.username === p.Username ? " selected" : "") + '>' + esc(r.name) + (r.isAdmin ? " — Admin" : "") + '</option>'; }).join("") +
        '</select> ' +
        '<button class="btn secondary small pitch-row-reassign-btn" data-pitch-id="' + esc(p.PitchID) + '">Give to</button> ' +
        '<button class="btn danger small pitch-row-withdraw-btn" data-pitch-id="' + esc(p.PitchID) + '">Withdraw</button>' +
      '</td>' +
      '</tr>';
  }).join("");

  Array.from(tbody.querySelectorAll(".pitch-select-checkbox")).forEach(function (cb) {
    cb.addEventListener("change", function () {
      const id = cb.getAttribute("data-pitch-id");
      if (cb.checked) adminPitchesSelectedIds.add(id); else adminPitchesSelectedIds.delete(id);
      updatePitchesSelectionUI();
    });
  });
  Array.from(tbody.querySelectorAll(".pitch-row-reassign-btn")).forEach(function (btn) {
    btn.addEventListener("click", async function () {
      const pitchId = btn.getAttribute("data-pitch-id");
      const select = tbody.querySelector('.pitch-row-reassign-select[data-pitch-id="' + pitchId + '"]');
      btn.disabled = true;
      const res = await api("adminReassignPitch", { pitchId: pitchId, username: select.value });
      if (!res.ok) { btn.disabled = false; showToast(res.error || "Could not reassign this pitch.", true); return; }
      await loadAdminPitches();
      showToast("Pitch reassigned.");
    });
  });
  Array.from(tbody.querySelectorAll(".pitch-row-withdraw-btn")).forEach(function (btn) {
    btn.addEventListener("click", async function () {
      const pitchId = btn.getAttribute("data-pitch-id");
      btn.disabled = true;
      const res = await api("adminWithdrawPitch", { pitchId: pitchId });
      if (!res.ok) { btn.disabled = false; showToast(res.error || "Could not withdraw this pitch.", true); return; }
      adminPitchesSelectedIds.delete(pitchId);
      await loadAdminPitches();
      showToast("Pitch withdrawn.");
    });
  });

  updatePitchesSelectionUI();
}

function updatePitchesSelectionUI() {
  document.getElementById("pitches-selection-count").textContent = adminPitchesSelectedIds.size + " selected";
}

document.getElementById("pitches-search").addEventListener("input", function () { pitchesCurrentPage = 1; renderAdminPitchesTable(); });
document.getElementById("pitches-filter-rep").addEventListener("change", function () { pitchesCurrentPage = 1; renderAdminPitchesTable(); });
document.getElementById("pitches-filter-deal").addEventListener("change", function () { pitchesCurrentPage = 1; renderAdminPitchesTable(); });
document.getElementById("pitches-page-size").addEventListener("change", function () { pitchesCurrentPage = 1; renderAdminPitchesTable(); });
document.getElementById("pitches-prev-page-btn").addEventListener("click", function () {
  if (pitchesCurrentPage > 1) { pitchesCurrentPage--; renderAdminPitchesTable(); }
});
document.getElementById("pitches-next-page-btn").addEventListener("click", function () {
  pitchesCurrentPage++; renderAdminPitchesTable();
});

document.getElementById("pitches-select-all-btn").addEventListener("click", function () {
  getFilteredAdminPitches().forEach(function (p) { adminPitchesSelectedIds.add(p.PitchID); });
  renderAdminPitchesTable();
});
document.getElementById("pitches-clear-selection-btn").addEventListener("click", function () {
  adminPitchesSelectedIds = new Set();
  renderAdminPitchesTable();
});

document.getElementById("pitches-withdraw-selected-btn").addEventListener("click", async function () {
  const resultEl = document.getElementById("pitches-bulk-result");
  if (adminPitchesSelectedIds.size === 0) { resultEl.textContent = "No pitches selected."; return; }
  const btn = this;
  btn.disabled = true;
  const res = await api("adminBulkWithdrawPitches", { pitchIds: Array.from(adminPitchesSelectedIds) });
  btn.disabled = false;
  if (!res.ok) { resultEl.textContent = res.error || "Could not withdraw."; showToast(res.error || "Could not withdraw.", true); return; }
  resultEl.textContent = "Withdrew " + res.withdrawnCount + " pitch(es).";
  adminPitchesSelectedIds = new Set();
  await loadAdminPitches();
  showToast("Withdrew " + res.withdrawnCount + " pitch(es).");
});

document.getElementById("pitches-reassign-selected-btn").addEventListener("click", async function () {
  const resultEl = document.getElementById("pitches-bulk-result");
  if (adminPitchesSelectedIds.size === 0) { resultEl.textContent = "No pitches selected."; return; }
  const username = document.getElementById("pitches-reassign-selected-select").value;
  if (!username) { resultEl.textContent = "Pick who to reassign to."; return; }
  const btn = this;
  if (btn.disabled) return;
  btn.disabled = true;
  const res = await api("adminBulkReassignPitches", { pitchIds: Array.from(adminPitchesSelectedIds), username: username });
  btn.disabled = false;
  if (!res.ok) { resultEl.textContent = res.error || "Could not reassign."; showToast(res.error || "Could not reassign.", true); return; }
  resultEl.textContent = "Reassigned " + res.reassignedCount + " pitch(es)." + (res.droppedCount ? " Dropped " + res.droppedCount + " duplicate(s) that team member already had." : "");
  adminPitchesSelectedIds = new Set();
  await loadAdminPitches();
  showToast("Reassigned " + res.reassignedCount + " pitch(es).");
});

/* ---------- Status categories tab ---------- */

async function loadStatusOptions() {
  const res = await api("getStatusOptions", {});
  if (!res.ok) return;
  statusOptionsCache = res.statuses;
  const list = document.getElementById("status-chip-list");
  if (!list) return;
  list.innerHTML = statusOptionsCache.map(function (s) {
    return '<span class="chip">' + esc(s) + '<button data-status="' + esc(s) + '" class="remove-status-btn">&times;</button></span>';
  }).join("");
  Array.from(list.querySelectorAll(".remove-status-btn")).forEach(function (btn) {
    btn.addEventListener("click", async function () {
      btn.disabled = true;
      await api("adminRemoveStatusOption", { status: btn.getAttribute("data-status") });
      loadStatusOptions();
      showToast("Status removed.");
    });
  });
}

document.getElementById("add-status-btn").addEventListener("click", async function () {
  const btn = this;
  const input = document.getElementById("new-status-input");
  const status = input.value.trim();
  if (!status) return;
  if (btn.disabled) return;
  btn.disabled = true;
  const res = await api("adminAddStatusOption", { status: status });
  btn.disabled = false;
  if (res.ok) {
    input.value = "";
    loadStatusOptions();
    showToast("Status added.");
  } else {
    showToast(res.error || "Could not add status.", true);
  }
});

let assetCategoryOptionsCache = [];

async function loadAssetCategoryOptions() {
  const res = await api("getAssetCategoryOptions", {});
  if (!res.ok) return;
  assetCategoryOptionsCache = res.categories;
  const list = document.getElementById("assetcategory-chip-list");
  if (list) {
    list.innerHTML = assetCategoryOptionsCache.map(function (c) {
      return '<span class="chip">' + esc(c) + '<button data-category="' + esc(c) + '" class="remove-assetcategory-btn">&times;</button></span>';
    }).join("");
    Array.from(list.querySelectorAll(".remove-assetcategory-btn")).forEach(function (btn) {
      btn.addEventListener("click", async function () {
        btn.disabled = true;
        await api("adminRemoveAssetCategory", { category: btn.getAttribute("data-category") });
        loadAssetCategoryOptions();
        showToast("Category removed.");
      });
    });
  }
  const dealSelect = document.getElementById("deal-assetcategory-input");
  if (dealSelect) {
    dealSelect.innerHTML = '<option value="">&mdash; none &mdash;</option>' +
      assetCategoryOptionsCache.map(function (c) { return '<option value="' + esc(c) + '">' + esc(c) + '</option>'; }).join("");
  }
  const filterSelect = document.getElementById("buyerleads-filter-category");
  if (filterSelect) {
    filterSelect.innerHTML = '<option value="">All Asset Categories</option>' +
      assetCategoryOptionsCache.map(function (c) { return '<option value="' + esc(c) + '">' + esc(c) + '</option>'; }).join("");
  }
}

document.getElementById("add-assetcategory-btn").addEventListener("click", async function () {
  const btn = this;
  const input = document.getElementById("new-assetcategory-input");
  const category = input.value.trim();
  if (!category) return;
  if (btn.disabled) return;
  btn.disabled = true;
  const res = await api("adminAddAssetCategory", { category: category });
  btn.disabled = false;
  if (res.ok) {
    input.value = "";
    loadAssetCategoryOptions();
    showToast("Category added.");
  } else {
    showToast(res.error || "Could not add category.", true);
  }
});
