// model/propertyFunnel/pfSaleTaskModel.js
//
// Property Funnel v4: a job for one sale round (auction panel → Jobs): "Reminder text to every lead",
// "Edit and post reel 1 of 3". One per sale round per countdown / goal-plan step. Mirrors `sale_tasks`.
const mongoose = require("mongoose");

const schema = new mongoose.Schema(
  {
    id: { type: String, required: true, unique: true }, // "st-xxxxxxxx"
    propertyId: { type: String, required: true }, // listing slug
    round: { type: Number, default: 1 },
    kind: { type: String, enum: ["VText", "Email", "Call", "Social", "Video", "Ads", "Dev", "Other"], default: "Other" },
    title: { type: String, required: true },
    dueAt: { type: Date, required: true },
    doneAt: { type: Date, default: null },
    assignee: { type: String, default: null },
    step: { type: String, default: null }, // countdown / plan step it came from, so it isn't added twice
    createdBy: { type: String, default: null },
  },
  { timestamps: true, collection: "pf_sale_tasks" }
);
schema.index({ propertyId: 1, doneAt: 1 });
// One job per sale round per step (steps made by hand have no step and aren't limited).
schema.index({ propertyId: 1, round: 1, step: 1 }, { unique: true, partialFilterExpression: { step: { $type: "string" } } });

module.exports = mongoose.model("PfSaleTask", schema);
