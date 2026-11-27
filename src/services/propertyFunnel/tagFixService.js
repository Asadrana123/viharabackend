// services/propertyFunnel/tagFixService.js
//
// Property Funnel v4, Data health → Meta ad link tags → "Fix in Meta": puts our UTM tags on a live Meta ad.
// Port of Prajwal's server/links.ts fixAdTags:
//   1. read the ad's website URL (the page it opens), tags stripped
//   2. find the saved Meta link for that page, or make one (so its results show in the Links tab)
//   3. send that link's tags to Meta through Zernio: PATCH /v1/ads/{zernioId}/tracking-tags { urlTags: [{ key, value }] }
//      (https://docs.zernio.com/ads/update-ad-tracking-tags). Meta creatives can't be edited, so Zernio rebuilds the
//      creative with the same image and text, and Meta can restart the ad's learning (the page says so first).
//   4. save the tags Zernio answers with on the ad
// Run for real on 27 Nov 2026 on a paused test ad: Zernio accepts urlTags on their own, the tags read back from Meta
// as sent, and the campaign, ad set and ad stayed paused.
const zernio = require("../adsLoop/zernioClient");
const PfAd = require("../../model/propertyFunnel/pfAdModel");
const PfAdPropertyLink = require("../../model/propertyFunnel/pfAdPropertyLinkModel");
const PfUtmLink = require("../../model/propertyFunnel/pfUtmLinkModel");
const { stripTags, parseTags, tagsToString, linkForAd, adPropertyId, campaignForAd, withKeptZrn } = require("./utm");
const work = require("./workService");

/** The ad's URL parameters as Zernio has them right now (a string), or null when it can't be read. */
async function readTags(zernioId, request = zernio.request) {
  const r = await request("get", `/v1/ads/${encodeURIComponent(zernioId)}/tracking-tags`);
  return tagsToString(r && (r.urlTags ?? (r.adTags && r.adTags.urlTags)));
}

async function fixAdTags(adId, { name, createdBy }, request = zernio.request) {
  const ad = await PfAd.findOne({ adId: String(adId) }).lean();
  if (!ad) throw new work.InputError("No ad with that id. Run the ads job.", 404);
  if (!ad.linkUrl) throw new work.InputError("This ad has no website URL (lead-form ad), so there's nothing to tag.");
  if (!ad.zernioId) throw new work.InputError("This ad's Zernio id is missing. Run the ads job once, then try again.", 409);
  const propertyIds = (await PfAdPropertyLink.find({ adId: ad.adId }).select("propertyId").lean()).map((l) => l.propertyId);
  const adView = { linkUrl: ad.linkUrl, propertyIds, urlTags: ad.urlTags };

  // 2. the link
  const saved = (await PfUtmLink.find({ status: "active", preset: "meta_ad" }).lean());
  let link = linkForAd(adView, saved);
  let created = false;
  if (link) link = work.linkOut(link);
  else {
    const pid = adPropertyId(adView);
    const destination = stripTags(ad.linkUrl);
    link = await work.createLink({
      name: (name && String(name).trim()) || `Meta · ${pid || new URL(destination).pathname}`,
      preset: "meta_ad", propertyId: pid, destination, campaign: campaignForAd(adView), content: "",
      notes: `Made by Fix in Meta for ad ${ad.adId}`,
    }, createdBy).catch((e) => {
      if (e.extra && e.extra.existing) return e.extra.existing; // the same link exists but isn't the page's saved one: reuse it
      throw e;
    });
    created = true;
  }

  // 3. Meta, through Zernio. The tags carry Meta's tokens ({{site_source_name}}, {{placement}}, {{ad.id}}).
  // Keep the ad's own zrn tag if it has one: read the ad's tags from Meta now (the stored copy can be old).
  const current = await readTags(ad.zernioId, request).catch(() => ad.urlTags || null);
  const tags = withKeptZrn(parseTags(link.urlTags), current);
  let answer;
  try {
    answer = await request("patch", `/v1/ads/${encodeURIComponent(ad.zernioId)}/tracking-tags`, {
      data: { urlTags: Object.entries(tags).map(([key, value]) => ({ key, value })) },
      idempotencyKey: `tags-${ad.adId}-${link.id}`,
    });
  } catch (e) {
    throw new work.InputError(`Zernio said no: ${e.message}`, 502);
  }
  const savedTags = tagsToString(answer && answer.urlTags) || tagsToString(Object.entries(tags).map(([key, value]) => ({ key, value })));
  await PfAd.updateOne({ adId: ad.adId }, { $set: { urlTags: savedTags, urlTagsCheckedAt: new Date() } });
  return { urlTags: savedTags, link, created };
}

module.exports = { fixAdTags, readTags };
