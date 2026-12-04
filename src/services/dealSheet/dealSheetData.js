// services/dealSheet/dealSheetData.js
//
// The data behind a /deal lead's private deal sheet: the `window.DEAL_SHEET` object the website's template
// (vihara-next lib/dealSheet/template.ts) renders, plus the Brevo E1 parameters that repeat its words.
// Figures come only from the deal's inventory record, the same one behind /listing/<slug>:
// market value = investmentData.valuation.ViharaValue, rent = investmentData.rental.estimatedMonthlyRent.
const { DateTime } = require("luxon");
const { resolvePropertyTimezone } = require("../../utils/resolveTimezone");
const { advisorFor, isCashOnly, sheetUrl, bookKey, applyUrl, applyShort, pdfUrl } = require("../../config/dealSheet");
const { LOAN_LABELS, LOAN_LABELS_ES } = require("../../config/financing");
const { getSiteUrl, listingPageUrl } = require("../../config/siteUrls");
const { esDate, esTime, saleStart } = require("../../config/leadLanguage");

const pos = (n) => (Number.isFinite(Number(n)) && Number(n) > 0 ? Number(n) : null);

// productModel.propertyType → the sheet's hero tag.
const TYPE = {
  "Single Family": "single_family",
  "Condo, Townhouse, other single unit": "condo",
  "Multi-family": "multi_family",
};
// productModel.assetType → the photo tag ("Bank-owned · Online sale").
const SALE_TYPE = { "Reo Bank Owned": "Bank-owned", "Foreclosure Homes": "Foreclosure", "Short Sale": "Short sale" };
// The lead's down payment (buyBox DOWN_PAYMENT values) → the sheet's keys.
const DOWN = { "10%": "10", "20%": "20", "More than 20%": "20_plus", "Under 10%": "under_10", "10-20%": "10_20", "20-30%": "20_30", "30% or more": "30_plus" };

function splitName(fullName) {
  const parts = String(fullName || "").trim().split(/\s+/).filter(Boolean);
  const cap = (s) => (s ? s.charAt(0).toUpperCase() + s.slice(1) : "");
  return { firstName: cap(parts[0] || ""), lastName: parts.slice(1).join(" ") };
}

// "+13105550122" → "(310) 555-0122"; anything else as entered.
function displayPhone(lead) {
  const d = String(lead.phoneNormalized || "").replace(/\D/g, "");
  if (d.length === 11 && d.startsWith("1")) return `(${d.slice(1, 4)}) ${d.slice(4, 7)}-${d.slice(7)}`;
  return lead.phone || "";
}

/** The deal fields the sheet uses, from the inventory record. */
function dealFields(product) {
  const p = product || {};
  return {
    slug: p.slug,
    street: p.street || p.productName || "",
    city: p.city || "",
    state: p.state || "",
    type: TYPE[p.propertyType] || "",
    saleType: SALE_TYPE[p.assetType] || "",
    beds: pos(p.beds),
    baths: pos(p.baths),
    sqft: pos(p.squareFootage),
    startingBid: pos(p.startBid),
    marketEstimate: pos(p.investmentData?.valuation?.ViharaValue),
    rentEstimate: pos(p.investmentData?.rental?.estimatedMonthlyRent),
    occupancy: p.occupancyStatus || "unknown",
    financeability: p.financeability || "unknown",
    saleStart: p.auctionStartDate ? new Date(p.auctionStartDate).toISOString() : null,
    timezone: resolvePropertyTimezone(p),
    imageUrl: p.image || (Array.isArray(p.otherImages) ? p.otherImages[0] : "") || "",
    cashOnly: isCashOnly(p),
  };
}

/** The buyer's answers in the sheet's terms. */
function answersOf(lead) {
  const financing = lead.needsFinancing === "yes";
  return {
    purpose: lead.purpose || "",
    pay: financing ? "loan" : "cash",
    loanType: financing ? lead.loanType || "" : undefined,
    downPayment: financing ? DOWN[lead.downPayment] || "" : undefined,
    // "" when the form didn't ask (a loan with a lender application: the lender asks it).
    preApproved: financing ? (lead.preApproved === true ? "yes" : lead.preApproved === false ? "no" : "") : undefined,
    offerPrice: pos(lead.quotePrice),
    timeline: lead.timeline || "",
  };
}

/** The loan's buyer-facing name, lower case ("home loan" / "préstamo hipotecario"); "" when there's none. */
function loanNameOf(lead, language = "en") {
  if (lead.loanType === "other") return String(lead.loanTypeOther || "").toLowerCase();
  const name = (language === "es" ? LOAN_LABELS_ES : LOAN_LABELS)[lead.loanType] || "";
  // Keep "FHA", "VA" and "DSCR" in capitals.
  return name.replace(/^\S+/, (w) => (/^[A-Z]{2,}$/.test(w) ? w : w.toLowerCase()));
}

// The lead with the loan its application link is for, when the form didn't ask which loan.
const withLoan = (lead, sheet) => (lead.loanType ? lead : { ...lead, loanType: sheet?.financing?.loanType || "" });

/**
 * The sheet's financing card (Prajwal, 4 Dec 2026): only for financing leads whose loan has a lender application.
 * The link is ours (vihara.ai/apply/<ref>), so it keeps working if the lender's link changes. Never a lender's name.
 */
function financingBlock(lead, { hasApplyLink, loanType, disclaimer }) {
  if (lead.needsFinancing !== "yes" || !hasApplyLink || !lead.ref) return null;
  // No loan question on the form (WeHo): the loan the link belongs to (applyLinkFor's first loan with a link).
  const type = lead.loanType || loanType || "";
  return {
    applyUrl: applyUrl(lead.ref, "sheet"),
    applyShort: applyShort(lead.ref),
    loanType: type,
    loanName: loanNameOf({ ...lead, loanType: type }) || "loan",
    preApproved: lead.preApproved === true ? true : lead.preApproved === false ? false : null,
    disclaimer: disclaimer || "", // the short version, editable (Manage Listings → Financing → Disclaimer wording)
  };
}

/**
 * `window.DEAL_SHEET` for this lead. hasApplyLink / loanType: their loan has a lender application, and which loan
 * (financingService.applyLinkFor); disclaimer: the short financing disclaimer for the card.
 */
function buildSheetData(lead, product, { hasApplyLink = false, loanType = "", disclaimer = "" } = {}) {
  const { firstName, lastName } = splitName(lead.fullName);
  return {
    financing: financingBlock(lead, { hasApplyLink, loanType, disclaimer }),
    pdfUrl: lead.dealSheet?.token ? pdfUrl(lead.dealSheet.token, "web") : "",
    ref: lead.ref,
    bookKey: bookKey(lead.dealSheet?.token),
    signedUpAt: new Date(lead.createdAt || Date.now()).toISOString(),
    buyer: { firstName, lastName, phone: displayPhone(lead), phoneVerified: Boolean(lead.phoneVerifiedAt) },
    answers: answersOf(lead),
    advisor: advisorFor(product),
    deal: dealFields(product),
  };
}

const money = (n) => `$${Math.round(n).toLocaleString("en-US")}`;
const pct = (n) => `${(Math.round(n * 1000) / 10).toFixed(1).replace(/\.0$/, "")}%`;

/**
 * The sheet's opening line without the name, as plain text (same maths as hook() in the template),
 * e.g. "At $465,000 you'd buy this home about $53,866 under its market value."
 */
function hookLine(sheet) {
  const d = sheet.deal;
  const a = sheet.answers;
  const p = a.offerPrice || d.startingBid;
  if (!p) return "";
  const rent = a.purpose === "rental" || a.purpose === "house_hack";
  if (rent && d.rentEstimate) return `At ${money(p)} this home could rent for about ${money(d.rentEstimate)} a month, a ${pct((d.rentEstimate * 12) / p)} gross yield.`;
  if (a.purpose === "fix_flip" && d.marketEstimate > p) return `At ${money(p)} you'd start with about ${money(d.marketEstimate - p)} of built-in equity, before your renovation.`;
  if (d.marketEstimate > p) return `At ${money(p)} you'd buy this home about ${money(d.marketEstimate - p)} under its market value.`;
  return `Here's ${d.street} at your price.`;
}

/** Sale date − 2 days in the deal's zone, e.g. "Friday, Dec 4" ("" without a sale date). */
function bookByLabel(deal) {
  if (!deal.saleStart) return "";
  return DateTime.fromISO(deal.saleStart, { zone: deal.timezone }).minus({ days: 2 }).toFormat("cccc, LLL d");
}

/** The book-by moment (sale − 2 days), or null. */
function bookByDate(deal) {
  if (!deal.saleStart) return null;
  return new Date(new Date(deal.saleStart).getTime() - 2 * 24 * 60 * 60 * 1000);
}

const ZONE_NAME = {
  "America/New_York": "Eastern Time",
  "America/Detroit": "Eastern Time",
  "America/Chicago": "Central Time",
  "America/Denver": "Mountain Time",
  "America/Phoenix": "Mountain Time",
  "America/Los_Angeles": "Pacific Time",
};

/** e.g. "Sunday, Dec 6, 11:00 AM PST (Pacific Time)". */
function saleTimeLabel(deal) {
  if (!deal.saleStart) return "";
  const dt = DateTime.fromISO(deal.saleStart, { zone: deal.timezone });
  const zone = ZONE_NAME[deal.timezone];
  return `${dt.toFormat("cccc, LLL d, h:mm a ZZZZ")}${zone ? ` (${zone})` : ""}`;
}


/** The sheet's headline number and its words, at their price (same maths as hookLine). */
function headline(sheet) {
  const d = sheet.deal;
  const a = sheet.answers;
  const p = a.offerPrice || d.startingBid;
  if (!p) return {};
  if ((a.purpose === "rental" || a.purpose === "house_hack") && d.rentEstimate)
    return { value: `${money(d.rentEstimate)}/mo`, label: `Estimated rent at your price, a ${pct((d.rentEstimate * 12) / p)} gross yield` };
  if (a.purpose === "fix_flip" && d.marketEstimate > p) return { value: money(d.marketEstimate - p), label: "Built-in equity at your price, before renovation" };
  if (d.marketEstimate > p) return { value: money(d.marketEstimate - p), label: "Under market value at your price" };
  return {};
}

/**
 * The deal sheet email's parameters: template 293 "E1 v2 Deal sheet", Prajwal's field list (21 Nov 2026).
 * Ready-to-print strings; URLs carry no query string (the template adds UTM + ref); CALL_OFFER is a real true for
 * ready-now (30d) buyers and left out otherwise. No advisor photo. Names not on 293's list are dropped by
 * propertyEmailParams.
 */
function emailParams(sheet, lead) {
  const v = sheet.advisor;
  const d = sheet.deal;
  const a = sheet.answers;
  const timeline = a.timeline || "30d";
  const now = timeline === "30d";
  const sale = d.saleStart ? DateTime.fromISO(d.saleStart, { zone: d.timezone }) : null;
  const price = a.offerPrice || d.startingBid;
  const fmt = (n) => (Number.isFinite(n) && n > 0 ? money(n) : undefined);
  const head = headline(sheet);
  return {
    TIMELINE: timeline, // for the timeline:<value> tag
    PROPERTY_SHORT: d.street,
    PROPERTY_NAME: [d.street, d.city, d.state].filter(Boolean).join(", "),
    CITY: [d.city, d.state].filter(Boolean).join(", "),
    IMAGE_URL: d.imageUrl || undefined,
    SLUG: d.slug,
    LISTING_URL: listingPageUrl(d.slug),
    AUCTION_DATE: sale ? sale.toFormat("cccc, LLLL d") : undefined,
    AUCTION_TIME: sale ? sale.toFormat("h:mm a ZZZZ") : undefined,
    SHEET_URL: sheetUrl(lead.dealSheet.token),
    // The tracked download (vihara.ai/s/<token>/pdf?src=email); the attachment stays as a backup.
    PDF_URL: pdfUrl(lead.dealSheet.token, "email"),
    REF: lead.ref,
    CALL_OFFER: now ? true : undefined,
    // The key rides in the path (ref.key), so the link has no "?" and /b/ can still fill in name and email.
    BOOKING_URL: now ? `${getSiteUrl()}/b/${encodeURIComponent(lead.ref)}.${bookKey(lead.dealSheet.token)}` : undefined,
    CALL_HOLD_DATE: now ? bookByLabel(d) || undefined : undefined,
    // Buyers never see an advisor's name (Prajwal, 1 Dec 2026): without it, 293 falls back to "Vin".
    ADVISOR_NAME: v?.name || "a Vihara advisor",
    HEADLINE_VALUE: head.value,
    HEADLINE_LABEL: head.label,
    YOUR_PRICE: fmt(price),
    STARTING_BID: fmt(d.startingBid),
    MARKET_VALUE: fmt(d.marketEstimate),
    PROOF_OF_FUNDS: a.pay === "cash" ? fmt(price) : undefined,
    // Financing buyers (Prajwal, 21 Nov and 4 Dec 2026): the loan type only, never a lender. PRE_APPROVED is a real
    // true (left out when not). PREAPPROVAL_URL / APPLY_URL (same value) only when their loan has a lender
    // application, through vihara.ai/apply/<ref>; without one the template says "reply and we'll connect you".
    FINANCING: a.pay === "cash" ? undefined : "yes",
    LOAN_TYPE: a.pay === "cash" ? undefined : loanNameOf(withLoan(lead, sheet)) || "loan",
    PRE_APPROVED: a.pay !== "cash" && a.preApproved === "yes" ? true : undefined,
    PREAPPROVAL_URL: sheet.financing ? applyUrl(lead.ref, "email") : undefined,
    APPLY_URL: sheet.financing ? applyUrl(lead.ref, "email") : undefined,
    FIGURES_DATE: DateTime.fromISO(sheet.signedUpAt, { zone: d.timezone }).toFormat("LLLL d, yyyy"),
  };
}

const ES_MONTHS_LONG = ["enero", "febrero", "marzo", "abril", "mayo", "junio", "julio", "agosto", "septiembre", "octubre", "noviembre", "diciembre"];

/** The headline in Spanish (same maths as headline()). */
function headlineEs(sheet) {
  const d = sheet.deal;
  const a = sheet.answers;
  const p = a.offerPrice || d.startingBid;
  if (!p) return {};
  if ((a.purpose === "rental" || a.purpose === "house_hack") && d.rentEstimate)
    return { value: `${money(d.rentEstimate)} al mes`, label: `Renta estimada a su precio, un rendimiento bruto del ${pct((d.rentEstimate * 12) / p)}` };
  if (a.purpose === "fix_flip" && d.marketEstimate > p) return { value: money(d.marketEstimate - p), label: "Margen a su precio, antes de la remodelación" };
  if (d.marketEstimate > p) return { value: money(d.marketEstimate - p), label: "Por debajo del valor de mercado a su precio" };
  return {};
}

/**
 * The Spanish deal sheet email (template 297, "E1 v2 Deal sheet · ES", Spanish /deal leads): emailParams with every
 * word or date that shows in the email in Spanish. AUCTION_DATE "dom 6 de dic", AUCTION_TIME "11 a. m. MST",
 * CALL_HOLD_DATE "vie 4 de dic", HEADLINE_VALUE / HEADLINE_LABEL, FIGURES_DATE "1 de diciembre de 2026".
 * Money stays in US format ($66,409).
 */
function emailParamsEs(sheet, lead) {
  const d = sheet.deal;
  const en = emailParams(sheet, lead);
  const sale = saleStart(d.saleStart, d.timezone);
  const hold = bookByDate(d);
  const holdDt = hold && en.CALL_HOLD_DATE ? saleStart(hold.toISOString(), d.timezone) : null;
  const head = headlineEs(sheet);
  const figures = DateTime.fromISO(sheet.signedUpAt, { zone: d.timezone });
  return {
    ...en,
    LOAN_TYPE: en.LOAN_TYPE ? loanNameOf(withLoan(lead, sheet), "es") || "préstamo" : undefined,
    AUCTION_DATE: sale ? esDate(sale) : undefined,
    AUCTION_TIME: sale ? esTime(sale) : undefined,
    CALL_HOLD_DATE: holdDt ? esDate(holdDt) : undefined,
    HEADLINE_VALUE: head.value,
    HEADLINE_LABEL: head.label,
    FIGURES_DATE: `${figures.day} de ${ES_MONTHS_LONG[figures.month - 1]} de ${figures.year}`,
  };
}

module.exports = { buildSheetData, loanNameOf, dealFields, hookLine, bookByLabel, bookByDate, saleTimeLabel, emailParams, emailParamsEs, splitName };
