// model/propertyFunnel/pfSaleSettingModel.js
//
// Property Funnel v4: dashboard-only settings for a sale round: the registration goal. Mirrors `sale_settings`.
// The sale itself (date, status, starting bid) is NOT here: it belongs to the listing (Manage Listings).
const mongoose = require("mongoose");

const schema = new mongoose.Schema(
  {
    propertyId: { type: String, required: true },
    round: { type: Number, default: 1 },
    registrationGoal: { type: Number, default: null },
  },
  { timestamps: true, collection: "pf_sale_settings" }
);
schema.index({ propertyId: 1, round: 1 }, { unique: true });

module.exports = mongoose.model("PfSaleSetting", schema);
