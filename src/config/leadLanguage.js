// config/leadLanguage.js
//
// The buyer funnel's language (Spanish funnel, Prajwal's PROMPT-spanish-funnel.md, 30 Nov 2026).
// A Spanish ad links to /deal?property=<slug>&lang=es; the form sends language "es", it is saved on the lead, and
// everything after the form follows it: the E1 email (Brevo 296), the texts, and Maya's default call language.
// No language, or anything else, is English as before.
const { DateTime } = require("luxon");

const LANGUAGES = ["en", "es"];

/** "es" | "en" from whatever the page sent. */
const leadLanguage = (v) => (String(v || "").trim().toLowerCase() === "es" ? "es" : "en");

const isSpanish = (leadOrLanguage) =>
  leadLanguage(typeof leadOrLanguage === "string" ? leadOrLanguage : leadOrLanguage?.language) === "es";

// Spanish short forms, written out so they never depend on the server's ICU data.
const ES_DAYS = ["lun", "mar", "mié", "jue", "vie", "sáb", "dom"]; // luxon weekday 1 = Monday
const ES_MONTHS = ["ene", "feb", "mar", "abr", "may", "jun", "jul", "ago", "sep", "oct", "nov", "dic"];

/** "sáb 6 de dic" */
const esDate = (dt) => `${ES_DAYS[dt.weekday - 1]} ${dt.day} de ${ES_MONTHS[dt.month - 1]}`;

/** "11 a. m. MST", "2:30 p. m. PST" */
const esTime = (dt) => {
  const h = dt.hour % 12 || 12;
  const mm = dt.minute ? `:${String(dt.minute).padStart(2, "0")}` : "";
  return `${h}${mm} ${dt.hour < 12 ? "a. m." : "p. m."} ${dt.toFormat("ZZZZ")}`;
};

/** US number format, as the English pages: 1180 → "1,180". */
const esNum = (n) => Math.round(Number(n)).toLocaleString("en-US");

/** ["3 rec · 2 baños", "1,180 pies²"] from the inventory record (only what it has). */
function esFacts(p = {}) {
  const pos = (n) => Number.isFinite(Number(n)) && Number(n) > 0;
  const rooms = [pos(p.beds) && `${p.beds} rec`, pos(p.baths) && `${p.baths} ${Number(p.baths) === 1 ? "baño" : "baños"}`].filter(Boolean).join(" · ");
  return [rooms, pos(p.squareFootage) && `${esNum(p.squareFootage)} pies²`].filter(Boolean);
}

/** The sale's start in the deal's zone, or null. */
const saleStart = (iso, zone) => {
  if (!iso) return null;
  const dt = DateTime.fromJSDate(new Date(iso), { zone });
  return dt.isValid ? dt : null;
};

module.exports = { LANGUAGES, leadLanguage, isSpanish, esDate, esTime, esFacts, esNum, saleStart };
