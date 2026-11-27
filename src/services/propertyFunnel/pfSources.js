// services/propertyFunnel/pfSources.js
//
// Property Funnel: every database read, in one place. Returns plain rows; buildDataset.js turns them into
// the page's Dataset. This file is our version of the ADAPT block in Prajwal's server/build-dataset.ts.
//
// Leads per property (v1), agreed with Prajwal 9 Nov 2026:
//   - property page leads (/auction/<slug>, finder-<slug>): propertyLeadModel.propertySlug
//   - Facebook / Instagram instant forms: toorak.propertySlug, else the one property their ad is linked to
//   - the two older single-property collections (449 Georgia St, 401 Rensselaer Ave)
// New Deals, landing page, early access and the other funnels cover several homes and are left out
// (the tab says so).

const Product = require("../../model/property/productModel");
const AuctionRegistration = require("../../model/bidding/auctionRegistration");
const PropertyLead = require("../../model/leads/propertyLeadModel");
const FacebookFormLead = require("../../model/leads/facebookFormLeadModel");
const GeorgiaStLead = require("../../model/leads/georgiaStLeadModel");
const RensselaerAveLead = require("../../model/leads/rensselaerAveLeadModel");
const User = require("../../model/users/userModel");
const VtextContact = require("../../model/vtext/vtextContactModel");
const VtextMessage = require("../../model/vtext/vtextMessageModel");
const CallLog = require("../../model/calling/callLogModel");
const EmailEvent = require("../../model/integrations/emailEventModel");
const PfAd = require("../../model/propertyFunnel/pfAdModel");
const PfAdDay = require("../../model/propertyFunnel/pfAdDayModel");
const PfAdPropertyLink = require("../../model/propertyFunnel/pfAdPropertyLinkModel");
const PfAdSetStage = require("../../model/propertyFunnel/pfAdSetStageModel");
const PfGa4PageDay = require("../../model/propertyFunnel/pfGa4PageDayModel");
const PfClarityPageDay = require("../../model/propertyFunnel/pfClarityPageDayModel");
const PfBlogPost = require("../../model/propertyFunnel/pfBlogPostModel");
const PfSocialPost = require("../../model/propertyFunnel/pfSocialPostModel");
const PfPropertyLink = require("../../model/propertyFunnel/pfPropertyLinkModel");
const AuctionRound = require("../../model/bidding/auctionRoundModel");
const PfLeadStage = require("../../model/propertyFunnel/pfLeadStageModel");
const PfSyncRun = require("../../model/propertyFunnel/pfSyncRunModel");
const PfUtmLink = require("../../model/propertyFunnel/pfUtmLinkModel");
const PfGa4UtmDay = require("../../model/propertyFunnel/pfGa4UtmDayModel");
const PfLeadOwner = require("../../model/propertyFunnel/pfLeadOwnerModel");
const PfLeadTask = require("../../model/propertyFunnel/pfLeadTaskModel");
const PfSaleTask = require("../../model/propertyFunnel/pfSaleTaskModel");
const PfSaleSetting = require("../../model/propertyFunnel/pfSaleSettingModel");
const { loadPastMatches } = require("./pastMatches");
const { toStatus, stateCode, toDate, phoneKey, emailKey, e164 } = require("./pfCore");

// The two properties that still have their own lead collections.
const GEORGIA_ST_SLUG = "449-georgia-st-big-bear-lake";
const RENSSELAER_AVE_SLUG = "401-rensselaer-ave-ogdensburg";

/** Registrations that count as "Registered" (Prajwal: pending and approved, never rejected). */
const COUNTED_REGISTRATION_STATUSES = ["pending", "approved"];

async function loadProperties() {
  const rows = await Product.find({ slug: { $nin: [null, ""] }, isTestProperty: { $ne: true } })
    .select("slug street city state status archived auctionStartDate startBid image")
    .lean();
  return rows.map((p) => {
    const sale = toDate(p.auctionStartDate);
    return {
      _id: String(p._id),
      id: p.slug,
      address: p.street || p.slug,
      city: p.city || "",
      state: stateCode(p.state),
      status: toStatus(p.status, p.archived),
      saleDate: sale, // Date or null; buildDataset turns it into a Pacific date
      startingBid: typeof p.startBid === "number" ? p.startBid : null,
      imageUrl: p.image || null,
    };
  });
}

/** Every auction round per property (the bidding floor's record), oldest first, keyed by listing slug. */
async function loadRounds(properties) {
  const slugById = new Map(properties.map((p) => [p._id, p.id]));
  const rows = await AuctionRound.find({ productId: { $in: [...slugById.keys()] } })
    .select("productId roundNumber auctionStartDate closedAt winnerId totalBids").sort({ roundNumber: 1 }).lean();
  const out = new Map();
  for (const r of rows) {
    const slug = slugById.get(String(r.productId));
    if (slug) out.set(slug, [...(out.get(slug) || []), { round: r.roundNumber, saleDate: r.auctionStartDate || null, closedAt: r.closedAt || null, won: !!r.winnerId, totalBids: r.totalBids || 0 }]);
  }
  return out;
}

async function loadRegistrations(since, productIdToSlug) {
  const rows = await AuctionRegistration.find({ status: { $in: COUNTED_REGISTRATION_STATUSES }, submittedAt: { $gte: since } })
    .select("auctionId userId email mobilePhone phoneNormalized submittedAt firstTouch")
    .lean();
  return rows
    .map((r) => ({
      propertyId: productIdToSlug.get(String(r.auctionId)) || null,
      at: r.submittedAt,
      userId: r.userId ? String(r.userId) : null,
      emailKey: emailKey(r.email),
      phoneKey: phoneKey(r.phoneNormalized || r.mobilePhone),
      utm: utmOf(r.firstTouch || {}), // saved on registrations from 9 Nov 2026; {} before
    }))
    .filter((r) => r.propertyId);
}

const utmOf = (t = {}) => ({
  utm_source: t.utm_source || "", utm_medium: t.utm_medium || "", utm_campaign: t.utm_campaign || "",
  utm_content: t.utm_content || "", utm_term: t.utm_term || "", utm_id: t.utm_id || "", ad_id: t.ad_id || "",
});

/** Every lead per property since `since`, in one shape. `kind` drives the source label and channel. */
async function loadLeads(since, adSingleProperty) {
  const created = { createdAt: { $gte: since }, isQaTest: { $ne: true } };
  const contact = "fullName phone phoneNormalized email createdAt";
  const [prop, fb, ga, rn] = await Promise.all([
    PropertyLead.find(created).select(`${contact} propertySlug source buyerType firstTouch`).lean(),
    FacebookFormLead.find(created).select(`${contact} adId isOrganic toorak purpose utm_source utm_medium utm_campaign utm_content`).lean(),
    GeorgiaStLead.find(created).select(`${contact} buyerType source`).lean(),
    RensselaerAveLead.find(created).select(`${contact} buyerType source`).lean(),
  ]);
  const base = (l) => ({
    id: String(l._id),
    createdAt: l.createdAt,
    name: l.fullName || "",
    phone: l.phoneNormalized || l.phone || null,
    email: l.email || null,
  });
  return [
    ...prop.map((l) => ({
      ...base(l), propertyId: l.propertySlug, kind: /^finder-/.test(l.source || "") ? "finder" : "property_page",
      utm: utmOf(l.firstTouch), adId: (l.firstTouch && l.firstTouch.ad_id) || null, buyerTypeRaw: l.buyerType,
      landingPath: (l.firstTouch && l.firstTouch.landing_path) || null, // first page of the visit (blog leads)
    })),
    ...fb.map((l) => ({
      ...base(l),
      propertyId: (l.toorak && l.toorak.propertySlug) || (l.adId && adSingleProperty.get(l.adId)) || null,
      kind: l.isOrganic ? "meta_form_organic" : "meta_form",
      utm: utmOf(l), adId: l.adId || null, buyerTypeRaw: l.purpose,
    })),
    ...ga.map((l) => ({ ...base(l), propertyId: GEORGIA_ST_SLUG, kind: "property_page", utm: {}, adId: null, buyerTypeRaw: l.buyerType })),
    ...rn.map((l) => ({ ...base(l), propertyId: RENSSELAER_AVE_SLUG, kind: "property_page", utm: {}, adId: null, buyerTypeRaw: l.buyerType })),
  ].filter((l) => l.propertyId);
}

/** Email keys (lowercased) of leads who have a Vihara account. */
async function loadSignedUpEmails(emails) {
  if (!emails.length) return new Set();
  const users = await User.find({ email: { $in: emails } }).collation({ locale: "en", strength: 2 }).select("email").lean();
  return new Set(users.map((u) => emailKey(u.email)));
}

/** Texts, calls and emails to these phones and emails: our own Vtext, Maya's call log and Brevo's events. */
async function loadContactHistory(phoneKeys, emails) {
  const phones = phoneKeys.map(e164).filter(Boolean);
  const contacts = phones.length ? await VtextContact.find({ phoneE164: { $in: phones } }).select("phoneE164 optOut").lean() : [];
  const [messages, calls, emailEvents] = await Promise.all([
    contacts.length
      ? VtextMessage.find({ contactId: { $in: contacts.map((c) => c._id) } }).select("contactId direction status createdAt sentAt origin body").lean()
      : [],
    phones.length
      ? CallLog.find({ phone: { $in: [...phones, ...phoneKeys] } }).select("phone startedAt createdAt durationSeconds endedReason transcript summary recordingUrl structuredData grade").lean()
      : [],
    emails.length ? EmailEvent.find({ email: { $in: emails } }).select("email event subject messageId date").lean() : [],
  ]);
  return { contacts, messages, calls, emailEvents };
}

/**
 * Outreach health (Data health → Outreach health): when each pipe last did its job, read live from our own logs.
 * Prajwal's version comes from the nurture kit's health check; ours has no cron to watch, so the rule is simply
 * how long ago the last text, call, email or new lead was. ok under 2 days, warn under 5, down after.
 */
async function loadPipelines(now = new Date()) {
  const lastOf = async (Model, filter, field) => {
    const r = await Model.findOne(filter).sort({ [field]: -1 }).select(field).lean();
    return r && r[field] ? new Date(r[field]) : null;
  };
  const [lead1, lead2, lead3, text, call, email, adsRun] = await Promise.all([
    lastOf(PropertyLead, { isQaTest: { $ne: true } }, "createdAt"),
    lastOf(FacebookFormLead, { isQaTest: { $ne: true } }, "createdAt"),
    lastOf(RensselaerAveLead, {}, "createdAt"),
    lastOf(VtextMessage, { direction: "out", status: { $in: ["sent", "delivered", "read"] } }, "sentAt"),
    lastOf(CallLog, {}, "startedAt"),
    lastOf(EmailEvent, {}, "date"),
    PfSyncRun.findOne({ source: /ads/i }).lean(),
  ]);
  const lead = [lead1, lead2, lead3].filter(Boolean).sort((a, b) => b - a)[0] || null;
  const days = (d) => (d ? (now - d) / 86400000 : Infinity);
  const check = (id, name, last, what) => {
    const d = days(last);
    const status = d < 2 ? "ok" : d < 5 ? "warn" : "down";
    const ago = last ? (d < 1 ? "today" : `${Math.floor(d)} day${Math.floor(d) === 1 ? "" : "s"} ago`) : null;
    return {
      id, name, status, lastOkAt: last ? last.toISOString() : null,
      detail: last ? (status === "ok" ? `Last ${what} ${ago}.` : `No ${what} since ${ago}. Check that it is still running.`) : `No ${what} on record.`,
    };
  };
  const adsAt = adsRun && adsRun.lastSuccess ? new Date(adsRun.lastSuccess) : null;
  return [
    check("intake", "New leads", lead, "new lead"),
    check("sms", "VText texts", text, "text sent"),
    check("call", "Maya calls", call, "call"),
    check("email", "Brevo emails", email, "email event"),
    { ...check("meta", "Meta ads sync", adsAt, "ads sync"), status: !adsAt ? "down" : adsRun.ok === false ? "down" : days(adsAt) < 1 ? "ok" : "warn" },
  ];
}

/** Everything the page needs for [minDate, today]. `since` = the first instant of minDate, Pacific. */
async function loadInputs({ since, minDate, now = new Date() }) {
  const [properties, extraLinks, ads, adDays, adLinks, adSetStages, ga4Rows, clarityRows, blogPosts, socialPosts, syncRuns,
    utmLinks, ga4UtmRows, leadOwners, leadTasks, saleTasks, saleSettings, adLifetime, leadStages] = await Promise.all([
    loadProperties(),
    PfPropertyLink.find().sort({ sort: 1, label: 1 }).lean(),
    PfAd.find().lean(),
    PfAdDay.find({ date: { $gte: minDate } }).lean(),
    PfAdPropertyLink.find().lean(),
    PfAdSetStage.find().lean(),
    PfGa4PageDay.find({ date: { $gte: minDate } }).lean(),
    PfClarityPageDay.find({ date: { $gte: minDate } }).lean(),
    PfBlogPost.find().lean(),
    // The window's posts, plus every post linked to a property at any age (Property → Content is all time).
    PfSocialPost.find({ $or: [{ publishedAt: { $gte: minDate } }, { propertyId: { $ne: null } }] }).lean(),
    PfSyncRun.find().lean(),
    PfUtmLink.find().sort({ createdAt: -1 }).lean(),
    PfGa4UtmDay.find({ date: { $gte: minDate } }).lean(),
    PfLeadOwner.find().lean(),
    // Open tasks, plus ones done in the window.
    PfLeadTask.find({ $or: [{ doneAt: null }, { doneAt: { $gte: since } }] }).lean(),
    PfSaleTask.find({ $or: [{ doneAt: null }, { doneAt: { $gte: new Date(Date.now() - 60 * 86400000) } }] }).lean(),
    PfSaleSetting.find().lean(),
    PfAdDay.aggregate([{ $group: { _id: "$adId", spend: { $sum: "$spend" }, impressions: { $sum: "$impressions" }, clicks: { $sum: "$clicks" }, leads: { $sum: "$metaLeads" }, firstDay: { $min: "$date" } } }]),
    PfLeadStage.find().lean(),
  ]);
  const productIdToSlug = new Map(properties.map((p) => [p._id, p.id]));
  const adProps = new Map();
  for (const l of adLinks) adProps.set(l.adId, [...(adProps.get(l.adId) || []), l.propertyId]);
  const adSingleProperty = new Map([...adProps].filter(([, ids]) => ids.length === 1).map(([id, ids]) => [id, ids[0]]));

  const [registrations, leads] = await Promise.all([loadRegistrations(since, productIdToSlug), loadLeads(since, adSingleProperty)]);
  const phoneKeys = [...new Set(leads.map((l) => phoneKey(l.phone)).filter((k) => k.length === 10))];
  const emails = [...new Set(leads.map((l) => emailKey(l.email)).filter(Boolean))];
  const [signedUpEmails, history] = await Promise.all([loadSignedUpEmails(emails), loadContactHistory(phoneKeys, emails)]);

  const ownerByLead = new Map(leadOwners.map((o) => [o.leadId, o.owner]));
  const pastMatches = await loadPastMatches({ funnelProps: properties, adProps, adSingleProperty, ownerByLead, now }).catch((e) => { console.error("past matches failed:", e.message); return null; });

  return {
    pastMatches, properties, extraLinks, ads, adDays, adLinks, adSetStages, ga4Rows, clarityRows, blogPosts, socialPosts, syncRuns,
    utmLinks, ga4UtmRows, leadOwners, leadTasks, saleTasks, saleSettings, adLifetime, leadStages, pipelines: await loadPipelines(now), rounds: await loadRounds(properties),
    registrations, leads, signedUpEmails, ...history,
  };
}

module.exports = { loadInputs, COUNTED_REGISTRATION_STATUSES, GEORGIA_ST_SLUG, RENSSELAER_AVE_SLUG };
