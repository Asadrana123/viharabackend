// services/metaCapiService.js
const crypto = require("crypto");

const GRAPH_API_VERSION = "v20.0";

// Server-side backstop against malformed event names reaching Meta:
//  - blank / missing            → prevents "__missing_event"
//  - over-length or dynamic     → prevents "--sanitized-too-long--"
//  - non-ASCII / garbled prefix → prevents mojibake event-name variants
// Real names (Meta standards + custom names like "georgia_st_register_submit"
// and "Visualize Renovation") all pass. Letters, digits, spaces, underscores
// and hyphens only, max 40 chars.
const isValidEventName = (name) =>
  typeof name === "string" && /^[A-Za-z0-9 _-]{1,40}$/.test(name.trim());

// Every sign-up also counts as a Meta "Lead", sent from the server with the
// same event_id. Until Oct 2026 a GTM tag fired Lead in the browser; when that
// tag stopped, ads optimising for Lead lost every conversion. Sending it here
// means a broken browser tag can't silently zero the Lead count again (Meta
// dedupes a browser Lead that uses the same event_id).
// META_CAPI_MIRROR_LEAD=false turns this off.
const ALSO_SEND_AS = { CompleteRegistration: ["Lead"] };
const mirroredNames = (eventName) =>
  process.env.META_CAPI_MIRROR_LEAD === "false" ? [] : ALSO_SEND_AS[eventName] || [];

// Normalize + SHA-256 hash email. Meta requires all PII hashed.
const hashEmail = (email) => {
  if (!email) return undefined;
  return crypto.createHash("sha256").update(String(email).trim().toLowerCase()).digest("hex");
};

// Phone must be digits only (strip +, spaces, dashes) before hashing.
const hashPhone = (phone) => {
  if (!phone) return undefined;
  const digits = String(phone).replace(/\D/g, "");
  if (!digits) return undefined;
  return crypto.createHash("sha256").update(digits).digest("hex");
};

/**
 * Send one conversion event to the Meta Conversions API.
 * Secrets are read at call time so a missing key never crashes boot.
 *
 * @param {Object}  params
 * @param {string}  params.eventName        Meta standard event: CompleteRegistration | Lead | Search | MQL
 * @param {string}  [params.eventId]        Shared dedupe ID — MUST match the browser Pixel eventID
 * @param {string}  [params.eventSourceUrl] URL the event fired on
 * @param {Object}  [params.userData]       { email, phone, clientIpAddress, clientUserAgent, fbp, fbc }
 * @param {Object}  [params.customData]     Custom params (market, market_status, flips_per_year, ...)
 * @param {boolean} [params.mirror=true]    false = don't also send the mirrored "Lead" copy (Property Funnel lead stages)
 * @returns {Promise<{ success: boolean, response?: any, error?: string }>}
 */
const sendEvent = async ({ eventName, eventId, eventSourceUrl, userData = {}, customData = {}, mirror = true }) => {
  // Reject malformed names before they ever hit Meta (Issues 2 & 3).
  if (!isValidEventName(eventName)) {
    console.error("[MetaCAPI] Skipped — invalid event_name:", eventName);
    return { success: false, error: "Invalid event_name" };
  }

  const pixelId = process.env.META_PIXEL_ID;
  const accessToken = process.env.META_ACCESS_TOKEN;
  const testEventCode = process.env.META_TEST_EVENT_CODE;

  if (!pixelId || !accessToken) {
    console.warn("[MetaCAPI] Missing META_PIXEL_ID or META_ACCESS_TOKEN — event skipped.");
    return { success: false, error: "Meta CAPI not configured" };
  }

  const hashedEmail = hashEmail(userData.email);
  const hashedPhone = hashPhone(userData.phone);

  const user_data = {
    em: hashedEmail ? [hashedEmail] : undefined,
    ph: hashedPhone ? [hashedPhone] : undefined,
    client_ip_address: userData.clientIpAddress,
    client_user_agent: userData.clientUserAgent,
    fbp: userData.fbp,
    fbc: userData.fbc,
  };
  // Strip undefined so Meta never receives empty fields.
  Object.keys(user_data).forEach((k) => user_data[k] === undefined && delete user_data[k]);

  const eventTime = Math.floor(Date.now() / 1000);
  const payload = {
    data: [eventName, ...(mirror ? mirroredNames(eventName) : [])].map((name) => ({
      event_name: name,
      event_time: eventTime,
      event_id: eventId,
      action_source: "website",
      event_source_url: eventSourceUrl,
      user_data,
      custom_data: customData,
    })),
  };

  // Only attached while a test code is in env. Remove the env var to go live — no code change.
  if (testEventCode) payload.test_event_code = testEventCode;

  const url = `https://graph.facebook.com/${GRAPH_API_VERSION}/${pixelId}/events?access_token=${accessToken}`;

  try {
    const response = await fetch(url, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
    });
    const result = await response.json();

    if (!response.ok) {
      console.error("[MetaCAPI] Meta returned an error:", result);
      return { success: false, error: result?.error?.message || "Meta API error", response: result };
    }
    return { success: true, response: result };
  } catch (err) {
    console.error("[MetaCAPI] Request failed:", err.message);
    return { success: false, error: err.message };
  }
};

module.exports = { sendEvent };