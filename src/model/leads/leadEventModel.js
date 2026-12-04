// One step a /deal buyer took (Prajwal's deal sheet funnel, 4 Dec 2026): sign-up, email delivered / opened / clicked,
// sheet viewed, PDF downloaded, call booked, registered, approved, financing apply shown / clicked, bid, won.
// Written by services/leads/leadEvents.js only. meta never holds an email, phone or name.
const mongoose = require("mongoose");
const { LEAD_EVENTS, EVENT_SOURCES } = require("../../config/leadEvents");

const leadEventSchema = new mongoose.Schema(
  {
    leadId: { type: mongoose.Schema.Types.ObjectId, ref: "propertyLeadModel", required: true },
    propertySlug: { type: String, default: "" }, // copied from the lead, so the funnel groups without a join
    event: { type: String, enum: LEAD_EVENTS, required: true },
    source: { type: String, enum: EVENT_SOURCES, default: "system" },
    meta: { type: mongoose.Schema.Types.Mixed, default: null },
    isTest: { type: Boolean, default: false }, // the lead's isTest / isQaTest when the event was written
    // Same event from the same delivery (a Brevo retry, a webhook sent twice) is saved once.
    dedupKey: { type: String, default: undefined },
    at: { type: Date, default: Date.now },
  },
  { versionKey: false }
);

leadEventSchema.index({ propertySlug: 1, event: 1, at: 1 });
leadEventSchema.index({ leadId: 1, at: 1 });
leadEventSchema.index({ dedupKey: 1 }, { unique: true, sparse: true });

module.exports = mongoose.model("leadEvent", leadEventSchema);
