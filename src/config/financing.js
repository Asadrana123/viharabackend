// config/financing.js
//
// Per-property financing (Manage Listings → Financing). Loan type keys are the ones saved on leads (loanType) and used
// by the website's lib/property/financing.ts; change both together. Buyers only ever see the loan name, never a partner.

const LOAN_TYPES = ["residential", "fha", "va", "dscr", "fix_flip", "other"];
const LOAN_LABELS = {
  residential: "Home loan",
  fha: "FHA loan",
  va: "VA loan",
  dscr: "Rental loan (DSCR)",
  fix_flip: "Fix-and-flip loan",
  other: "Other",
};

const PARTNER_TYPES = ["bank", "mortgage_lender", "private_lender", "hard_money_lender"];
const PARTNER_STATUSES = ["pending", "approved", "declined"];
const PARTNER_STATUS_LABELS = { pending: "Pending review", approved: "Approved", declined: "Declined" };

// What a home can qualify for (productModel.financeability), for the change history.
const FINANCEABILITY_LABELS = {
  unknown: "Unknown",
  owner_ready: "Home loan OK (owner-occupant)",
  dscr_ready: "Rental loan (DSCR) OK",
  cash_bridge_only: "Cash or bridge only (needs major work)",
};

// Created the first time the Partners list is opened while it is empty (services/property/financingService.js).
const SEED_PARTNERS = [
  { name: "Premier Mortgage", type: "mortgage_lender", loanTypes: ["residential"], notes: "Residential home loans" },
  { name: "Fay Financing", type: "private_lender", loanTypes: ["dscr", "fix_flip"], notes: "DSCR and fix-and-flip" },
];

// How Maya says each loan on a call.
const LOAN_SPOKEN = {
  residential: "a regular home loan", fha: "an F H A loan", va: "a V A loan", dscr: "a rental loan, D S C R", fix_flip: "a fix-and-flip loan",
};

/** The loans buyers are offered on this property ([] = cash only). product.financing never carries a partner. */
const offeredLoans = (product) => (product?.financing?.enabled === true ? product.financing.loans || [] : []);

/** "Cash only" / "Cash or financing (Home loan)", for Maya's facts. spoken = the words she says out loud. */
function paymentFact(product, { spoken = false } = {}) {
  const loans = offeredLoans(product).map((l) => (spoken && LOAN_SPOKEN[l.loanType]) || l.name).filter(Boolean);
  if (!loans.length) return "Cash only";
  return spoken ? `Cash or financing: ${loans.join(", or ")}` : `Cash or financing (${loans.join(", ")})`;
}

module.exports = {
  LOAN_SPOKEN, offeredLoans, paymentFact,
  LOAN_TYPES, LOAN_LABELS, PARTNER_TYPES, PARTNER_STATUSES, PARTNER_STATUS_LABELS, FINANCEABILITY_LABELS, SEED_PARTNERS,
};
