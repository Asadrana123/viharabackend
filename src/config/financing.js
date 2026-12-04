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

// The same names in Spanish, for Spanish emails and texts (the website has its own copy in dealStrings.ts).
const LOAN_LABELS_ES = {
  residential: "Préstamo hipotecario",
  fha: "Préstamo FHA",
  va: "Préstamo VA",
  dscr: "Préstamo para propiedad de renta (DSCR)",
  fix_flip: "Préstamo para remodelar y vender",
  other: "Otro",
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

// The financing disclaimer (Prajwal, 3 Dec 2026; a draft until their lawyer checks it). Admins can change the words in
// Manage Listings → Financing → Disclaimer wording (services/property/financingDisclaimer.js); these are the defaults.
//   formNote   small grey text under the Financing choice on the deal form, on every property with financing on
//   exitNote   the "One last step" screen before a buyer leaves for a lender's application, and the terms' Financing
//              section (without its bold "Before you continue:" lead). The text up to the first colon is shown in bold.
const DISCLAIMER_DEFAULTS = {
  formNote: "Vihara is not a lender and does not make loans or credit decisions. Financing is offered by an independent lending partner.",
  formNoteEs: "Vihara no es un prestamista y no otorga préstamos ni toma decisiones de crédito. El financiamiento lo ofrece un socio hipotecario independiente.",
  exitNote: "Before you continue: you're leaving Vihara for our independent lending partner's website. Vihara is not a lender or mortgage broker and does not make loans, set rates or terms, or approve credit. Any loan application, pre-approval, rate, fee or decision is between you and the lender, under their terms and privacy policy. Vihara is not responsible for the lender's services, decisions or communications. Choosing financing does not change your offer or your place in the sale. Loan approval is not guaranteed.",
  exitNoteEs: "Antes de continuar: estás saliendo de Vihara hacia el sitio web de nuestro socio hipotecario independiente. Vihara no es un prestamista ni un corredor hipotecario y no otorga préstamos, fija tasas o condiciones, ni aprueba crédito. Cualquier solicitud, precalificación, tasa, cargo o decisión sobre el préstamo es entre tú y el prestamista, bajo sus términos y su política de privacidad. Vihara no es responsable de los servicios, decisiones o comunicaciones del prestamista. Elegir financiamiento no cambia tu oferta ni tu lugar en la venta. La aprobación del préstamo no está garantizada.",
  // The short version (Prajwal, 4 Dec 2026): the deal sheet's financing card and the result screen's pre-approval block.
  shortNote: "Vihara is not a lender and does not make loans or credit decisions. Any loan is between you and our independent lending partner, under their terms. Loan approval is not guaranteed.",
  shortNoteEs: "Vihara no es un prestamista y no otorga préstamos ni toma decisiones de crédito. Cualquier préstamo es entre tú y nuestro socio hipotecario independiente, bajo sus términos. La aprobación del préstamo no está garantizada.",
};
const DISCLAIMER_FIELDS = Object.keys(DISCLAIMER_DEFAULTS);

module.exports = {
  DISCLAIMER_DEFAULTS, DISCLAIMER_FIELDS,
  LOAN_SPOKEN, offeredLoans, paymentFact,
  LOAN_TYPES, LOAN_LABELS, LOAN_LABELS_ES, PARTNER_TYPES, PARTNER_STATUSES, PARTNER_STATUS_LABELS, FINANCEABILITY_LABELS, SEED_PARTNERS,
};
