// model/propertyFunnel/pfAreaFactUploadModel.js
//
// One row per area-facts upload: who, when, which month, how many rows. The newest "loaded" row is the
// data the Property Funnel shows. Refused uploads are kept too, with their problems, so we can see what went wrong.
const mongoose = require("mongoose");

const pfAreaFactUploadSchema = new mongoose.Schema(
  {
    batch: { type: String, required: true, unique: true },
    fileName: { type: String, required: true },
    month: { type: String, default: null }, // "2026-11"
    version: { type: Number, default: 1 }, // 2 for area-facts-2026-11-v2.zip
    status: { type: String, enum: ["loading", "loaded", "refused", "replaced"], required: true },
    summary: { type: Object, default: {} }, // rows, zip, county, metro, ok, do_not_use, no_data
    problems: { type: [String], default: [] },
    uploadedBy: { type: String, default: null },
    uploadedAt: { type: Date, default: Date.now },
    loadedAt: { type: Date, default: null },
  },
  { collection: "pf_area_fact_uploads", versionKey: false }
);
pfAreaFactUploadSchema.index({ status: 1, loadedAt: -1 });

module.exports = mongoose.model("PfAreaFactUpload", pfAreaFactUploadSchema);
