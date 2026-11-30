// model/propertyFunnel/pfUtmLinkModel.js
//
// Property Funnel v4, Links tab: one tracked link made in the admin. Built by services/propertyFunnel/utm.js
// buildLink; its `id` ("lk-xxxxxx") is also the link's utm_id, which is how visits, leads and registrations
// are matched back to it. Mirrors `utm_links` in Prajwal's db/property-funnel.sql.
const mongoose = require("mongoose");

const pfUtmLinkSchema = new mongoose.Schema(
  {
    id: { type: String, required: true, unique: true },
    name: { type: String, required: true },
    propertyId: { type: String, default: null },
    preset: { type: String, required: true },
    channel: { type: String, required: true },
    destination: { type: String, required: true },
    source: { type: String, required: true },
    medium: { type: String, required: true },
    campaign: { type: String, required: true },
    content: { type: String, default: null },
    term: { type: String, default: null },
    url: { type: String, required: true },
    urlTags: { type: String, required: true },
    status: { type: String, enum: ["active", "archived"], default: "active" },
    notes: { type: String, default: null },
    sharedWith: { type: String, default: null },
    locked: { type: Boolean, default: false },
    createdBy: { type: String, default: null },
  },
  { timestamps: true, collection: "pf_utm_links" }
);

module.exports = mongoose.model("PfUtmLink", pfUtmLinkSchema);
