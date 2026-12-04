// services/dealSheet/phoneCodeService.js
//
// The /deal form's one sign-up text (deal form v3, Prajwal 27 Nov 2026). It carries NO link:
//   Maya box not ticked: "Vihara: your deal sheet for 960 Larrabee St is in your email. Reply STOP to opt out."
//   Maya box ticked:     "Vihara: your deal sheet for 960 Larrabee St is in your email. Your code is 482913, so Maya
//                         can call you. Reply STOP to opt out."
// Entering the code on the form confirms the number (method "code"). Opening a link no longer does (sms_link dropped).
//
// It replaces the old /deal sign-up text (one text, not two) and goes to everyone who gives a number; opt-outs still
// block it. Since 4 Dec 2026 (senior's ask) it goes like every other text: iMessage first, Twilio SMS as the backup.
// Until then it went by Twilio SMS only. Because the buyer is waiting on the form, its SMS backup goes at any hour and
// with no receipt after 45 seconds for the code text (2 minutes for the notice), not 10 (vtextSmsFallbackService.dealTextWaitSec).
// Code limits: it lasts 10 minutes and allows 5 tries; 3 sends per lead and 5 per number per day.
const crypto = require("crypto");
const PhoneCode = require("../../model/leads/phoneCodeModel");
const PropertyLead = require("../../model/leads/propertyLeadModel");
const { enqueueOutbound } = require("../vtext/vtextMessageService");
const { maskPhone } = require("../../utils/maskPii");
const { isTestSignup } = require("../leads/testLeads");
const { leadLanguage } = require("../../config/leadLanguage");
const {
  CODE_TTL_MS,
  CODE_MAX_ATTEMPTS,
  MAX_SENDS_PER_LEAD,
  MAX_SENDS_PER_NUMBER_PER_DAY,
} = require("../../config/dealSheet");

const hashCode = (leadId, code) =>
  crypto.createHash("sha256").update(`${leadId}:${code}:${process.env.JWT_SECRET || "deal-sheet"}`).digest("hex");

// Spanish leads (lead.language "es", Spanish funnel): Prajwal's wording, "usted". The code rides in the same one text.
//   "Hola Ana, soy Maya, la asistente de IA de Vihara. Le enviamos por correo la ficha de 8206 Loma Vista Pl.
//    Su código de Vihara es 482913. Responda STOP para no recibir más mensajes."
function textBody({ street, code, language = "en", firstName = "" }) {
  if (language === "es") {
    const hola = firstName ? `Hola ${firstName}, soy Maya` : "Hola, soy Maya";
    const base = `${hola}, la asistente de IA de Vihara. Le enviamos por correo la ficha de ${street}.`;
    return `${base}${code ? ` Su código de Vihara es ${code}.` : ""} Responda STOP para no recibir más mensajes.`;
  }
  const base = `Vihara: your deal sheet for ${street} is in your email.`;
  return code ? `${base} Your code is ${code}, so Maya can call you. Reply STOP to opt out.` : `${base} Reply STOP to opt out.`;
}

// The words a text needs from the lead: its language and the first name (capitalised).
function voiceOf(lead, language) {
  const first = String(lead?.fullName || "").trim().split(/\s+/)[0] || "";
  return { language: leadLanguage(language || lead?.language), firstName: first ? first.charAt(0).toUpperCase() + first.slice(1) : "" };
}

// Team test leads (testLeads.js, or marked in admin) get no text at all (Prajwal, 5 Dec 2026): the form only takes
// US numbers, so a team member's Indian number becomes a stranger's +1 number. They still get the deal sheet email.
async function isTestLead(lead, phone) {
  if (lead?.isTest === true || lead?.isQaTest === true) return true;
  if (isTestSignup({ email: lead?.email, phoneNormalized: phone || lead?.phoneNormalized })) return true;
  if (!lead?._id) return false;
  const saved = await PropertyLead.findById(lead._id).select("isTest isQaTest email").lean().catch(() => null);
  return saved?.isTest === true || saved?.isQaTest === true || isTestSignup({ email: saved?.email });
}

async function sendText(lead, { phone, body, templateKey, propertyId }) {
  if (await isTestLead(lead, phone)) {
    console.log(`[deal-sheet text] ${templateKey} NOT sent for lead ${lead?._id}: team test lead`);
    return { ok: false, reason: "test" };
  }
  try {
    const { blocked, reason, message } = await enqueueOutbound({
      to: phone,
      body,
      origin: { kind: "automation", templateKey, ...(propertyId ? { propertyId } : {}) },
      // No channelPolicy: the normal route, iMessage first and Twilio SMS as the backup (see the top of this file).
      contactName: lead.fullName,
      isReplyToInbound: false,
    });
    if (blocked) {
      console.error(`[deal-sheet text] BLOCKED for lead ${lead._id} (${maskPhone(phone)}): ${reason}`);
      return { ok: false, reason: "blocked" };
    }
    console.log(`[deal-sheet text] ${templateKey} queued for lead ${lead._id} (${maskPhone(phone)}), message ${message?._id}`);
    return { ok: true };
  } catch (err) {
    console.error(`[deal-sheet text] FAILED for lead ${lead._id}:`, err.message);
    return { ok: false, reason: "error" };
  }
}

/** The text without a code (Maya box not ticked): the deal sheet is in their email. */
async function sendSheetNotice(lead, { phone, street, propertyId, language }) {
  const v = voiceOf(lead, language);
  const body = textBody({ street: street || (v.language === "es" ? "su propiedad" : "your home"), ...v });
  return sendText(lead, { phone, body, templateKey: v.language === "es" ? "deal-sheet-notice-es" : "deal-sheet-notice", propertyId });
}

/**
 * Text a new code to `phone` for this lead (Maya box ticked).
 * @param {object} lead       PropertyLead (needs _id, fullName)
 * @param {object} o
 * @param {string} o.phone    E.164
 * @param {string} o.street   the deal's street, for the text
 * @param {string} [o.existingLeadId]  the number already has a lead for this deal: the code confirms that one
 * @param {*} [o.propertyId]
 * @param {string} [o.language]  "es" | "en" (defaults to the lead's)
 * @returns {Promise<{ ok: boolean, reason?: string }>}
 */
async function sendCode(lead, { phone, street, existingLeadId = null, propertyId, language }) {
  const leadSends = await PhoneCode.countDocuments({ leadId: lead._id });
  if (leadSends >= MAX_SENDS_PER_LEAD) return { ok: false, reason: "limit" };
  const numberSends = await PhoneCode.countDocuments({ phone, createdAt: { $gte: new Date(Date.now() - 24 * 60 * 60 * 1000) } });
  if (numberSends >= MAX_SENDS_PER_NUMBER_PER_DAY) return { ok: false, reason: "limit" };

  const code = String(crypto.randomInt(0, 1000000)).padStart(6, "0");
  await PhoneCode.create({
    leadId: lead._id,
    phone,
    existingLeadId,
    codeHash: hashCode(lead._id, code),
    expiresAt: new Date(Date.now() + CODE_TTL_MS),
  });

  const v = voiceOf(lead, language);
  const body = textBody({ street: street || (v.language === "es" ? "su propiedad" : "your home"), code, ...v });
  return sendText(lead, { phone, body, templateKey: v.language === "es" ? "deal-sheet-code-es" : "deal-sheet-code", propertyId });
}

/**
 * Check a code. On success the number is confirmed (the caller fires the follow-ups).
 * @returns {Promise<{ ok: boolean, reason?: "expired"|"attempts"|"mismatch", verifiedLeadId?: string, existingLeadId?: string }>}
 */
async function verifyCode(lead, code) {
  const row = await PhoneCode.findOne({ leadId: lead._id, verifiedAt: null }).sort({ createdAt: -1 });
  if (!row || row.expiresAt < new Date()) return { ok: false, reason: "expired" };
  if (row.attempts >= CODE_MAX_ATTEMPTS) return { ok: false, reason: "attempts" };
  const given = String(code || "").replace(/\D/g, "");
  if (given.length !== 6 || hashCode(lead._id, given) !== row.codeHash) {
    await PhoneCode.updateOne({ _id: row._id }, { $inc: { attempts: 1 } });
    return { ok: false, reason: row.attempts + 1 >= CODE_MAX_ATTEMPTS ? "attempts" : "mismatch" };
  }
  await PhoneCode.updateOne({ _id: row._id }, { $set: { verifiedAt: new Date() } });
  return { ok: true, verifiedLeadId: String(row.existingLeadId || lead._id), existingLeadId: row.existingLeadId ? String(row.existingLeadId) : null };
}

/**
 * Mark a lead's number confirmed. Returns true when this call confirmed it (false if it already was).
 * @param {string} leadId
 * @param {"code"|"sms_link"} method
 */
async function markVerified(leadId, method) {
  const res = await PropertyLead.updateOne(
    { _id: leadId, phoneVerifiedAt: null },
    { $set: { phoneVerifiedAt: new Date(), phoneVerifyMethod: method } }
  );
  return res.modifiedCount === 1;
}

module.exports = { sendCode, sendSheetNotice, verifyCode, markVerified, textBody };
