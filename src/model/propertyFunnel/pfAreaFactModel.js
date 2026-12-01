// model/propertyFunnel/pfAreaFactModel.js
//
// Signal Terminal area numbers (Asad's monthly area-facts file): one row per area and measure.
// Each upload writes its rows under a new batch id; the active batch is the newest "loaded" row in
// pf_area_fact_uploads. Old batches are deleted once the new one is in. ~60k rows a month.
const mongoose = require("mongoose");

const pfAreaFactSchema = new mongoose.Schema(
  {
    batch: { type: String, required: true },
    areaId: { type: String, required: true }, // zip:07002, county:39035, cbsa:17410
    areaName: String,
    level: { type: String, enum: ["zip", "county", "metro"], required: true },
    countyId: { type: String, default: null },
    metroId: { type: String, default: null },
    measure: { type: String, required: true },
    value: { type: Number, default: null },
    unit: String,
    period: String,
    source: String,
    sourceLink: String,
    creditLine: String,
    status: { type: String, enum: ["ok", "do_not_use", "no_data"], required: true },
    note: String,
  },
  { collection: "pf_area_facts", versionKey: false }
);
pfAreaFactSchema.index({ batch: 1, areaId: 1 });
pfAreaFactSchema.index({ batch: 1, level: 1 });

module.exports = mongoose.model("PfAreaFact", pfAreaFactSchema);
