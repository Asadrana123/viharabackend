// Change history of a property's Financing tab: one entry per changed field.
const mongoose = require("mongoose");

const financingChangeSchema = new mongoose.Schema({
  propertyId: { type: mongoose.Schema.Types.ObjectId, ref: "productModel", required: true },
  userId: { type: mongoose.Schema.Types.ObjectId, ref: "userModel", default: null },
  userName: { type: String, default: "" },
  field: { type: String, required: true }, // "enabled", "financeability", "dscr.partner"
  oldValue: { type: String, default: "" },
  newValue: { type: String, default: "" },
  text: { type: String, required: true }, // "turned on Rental loan (DSCR), partner Fay Financing"
  at: { type: Date, default: Date.now },
});
financingChangeSchema.index({ propertyId: 1, at: -1 });

module.exports = mongoose.model("financingChange", financingChangeSchema);
