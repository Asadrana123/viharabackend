// services/propertyFunnel/leadStageService.js
//
// Property Funnel v4, lead panel → Meta stage: tell Meta which leads became real buyers (Qualified, Registered
// bidder, Bid placed, Won / funded), so ads find more people like them. Each press sends ONE Conversions API
// event for the lead, THROUGH ZERNIO (POST /v1/events), as Prajwal's nurture kit does: services/propertyFunnel/zernioEvents.js.
// (Prajwal's decision, 27 Nov 2026. An earlier version sent straight to Meta with metaCapiService.)
//
//   - sent once: a stage already sent is never sent again (the event id is stable, so Meta dedupes a retry too)
//   - Undo only unmarks it in our records; Meta keeps what it got
//   - a failed send is saved as failed and sent again on the next press
//   - no test code by default: events count in reporting. A deliberate test passes its own `send` that adds testCode.

const mongoose = require("mongoose");
const PfLeadStage = require("../../model/propertyFunnel/pfLeadStageModel");
const PropertyLead = require("../../model/leads/propertyLeadModel");
const FacebookFormLead = require("../../model/leads/facebookFormLeadModel");
const GeorgiaStLead = require("../../model/leads/georgiaStLeadModel");
const RensselaerAveLead = require("../../model/leads/rensselaerAveLeadModel");
const { buildStageEvent, sendEvents } = require("./zernioEvents");
const { InputError } = require("./workService");

const BUTTONS = { qualified: "QualifiedLead", registered: "CompleteRegistration", bid: "BidPlaced", won: "Purchase" };

/** The lead behind a lead id (the page's ids are Mongo ids from any of the four lead collections). */
async function findLead(leadId) {
  if (!mongoose.isValidObjectId(leadId)) return null;
  for (const Model of [PropertyLead, FacebookFormLead, GeorgiaStLead, RensselaerAveLead]) {
    const l = await Model.findById(leadId).select("fullName email phone phoneNormalized firstTouch fbp fbc clientIp clientUserAgent leadgenIds formSubmissions").lean();
    if (!l) continue;
    // Instant Form leads: Meta's own lead id (the latest submission's), sent as lead_id on every stage event.
    const subs = Array.isArray(l.formSubmissions) ? l.formSubmissions : [];
    const metaLeadId = (subs.length && subs[subs.length - 1].leadgenId) || (l.leadgenIds || []).slice(-1)[0] || null;
    const { formSubmissions, leadgenIds, ...rest } = l;
    return { ...rest, metaLeadId };
  }
  return null;
}

const out = (r, alreadySent) => ({
  stage: r.stage, at: new Date(r.at).toISOString(), setBy: r.setBy || "admin", value: r.value ?? null, metaStatus: r.metaStatus,
  metaError: r.metaError ?? null, undoneAt: r.undoneAt ? new Date(r.undoneAt).toISOString() : null, alreadySent,
});

/** Lead stages as the page's `Lead.metaStages`, grouped by lead. */
const stagesByLead = (rows) => {
  const m = new Map();
  for (const r of rows) m.set(r.leadId, [...(m.get(r.leadId) || []), out(r, true)].map(({ alreadySent, ...s }) => s));
  return m;
};

/** body: { stage: "qualified" | "registered" | "bid" | "won", value?: USD (won only), undo?: true } */
async function setStage(leadId, body, by, send = (event) => sendEvents([event])) {
  const stage = BUTTONS[body.stage];
  if (!stage) throw new InputError("stage must be qualified, registered, bid or won");
  const undo = body.undo === true;
  const value = typeof body.value === "number" && Number.isFinite(body.value) ? Math.round(body.value * 100) / 100 : null;
  if (stage === "Purchase" && !undo && !(value > 0)) throw new InputError("Add Vihara's revenue in USD for Won / funded");

  const lead = await findLead(leadId);
  if (!lead) throw new InputError("No lead with that id", 404);
  const cur = await PfLeadStage.findOne({ leadId, stage }).lean();

  if (undo) {
    if (!cur || cur.undoneAt) throw new InputError("That stage isn't marked on this lead", 404);
    const r = await PfLeadStage.findOneAndUpdate({ leadId, stage }, { $set: { undoneAt: new Date() } }, { new: true }).lean();
    return out(r, true);
  }
  // Already sent (or skipped): pressing it again only marks it again, Meta gets nothing new.
  if (cur && (cur.metaStatus === "sent" || cur.metaStatus === "skipped")) {
    const r = cur.undoneAt ? await PfLeadStage.findOneAndUpdate({ leadId, stage }, { $set: { undoneAt: null } }, { new: true }).lean() : cur;
    return out(r, true);
  }

  const eventId = cur ? cur.eventId : `${leadId}_${stage}`; // the kit's id rule: <leadId>_<EventName>
  const at = cur ? cur.at : new Date();
  await PfLeadStage.updateOne(
    { leadId, stage },
    { $set: { at, setBy: by || null, value: stage === "Purchase" ? value : null, metaStatus: "pending", metaError: null, undoneAt: null }, $setOnInsert: { eventId } },
    { upsert: true },
  );
  let sent;
  try {
    sent = await send(buildStageEvent({ id: leadId, ...lead, phone: lead.phoneNormalized || lead.phone }, stage, { at, value }));
  } catch (e) {
    sent = { success: false, error: e.message }; // e.g. older than 7 days
  }
  const r = await PfLeadStage.findOneAndUpdate(
    { leadId, stage },
    { $set: sent.success ? { metaStatus: "sent", metaError: null } : { metaStatus: "failed", metaError: String(sent.error || "Meta did not accept it").slice(0, 300) } },
    { new: true },
  ).lean();
  return out(r, false);
}

module.exports = { setStage, stagesByLead, BUTTONS };
