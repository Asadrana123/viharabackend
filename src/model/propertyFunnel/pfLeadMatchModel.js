// model/propertyFunnel/pfLeadMatchModel.js
//
// Property Funnel v4.1: which open homes fit a lead, best first, up to 3 per lead. Mirrors Prajwal's nurture kit
// table `lead_matches` (rank, origin, score, reasons, flags). Rewritten whenever the Property Funnel page's
// matching refreshes (services/propertyFunnel/pastMatches.js); nothing else reads or writes it.
// The told / opened / replied columns of the kit are not here: our nurture system doesn't send "a new deal fits" yet.
const mongoose = require("mongoose");

const schema = new mongoose.Schema(
  {
    leadKey: { type: String, required: true }, // one person: their 10-digit phone, else their email
    propertyId: { type: String, required: true }, // listing slug
    rank: { type: Number, required: true }, // 1 = best
    score: { type: Number, required: true },
    origin: { type: String, enum: ["entry", "ad", "rules"], required: true },
    reasons: { type: [String], default: [] },
    flags: { type: [String], default: [] },
    matchedAt: { type: Date, default: Date.now },
  },
  { collection: "pf_lead_matches" }
);
schema.index({ leadKey: 1, propertyId: 1 }, { unique: true });
schema.index({ propertyId: 1, score: -1 });

module.exports = mongoose.model("PfLeadMatch", schema);
