const test = require("node:test");
const assert = require("node:assert/strict");
const http = require("node:http");
const express = require("express");
const { cleanAsset } = require("./assetBankService");

// The asset bank (Adarsh, 2026-12-02): every file the Creative OS made, copied into the bucket with its record.

const SHA = "a".repeat(64);
const clip = (over = {}) => ({
  source: "clip",
  group: "960-larrabee-st-west-hollywood",
  item: "LH960-V05",
  kind: "background",
  name: "023c2d4fddb19c6bd566db9f.mp4",
  sha256: SHA,
  bytes: 1234,
  shot: "reveal/s1",
  approval: { state: "rejected", by: "Preetham", at: "2026-11-27T10:00:00.000Z" },
  madeBy: "Dinesh",
  madeAt: "2026-11-27T09:00:00.000Z",
  priceUsd: 0.8,
  provider: "Higgsfield",
  model: "kling-4.0",
  test: false,
  details: { prompt: "slow dolly in", seconds: 5 },
  ...over,
});

test("cleanAsset: keeps a rejected take with its record, under asset-bank/<property>/<video>/<kind>/<file>", () => {
  const a = cleanAsset(clip());
  assert.equal(a.key, "asset-bank/960-larrabee-st-west-hollywood/LH960-V05/background/023c2d4fddb19c6bd566db9f.mp4");
  assert.deepEqual(a.approval, { state: "rejected", by: "Preetham", at: "2026-11-27T10:00:00.000Z" });
  assert.equal(a.priceUsd, 0.8);
  assert.deepEqual(a.details, { prompt: "slow dolly in", seconds: 5 });
});

test("cleanAsset: a test video is kept and marked; an unknown approval is left empty", () => {
  const a = cleanAsset(clip({ test: true, approval: { state: "maybe" } }));
  assert.equal(a.test, true);
  assert.equal(a.approval, null);
});

test("cleanAsset: refuses a path that could leave the asset bank, an unknown file type and a missing hash", () => {
  assert.throws(() => cleanAsset(clip({ group: "../cuts" })), /plain name/);
  assert.throws(() => cleanAsset(clip({ item: "a/b" })), /plain name/);
  assert.throws(() => cleanAsset(clip({ name: "run.sh" })), /video, image, sound or record/);
  assert.throws(() => cleanAsset(clip({ kind: "Background Clip" })), /lowercase/);
  assert.throws(() => cleanAsset(clip({ sha256: "x" })), /SHA-256/);
  assert.throws(() => cleanAsset(clip({ bytes: 0 })), /1 byte/);
  assert.throws(() => cleanAsset(clip({ source: "anything" })), /source/);
  // The music library (item 5, 2026-12-03).
  assert.equal(cleanAsset(clip({ source: "music", group: "music-library", item: "calm-piano", kind: "music", name: "track.mp3" })).key, "asset-bank/music-library/calm-piano/music/track.mp3");
});

test("cleanAsset: a record too long to keep is replaced by a note (the file itself is in the bucket)", () => {
  const a = cleanAsset(clip({ details: { prompt: "x".repeat(30000) } }));
  assert.match(a.details.note, /Too long/);
});

// The routes, with the bucket and the database stood in for.
test("routes: a link for one file, then its record once the stored size matches; known lists what is kept", async (t) => {
  process.env.STUDIO_SYNC_KEY = "test-key";
  Object.assign(process.env, { SPACES_KEY: "k", SPACES_SECRET: "s", SPACES_REGION: "nyc3", SPACES_BUCKET: "b" });
  const cutStorage = require("./cutStorage");
  const stored = new Map();
  t.mock.method(cutStorage, "storedBytes", async (key) => stored.get(key) ?? null);
  const StudioAsset = require("../../model/studio/studioAssetModel");
  const kept = [];
  t.mock.method(StudioAsset, "updateOne", async (q, u) => kept.push({ q, u }));
  t.mock.method(StudioAsset, "find", () => ({ select: () => ({ lean: async () => kept.map((k) => ({ key: k.u.$set.key, bytes: k.u.$set.bytes, sha256: k.u.$set.sha256 })) }) }));
  delete require.cache[require.resolve("../../controller/studio/assetBankController")];
  delete require.cache[require.resolve("../../routes/studio/studioRoutes")];

  const app = express();
  app.use(express.json());
  app.use("/api/v1/studio", require("../../routes/studio/studioRoutes"));
  app.use(require("../../middleware/error"));
  const server = http.createServer(app).listen(0);
  t.after(() => server.close());
  const base = `http://127.0.0.1:${server.address().port}/api/v1/studio`;
  const post = (route, body, key = "test-key") =>
    fetch(`${base}/${route}`, { method: "POST", headers: { "content-type": "application/json", "x-studio-key": key }, body: JSON.stringify(body) }).then(async (r) => ({ status: r.status, body: await r.json() }));

  assert.equal((await post("assets/link", { asset: clip() }, "wrong")).status, 401);
  assert.equal((await post("assets/link", { asset: clip({ group: "../x" }) })).status, 400);

  const link = await post("assets/link", { asset: clip() });
  assert.equal(link.status, 200);
  assert.equal(link.body.key, "asset-bank/960-larrabee-st-west-hollywood/LH960-V05/background/023c2d4fddb19c6bd566db9f.mp4");
  assert.match(link.body.uploadUrl, /^https:\/\/nyc3\.digitaloceanspaces\.com\/b\/asset-bank\/.*X-Amz-Expires=900/);

  // Not uploaded yet: nothing is recorded.
  assert.equal((await post("assets", { asset: clip() })).status, 409);
  assert.equal(kept.length, 0);

  stored.set(link.body.key, 1234);
  assert.equal((await post("assets", { asset: clip() })).status, 200);
  assert.equal(kept.length, 1);
  assert.equal(kept[0].u.$set.approval.state, "rejected");

  const known = await post("assets/known", {});
  assert.deepEqual(known.body.assets, [{ key: link.body.key, bytes: 1234, sha256: SHA }]);
});
