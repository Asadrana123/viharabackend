// The lenders behind our financing (Manage Listings → Financing → Manage partners). Internal: never sent to buyers.
// Partners are switched to inactive, never deleted, so old properties and leads keep their record.
const mongoose = require("mongoose");
const { LOAN_TYPES, PARTNER_TYPES } = require("../../config/financing");

const text = { type: String, default: "", trim: true };

const financingPartnerSchema = new mongoose.Schema(
  {
    name: { type: String, required: true, trim: true },
    nameKey: { type: String, required: true, unique: true }, // lower-case name: one entry per company
    type: { type: String, enum: PARTNER_TYPES, required: true },
    loanTypes: { type: [{ type: String, enum: LOAN_TYPES }], default: [] },
    contactName: text,
    email: text,
    phone: text,
    states: { type: [String], default: [] }, // ["TX", "CA"]; empty = not filled in
    active: { type: Boolean, default: true },
    notes: text,
  },
  { timestamps: true }
);

module.exports = mongoose.model("financingPartner", financingPartnerSchema);
