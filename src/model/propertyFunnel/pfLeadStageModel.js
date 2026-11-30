// model/propertyFunnel/pfLeadStageModel.js
//
// Property Funnel v4, lead panel → Meta stage: which funnel stage marketing marked on a lead, and whether Meta
// got the Conversions API event for it. One row per lead per stage; sent once (Meta can't take an event back,
// so "Undo" only unmarks it in our records). Mirrors the nurture kit's `lead_stages`.
const mongoose = require("mongoose");

const schema = new mongoose.Schema(
  {
    leadId: { type: String, required: true },
    stage: { type: String, enum: ["Lead", "QualifiedLead", "CompleteRegistration", "BidPlaced", "Purchase"], required: true },
    at: { type: Date, required: true },
    setBy: { type: String, default: null },
    value: { type: Number, default: null }, // Purchase only: Vihara's revenue in USD
    metaStatus: { type: String, enum: ["pending", "sent", "failed", "skipped"], default: "pending" },
    metaError: { type: String, default: null },
    eventId: { type: String, required: true }, // dedupe id sent to Meta, stable per lead and stage
    undoneAt: { type: Date, default: null },
  },
  { timestamps: true, collection: "pf_lead_stages" }
);
schema.index({ leadId: 1, stage: 1 }, { unique: true });

module.exports = mongoose.model("PfLeadStage", schema);
