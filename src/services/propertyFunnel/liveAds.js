// services/propertyFunnel/liveAds.js
//
// Property Funnel v4, auction panel → Goal and plan: Meta spend for one property, for the plan's budget
// suggestion. Prajwal's version asks Zernio live; ours answers from the last ads sync (pf_ad_days, at most
// 3 hours old) and says so in `note`. Ads count for a property when they are linked to it (the slug in their
// link, or linked by hand) or their id is in `adIds`.
const PfAd = require("../../model/propertyFunnel/pfAdModel");
const PfAdDay = require("../../model/propertyFunnel/pfAdDayModel");
const PfAdPropertyLink = require("../../model/propertyFunnel/pfAdPropertyLinkModel");
const { pacificDate, addDays } = require("./pfCore");

const round2 = (n) => Math.round(n * 100) / 100;

async function liveMeta(propertyId, adIds, days, now = new Date()) {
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

module.exports = { liveMeta };
