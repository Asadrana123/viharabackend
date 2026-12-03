// services/propertyFunnel/pastMatches.js
//
// Property Funnel v4.1: past leads who fit a home that is coming to auction (Dataset.pastMatches).
//
// The rules are a straight port of Prajwal's nurture kit, src/match.ts (matchLead), kept in the same order and
// with the same words, so a score here means what it means there. Where this file differs it is only in where
// the answers come from: our leads sit in nine collections and none stores the kit's `answers` object, so
// answersFrom...() builds it from what each form did ask (see "What we know about a lead" below).
//
// Pure matching first (no I/O, tested in pastMatches.test.js), database reads and the save after it.

const { phoneKey, emailKey, formatPhone, formatEmail, buyerType, e164, stateCode, toDate } = require("./pfCore");

const LIVE_IN = new Set(["first_home", "next_home", "live_in"]);

// ------------------------------------------------------------------ the rules (match.ts)

/** Prajwal: isOpen = upcoming or live, and the sale hasn't ended. */
const isOpen = (p, now) => (p.status === "upcoming" || p.status === "live") && (!p.saleEnd || new Date(p.saleEnd) > now);

/**
 * @param lead {key, entryPropertyIds[], answers:{states[], budgetMax, purpose, pay, request:{types,bedsMin}, interestedIn[]}}
 *   states: every state they said they buy in (the kit has one; our buy-box forms allow several). [] = not asked.
 *   stateFromHome: true when `states` is not something they told us but the state of the home they came in from
 *     (property-page and finder leads). Agreed with Prajwal 27 Nov 2026.
 * @param properties [{id, state, type, beds, startingBid, marketEstimate, rentEstimate, occupancy, financeability, saleStart, saleEnd, status}]
 * @returns matches best first: {propertyId, rank, score, origin, reasons, flags}. [] = nothing fits yet.
 */
function matchLead(lead, properties, { now, adPropertyIds = [], limit } = {}) {
  const a = lead.answers || {};
  const states = a.states || [];
  const entry = new Set(lead.entryPropertyIds || []);
  const adIds = new Set(adPropertyIds);
  const picked = new Set(a.interestedIn || []);
  const max = limit ?? Math.max(3, picked.size);
  const out = [];

  for (const p of properties) {
    if (!isOpen(p, now)) continue;
    const isEntry = entry.has(p.id);
    const isAd = adIds.has(p.id);
    const isPicked = picked.has(p.id);
    const reasons = [];
    const flags = [];

    // Hard filters. The home they came in for, or ticked, skips them: the person chose it themselves.
    if (!isEntry && !isPicked) {
      if (states.length && !states.includes("OTHER") && !states.includes(p.state)) continue;
      if (a.budgetMax != null && p.startingBid != null && p.startingBid > a.budgetMax) continue;
      if (a.purpose && LIVE_IN.has(a.purpose)) {
        if (p.occupancy === "occupied") continue;
        if (p.type === "multi_family") continue;
      }
      if (a.request && a.request.types && a.request.types.length && !a.request.types.includes(p.type)) continue;
      if (a.request && a.request.bedsMin && p.beds < a.request.bedsMin) continue;
      if (a.financingOnly && !p.hasFinancing) continue; // /find financing buyers (profiles.js)
    }

    let score = 0;
    if (isEntry) { score += 100; reasons.push("came from this home"); }
    if (isPicked && !isEntry) { score += 90; reasons.push("ticked this home as one they're interested in"); }
    if (isAd) { score += 80; reasons.push("the ad they answered was about this home"); }
    if (states.includes(p.state)) {
      score += 15;
      // A state read off the home they came for is not a state they told us, so the page must not say "in MD" (that wording makes a Strong fit).
      reasons.push(a.stateFromHome ? "state from the home they came for" : `in ${p.state}`);
    }

    if (a.budgetMax != null && p.startingBid) {
      const ratio = p.startingBid / a.budgetMax;
      if (ratio <= 1 && ratio >= 0.5) { score += 10; reasons.push("uses most of their budget"); }
      else if (ratio < 0.5) score += 4;
    }

    const gap = p.marketEstimate ? (p.marketEstimate - p.startingBid) / p.marketEstimate : 0;
    const rentYield = p.rentEstimate && p.startingBid ? (p.rentEstimate * 12) / p.startingBid : 0;
    switch (a.purpose) {
      case "fix_flip":
        if (gap >= 0.1) { score += 20; reasons.push("starting bid well under the market estimate"); }
        break;
      case "rental":
      case "house_hack":
        if (rentYield >= 0.1) { score += 20; reasons.push("high rent for the price"); }
        else if (rentYield >= 0.07) score += 10;
        break;
      case "first_home":
      case "next_home":
      case "live_in":
        if (p.financeability === "owner_ready") { score += 20; reasons.push("move-in condition"); }
        if (p.beds >= 3) score += 5;
        break;
      default:
    }

    // Condition they asked for.
    const cond = a.request && a.request.condition;
    if (cond === "move_in" && p.financeability === "owner_ready") { score += 10; reasons.push("move-in condition, as requested"); }
    if (cond === "full_renovation" && p.financeability === "cash_bridge_only") { score += 10; reasons.push("needs work, as requested"); }

    // Flags for the advisor. They never remove a match.
    if ((a.pay === "loan" || a.pay === "not_sure") && p.financeability === "cash_bridge_only") flags.push("loan_buyer_on_cash_only_home");
    if (a.purpose && LIVE_IN.has(a.purpose) && p.occupancy === "occupied") flags.push("occupied");
    if (a.offerPrice != null && p.startingBid != null && a.offerPrice < p.startingBid) flags.push("offer_below_starting_bid");

    // Sooner sales first when scores tie.
    const days = p.saleStart ? (new Date(p.saleStart).getTime() - now.getTime()) / 86_400_000 : 99;
    score += Math.max(0, 5 - Math.floor(Math.max(days, 0) / 7));

    out.push({ propertyId: p.id, rank: 0, score, origin: isEntry ? "entry" : isAd ? "ad" : "rules", reasons, flags });
  }

  out.sort((x, y) => y.score - x.score);
  return out.slice(0, max).map((m, i) => ({ ...m, rank: i + 1 }));
}

// ------------------------------------------------------------------ what we know about a lead
// The kit's Meta form mapping (answersFromMetaForm), ported as it is. Used for our Facebook / Instagram instant-form leads.

const STATE_BY_NAME = { maryland: "MD", michigan: "MI", louisiana: "LA", california: "CA", new_york: "NY", other: "OTHER" };
const BUDGET = {
  under_100k: [null, 100000], under_150k: [null, 150000], "100k_150k": [100000, 150000], "150k_300k": [150000, 300000],
  "300k_500k": [300000, 500000], "500k_plus": [500000, null],
};
const PURPOSES = ["first_home", "next_home", "rental", "fix_flip", "not_sure"];
const PAY = { cash: "cash", financing: "loan", not_sure: "not_sure" };

/** @param fields {price_range, markets, buying_for, how_pay, down_payment, ...} raw option keys from the form */
function answersFromMetaForm(fields = {}) {
  const [, budgetMax] = BUDGET[fields.price_range] || [null, null];
  const state = STATE_BY_NAME[fields.markets];
  return {
    states: state ? [state] : [],
    purpose: PURPOSES.find((x) => x === fields.buying_for) || null,
    pay: PAY[fields.how_pay] || null,
    budgetMax,
  };
}

/** The Buyer Match profile (services/buyerMatch/profiles.js) → the kit's answers. */
const FROM_A_HOME = new Set(["property", "georgiaSt", "rensselaerAve"]); // their only "location" is the home's own page
function answersFromProfile(l) {
  const fromHome = FROM_A_HOME.has(l.leadType);
  const states = [...new Set((l.locations || []).map((x) => x.state).filter(Boolean))];
  // Buyer types are folded the same way Buyer Match folds them; the kit's finder asked "purpose" directly, our forms ask buyer type.
  const purpose = { owner: "live_in", flipper: "fix_flip", investor: "rental" }[l.buyerType] || null;
  return {
    states,
    stateFromHome: fromHome && states.length > 0,
    // A price they quoted on a property page is not a budget (Prajwal): skip the budget check for these leads.
    budgetMax: !fromHome && l.budget && l.budget.max != null ? l.budget.max : null,
    purpose,
    financingOnly: l.financingOnly || null,
    request: l.request && (l.request.types?.length || l.request.bedsMin)
      ? { types: l.request.types || [], bedsMin: l.request.bedsMin || null }
      : l.minBeds ? { types: [], bedsMin: l.minBeds } : null,
  };
}

/**
 * Several forms from one person become one lead (same 10-digit phone, else same email). Their entry homes add up,
 * and each answer is taken from their newest form that gave one.
 */
function mergePeople(rows) {
  const byKey = new Map();
  for (const r of [...rows].sort((a, b) => new Date(b.createdAt) - new Date(a.createdAt))) {
    const pk = phoneKey(r.phone), ek = emailKey(r.email);
    const key = pk.length === 10 ? pk : ek;
    if (!key) continue;
    let p = byKey.get(key);
    if (!p) {
      p = { key, leadIds: [], name: r.name, phone: r.phone, email: r.email, firstSeenAt: r.createdAt, entryPropertyIds: [], adIds: [], answers: {}, buyerTypeText: "", locationText: "" };
      byKey.set(key, p);
    }
    p.leadIds.push(r.leadId);
    if (new Date(r.createdAt) < new Date(p.firstSeenAt)) p.firstSeenAt = r.createdAt;
    if (!p.name && r.name) p.name = r.name;
    if (!p.phone && r.phone) p.phone = r.phone;
    if (!p.email && r.email) p.email = r.email;
    for (const s of r.entryPropertyIds || []) if (!p.entryPropertyIds.includes(s)) p.entryPropertyIds.push(s);
    if (r.adId && !p.adIds.includes(r.adId)) p.adIds.push(r.adId);
    const A = r.answers || {};
    for (const k of ["budgetMax", "purpose", "pay", "request", "financingOnly"]) if (p.answers[k] == null && A[k] != null) p.answers[k] = A[k];
    // A state they told us (Meta form, finder, buy box) beats one read off a home, whichever form came first.
    if ((A.states || []).length && (!(p.answers.states || []).length || (p.answers.stateFromHome && !A.stateFromHome))) {
      p.answers.states = A.states;
      p.answers.stateFromHome = !!A.stateFromHome;
    }
    if (!p.buyerTypeText && r.buyerTypeText) p.buyerTypeText = r.buyerTypeText;
    if (!p.locationText && r.locationText) p.locationText = r.locationText;
  }
  return [...byKey.values()];
}

// ------------------------------------------------------------------ build the page's rows

/** Matches for every person against the open homes, as Dataset.pastMatches rows. `entry` matches (their own home) are not "past". */
function buildPastMatchRows(people, properties, { now, adProps = new Map(), optedOut = new Set(), ownerByLead = new Map() }) {
  const open = properties.filter((p) => isOpen(p, now));
  const rows = [];
  const saved = []; // what pf_lead_matches keeps: top 3 per person, entry included, like the kit
  for (const person of people) {
    const adPropertyIds = person.adIds.flatMap((id) => adProps.get(id) || []);
    const ms = matchLead({ entryPropertyIds: person.entryPropertyIds, answers: person.answers }, open, { now, adPropertyIds });
    const a = person.answers;
    for (const m of ms) {
      saved.push({ leadKey: person.key, ...m });
      if (m.origin === "entry") continue;
      rows.push({
        propertyId: m.propertyId, leadId: person.leadIds[0], name: person.name || "", phone: formatPhone(person.phone), email: formatEmail(person.email),
        location: person.locationText || null, buyerType: buyerType(person.buyerTypeText),
        firstPropertyId: person.entryPropertyIds[person.entryPropertyIds.length - 1] || null,
        firstSeenAt: new Date(person.firstSeenAt).toISOString(),
        score: m.score, reasons: m.reasons, flags: m.flags, matchedAt: now.toISOString(),
        // The nurture system doesn't send "a new deal fits" on our side yet, so none of these are known: the page shows "–".
        emailedAt: null, textedAt: null, calledAt: null, respondedAt: null, registeredAt: null,
        optedOut: optedOut.has(person.key),
        owner: person.leadIds.map((id) => ownerByLead.get(id)).find(Boolean) || null,
        answers: { purpose: a.purpose || null, budgetMax: a.budgetMax ?? null, pay: a.pay || null, timeline: null, state: a.stateFromHome ? null : (a.states || [])[0] || null },
      });
    }
  }
  rows.sort((x, y) => y.score - x.score);
  return { rows, saved };
}

// ------------------------------------------------------------------ database

const TYPE = { "Single Family": "single_family", "Multi-family": "multi_family", "Condo, Townhouse, other single unit": "condo" };
const OCCUPANCY = { Occupied: "occupied", Vacant: "vacant", "Reported Vacant": "vacant" };

/** The funnel's open homes with the extra fields the rules need. `funnelProps` = loadProperties() rows. */
async function loadMatchProperties(funnelProps, now) {
  const Product = require("../../model/property/productModel");
  const open = funnelProps.filter((p) => p.status === "upcoming" || p.status === "live");
  if (!open.length) return [];
  const docs = await Product.find({ _id: { $in: open.map((p) => p._id) } })
    .select("slug state propertyType beds startBid occupancyStatus financeability financing.enabled auctionStartDate auctionEndDate investmentData.valuation.ViharaValue investmentData.rental.estimatedAnnualRent investmentData.rental.estimatedMonthlyRent")
    .lean();
  return docs.filter((d) => TYPE[d.propertyType]).map((d) => {
    const annual = Number(d.investmentData?.rental?.estimatedAnnualRent) || (Number(d.investmentData?.rental?.estimatedMonthlyRent) || 0) * 12 || null;
    return {
      id: d.slug, state: stateCode(d.state), type: TYPE[d.propertyType], beds: Number(d.beds) || 0,
      startingBid: typeof d.startBid === "number" ? d.startBid : null,
      marketEstimate: Number(d.investmentData?.valuation?.ViharaValue) || null, rentEstimate: annual ? annual / 12 : null,
      occupancy: OCCUPANCY[d.occupancyStatus] || "unknown", financeability: d.financeability || "unknown", hasFinancing: d.financing?.enabled === true,
      saleStart: toDate(d.auctionStartDate), saleEnd: toDate(d.auctionEndDate),
      status: (open.find((p) => String(p._id) === String(d._id)) || {}).status,
    };
  });
}

/** Every lead, from every form, as one flat list for mergePeople. */
async function loadLeadRows(adSingleProperty) {
  const FacebookFormLead = require("../../model/leads/facebookFormLeadModel");
  const { loadLeadProfiles } = require("../buyerMatch/profiles");
  const [profiles, fb] = await Promise.all([
    loadLeadProfiles(),
    FacebookFormLead.find({ isQaTest: { $ne: true } }).select("fullName phone phoneNormalized email createdAt adId toorak answers isOrganic").lean(),
  ]);
  const fromProfiles = profiles.map((l) => ({
    leadId: l.leadId, name: l.name, phone: l.phone, email: l.email, createdAt: l.createdAt || new Date(0),
    entryPropertyIds: l.registeredSlugs || [], adId: null, answers: answersFromProfile(l),
    buyerTypeText: l.buyerTypeText, locationText: l.locationText,
  }));
  const fromFb = fb.filter((l) => !/\btest\b/i.test(l.fullName || "")).map((l) => {
    const fields = Object.fromEntries((l.answers || []).map((x) => [x.key, x.value]));
    const slug = (l.toorak && l.toorak.propertySlug) || (l.adId && adSingleProperty.get(l.adId)) || null;
    return {
      leadId: String(l._id), name: l.fullName || "", phone: l.phoneNormalized || l.phone, email: l.email, createdAt: l.createdAt || new Date(0),
      entryPropertyIds: slug ? [slug] : [], adId: l.adId || null, answers: answersFromMetaForm(fields),
      buyerTypeText: fields.buying_for || "", locationText: "",
    };
  });
  return [...fromProfiles, ...fromFb];
}

/** Keep pf_lead_matches in step with what the page shows (best effort: the page doesn't wait on it or fail on it). */
async function saveMatches(saved, now) {
  const PfLeadMatch = require("../../model/propertyFunnel/pfLeadMatchModel");
  const keys = [...new Set(saved.map((s) => s.leadKey))];
  if (!keys.length) return;
  await PfLeadMatch.deleteMany({ leadKey: { $in: keys } });
  await PfLeadMatch.insertMany(saved.map((s) => ({ ...s, matchedAt: now })), { ordered: false });
}

/**
 * @param funnelProps loadProperties() rows; @param adProps Map adId → [property slugs]
 * @returns Dataset.pastMatches rows
 */
async function loadPastMatches({ funnelProps, adProps, adSingleProperty, ownerByLead, now = new Date() }) {
  const VtextContact = require("../../model/vtext/vtextContactModel");
  const properties = await loadMatchProperties(funnelProps, now);
  if (!properties.length) return [];
  const people = mergePeople(await loadLeadRows(adSingleProperty));
  const keyOf = (p) => e164(phoneKey(p.phone));
  const phones = people.map(keyOf).filter(Boolean);
  const out = phones.length ? await VtextContact.find({ phoneE164: { $in: phones }, optOut: true }).select("phoneE164").lean() : [];
  const outSet = new Set(out.map((c) => c.phoneE164));
  const optedOut = new Set(people.filter((p) => outSet.has(keyOf(p))).map((p) => p.key));
  const { rows, saved } = buildPastMatchRows(people, properties, { now, adProps, optedOut, ownerByLead });
  saveMatches(saved, now).catch((e) => console.error("pf_lead_matches save failed:", e.message));
  return rows;
}

module.exports = { matchLead, isOpen, answersFromMetaForm, answersFromProfile, mergePeople, buildPastMatchRows, loadPastMatches, LIVE_IN };
