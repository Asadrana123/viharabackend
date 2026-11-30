// services/propertyFunnel/zernioEvents.js
//
// Property Funnel v4: lead stages → Meta Conversions API, THROUGH ZERNIO (POST /v1/events), as Prajwal's nurture kit
// does (src/meta-events.ts). Zernio hashes the personal fields, forwards to the "Vihara Pixel" and shows match quality.
// Prajwal's decision, 27 Nov 2026: stage events go through Zernio, not straight to Meta.
//
//   event id  = "<leadId>_<EventName>" (kit rule): a retry or a second press never counts twice in Meta
//   testCode  = Meta Events Manager → Test Events code. Only from the ZERNIO_TEST_CODE env var (staging) or a deliberate
//               test; leave the variable out on production. A test event doesn't count in reporting.
const zernio = require("../adsLoop/zernioClient");
const { getAdsLoopConfig } = require("../../config/adsLoop/adsLoopConfig");

const SEVEN_DAYS = 7 * 86400;

/** Phone to E.164 as the kit does: a number with a + keeps its own country code; 10 digits (or 1 + 10) is US. Anything else: none. */
function toE164(phone) {
  if (!phone) return undefined;
  const raw = String(phone).trim();
  const d = raw.replace(/\D/g, "");
  if (raw.startsWith("+")) return d.length >= 8 ? `+${d}` : undefined;
  if (d.length === 10) return `+1${d}`;
  if (d.length === 11 && d.startsWith("1")) return `+${d}`;
  return undefined;
}

// Calling code → ISO country, for the codes our buyers use. +1 is US (Canada shares it: no way to tell from the number).
const CALLING_CODES = { "1": "us", "44": "gb", "91": "in", "52": "mx", "61": "au", "49": "de", "33": "fr", "34": "es", "39": "it", "55": "br", "86": "cn", "81": "jp", "971": "ae", "65": "sg", "92": "pk", "234": "ng", "27": "za", "63": "ph", "880": "bd", "94": "lk", "977": "np" };

/** The lead's real country (ISO, lower case) from their phone's country code. A US-style number, or none we can read: "us". */
function countryOf(phone) {
  const e = toE164(phone);
  if (!e) return "us";
  const digits = e.slice(1);
  for (const len of [3, 2, 1]) if (CALLING_CODES[digits.slice(0, len)]) return CALLING_CODES[digits.slice(0, len)];
  return "us";
}

/** "Jane Q. Doe" → { firstName: "Jane", lastName: "Q. Doe" } */
function splitName(full) {
  const parts = String(full || "").trim().split(/\s+/).filter(Boolean);
  return { firstName: parts[0] || undefined, lastName: parts.length > 1 ? parts.slice(1).join(" ") : undefined };
}

/**
 * One stage event, in the shape of the kit's buildEvent. Throws when Meta would refuse it (more than 7 days old,
 * Won / Purchase without a revenue figure).
 * @param lead   {id, fullName, email, phone, firstTouch?, metaLeadId?, fbp?, fbc?, clientIp?, clientUserAgent?}
 *               metaLeadId = Meta's lead id of an Instant Form lead: goes as user.leadId (Meta's user_data.lead_id) with
 *               platformData event_source crm / lead_event_source Vihara, exactly as Prajwal tested in Events Manager.
 * @param name   "QualifiedLead" | "CompleteRegistration" | "BidPlaced" | "Purchase"
 */
function buildStageEvent(lead, name, { at, now = new Date(), value = null }) {
  const eventTime = Math.floor(new Date(at).getTime() / 1000);
  if (Math.floor(now.getTime() / 1000) - eventTime > SEVEN_DAYS) throw new Error(`${name} happened more than 7 days ago; Meta won't take it`);
  if (name === "Purchase" && !(typeof value === "number" && value > 0)) throw new Error("Purchase needs Vihara's revenue in USD");
  const touch = lead.firstTouch || {};
  const ts = touch.ts ? new Date(touch.ts).getTime() : null;
  const fbc = lead.fbc || (touch.fbclid && ts ? `fb.1.${ts}.${touch.fbclid}` : undefined); // Meta's click id format
  const clickIds = { ...(fbc ? { fbc } : {}), ...(lead.fbp ? { fbp: lead.fbp } : {}) };
  const { firstName, lastName } = splitName(lead.fullName);
  return {
    eventName: name,
    eventTime,
    eventId: `${lead.id}_${name}`,
    actionSource: "system_generated",
    ...(name === "Purchase" ? { value: Math.round(value * 100) / 100, currency: "USD" } : {}),
    user: {
      externalId: String(lead.id),
      email: lead.email || undefined,
      phone: toE164(lead.phone),
      firstName, lastName,
      country: countryOf(lead.phone),
      ...(lead.metaLeadId ? { leadId: String(lead.metaLeadId) } : {}),
      ...(Object.keys(clickIds).length ? { clickIds } : {}),
      ...(lead.clientIp ? { ipAddress: lead.clientIp } : {}),
      ...(lead.clientUserAgent ? { userAgent: lead.clientUserAgent } : {}),
    },
    ...(lead.metaLeadId ? { platformData: { event_source: "crm", lead_event_source: "Vihara" } } : {}),
  };
}

let cachedProfileId = null;
/** The Zernio profile the pixel belongs to: ZERNIO_PROFILE_ID, else read once from the first ad on our ad account. */
async function profileId(request = zernio.request) {
  if (process.env.ZERNIO_PROFILE_ID) return process.env.ZERNIO_PROFILE_ID;
  if (cachedProfileId) return cachedProfileId;
  const { adAccountId } = getAdsLoopConfig().zernio;
  const r = await request("get", "/v1/ads", { params: { page: 1, limit: 1, source: "all", adAccountId: adAccountId || undefined } });
  const id = r && r.ads && r.ads[0] && r.ads[0].profileId;
  if (!id) throw new Error("Zernio profile id not found. Set ZERNIO_PROFILE_ID.");
  return (cachedProfileId = id);
}

/** Any destination that reports a failure (Zernio answers 200 even when Meta refuses part of it). */
function failureOf(answer) {
  const ds = (answer && Array.isArray(answer.destinations) && answer.destinations) || [];
  for (const d of ds) {
    if (Number(d.eventsFailed || 0) > 0) return `Meta refused it: ${JSON.stringify((d.failures && d.failures[0]) || d).slice(0, 300)}`;
  }
  if (answer && Number(answer.eventsReceived) === 0) return "Zernio received no events";
  if (answer && Array.isArray(answer.drops) && answer.drops.length) return `Zernio dropped it: ${JSON.stringify(answer.drops[0]).slice(0, 200)}`;
  return null;
}

/**
 * Sends events through Zernio. Returns { success, error?, answer }. Never throws.
 * @param opts.testCode  Meta test code (omit for real events). Defaults to the ZERNIO_TEST_CODE env var, which is set
 *                       on STAGING only (Prajwal, 28 Nov 2026) so staging events go to Test Events, not the live Pixel data.
 */
async function sendEvents(events, { testCode = process.env.ZERNIO_TEST_CODE, request = zernio.request } = {}) {
  try {
    const cfg = getAdsLoopConfig();
    const pixelId = process.env.META_PIXEL_ID;
    if (!cfg.zernio.adsAccountId || !pixelId) return { success: false, error: "Zernio ads account or Meta pixel id is not set on the server" };
    const body = {
      profileId: await profileId(request),
      destinations: [{ accountId: cfg.zernio.adsAccountId, destinationId: pixelId }],
      events,
      ...(testCode ? { testCode } : {}),
    };
    const answer = await request("post", "/v1/events", { data: body });
    const error = failureOf(answer);
    return error ? { success: false, error, answer } : { success: true, answer };
  } catch (e) {
    return { success: false, error: String(e.message || e).slice(0, 300) };
  }
}

module.exports = { toE164, countryOf, buildStageEvent, sendEvents, failureOf, splitName, profileId };
