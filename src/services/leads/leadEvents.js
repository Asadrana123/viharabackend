// services/leads/leadEvents.js
//
// The /deal funnel's event log (model/leads/leadEventModel.js). logLeadEvent never throws and never blocks the
// request it rides on: a lost event must not lose a sign-up, an email or a redirect.
const mongoose = require("mongoose");
const LeadEvent = require("../../model/leads/leadEventModel");
const PropertyLead = require("../../model/leads/propertyLeadModel");
const { LEAD_EVENTS } = require("../../config/leadEvents");

// meta keeps small facts only: never an email, phone or name (they'd end up in exports and dashboards).
const BANNED_META = /email|phone|name|mobile/i;
function cleanMeta(meta) {
  if (!meta || typeof meta !== "object") return null;
  const out = {};
  for (const [k, v] of Object.entries(meta)) {
    if (BANNED_META.test(k) || v === undefined || v === null || v === "") continue;
    out[k] = typeof v === "string" ? v.slice(0, 300) : v;
  }
  return Object.keys(out).length ? out : null;
}

/**
 * Save one event on a lead.
 * @param {object|string} lead  the lead (needs _id, propertySlug, isTest / isQaTest), or its id
 * @param {string} event        config/leadEvents.js LEAD_EVENTS
 * @param {object} [o]          { source, meta, at, dedupKey }
 * @returns {Promise<boolean>}  saved (false when skipped, a duplicate, or it failed)
 */
async function logLeadEvent(lead, event, { source = "system", meta = null, at = new Date(), dedupKey } = {}) {
  try {
    if (!LEAD_EVENTS.includes(event)) throw new Error(`unknown event ${event}`);
    let l = lead;
    if (!l || typeof l !== "object" || !l.propertySlug) {
      const id = l?._id || l;
      if (!mongoose.isValidObjectId(id)) return false;
      l = await PropertyLead.findById(id).select("propertySlug isTest isQaTest").lean();
      if (!l) return false;
    }
    await LeadEvent.create({
      leadId: l._id,
      propertySlug: l.propertySlug || "",
      event,
      source,
      meta: cleanMeta(meta),
      isTest: l.isTest === true || l.isQaTest === true,
      at,
      ...(dedupKey ? { dedupKey: String(dedupKey).slice(0, 300) } : {}),
    });
    return true;
  } catch (err) {
    if (err?.code !== 11000) console.error(`[lead-events] ${event} not saved for lead ${lead?._id || lead}:`, err.message);
    return false;
  }
}

/** Fire and forget. */
const track = (...args) => void logLeadEvent(...args);

/**
 * The /deal lead a person has for a property: by deal ref first (the vh_ref cookie / ?lt=), else by email.
 * @returns {Promise<object|null>} lean lead with _id, propertySlug, isTest, isQaTest
 */
async function findDealLead({ ref, leadId, email, propertySlug }) {
  const fields = "_id propertySlug isTest isQaTest email ref";
  if (leadId && mongoose.isValidObjectId(leadId)) {
    const l = await PropertyLead.findOne({ _id: leadId, form: "deal" }).select(fields).lean();
    if (l && (!propertySlug || l.propertySlug === propertySlug)) return l;
  }
  if (ref && /^VH-[A-Z0-9]{4}$/i.test(String(ref))) {
    const l = await PropertyLead.findOne({ ref: String(ref).toUpperCase() }).select(fields).lean();
    if (l && (!propertySlug || l.propertySlug === propertySlug)) return l;
  }
  const mail = String(email || "").trim().toLowerCase();
  if (!mail) return null;
  return PropertyLead.findOne({ form: "deal", email: mail, ...(propertySlug ? { propertySlug } : {}) })
    .sort({ createdAt: -1 })
    .select(fields)
    .lean();
}

/** A bid, as bid_placed on the bidder's deal lead for this property, matched by email (their registration or user). */
function trackBid(auction, registration, { amount, bidId } = {}) {
  if (!auction?.slug || !registration?.email) return;
  findDealLead({ email: registration.email, propertySlug: auction.slug })
    .then((lead) => lead && logLeadEvent(lead, "bid_placed", { source: "web", meta: { amount, bidId: bidId ? String(bidId) : undefined }, ...(bidId ? { dedupKey: `bid|${bidId}` } : {}) }))
    .catch((e) => console.error("[lead-events] bid not matched:", e.message));
}

module.exports = { logLeadEvent, track, findDealLead, cleanMeta, trackBid };
