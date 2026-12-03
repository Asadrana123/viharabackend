// controller/newDealsLeadController.js
//
// /new-deals — "A new deal just landed." Buy-box sign-ups from the static deal
// spotlight. Same tracking rules as /buyer-list (Brevo written before the 200,
// browser pixels only after it, Meta CAPI with the same event_id) plus the
// NorCal-style call flow: with consent, Maya calls within a minute and retries
// daily until pickup; asking for an advisor transfers the call live.
// After the Brevo contact is saved, the welcome email (template 189) goes out
// once per person — see "New Deals page: welcome email (dev doc)".
// "Request a property" (the website's /request) signs up here too, with
// body.request: it's saved on the lead, fills the buy box's type/condition, and
// the request email (template 270, PROPERTY_WANTED) goes out instead of the welcome.
const catchAsyncError = require("../../middleware/catchAsyncError");
const { LOAN_TYPES, LOAN_LABELS } = require("../../config/financing");
const ErrorHandler = require("../../utils/errorhandler");
const NewDealsLead = require("../../model/leads/newDealsLeadModel");
const { normalisePhone } = require("../../services/calling/vapiCallsService");
const { syncNewDealsLead, sendNewDealsWelcomeEmail, sendPropertyRequestEmail } = require("../../services/integrations/brevoService");
const {
  requestFrom,
  sameRequest,
  requestWords,
  applyRequestToBuyBox,
  reportRow,
  demandCounts,
  reportCsv,
} = require("../../services/leads/propertyRequest");
const { sendEvent } = require("../../services/integrations/metaCapiService");
const { notifyNewLead } = require("../../services/shared/slackService");
const { getEmailEventsForEmails } = require("../../services/integrations/emailEventsService");
const { getNotesForLeads } = require("../../services/leads/leadNotesService");
const { listView, scopeQuery, unlessSummary, listSelect, callsForList, shapeLeads } = require("../../services/leads/leadListView");
const { getVtextMessagesForPhones } = require("../../services/vtext/vtextLeadMessagesService");
const { scheduleNewDealsSignupCall } = require("../../services/calling/newDealsCallScheduler");
const { newDealsPageUrl } = require("../../config/siteUrls");
const { LIVE_DEALS, findDeal, dealLabel, NEW_DEALS_PARTNER } = require("../../config/newDeals");
const Product = require("../../model/property/productModel");
const { maskPhone } = require("../../utils/maskPii");
const { maybeSendFormIntroText } = require("../../services/vtext/vtextFormIntroService");
const TEST_NAME_FIELDS = ["fullName", "firstName"];
const {
  str,
  isValidEmail,
  marketList,
  touchesFrom,
  buildBuyBox,
  attributionFrom,
  clientIp,
  isProductionPageUrl,
  withTimeout,
  stateName,
  labelList,
  priceRangeText,
  splitName,
} = require("../../services/leads/buyBox");

// /new-deals property types ("Multi Family" on the form sends mf_2_4 + mf_5_plus).
const PROPERTY_TYPES = ["sfr", "condo", "mf_2_4", "mf_5_plus", "land", "mixed_use"];
const CONTACT_PREFERENCES = ["email", "text", "call"];
// "How much are you ready to put down?" — must match DOWN_OPTIONS in the
// website's NewDealsPage.jsx. Kept only when they're not paying cash.
// 10 / 20 / 20_plus: /find, same as the /deal form (Prajwal, 3 Dec 2026). The others: the /new-deals page.
const DOWN_PAYMENTS = ["10", "20", "20_plus", "under_10", "10_20", "20_25", "25_plus", "not_sure"];
const DOWN_PAYMENT_LABELS = {
  10: "10%", 20: "20%", "20_plus": "More than 20%", under_10: "Under 10%", "10_20": "10–20%", "20_25": "20–25%", "25_plus": "25%+", not_sure: "Not sure",
};
const CONTACT_LABELS = { email: "Email", text: "Text", call: "Phone call" };

// Multi-pick "Best way to reach you" → ordered list; older pages send one value.
const contactPrefsFrom = (body) => {
  const raw = Array.isArray(body.contact_preferences) ? body.contact_preferences : [body.contact_preference];
  return CONTACT_PREFERENCES.filter((c) => raw.includes(c));
};
// The single main channel stored for Brevo / the welcome email: call > text > email.
const mainContactPref = (prefs) => ["call", "text", "email"].find((c) => prefs.includes(c)) || "";
const contactPrefsText = (lead) =>
  (lead.contactPreferences && lead.contactPreferences.length
    ? lead.contactPreferences
    : [lead.contactPreference].filter(Boolean)
  ).map((c) => CONTACT_LABELS[c] || c).join(", ");

// States with spotlight inventory. ENV: NEW_DEALS_ACTIVE_MARKETS="MD,MI,LA"
const activeMarkets = () => marketList(process.env.NEW_DEALS_ACTIVE_MARKETS, "MD,MI,LA");

const BREVO_TIMEOUT_MS = 8000;
const TEST_NAME_REGEX = /\btest\b/i;
const LEAD_NOTE_TYPE = "newDeals"; // matches leadNoteModel.LEAD_TYPES

// This page's tier rule (from the designer handoff): an advisor request in an
// active market counts as Tier A; Tier B only needs a strategy.
// "Maryland, Michigan, Baltimore" — states then cities, as the buyer picked them.
const marketsText = (box = {}) => [...(box.states || []).map(stateName), ...(box.cities || [])].join(", ");

// "Baltimore, MD" / "$58,687" (starting bid) for a spotlight deal id.
const dealParts = (id) => {
  const d = findDeal(id);
  return d ? { market: `${d.city}, ${d.state}`, price: `$${d.price.toLocaleString("en-US")}` } : null;
};

/**
 * Welcome email (template 189) — once per person. Claims the lead atomically
 * (welcomeEmailSentAt null → now) so two quick submits can't both send; if
 * Brevo still fails after its 3 attempts the claim is released, so the next
 * sign-up from the same person tries again.
 */
async function sendWelcomeOnce(lead) {
  const claimed = await NewDealsLead.findOneAndUpdate(
    { _id: lead._id, welcomeEmailSentAt: null },
    { $set: { welcomeEmailSentAt: new Date() } },
    { new: true }
  ).lean();
  if (!claimed) return; // already sent (or being sent) for this person

  const result = await sendNewDealsWelcomeEmail({
    email: claimed.email,
    name: claimed.fullName || claimed.firstName,
    params: welcomeParams(claimed),
  });

  await NewDealsLead.updateOne(
    { _id: claimed._id },
    result.success
      ? { $set: { welcomeEmailMessageId: result.messageId || "", welcomeEmailError: "" } }
      : { $set: { welcomeEmailSentAt: null, welcomeEmailError: result.error || "send failed" } }
  );
}

// The welcome email's params (template 189); the request email (270) reuses them.
function welcomeParams(lead) {
  const box = lead.buyBox || {};
  const deal = dealParts(lead.dealInterest);
  return {
    FIRSTNAME: lead.firstName,
    STRATEGY: labelList("strategy", box.strategy),
    MARKETS: marketsText(box),
    PRICE_RANGE: priceRangeText(box),
    CONDITION: labelList("condition", box.condition),
    FINANCING: labelList("financing", box.financing),
    DOWN_PAYMENT: DOWN_PAYMENT_LABELS[box.down_payment] || "",
    CONTACT_PREF: contactPrefsText(lead),
    ADVISOR_CALL: lead.advisorCallRequested === true,
    DEAL_MARKET: deal ? deal.market : "",
    DEAL_PRICE: deal ? deal.price : "",
  };
}

/**
 * Request email (template 270) — once per request, claimed the same way as the
 * welcome email (request.emailSentAt null → now; released if Brevo fails).
 */
async function sendRequestEmailOnce(lead) {
  const claimed = await NewDealsLead.findOneAndUpdate(
    { _id: lead._id, "request.requestedAt": { $ne: null }, "request.emailSentAt": null },
    { $set: { "request.emailSentAt": new Date() } },
    { new: true }
  ).lean();
  if (!claimed) return;

  const result = await sendPropertyRequestEmail({
    email: claimed.email,
    name: claimed.fullName || claimed.firstName,
    params: { ...welcomeParams(claimed), PROPERTY_WANTED: requestWords(claimed.request, (claimed.buyBox?.states || [])[0]) },
  });

  await NewDealsLead.updateOne(
    { _id: claimed._id },
    result.success
      ? { $set: { "request.emailMessageId": result.messageId || "", "request.emailError": "" } }
      : { $set: { "request.emailSentAt": null, "request.emailError": result.error || "send failed" } }
  );
}

const computeTier = (box, advisor) => {
  const markets = activeMarkets();
  const inMarket = box.states.some((s) => markets.includes(s));
  const fastMoney = box.financing === "cash" || box.financing === "hard_money";
  const volume = box.deals_12mo === "2_5" || box.deals_12mo === "6_plus";
  if (inMarket && ((fastMoney && volume) || advisor)) return "A";
  if (inMarket && box.strategy.length) return "B";
  return "C";
};

/**
 * POST /api/v1/new-deals/register   (public)
 *
 *   1. Honeypot filled → pretend success, store nothing.
 *   2. Validate + sanitize; recompute match range and tier server-side.
 *   3. Dedupe by email OR phone (update, keep the original first touch).
 *   4. Brevo write (awaited) → 200. The page fires its pixels only after this.
 *   5. Meta CAPI (same event_id), Slack, and — with consent — Maya's call.
 */
const registerNewDealsLead = catchAsyncError(async (req, res, next) => {
  const body = req.body || {};

  // Bots fill the hidden "company_website" field; real users never see it.
  if (str(body.honeypot, 200)) {
    console.warn(`[new-deals] honeypot hit from ${clientIp(req) || "unknown ip"} — discarded.`);
    return res.status(200).json({ success: true });
  }

  // The form sends a full name; first_name is still accepted from older pages.
  const fullName = (str(body.full_name, 120) || str(body.first_name, 80)).replace(/\s+/g, " ");
  const { firstName, lastName } = splitName(fullName);
  const email = str(body.email, 200).toLowerCase();
  const phone = str(body.phone, 40);
  const eventId = str(body.event_id, 100);

  if (!firstName) return next(new ErrorHandler("full_name is required", 400));
  if (!isValidEmail(email)) return next(new ErrorHandler("Enter a valid email address", 400));
  const phoneNormalized = normalisePhone(phone);
  if (!phoneNormalized || phoneNormalized.replace(/\D/g, "").length < 10)
    return next(new ErrorHandler("Enter a valid phone number", 400));
  if (!eventId) return next(new ErrorHandler("event_id is required", 400));

  const now = new Date();
  const request = requestFrom(body.request);
  const buyBox = applyRequestToBuyBox(buildBuyBox(body.buy_box, PROPERTY_TYPES), request);
  const rawDown = body.buy_box && body.buy_box.down_payment;
  const rawLoan = body.buy_box && body.buy_box.loan_type;
  buyBox.loan_type = buyBox.financing === "financing" && LOAN_TYPES.includes(rawLoan) ? rawLoan : "";
  buyBox.down_payment = buyBox.financing !== "cash" && DOWN_PAYMENTS.includes(rawDown) ? rawDown : "";
  const advisorCallRequested = body.advisor_call_requested === true;
  const tier = computeTier(buyBox, advisorCallRequested);
  // Only the /new-deals page is a Premier Mortgage sign-up (/find and /request share this endpoint).
  const partner = str(body.landing_page, 40) === "new-deals" ? NEW_DEALS_PARTNER : "";
  // Call consent (Maya). /new-deals leads are text + email only: never called, even if an old page sends consent.
  const consent = !partner && body.contact_consent === true;
  // Text consent: its own box since 6 Nov 2026 (before, one box covered calls and texts).
  const smsConsent = body.sms_consent === true;
  const dealInterest = findDeal(str(body.deal_interest, 40)) ? str(body.deal_interest, 40) : "";
  const contactPreferences = contactPrefsFrom(body);
  const contactPreference = mainContactPref(contactPreferences);

  const { firstTouch, lastTouch } = touchesFrom(body, now);
  const attribution = attributionFrom(body.attribution, ["variant", "market_param"]);
  const pageUrl = str(body.page_url, 2000);
  const submittedAt = body.submitted_at ? new Date(body.submitted_at) : now;

  const fields = {
    fullName,
    firstName,
    lastName,
    email,
    phone,
    phoneNormalized,
    buyBox,
    tier,
    dealInterest,
    contactPreference,
    contactPreferences,
    advisorCallRequested,
    consent,
    consentText: consent ? str(body.contact_consent_text, 1000) : "",
    consentVersion: consent ? str(body.contact_consent_version, 60) : "",
    consentTimestamp: consent ? now : null,
    smsConsent,
    smsConsentText: smsConsent ? str(body.sms_consent_text, 1000) : "",
    smsConsentVersion: smsConsent ? str(body.sms_consent_version, 60) : "",
    smsConsentAt: smsConsent ? now : null,
    timezone: str(body.timezone, 60),
    lastTouch,
    attribution,
    pageUrl,
    fbp: str(body.fbp, 200),
    fbc: str(body.fbc, 500),
    eventId,
    submittedAt: Number.isNaN(submittedAt.getTime()) ? now : submittedAt,
    // A sign-up from another page never clears an existing tag.
    ...(partner ? { partner } : {}),
  };

  // A new request replaces the last one; sending the same request again keeps its date and email.
  const requestFor = (doc) =>
    !request ? {} : sameRequest(doc && doc.request, request) ? {} : { request: { ...request, requestedAt: now } };

  // ── Dedupe by email OR phone (email match wins) ───────────────────────────
  const updateExisting = (doc) =>
    NewDealsLead.findByIdAndUpdate(
      doc._id,
      {
        $set: { ...fields, ...requestFor(doc), ...(doc.firstTouch && doc.firstTouch.utm_source ? {} : { firstTouch }) },
        $inc: { submissions: 1 },
      },
      { new: true }
    );

  let lead;
  let updated = false;
  const existing =
    (await NewDealsLead.findOne({ email })) ||
    (await NewDealsLead.findOne({ phoneNormalized }).sort({ createdAt: 1 }));
  if (existing) {
    lead = await updateExisting(existing);
    updated = true;
  } else {
    try {
      lead = await NewDealsLead.create({ ...fields, ...requestFor(null), firstTouch, clientIp: clientIp(req) || "", clientUserAgent: str(req.headers["user-agent"], 500) });
    } catch (err) {
      if (!(err && err.code === 11000)) throw err;
      const doc = await NewDealsLead.findOne({ email });
      if (!doc) throw err;
      lead = await updateExisting(doc);
      updated = true;
    }
  }

  // ── CRM write (Brevo) before the 200 ──────────────────────────────────────
  const brevo = await withTimeout(
    syncNewDealsLead({
      ...lead.toObject(),
      smsOptInUrl: newDealsPageUrl(),
      marketsText: marketsText(lead.buyBox),
      dealText: dealParts(lead.dealInterest)?.market || "",
    }),
    BREVO_TIMEOUT_MS,
    { success: false, error: "Brevo timeout" }
  ).catch((e) => ({ success: false, error: e.message }));

  await NewDealsLead.updateOne(
    { _id: lead._id },
    { $set: { brevoSynced: brevo.success === true, brevoError: brevo.success ? "" : String(brevo.error || "") } }
  ).catch((e) => console.error("[new-deals] brevo status save failed:", e.message));

  res.status(200).json({ success: true, leadId: lead._id, tier: lead.tier, updated, call: consent });

  // ── After the 200 ─────────────────────────────────────────────────────────
  const plain = lead.toObject();

  // Welcome email — after the contact save above, once per person. A request
  // gets the request email instead (once per request).
  if (request) {
    sendRequestEmailOnce(plain).catch((e) => console.error("[new-deals] request email failed:", e.message));
  } else {
    sendWelcomeOnce(plain).catch((e) => console.error("[new-deals] welcome email failed:", e.message));
  }

  // Vtext's New Deals text: new sign-ups only (no text on an update), only with the SMS box ticked. Never throws.
  if (!updated) maybeSendFormIntroText({ form: "newDeals", leadType: "newDeals", lead: plain, name: plain.fullName });

  // Maya's signup call (+ daily retries) — only with consent (never for /new-deals, see consent above).
  if (consent) {
    scheduleNewDealsSignupCall(plain).catch((e) => console.error("[new-deals-call] scheduling failed:", e.message));
  } else {
    console.log(`[new-deals] no-consent sign-up — not calling ${maskPhone(lead.phoneNormalized)}`);
  }

  if (isProductionPageUrl(pageUrl)) {
    sendEvent({
      eventName: "CompleteRegistration",
      eventId,
      eventSourceUrl: pageUrl,
      userData: {
        email: lead.email,
        phone: lead.phoneNormalized,
        clientIpAddress: clientIp(req),
        clientUserAgent: req.headers["user-agent"],
        fbp: lead.fbp || undefined,
        fbc: lead.fbc || undefined,
      },
      // Buy-box answers never go to ad platforms — tier category only.
      customData: { content_category: `buyer_list_tier_${lead.tier}`, content_name: "new-deals" },
    }).catch((e) => console.error("[new-deals] Meta CAPI failed:", e.message));
  }

  // Same Slack channel as the NorCal sign-ups (SLACK_LEADS_WEBHOOK_URL).
  notifyNewLead({
    leadType: `${request ? "Property Request" : "New Deals"}${updated ? " (updated)" : ""}`,
    name: lead.fullName || lead.firstName,
    email: lead.email,
    phone: lead.phone,
    consent: lead.consent,
    source: `new-deals · ${lead.firstTouch?.utm_source || "direct"}${lead.partner ? ` · ${lead.partner}` : ""}`,
    extraFields: [
      { label: "Tier", value: lead.tier },
      ...(request
        ? [
            { label: "Wants", value: requestWords(lead.request, buyBox.states[0]) },
            ...(lead.request.notes ? [{ label: "Notes", value: lead.request.notes }] : []),
          ]
        : [{ label: "Deal", value: dealLabel(lead.dealInterest) || "—" }]),
      { label: "States", value: buyBox.states.join(", ") || "—" },
      { label: "Price", value: `${buyBox.price_min} – ${buyBox.price_max === null ? "3M+" : buyBox.price_max}` },
      { label: "Financing", value: labelList("financing", buyBox.financing) || "—" },
      ...(buyBox.loan_type ? [{ label: "Loan", value: LOAN_LABELS[buyBox.loan_type] }] : []),
      { label: "Down Payment", value: DOWN_PAYMENT_LABELS[buyBox.down_payment] || "—" },
      { label: "Reach By", value: contactPrefsText(lead) || "—" },
    ],
  }).catch((e) => console.error("[slack] new-deals notify failed:", e.message));
});

/**
 * GET /api/v1/new-deals?page=&limit=&tier=   (admin)
 * Paginated New Deals leads with their Maya calls, email events and notes.
 */
const getAllNewDealsLeads = catchAsyncError(async (req, res) => {
  const page = Math.max(1, parseInt(req.query.page) || 1);
  const limit = Math.min(100, Math.max(1, parseInt(req.query.limit) || 20));
  const skip = (page - 1) * limit;
  const view = listView(req); // ?view=summary (light rows) / ?id= (one lead, full)
  if (view.badId) return res.status(400).json({ success: false, message: "Invalid id" });

  const query = { $and: TEST_NAME_FIELDS.map((f) => ({ [f]: { $not: TEST_NAME_REGEX } })) };
  if (["A", "B", "C"].includes(req.query.tier)) query.tier = req.query.tier;

  const [leads, total] = await Promise.all([
    NewDealsLead.find(scopeQuery(view, query)).select(listSelect(view)).sort({ createdAt: -1, _id: -1 }).skip(skip).limit(limit).lean(),
    NewDealsLead.countDocuments(scopeQuery(view, query)),
  ]);

  const [messagesByPhone, callsFor, eventsByEmail, notesByLead] = await Promise.all([
    getVtextMessagesForPhones(unlessSummary(view, leads.map((l) => l.phone).filter(Boolean))),
    callsForList(view, leads.map((l) => l.phone).filter(Boolean)),
    getEmailEventsForEmails(unlessSummary(view, leads.map((l) => l.email).filter(Boolean))),
    getNotesForLeads(LEAD_NOTE_TYPE, unlessSummary(view, leads.map((l) => l._id))),
  ]);

  res.status(200).json({
    success: true,
    leads: await shapeLeads(view, leads.map((lead) => ({
      ...lead,
      fullName: lead.fullName || lead.firstName,
      dealInterestLabel: dealLabel(lead.dealInterest),
      ...callsFor(lead.phone),
      emails: eventsByEmail[String(lead.email || "").toLowerCase()] || [],
      notes: notesByLead[String(lead._id)] || [],
      messages: messagesByPhone[normalisePhone(lead.phone)] || [],
    }))),
    pagination: { page, limit, total, pages: Math.ceil(total / limit) },
  });
});

/**
 * GET /api/v1/new-deals/requests?days=&state=&format=csv   (admin)
 *
 * The "Request a property" demand report: every request, newest first (name,
 * contact, state, the request in words, budget, pay, timing, notes), plus
 * counts by state, area, type, bedrooms and budget — each with how many of
 * those people pay cash or want to buy within 90 days. ?format=csv downloads
 * the rows. days = only requests from the last N days (default: all).
 */
const getPropertyRequests = catchAsyncError(async (req, res) => {
  const query = {
    "request.requestedAt": { $ne: null },
    $and: TEST_NAME_FIELDS.map((f) => ({ [f]: { $not: TEST_NAME_REGEX } })),
  };
  const days = parseInt(req.query.days, 10);
  if (days > 0) query["request.requestedAt"] = { $gte: new Date(Date.now() - Math.min(days, 3650) * 864e5) };
  const state = String(req.query.state || "").toUpperCase();
  if (/^[A-Z]{2}$/.test(state)) query["buyBox.states"] = state;

  const leads = await NewDealsLead.find(query)
    .select("fullName firstName lastName email phone buyBox request firstTouch createdAt updatedAt")
    .sort({ "request.requestedAt": -1, _id: -1 })
    .limit(5000)
    .lean();
  const rows = leads.map(reportRow);

  if (req.query.format === "csv") {
    res.setHeader("Content-Type", "text/csv; charset=utf-8");
    res.setHeader("Content-Disposition", `attachment; filename="property-requests-${new Date().toISOString().slice(0, 10)}.csv"`);
    return res.status(200).send(reportCsv(rows));
  }
  res.status(200).json({ success: true, total: rows.length, requests: rows, counts: demandCounts(rows) });
});

// Public listing fields only — the deal cards on /new-deals.
const DEAL_FIELDS = "slug street city state zipCode image otherImages beds baths squareFootage propertyType yearBuilt";
const DEALS_CACHE_MS = 5 * 60 * 1000;
let dealsCache = { at: 0, deals: null };

/**
 * GET /api/v1/new-deals/deals   (public)
 *
 * The live spotlight deals (config/newDeals.js) joined to their properties by slug:
 * address, photos, beds/baths/sqft, type. Price, area and "best for" stay from
 * the config (they're what Maya quotes). A deal whose property is missing comes
 * back without `property`, and the page shows it as before.
 */
const getNewDealsSpotlight = catchAsyncError(async (req, res) => {
  if (!dealsCache.deals || Date.now() - dealsCache.at > DEALS_CACHE_MS) {
    const products = await Product.find({ slug: { $in: LIVE_DEALS.map((d) => d.slug).filter(Boolean) } })
      .select(DEAL_FIELDS)
      .lean();
    const bySlug = new Map(products.map((p) => [p.slug, p]));

    const deals = LIVE_DEALS.map((d) => {
      const p = bySlug.get(d.slug);
      if (!p) return { id: d.id };
      const photos = [p.image, ...(p.otherImages || [])].filter(Boolean);
      return {
        id: d.id,
        property: {
          slug: p.slug,
          street: p.street || "",
          city: p.city || "",
          state: p.state || "",
          zipCode: p.zipCode || "",
          beds: p.beds ?? null,
          baths: p.baths ?? null,
          squareFootage: p.squareFootage ?? null,
          propertyType: p.propertyType || "",
          yearBuilt: p.yearBuilt ?? null,
          image: photos[0] || "",
          photoCount: photos.length,
        },
      };
    });
    dealsCache = { at: Date.now(), deals };
  }

  res.set("Cache-Control", "public, max-age=300");
  res.status(200).json({ success: true, deals: dealsCache.deals });
});

module.exports = { registerNewDealsLead, getAllNewDealsLeads, getNewDealsSpotlight, getPropertyRequests };
