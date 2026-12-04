// services/property/financingService.js
//
// Per-property financing: the only place that writes it. Validates what the Financing tab (or an uploaded JSON) sends,
// saves the internal rows, copies the buyer-safe part to product.financing and writes the change history.
const mongoose = require("mongoose");
const Product = require("../../model/property/productModel");
const Partner = require("../../model/property/financingPartnerModel");
const PropertyFinancing = require("../../model/property/propertyFinancingModel");
const FinancingChange = require("../../model/property/financingChangeModel");
const {
  LOAN_TYPES, LOAN_LABELS, PARTNER_TYPES, PARTNER_STATUSES, PARTNER_STATUS_LABELS, FINANCEABILITY_LABELS, SEED_PARTNERS,
} = require("../../config/financing");
const { US_STATES } = require("../leads/buyBox");
const ErrorHandler = require("../../utils/errorhandler");

const HISTORY_LIMIT = 50;
const bad = (message) => new ErrorHandler(message, 400);
const str = (v, max) => (v === null || v === undefined ? "" : String(v).trim().slice(0, max));
const idOf = (v) => (v ? String(v) : "");

/** "" / null → null; otherwise a number from 0 to 100. */
function pctFrom(v, label) {
  if (v === null || v === undefined || String(v).trim() === "") return null;
  const n = Number(v);
  if (!Number.isFinite(n) || n < 0 || n > 100) throw bad(`${label} must be between 0 and 100`);
  return n;
}

const emptyLoan = (loanType) => ({
  loanType, otherName: "", otherNameEs: "", enabled: false, partnerId: null, minDownPct: null, rateRange: "", maxLtv: null,
  partnerStatus: "pending", partnerStatusAt: null, internalNote: "", applicationUrl: "", updatedBy: "", updatedAt: null,
});

/** "" or an https address (an application link). Throws a 400 for anything else. */
function httpsUrl(v, label) {
  const s = str(v, 500);
  if (!s) return "";
  let u;
  try {
    u = new URL(s);
  } catch {
    throw bad(`${label}: that isn't a web address`);
  }
  if (u.protocol !== "https:") throw bad(`${label}: the link must start with https://`);
  return u.toString();
}

const loanName = (loan) => (loan.loanType === "other" && loan.otherName ? loan.otherName : LOAN_LABELS[loan.loanType]);

/**
 * Every loan type as a clean row, in LOAN_TYPES order. Types left out of `input` keep their saved row.
 * Throws a 400 with a message for the admin.
 */
function cleanLoans(input, saved, partners) {
  if (input !== undefined && !Array.isArray(input)) throw bad("loans must be a list");
  const rows = new Map();
  for (const raw of input || []) {
    const type = raw?.loanType;
    if (!LOAN_TYPES.includes(type)) throw bad(`Unknown loan type: ${type}`);
    if (rows.has(type)) throw bad(`${LOAN_LABELS[type]} is listed twice`);
    rows.set(type, raw);
  }
  const byId = new Map(partners.map((p) => [String(p._id), p]));

  return LOAN_TYPES.map((loanType) => {
    const before = { ...emptyLoan(loanType), ...(saved || []).find((l) => l.loanType === loanType) };
    const raw = rows.get(loanType);
    if (!raw) return before;
    const label = LOAN_LABELS[loanType];
    const loan = {
      ...before,
      enabled: raw.enabled === true,
      partnerId: raw.partnerId ? String(raw.partnerId) : null,
      otherName: loanType === "other" ? str(raw.otherName, 60) : "",
      otherNameEs: loanType === "other" ? str(raw.otherNameEs, 60) : "",
      minDownPct: pctFrom(raw.minDownPct, `${label}: minimum down payment`),
      rateRange: str(raw.rateRange, 40),
      maxLtv: pctFrom(raw.maxLtv, `${label}: max LTV`),
      partnerStatus: raw.partnerStatus || "pending",
      internalNote: str(raw.internalNote, 1000),
      applicationUrl: raw.applicationUrl === undefined ? before.applicationUrl || "" : httpsUrl(raw.applicationUrl, `${label}: application link`),
    };
    if (!PARTNER_STATUSES.includes(loan.partnerStatus)) throw bad(`${label}: unknown partner status`);
    if (loan.partnerId && !byId.has(loan.partnerId)) throw bad(`${label}: that partner isn't in the Partners list`);
    if (loan.enabled) {
      if (!loan.partnerId) throw bad(`${label}: choose a partner to turn it on`);
      if (loan.partnerStatus === "declined") throw bad(`${label}: the partner declined this property, so it can't be offered`);
      // An inactive partner may stay where it already is, but can't be newly picked.
      if (!byId.get(loan.partnerId).active && idOf(before.partnerId) !== loan.partnerId) throw bad(`${label}: that partner is inactive`);
      if (loanType === "other" && !loan.otherName) throw bad("Other: give the loan a name for buyers");
    }
    // The only free text buyers see: it may never carry a partner's name.
    for (const name of [loan.otherName, loan.otherNameEs]) {
      if (partners.some((p) => name.toLowerCase().includes(p.name.toLowerCase()))) throw bad("Other: buyers see this name, so it can't include a partner's name");
    }
    return loan;
  });
}

const FIELD_LABELS = {
  otherName: "name", otherNameEs: "Spanish name", minDownPct: "minimum down payment", rateRange: "rate range",
  maxLtv: "max LTV", partnerStatus: "partner status", internalNote: "internal note", applicationUrl: "application link",
};

/** The history entries between two states: [{ field, oldValue, newValue, text }]. */
function diffFinancing(before, after, partnerName) {
  const out = [];
  const add = (field, oldValue, newValue, text) => out.push({ field, oldValue: String(oldValue ?? ""), newValue: String(newValue ?? ""), text });
  if (before.enabled !== after.enabled) {
    add("enabled", before.enabled ? "On" : "Off", after.enabled ? "On" : "Off", after.enabled ? "turned financing on" : "turned financing off (cash only)");
  }
  if (before.financeability !== after.financeability) {
    const [a, b] = [before, after].map((x) => FINANCEABILITY_LABELS[x.financeability] || "Unknown");
    add("financeability", a, b, `changed what the home can qualify for: ${a} → ${b}`);
  }
  for (const loan of after.loans) {
    const was = before.loans.find((l) => l.loanType === loan.loanType) || emptyLoan(loan.loanType);
    const name = loanName(loan);
    const [oldPartner, newPartner] = [partnerName(was.partnerId), partnerName(loan.partnerId)];
    const partnerChanged = idOf(was.partnerId) !== idOf(loan.partnerId);
    if (was.enabled !== loan.enabled) {
      add(`${loan.loanType}.enabled`, was.enabled ? "On" : "Off", loan.enabled ? "On" : "Off",
        loan.enabled ? `turned on ${name}, partner ${newPartner}` : `turned off ${name}`);
    }
    // A first partner picked while turning the loan on is already in the line above.
    if (partnerChanged && !(loan.enabled && !was.enabled && !was.partnerId)) {
      add(`${loan.loanType}.partner`, oldPartner, newPartner, `changed ${name} partner: ${oldPartner || "none"} → ${newPartner || "none"}`);
    }
    for (const [key, label] of Object.entries(FIELD_LABELS)) {
      if ((was[key] ?? "") === (loan[key] ?? "")) continue;
      const show = (v) => {
        if (v === null || v === undefined || v === "") return "none";
        if (key === "partnerStatus") return PARTNER_STATUS_LABELS[v];
        return key === "minDownPct" || key === "maxLtv" ? `${v}%` : `"${v}"`;
      };
      add(`${loan.loanType}.${key}`, was[key], loan[key], `changed ${name} ${label}: ${show(was[key])} → ${show(loan[key])}`);
    }
  }
  return out;
}

/** What buyers may see, saved as product.financing: no partner, rate, LTV, status or note. */
function publicFinancing(enabled, loans) {
  if (!enabled) return { enabled: false, loans: [] };
  return {
    enabled: true,
    loans: loans.filter((l) => l.enabled).map((l) => ({
      loanType: l.loanType,
      name: loanName(l),
      nameEs: l.loanType === "other" ? l.otherNameEs || l.otherName : "",
      minDownPct: l.minDownPct > 0 ? l.minDownPct : null,
      // Only that there is one: the link itself goes to a buyer in their sign-up response (leadLoan).
      ...(l.applicationUrl ? { apply: true } : {}),
    })),
  };
}

const userLabel = (user) => [user?.name, user?.last_name].filter(Boolean).join(" ") || user?.email || "Unknown";

const loadPartners = () => Partner.find({}).select("name active").lean();
const partnerNamer = (partners) => (id) => (id ? partners.find((p) => String(p._id) === String(id))?.name || "(removed partner)" : "");

/** Save one property's financing. body: { enabled, loans, financeability }; anything left out keeps its value. */
async function saveFinancing(productId, body, user) {
  const product = await Product.findById(productId).select("_id financing financeability").lean();
  if (!product) throw new ErrorHandler("Property not found", 404);
  const [record, partners] = await Promise.all([PropertyFinancing.findOne({ propertyId: productId }).lean(), loadPartners()]);
  if (body.enabled !== undefined && typeof body.enabled !== "boolean") throw bad("enabled must be true or false");
  if (body.financeability !== undefined && !FINANCEABILITY_LABELS[body.financeability]) throw bad("Invalid value for financeability");

  const before = {
    enabled: product.financing?.enabled === true,
    financeability: product.financeability || "unknown",
    loans: (record?.loans || []).map((l) => ({ ...l, partnerId: l.partnerId ? String(l.partnerId) : null })),
  };
  const now = new Date();
  const who = userLabel(user);
  const after = {
    enabled: body.enabled ?? before.enabled,
    financeability: body.financeability ?? before.financeability,
    loans: cleanLoans(body.loans, before.loans, partners),
  };
  if (after.enabled && !after.loans.some((l) => l.enabled)) throw bad("Turn on at least one loan type, or leave financing off");

  const changes = diffFinancing(before, after, partnerNamer(partners));
  if (!changes.length) return;
  after.loans = after.loans.map((loan) => {
    if (!changes.some((c) => c.field.startsWith(`${loan.loanType}.`))) return loan;
    const statusChanged = changes.some((c) => c.field === `${loan.loanType}.partnerStatus`);
    // A newly picked partner starts its review now, also when the status word stays "Pending review".
    const partnerChanged = idOf(before.loans.find((l) => l.loanType === loan.loanType)?.partnerId) !== idOf(loan.partnerId);
    return { ...loan, partnerStatusAt: statusChanged || partnerChanged ? now : loan.partnerStatusAt, updatedBy: who, updatedAt: now };
  });

  await PropertyFinancing.updateOne({ propertyId: productId }, { $set: { loans: after.loans } }, { upsert: true, runValidators: true });
  await Product.updateOne(
    { _id: productId },
    { $set: { financing: publicFinancing(after.enabled, after.loans), financeability: after.financeability, updatedAt: now } }
  );
  await FinancingChange.insertMany(changes.map((c) => ({ ...c, propertyId: productId, userId: user?._id || null, userName: who, at: now })));
}

/** Everything the Financing tab shows for one property. */
async function getFinancing(productId) {
  const [product, record, history] = await Promise.all([
    Product.findById(productId).select("financing financeability").lean(),
    PropertyFinancing.findOne({ propertyId: productId }).lean(),
    FinancingChange.find({ propertyId: productId }).sort({ at: -1, _id: 1 }).limit(HISTORY_LIMIT).select("userName text at").lean(),
  ]);
  if (!product) throw new ErrorHandler("Property not found", 404);
  return {
    enabled: product.financing?.enabled === true,
    financeability: product.financeability || "unknown",
    loans: LOAN_TYPES.map((t) => ({ ...emptyLoan(t), ...(record?.loans || []).find((l) => l.loanType === t) })),
    history,
    offer: product.financing || { enabled: false, loans: [] },
  };
}

// ── Partners ────────────────────────────────────────────────────────────────

async function listPartners() {
  // First use: the two partners we have today. Partners are never deleted, so this can't bring one back.
  if (!(await Partner.exists({}))) {
    await Partner.bulkWrite(SEED_PARTNERS.map((p) => ({
      updateOne: { filter: { nameKey: p.name.toLowerCase() }, update: { $setOnInsert: { ...p, nameKey: p.name.toLowerCase() } }, upsert: true },
    })));
  }
  return Partner.find({}).sort({ active: -1, name: 1 }).lean();
}

function cleanPartner(body = {}) {
  const name = str(body.name, 80);
  if (!name) throw bad("Company name is required");
  if (!PARTNER_TYPES.includes(body.type)) throw bad("Choose a partner type");
  const loanTypes = Array.isArray(body.loanTypes) ? [...new Set(body.loanTypes)] : [];
  if (loanTypes.some((t) => !LOAN_TYPES.includes(t))) throw bad("Unknown loan type");
  const states = [...new Set((Array.isArray(body.states) ? body.states : []).map((s) => String(s).trim().toUpperCase()).filter(Boolean))];
  const wrong = states.find((s) => !US_STATES.includes(s));
  if (wrong) throw bad(`"${wrong}" isn't a US state code (use TX, CA, …)`);
  return {
    name, nameKey: name.toLowerCase(), type: body.type, loanTypes, states,
    contactName: str(body.contactName, 80), email: str(body.email, 120), phone: str(body.phone, 40),
    active: body.active !== false, notes: str(body.notes, 1000),
  };
}

/** Create (no id) or update a partner. */
async function savePartner(id, body) {
  const fields = cleanPartner(body);
  try {
    if (!id) return (await Partner.create(fields)).toObject();
    const partner = await Partner.findByIdAndUpdate(id, { $set: fields }, { new: true, runValidators: true }).lean();
    if (!partner) throw new ErrorHandler("Partner not found", 404);
    return partner;
  } catch (err) {
    if (err?.code === 11000) throw new ErrorHandler(`${fields.name} is already in the list`, 409);
    throw err;
  }
}

// ── Leads ───────────────────────────────────────────────────────────────────

/**
 * The loan a buyer picked, checked against what this property offers, plus the partner behind it (internal).
 * Returns { loan: { loanType, loanTypeOther, financingPartner }, applicationUrl }; loanType is "" when it isn't
 * offered here. applicationUrl is the partner's application ("" when there is none).
 */
async function leadLoan(product, loanType) {
  const none = { loan: { loanType: "", loanTypeOther: "", financingPartner: null }, applicationUrl: "" };
  const offered = product?.financing?.enabled === true && product.financing.loans?.find((l) => l.loanType === loanType);
  if (!offered) return none;
  const record = await PropertyFinancing.findOne({ propertyId: product._id }).select("loans").lean();
  const row = record?.loans.find((l) => l.loanType === loanType);
  const partner = row?.partnerId ? await Partner.findById(row.partnerId).select("name").lean() : null;
  return {
    loan: {
      loanType,
      loanTypeOther: loanType === "other" ? offered.name : "",
      financingPartner: partner ? { partnerId: partner._id, name: partner.name } : null,
    },
    applicationUrl: row?.applicationUrl || "",
  };
}

/**
 * The lender application a financing lead should go to NOW (Prajwal, 4 Dec 2026): the Application link of their loan
 * type on this property, or, when the form didn't ask the loan type, of the property's first offered loan that has
 * one. "" for cash leads, properties with financing off, and loans without a link. Partner status doesn't matter
 * here: a loan can't be on with a declined partner, and Pending review or Approved both work.
 * @returns {Promise<{ url: string, loanType: string }>}
 */
async function applyLinkFor(lead, product) {
  const none = { url: "", loanType: "" };
  if (lead?.needsFinancing !== "yes" || product?.financing?.enabled !== true) return none;
  const offered = product.financing.loans || [];
  const record = await PropertyFinancing.findOne({ propertyId: product._id }).select("loans").lean();
  const linkOf = (type) => record?.loans.find((l) => l.loanType === type && l.enabled)?.applicationUrl || "";
  if (lead.loanType && offered.some((l) => l.loanType === lead.loanType)) return { url: linkOf(lead.loanType), loanType: lead.loanType };
  const first = offered.find((l) => linkOf(l.loanType));
  return first ? { url: linkOf(first.loanType), loanType: first.loanType } : none;
}

// ── Upload JSON / Property Importer ─────────────────────────────────────────

const pick = (o, ...keys) => keys.map((k) => o?.[k]).find((v) => v !== undefined);

/**
 * Split an uploaded property into the product itself and its financing, accepting the field names in either style:
 *   financing_enabled / financingEnabled / financing.enabled
 *   property_financing / propertyFinancing / financing.loans: [{ loan_type, enabled, partner (name) or partner_id, … }]
 * No financing fields → null (the property starts Off). Bad rows throw before anything is created.
 */
async function takeUploadFinancing(item) {
  const { financing, financing_enabled, financingEnabled, property_financing, propertyFinancing, ...product } = item || {};
  const enabled = pick({ a: financing_enabled, b: financingEnabled, c: financing?.enabled }, "a", "b", "c");
  const rows = pick({ a: property_financing, b: propertyFinancing, c: financing?.loans }, "a", "b", "c");
  if (enabled === undefined && rows === undefined) return { product, financing: null };
  if (rows !== undefined && !Array.isArray(rows)) throw bad("property_financing must be a list");

  const partners = await listPartners();
  const loans = (rows || []).map((r) => {
    const wanted = pick(r, "partnerId", "partner_id", "partner", "partnerName", "partner_name");
    const match = partners.find((p) => String(p._id) === String(wanted) || p.nameKey === String(wanted || "").trim().toLowerCase());
    if (wanted && !match) throw bad(`Financing partner "${wanted}" isn't in the Partners list`);
    return {
      loanType: pick(r, "loanType", "loan_type"),
      enabled: r?.enabled === true,
      partnerId: match ? String(match._id) : null,
      otherName: pick(r, "otherName", "other_name"),
      otherNameEs: pick(r, "otherNameEs", "other_name_es"),
      minDownPct: pick(r, "minDownPct", "min_down_pct"),
      rateRange: pick(r, "rateRange", "rate_range"),
      maxLtv: pick(r, "maxLtv", "max_ltv"),
      partnerStatus: pick(r, "partnerStatus", "partner_status"),
      internalNote: pick(r, "internalNote", "internal_note"),
      applicationUrl: pick(r, "applicationUrl", "application_url"),
    };
  });
  const clean = cleanLoans(loans, [], partners);
  if (enabled === true && !clean.some((l) => l.enabled)) throw bad("Financing is on but no loan type is");
  return { product, financing: { enabled: enabled === true, loans } };
}

/** productModel.create for admin uploads: the financing fields go through saveFinancing, never straight into the product. */
async function createProductWithFinancing(item, user) {
  const { product, financing } = await takeUploadFinancing(item);
  const doc = await Product.create(product);
  if (financing) await saveFinancing(doc._id, financing, user);
  return financing ? Product.findById(doc._id) : doc;
}

/** Deleting a listing takes its financing setup and history with it. */
const deleteFinancing = (propertyId) =>
  Promise.all([PropertyFinancing.deleteMany({ propertyId }), FinancingChange.deleteMany({ propertyId })]);

const isId = (id) => mongoose.Types.ObjectId.isValid(id);

module.exports = {
  cleanLoans, diffFinancing, publicFinancing, cleanPartner, takeUploadFinancing,
  saveFinancing, getFinancing, listPartners, savePartner, leadLoan, applyLinkFor, createProductWithFinancing, deleteFinancing, isId,
};
