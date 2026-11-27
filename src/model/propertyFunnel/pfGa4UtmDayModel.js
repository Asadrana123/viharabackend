// model/propertyFunnel/pfGa4UtmDayModel.js
//
// Property Funnel v4: GA4 sessions per UTM link per day (our links carry utm_id=lk-xxxxxx, which GA4 reports as
// sessionCampaignId). Mirrors `ga4_utm_days`. Dates are Pacific.
const mongoose = require("mongoose");

const schema = new mongoose.Schema(
  {
    date: { type: String, required: true }, // YYYY-MM-DD, Pacific
    campaignId: { type: String, required: true },
    sourceMedium: { type: String, default: "" },
    term: { type: String, default: "" },
    sessions: { type: Number, default: 0 },
  },
  { collection: "pf_ga4_utm_days" }
);
schema.index({ date: 1 });

module.exports = mongoose.model("PfGa4UtmDay", schema);
