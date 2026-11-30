// model/propertyFunnel/pfLeadOwnerModel.js
//
// Property Funnel v4: who on the team owns a lead's follow-up (lead panel → Owner). One row per lead.
// leadId is the lead's _id as the page shows it (a string). Mirrors `lead_owners`.
const mongoose = require("mongoose");

const schema = new mongoose.Schema(
  {
    leadId: { type: String, required: true, unique: true },
    owner: { type: String, required: true }, // team first name, see services/propertyFunnel/team.js
    setBy: { type: String, default: null },
  },
  { timestamps: true, collection: "pf_lead_owners" }
);

module.exports = mongoose.model("PfLeadOwner", schema);
