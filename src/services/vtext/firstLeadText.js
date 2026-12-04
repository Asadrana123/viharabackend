// services/vtext/firstLeadText.js
//
// The first text every new lead gets, over iMessage or the Twilio line (senior's wording, 4 Dec 2026):
//   buyers (every form and ad):  "Hi {first name}, congratulations on your first step toward your next home!
//                                 This is Maya from Vihara. Reply STOP to opt out."
//   sellers (Sell your property): "Hi {first name}, great first step toward selling your property! This is Maya
//                                 from Vihara. Reply STOP to opt out."
//   partners (Partner Program):  "Hi {first name}, welcome to the Vihara Partner Program! This is Maya from Vihara.
//                                 Reply STOP to opt out."
// No first name: "Hi there, ...". "toward", not "towards" (US audience, Prajwal 4 Dec 2026).
// Until 4 Dec 2026 every lead got "Hi {first name} - this is Maya from Vihara. Are you there? Reply STOP to opt out."
// Used by every first-text path: website forms (formIntroTexts.js), Facebook / Instagram and Toorak
// leads (leads/facebookIntroText.js) and the auction page price signup (vtextAutoSignupService.js).
// Not the /deal form, which sends its deal sheet text (dealSheet/phoneCodeService.js).
// Follow-up texts are separate and unchanged. Change the wording here only.

const OPENERS = {
  buyer: "congratulations on your first step toward your next home!",
  seller: "great first step toward selling your property!",
  partner: "welcome to the Vihara Partner Program!",
};

/**
 * @param {string} [firstName] - already cleaned up; blank when there is no safe first name
 * @param {"buyer"|"seller"|"partner"} [kind] - who the lead is; anything else is treated as a buyer
 * @returns {string}
 */
function firstLeadText(firstName, kind = "buyer") {
  const name = String(firstName || "").trim();
  const opener = OPENERS[kind] || OPENERS.buyer;
  return `Hi ${name || "there"}, ${opener} This is Maya from Vihara. Reply STOP to opt out.`;
}

module.exports = { firstLeadText, FIRST_TEXT_KINDS: Object.keys(OPENERS) };
