// Settings shared by every property's financing: one document (services/property/financingDisclaimer.js always reads
// and writes it with an empty filter). Today: the disclaimer wording, so it can change without a code change.
const mongoose = require("mongoose");

const text = { type: String, default: "" };

const financingSettingsSchema = new mongoose.Schema(
  {
    // Blank = the default in config/financing.js DISCLAIMER_DEFAULTS.
    formNote: text,
    formNoteEs: text,
    exitNote: text,
    exitNoteEs: text,
    shortNote: text,
    shortNoteEs: text,
    updatedBy: text,
  },
  { timestamps: true }
);

module.exports = mongoose.model("financingSettings", financingSettingsSchema);
