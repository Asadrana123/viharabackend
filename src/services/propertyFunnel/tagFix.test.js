// Property Funnel v4: the pure parts of Fix in Meta (no Zernio, no database).
const test = require("node:test");
const assert = require("node:assert/strict");
const { parseTags, tagsToString, campaignForAd, adPropertyId, linkForAd, stripTags, buildLink } = require("./utm");

test("Zernio's urlTags (list or string) become one tag string, keeping Meta's tokens", () => {
  assert.equal(tagsToString([{ key: "utm_source", value: "{{site_source_name}}" }, { key: "utm_term", value: "a b" }]), "utm_source={{site_source_name}}&utm_term=a%20b");
  assert.equal(tagsToString("?utm_id=lk-1"), "utm_id=lk-1");
  assert.equal(tagsToString(undefined), null);
});

test("tags parse back, keys lowercased", () => {
  assert.deepEqual(parseTags("UTM_Source=a%20b&x"), { utm_source: "a b", x: "" });
});

test("an ad's own campaign is kept when it follows the pattern, else one is suggested", () => {
  assert.equal(campaignForAd({ propertyIds: ["x"], urlTags: "utm_campaign=x_202611_register" }), "x_202611_register");
  assert.match(campaignForAd({ propertyIds: ["x"], urlTags: "utm_campaign=whatever" }, new Date(2026, 10, 5)), /^x_202611_register$/);
  assert.match(campaignForAd({ propertyIds: [], urlTags: null }, new Date(2026, 10, 5)), /^vihara_202611_register$/);
  assert.equal(adPropertyId({ propertyIds: ["a", "b"] }), null);
});

test("the saved Meta link for an ad is found by its page", () => {
  const dest = "https://www.vihara.ai/listing/x";
  const link = buildLink({ name: "m", preset: "meta_ad", destination: dest, campaign: "x_202611_register" }, "lk-aaaaaa").link;
  const found = linkForAd({ linkUrl: dest + "?utm_source=old" }, [{ ...link, status: "active" }]);
  assert.equal(found.id, "lk-aaaaaa");
  assert.equal(stripTags(dest + "?utm_source=old&a=1"), dest + "?a=1");
  assert.equal(linkForAd({ linkUrl: null }, []), undefined);
});

test("Fix in Meta keeps the ad's own zrn tag, and never invents one", () => {
  const { withKeptZrn } = require("./utm");
  const ours = { utm_source: "{{site_source_name}}", utm_id: "lk-1" };
  assert.deepEqual(withKeptZrn(ours, "utm_source=meta&zrn={{ad.id}}"), { ...ours, zrn: "{{ad.id}}" });
  assert.deepEqual(withKeptZrn(ours, "utm_source=meta"), ours);
  assert.deepEqual(withKeptZrn(ours, null), ours);
  assert.deepEqual(withKeptZrn({ ...ours, zrn: "mine" }, "zrn={{ad.id}}"), { ...ours, zrn: "mine" });
});
