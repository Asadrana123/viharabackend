// services/propertyFunnel/liveAds.js
//
// Property Funnel v4, auction panel → Goal and plan: Meta spend for one property, for the plan's budget
// suggestion. Asks Zernio live (GET /v1/ads/tree, read-only, twice: the last `days` days and the last 3 days).
// If Zernio can't be reached, answers from the last ads sync (pf_ad_days, at most 3 hours old) and says so in `note`.
// Ads count for a property when their link names its slug, they are linked to it by hand, or their id is in `adIds`.
const PfAd = require("../../model/propertyFunnel/pfAdModel");
const PfAdDay = require("../../model/propertyFunnel/pfAdDayModel");
const PfAdPropertyLink = require("../../model/propertyFunnel/pfAdPropertyLinkModel");
const { pacificDate, addDays } = require("./pfCore");

const round2 = (n) => Math.round(n * 100) / 100;

const zernio = require("../adsLoop/zernioClient");
const { getAdsLoopConfig } = require("../../config/adsLoop/adsLoopConfig");
const { slugFromUrl } = require("./pfCore");

/** Spend, ad count and active ad count over [from, to] for ads that count for the property, straight from Zernio's ad tree. */
async function spendFromTree(from, to, propertyId, ids, request = zernio.request) {
  const { adsAccountId, adAccountId } = getAdsLoopConfig().zernio;
  let spend = 0, ads = 0, active = 0;
  for (let page = 1; page <= 20; page++) {
    const data = await request("get", "/v1/ads/tree", { params: { accountId: adsAccountId || undefined, adAccountId, fromDate: from, toDate: to, page } });
    for (const c of data.campaigns || []) for (const s of c.adSets || []) for (const a of s.ads || []) {
      const id = String(a.platformAdId || a._id);
      if (!ids.has(id) && slugFromUrl(a.creative && a.creative.linkUrl) !== propertyId) continue;
      ads++;
      if (String(a.status || "").toLowerCase() === "active") active++;
      spend += Number((a.metrics && a.metrics.spend) || 0) || 0;
    }
    const pages = data.pagination && data.pagination.pages;
    if (!pages || page >= pages) break;
  }
  return { spend, ads, active };
}

async function liveMeta(propertyId, adIds, days, now = new Date(), request = zernio.request) {
  const to0 = pacificDate(now);
  try {
    const linked0 = await PfAdPropertyLink.find({ propertyId }).select("adId").lean();
    const ids0 = new Set([...linked0.map((l) => l.adId), ...adIds]);
    const [full, recent] = await Promise.all([
      spendFromTree(addDays(to0, -(days - 1)), to0, propertyId, ids0, request),
      spendFromTree(addDays(to0, -2), to0, propertyId, ids0, request),
    ]);
    // An ad that also counts for other properties splits its spend; the tree gives whole ads, so this is the ads' full spend.
    return {
      source: "zernio", fetchedAt: now.toISOString(), from: addDays(to0, -(days - 1)), to: to0, days, spend: round2(full.spend),
      perDayNow: round2(recent.spend / 3), ads: full.ads, activeAds: full.active, note: null,
    };
  } catch (e) {
    const stored = await storedMeta(propertyId, adIds, days, now);
    return { ...stored, note: `Zernio could not be reached (${String(e.message).slice(0, 120)}). Using the last ads sync, at most 3 hours old.` };
  }
}

async function storedMeta(propertyId, adIds, days, now = new Date()) {
  const to = pacificDate(now);
  const from = addDays(to, -(days - 1));
  const linked = await PfAdPropertyLink.find({ propertyId }).select("adId").lean();
  const ids = [...new Set([...linked.map((l) => l.adId), ...adIds])];
  const [rows, ads] = await Promise.all([
    ids.length ? PfAdDay.find({ adId: { $in: ids }, date: { $gte: from, $lte: to } }).select("adId date spend").lean() : [],
    ids.length ? PfAd.find({ adId: { $in: ids } }).select("adId status").lean() : [],
  ]);
  // An ad linked to N properties splits its spend equally, as the page does.
  const nLinks = new Map();
  for (const l of await PfAdPropertyLink.find({ adId: { $in: ids } }).select("adId").lean()) nLinks.set(l.adId, (nLinks.get(l.adId) || 0) + 1);
  const share = (adId) => 1 / Math.max(1, nLinks.get(adId) || 1);
  const recent = addDays(to, -2);
  let spend = 0, last3 = 0;
  for (const r of rows) {
    const v = Number(r.spend || 0) * share(r.adId);
    spend += v;
    if (r.date >= recent) last3 += v;
  }
  return {
    source: "stored", fetchedAt: now.toISOString(), from, to, days, spend: round2(spend), perDayNow: round2(last3 / 3),
    ads: ads.length, activeAds: ads.filter((a) => a.status === "active").length,
    note: "From the last ads sync (at most 3 hours old), not a live read from Zernio.",
  };
}

module.exports = { liveMeta, storedMeta, spendFromTree };
