// Property Funnel v4: live Meta spend from Zernio's ad tree (a fake Zernio, no network).
const test = require("node:test");
const assert = require("node:assert/strict");
const { spendFromTree } = require("./liveAds");

const tree = { campaigns: [{ adSets: [{ ads: [
  { platformAdId: "1", status: "ACTIVE", creative: { linkUrl: "https://www.vihara.ai/auction/401-rensselaer-ave-ogdensburg" }, metrics: { spend: 10.5 } },
  { platformAdId: "2", status: "PAUSED", creative: { linkUrl: "https://www.vihara.ai/listing/401-rensselaer-ave-ogdensburg?x=1" }, metrics: { spend: "4.5" } },
  { platformAdId: "3", status: "ACTIVE", creative: { linkUrl: null }, metrics: { spend: 7 } },        // lead form, linked by hand
  { platformAdId: "4", status: "ACTIVE", creative: { linkUrl: "https://www.vihara.ai/listing/other-home" }, metrics: { spend: 99 } },
] }] }] };

test("spend counts ads whose link names the property or that are linked by hand, and nothing else", async () => {
  const fake = async () => tree;
  const r = await spendFromTree("2026-11-01", "2026-11-27", "401-rensselaer-ave-ogdensburg", new Set(["3"]), fake);
  assert.deepEqual(r, { spend: 22, ads: 3, active: 2 });
});

test("pages are read until Zernio says there are no more", async () => {
  let calls = 0;
  const fake = async (_m, _p, { params }) => { calls++; return { ...tree, pagination: { pages: 2 } , page: params.page }; };
  const r = await spendFromTree("a", "b", "401-rensselaer-ave-ogdensburg", new Set(), fake);
  assert.equal(calls, 2);
  assert.equal(r.ads, 4);
});
