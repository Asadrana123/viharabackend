// services/property/financingDisclaimer.js
//
// The financing disclaimer's words (config/financing.js DISCLAIMER_DEFAULTS), editable in Manage Listings → Financing →
// Disclaimer wording. Read on every terms request and deal page, so it is cached for a minute; saving clears the cache.
const FinancingSettings = require("../../model/property/financingSettingsModel");
const { DISCLAIMER_DEFAULTS, DISCLAIMER_FIELDS } = require("../../config/financing");
const ErrorHandler = require("../../utils/errorhandler");

const CACHE_MS = 60 * 1000;
const MAX_LEN = 3000;
let cache = { at: 0, words: { ...DISCLAIMER_DEFAULTS } };

/** Saved words over the defaults: a blank field falls back to its default. */
const withDefaults = (doc) =>
  Object.fromEntries(DISCLAIMER_FIELDS.map((k) => [k, String(doc?.[k] || "").trim() || DISCLAIMER_DEFAULTS[k]]));

/** The words now. Never throws: the defaults stand in if the database can't be read. */
async function getDisclaimer() {
  if (Date.now() - cache.at < CACHE_MS) return cache.words;
  try {
    cache = { at: Date.now(), words: withDefaults(await FinancingSettings.findOne({}).lean()) };
  } catch (err) {
    console.error("[financing] disclaimer read failed, using defaults:", err.message);
  }
  return cache.words;
}

/** The last words read, for code that can't wait (the terms PDF). Defaults until the first read. */
const currentDisclaimer = () => cache.words;

/** The admin's view: the words in use, which are defaults, and who changed them last. */
async function getDisclaimerForAdmin() {
  const doc = await FinancingSettings.findOne({}).lean();
  return {
    ...withDefaults(doc),
    defaults: DISCLAIMER_DEFAULTS,
    updatedBy: doc?.updatedBy || "",
    updatedAt: doc?.updatedAt || null,
  };
}

/** Save the words. A field sent blank, or the same as its default, goes back to following the default. */
async function saveDisclaimer(body = {}, user) {
  const $set = { updatedBy: [user?.name, user?.last_name].filter(Boolean).join(" ") || user?.email || "Unknown" };
  for (const k of DISCLAIMER_FIELDS) {
    if (body[k] === undefined) continue;
    const v = String(body[k] ?? "").trim();
    if (v.length > MAX_LEN) throw new ErrorHandler(`Keep each text under ${MAX_LEN} characters`, 400);
    $set[k] = v === DISCLAIMER_DEFAULTS[k] ? "" : v;
  }
  await FinancingSettings.updateOne({}, { $set }, { upsert: true });
  cache = { at: 0, words: cache.words };
  await getDisclaimer();
  return getDisclaimerForAdmin();
}

/** "Before you continue: you're leaving…" → { lead: "Before you continue:", rest: "you're leaving…" }. */
function splitLead(text) {
  const m = /^([^:.]{1,40}:)\s*(.*)$/s.exec(String(text || ""));
  return m ? { lead: m[1], rest: m[2] } : { lead: "", rest: String(text || "") };
}

module.exports = { getDisclaimer, currentDisclaimer, getDisclaimerForAdmin, saveDisclaimer, splitLead };
