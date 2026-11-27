// model/propertyFunnel/pfLeadTaskModel.js
//
// Property Funnel v4: a follow-up task on a lead (lead panel → Tasks). Mirrors `lead_tasks`.
const mongoose = require("mongoose");

const schema = new mongoose.Schema(
  {
    id: { type: String, required: true, unique: true }, // "tk-xxxxxxxx"
    leadId: { type: String, required: true, index: true },
    title: { type: String, required: true },
    dueAt: { type: Date, required: true },
    doneAt: { type: Date, default: null },
    assignee: { type: String, default: null },
    source: { type: String, enum: ["manual", "call"], default: "manual" },
    createdBy: { type: String, default: null },
  },
  { timestamps: true, collection: "pf_lead_tasks" }
);
schema.index({ doneAt: 1, dueAt: 1 });

module.exports = mongoose.model("PfLeadTask", schema);
