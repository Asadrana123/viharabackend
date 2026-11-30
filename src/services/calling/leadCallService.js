// services/leadCallService.js

const { parsePhones, dispatchCall } = require("./vapiService");
const UNIVERSAL_PROMPT_FILE = require("../../config/universalVoicePrompt");
const universalVoicePromptModel = require("../../model/calling/universalVoicePromptModel");
const { buildFollowUp, buildCallback } = require("../../config/voicePromptFollowUp");

/** DB-first prompt load, with the hardcoded file as fallback. */
const loadUniversalPrompt = async () => {
  const saved = await universalVoicePromptModel
    .findOne({ singletonKey: "universal" })
    .lean();

  if (saved && saved.systemPrompt) {
    return {
      systemPrompt: saved.systemPrompt,
      firstMessage: saved.firstMessage || "",
      voicemailMessage: saved.voicemailMessage || "",
      endCallMessage: saved.endCallMessage || "",
    };
  }
  return UNIVERSAL_PROMPT_FILE;
};

const dispatchRegistrationCall = async (lead = {}) => {
  const phones = parsePhones(lead.phone);
  if (!phones.length) {
    return { success: false, error: "Invalid or unreachable phone number", badNumber: true };
  }

  const contact = {
    fullName: (lead.fullName || "").trim(),
    city: (lead.city || "").trim(),
    state: (lead.state || "").trim(),
    email: (lead.email || "").trim() || null,
    market: (lead.market || "").toString().trim(),
    buyerType: (lead.buyerType || "").toString().trim(),
    dealSize: (lead.dealSize || "").toString().trim(),
    // Property auction: the buyer's quoted price, already spoken as words
    // ({{prospect_quote}}). Was dropped here before, so Maya never heard it.
    quote: (lead.quote || "").toString().trim(),
    // Buy-box answers the funnel schedulers put on the payload (NorCal,
    // New Deals). buildVariableValues turns them into {{prospect_*}} vars.
    where: (lead.where || "").toString().trim(),
    budget: (lead.budget || "").toString().trim(),
    bedrooms: (lead.bedrooms || "").toString().trim(),
    timeline: (lead.timeline || "").toString().trim(),
    strategy: (lead.strategy || "").toString().trim(),
    propertyTypes: (lead.propertyTypes || "").toString().trim(),
    financing: (lead.financing || "").toString().trim(),
    condition: (lead.condition || "").toString().trim(),
    dealVolume: (lead.dealVolume || "").toString().trim(),
    dealInterest: (lead.dealInterest || "").toString().trim(),
    advisorRequested: (lead.advisorRequested || "").toString().trim(),
    // Every answer on the form, "Question: answer; ..." ({{prospect_form_answers}}) —
    // Admin → Landing Pages forms and Facebook instant forms. Was dropped here
    // before, so Maya never heard those answers.
    formAnswers: (lead.formAnswers || "").toString().trim(),
    // Caller's IANA timezone — lets Maya resolve "call me back at 5" in THEIR
    // time and lets the callback be stored in the right zone.
    timezone: (lead.timezone || "").toString().trim(),
    // /deal leads (Spanish funnel): the form and its language steer Maya's language menu (mayaLanguage.js).
    form: (lead.form || "").toString().trim(),
    language: lead.language === "es" ? "es" : "en",
    isFollowUp: !!lead.isFollowUp,
    // A callback: the language its first call ended in ("" = as before). Fixed language, no menu.
    callLanguage: lead.callLanguage === "es" || lead.callLanguage === "en" ? lead.callLanguage : "",
    isCallback: !!lead.isCallback,
  };

  // Per-lead prompt override wins (e.g. 449 Georgia St auction); else universal.
  let promptConfig =
    lead.promptConfig && lead.promptConfig.systemPrompt
      ? lead.promptConfig
      : await loadUniversalPrompt();

  // Daily-callback sweeps pass isFollowUp:true so the call doesn't reuse the
  // signup script. Transform whatever prompt we resolved into its follow-up
  // variant — one central place, every page.
  if (lead.isFollowUp) {
    promptConfig = buildFollowUp(promptConfig);
  }

  // Human-requested callbacks open with "calling you back like you asked"
  // instead of replaying the signup script.
  if (lead.isCallback) {
    promptConfig = buildCallback(promptConfig, { note: lead.callbackNote });
  }

  return dispatchCall(phones[0], contact, {
    researchSummary: "",
    property: {},
    promptConfig,
    // Carry the funnel tag ("nor-cal" / "early-access" / "partner-program" / …)
    // into VAPI metadata so a callback booked mid-call can re-use the same
    // funnel prompt. Empty for property/universal calls — unchanged behaviour.
    source: (lead.source || "").toString().trim(),
    // One call a day applies to follow-ups. A callback they asked for, or the
    // sign-up call they just requested, always goes out.
    oncePerDay: !!lead.isFollowUp && !lead.isCallback,
  });
};

module.exports = { dispatchRegistrationCall };

