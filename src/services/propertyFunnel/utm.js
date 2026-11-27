// services/propertyFunnel/utm.js
//
// UTM link naming rules and the link builder, ported from Prajwal's lib/utm.ts (vihara-next
// lib/property-funnel/utm.ts). The server rebuilds every link from its inputs, so the rules can't be skipped.
// Keep PRESETS in step with the front end's copy (marketing owns it).
const crypto = require("crypto");

const PRESETS = [
  { id: "meta_ad", source: "{{site_source_name}}", medium: "paid_social", channel: "Meta ads", meta: true },
  { id: "google_ads", source: "google", medium: "cpc", channel: "Search" },
  { id: "instagram", source: "instagram", medium: "social", channel: "Organic social" },
  { id: "facebook", source: "facebook", medium: "social", channel: "Organic social" },
  { id: "youtube", source: "youtube", medium: "social", channel: "Organic social" },
  { id: "linkedin", source: "linkedin", medium: "social", channel: "Organic social" },
  { id: "brevo", source: "brevo", medium: "email", channel: "Email & SMS" },
  { id: "sendgrid", source: "sendgrid", medium: "email", channel: "Email & SMS" },
  { id: "vtext", source: "vtext", medium: "sms", channel: "Email & SMS" },
  { id: "partner", source: "", medium: "referral", channel: "Other", sourceEditable: true },
  { id: "offline", source: "print", medium: "offline", channel: "Other", sourceEditable: true },
];
const presetById = (id) => PRESETS.find((p) => p.id === id);

const META = { platform: "{{site_source_name}}", placement: "{{placement}}", adId: "{{ad.id}}" };
const isToken = (v) => /^\{\{[a-z_.]+\}\}$/.test(v);
const enc = (v) => (isToken(v) ? v : encodeURIComponent(v));

/** Lowercase, hyphens, a-z 0-9 - _ only. "SF Money Season!" → "sf-money-season". */
const clean = (v) => String(v || "").trim().toLowerCase().replace(/[\s/]+/g, "-").replace(/[^a-z0-9_-]/g, "").replace(/-{2,}/g, "-").replace(/^[-_]+|[-_]+$/g, "");

function newLinkId() {
  const abc = "abcdefghijkmnpqrstuvwxyz23456789"; // no 0/o/1/l, so ids read cleanly
  return `lk-${[...crypto.randomBytes(6)].map((b) => abc[b % abc.length]).join("")}`;
}

/** The page without any utm_* params or #hash. */
function stripTags(url) {
  try {
    const u = new URL(String(url).trim());
    for (const k of [...u.searchParams.keys()]) if (k.toLowerCase().startsWith("utm_")) u.searchParams.delete(k);
    u.hash = "";
    return u.toString();
  } catch {
    return String(url).trim();
  }
}

/** Build the tag string and the full link. Returns { errors } when the input breaks a rule. */
function buildLink(input, id) {
  const errors = [];
  const preset = presetById(input.preset);
  if (!preset) return { errors: ["Pick where the link will be used."] };

  let dest = null;
  try {
    dest = new URL(String(input.destination || "").trim());
    if (dest.protocol !== "https:") errors.push("The page must start with https://");
  } catch {
    errors.push("The page isn't a full URL (https://…).");
  }
  if (dest) for (const k of ["utm_source", "utm_medium", "utm_campaign", "utm_content", "utm_term", "utm_id"]) {
    if (dest.searchParams.has(k)) errors.push(`The page already has ${k} in it. Paste the page without tags.`);
  }

  const source = preset.meta ? META.platform : clean(preset.sourceEditable ? input.source || preset.source : preset.source);
  const campaign = clean(input.campaign);
  const content = preset.meta ? META.adId : clean(input.content);
  const term = preset.meta ? META.placement : clean(input.term || "");
  const name = String(input.name || "").trim().replace(/\s+/g, " ").slice(0, 120);
  if (!name) errors.push("Give the link a name.");
  if (!source) errors.push("Type the source, e.g. the partner's name.");
  if (!campaign) errors.push("Campaign can't be empty.");
  if (campaign && !/^[a-z0-9-]+_\d{6}_[a-z0-9-]+$/.test(campaign)) errors.push("Campaign should read property_yyyymm_goal, e.g. 1977-law-st-new-orleans_202611_register.");
  if (errors.length || !dest) return { errors };

  const tags = [["utm_source", source], ["utm_medium", preset.medium], ["utm_campaign", campaign]];
  if (content) tags.push(["utm_content", content]);
  if (term) tags.push(["utm_term", term]);
  tags.push(["utm_id", id]);
  const urlTags = tags.map(([k, v]) => `${k}=${enc(v)}`).join("&");
  dest.hash = "";
  const base = dest.toString();
  const url = `${base}${dest.search ? "&" : "?"}${urlTags}`;
  return {
    link: {
      id, name, propertyId: input.propertyId || null, preset: preset.id, channel: preset.channel,
      destination: base, source, medium: preset.medium, campaign, content: content || null, term: term || null,
      url, urlTags, notes: input.notes ? String(input.notes).trim().slice(0, 500) || null : null,
    },
  };
}

/** Same page and same tags (ignoring the id) = the same link. Used to stop duplicates. */
const sameLink = (a, b) =>
  a.destination === b.destination && a.source === b.source && a.medium === b.medium && a.campaign === b.campaign &&
  (a.content || "") === (b.content || "") && (a.term || "") === (b.term || "");

/** "a=1&b=2" → { a: "1", b: "2" } (keys lowercased, values decoded). */
function parseTags(str) {
  const out = {};
  for (const part of String(str || "").replace(/^\?/, "").split("&")) {
    if (!part) continue;
    const i = part.indexOf("=");
    let k = i < 0 ? part : part.slice(0, i), v = i < 0 ? "" : part.slice(i + 1);
    try { k = decodeURIComponent(k); } catch { /* keep raw */ }
    try { v = decodeURIComponent(v); } catch { /* keep raw */ }
    out[k.trim().toLowerCase()] = v.trim();
  }
  return out;
}

/** Zernio's urlTags (an array of { key, value }, or a string) → "k=v&k2=v2" with Meta's {{tokens}} left as they are. */
function tagsToString(urlTags) {
  if (typeof urlTags === "string") return urlTags.replace(/^\?/, "");
  if (!Array.isArray(urlTags)) return null;
  return urlTags.filter((t) => t && t.key).map((t) => `${t.key}=${enc(String(t.value ?? ""))}`).join("&");
}

function suggestCampaign(propertyId, goal, date = new Date()) {
  const ym = `${date.getFullYear()}${String(date.getMonth() + 1).padStart(2, "0")}`;
  return `${propertyId || "vihara"}_${ym}_${goal}`;
}
/** Property for an ad's link: its one property, else none (site-wide, e.g. /find for three NOLA homes). */
const adPropertyId = (ad) => (ad.propertyIds && ad.propertyIds.length === 1 ? ad.propertyIds[0] : null);
/** Keep the ad's own utm_campaign when it already follows property_yyyymm_goal; else suggest one. */
function campaignForAd(ad, date = new Date()) {
  const own = parseTags(ad.urlTags || "").utm_campaign || "";
  return /^[a-z0-9-]+_\d{6}_[a-z0-9-]+$/.test(own) ? own : suggestCampaign(adPropertyId(ad), "register", date);
}
/** The saved Meta link for an ad: same page, tags stripped. */
function linkForAd(ad, links) {
  if (!ad.linkUrl) return undefined;
  const dest = stripTags(ad.linkUrl);
  return links.find((l) => l.status === "active" && l.preset === "meta_ad" && l.destination === dest);
}

/**
 * Tags to send for an ad: our link's tags, plus the ad's own Zernio tag `zrn` (e.g. zrn={{ad.id}}) when it already has one.
 * Zernio adds zrn itself, so rewriting an ad's tags without it would drop it (Prajwal, 27 Nov 2026). Our tag wins if the link
 * has its own zrn. `current` = the ad's tags now (string or null).
 */
function withKeptZrn(tags, current) {
  const had = parseTags(current).zrn;
  return had && !("zrn" in tags) ? { ...tags, zrn: had } : tags;
}

module.exports = { withKeptZrn, parseTags, tagsToString, suggestCampaign, adPropertyId, campaignForAd, linkForAd, PRESETS, presetById, META, clean, newLinkId, stripTags, buildLink, sameLink };
