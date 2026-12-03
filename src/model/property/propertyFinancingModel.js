// The internal side of one property's financing: every loan type's partner, terms and partner status. It lives outside
// productModel on purpose: product documents go out on public endpoints, and none of this may reach a buyer.
// What buyers may see (on/off, loan names, minimum down) is copied to product.financing by financingService.
const mongoose = require("mongoose");
const { LOAN_TYPES, PARTNER_STATUSES } = require("../../config/financing");

const loanSchema = new mongoose.Schema(
  {
    loanType: { type: String, enum: LOAN_TYPES, required: true },
    otherName: { type: String, default: "" }, // "other" only: the name buyers see
    otherNameEs: { type: String, default: "" }, // the same on Spanish pages (blank = otherName)
    enabled: { type: Boolean, default: false },
    partnerId: { type: mongoose.Schema.Types.ObjectId, ref: "financingPartner", default: null },
    minDownPct: { type: Number, default: null },
    rateRange: { type: String, default: "" },
    maxLtv: { type: Number, default: null },
    partnerStatus: { type: String, enum: PARTNER_STATUSES, default: "pending" },
    partnerStatusAt: { type: Date, default: null }, // when the status last changed
    internalNote: { type: String, default: "" },
    // The partner's own application (https). When set, /deal financing buyers skip our loan questions and, after
    // sign-up, see the disclaimer and a button to it. Internal: buyers get the link, never the text of it on our pages.
    applicationUrl: { type: String, default: "" },
    updatedBy: { type: String, default: "" },
    updatedAt: { type: Date, default: null },
  },
  { _id: false }
);

const propertyFinancingSchema = new mongoose.Schema(
  {
    propertyId: { type: mongoose.Schema.Types.ObjectId, ref: "productModel", required: true, unique: true },
    loans: { type: [loanSchema], default: [] },
  },
  { timestamps: true }
);

module.exports = mongoose.model("propertyFinancing", propertyFinancingSchema);
