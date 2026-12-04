// services/leads/testLeads.js
//
// Which /deal sign-ups are the team's own tests (Prajwal, 4 Dec 2026): any @vihara.ai address, any address with
// "+test" in it, and the team's phone numbers below. They get the deal sheet email and texts (so the flow can be
// checked), but no Maya call, Slack post, enrichment or Brevo contact, and the funnel leaves them out by default.
// Admins can also mark or unmark a lead (PATCH /api/v1/admin/leads/:id/test).
//
// Team numbers: add them here (E.164, +1…), or in TEST_LEAD_PHONES (comma separated). Code first, because the
// Render settings aren't something everyone can change.
const TEAM_PHONES = [];

const envPhones = () =>
  String(process.env.TEST_LEAD_PHONES || "")
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);

/** Is this sign-up a team test? */
function isTestSignup({ email, phoneNormalized } = {}) {
  const mail = String(email || "").trim().toLowerCase();
  if (/@vihara\.ai$/.test(mail)) return true;
  if (/\+test/.test(mail)) return true;
  const phone = String(phoneNormalized || "");
  return !!phone && [...TEAM_PHONES, ...envPhones()].includes(phone);
}

module.exports = { isTestSignup, TEAM_PHONES };
