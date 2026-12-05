const test = require("node:test");
const assert = require("node:assert/strict");
const { BANK_QUERY, bankSection, bankItem, bankProperties, newestFirst, cleanBankProperty, cleanSavedClips, savedClipsQuery, cleanSavedClipsView, MAX_SAVED_CLIPS } = require("./assetBankService");

// The Asset bank page (2026-12-05, Preetham's answers): by property, approved items only, reuse; no download.

const KEY = "06b7a868b8cbe6d2f45ffe26";
const record = (over) => ({
  key: `asset-bank/fictional-bank-house/FB1-V04/background/${KEY}.mp4`,
  source: "clip",
  group: "fictional-bank-house",
  item: "FB1-V04",
  kind: "background",
  name: `${KEY}.mp4`,
  shot: "two/s1",
  approval: { state: "approved", by: "Preetham", at: "2026-11-02T07:33:16.373Z" },
  madeBy: "Preetham",
  madeAt: "2026-11-02T07:28:35.044Z",
  test: false,
  details: { shows_property: true, motion: "photo-to-photo", first_frame: "img-12@0.5x1.35 https://example.test/a.jpg", last_frame: "img-01@0.5x1 https://example.test/b.jpg", seconds: 5 },
  ...over,
});

test("lists only approved pictures and videos of a property", () => {
  assert.equal(BANK_QUERY["approval.state"], "approved");
  assert.deepEqual(BANK_QUERY.group.$nin, ["data", "no-property"]);
  for (const ok of ["a.mp4", "slide-01.png", "x.jpg"]) assert.ok(BANK_QUERY.name.test(ok), ok);
  for (const no of ["a.json", "voice.mp3", "index.html"]) assert.ok(!BANK_QUERY.name.test(no), no);
});

test("puts each kind of file in its section, and leaves out what the page does not show", () => {
  assert.equal(bankSection(record()), "property-clips");
  assert.equal(bankSection(record({ details: { shows_property: false } })), "settings");
  assert.equal(bankSection(record({ kind: "setting" })), "settings");
  assert.equal(bankSection(record({ kind: "scene-talk" })), "people");
  assert.equal(bankSection(record({ kind: "cast-still" })), "people");
  assert.equal(bankSection(record({ source: "cut", kind: "cut" })), "videos");
  assert.equal(bankSection(record({ source: "ugc", kind: "cut" })), "videos");
  assert.equal(bankSection(record({ source: "creative", kind: "slide" })), "statics");
  assert.equal(bankSection(record({ source: "cut", kind: "frames" })), null);
  assert.equal(bankSection(record({ kind: "voice" })), null);
});

test("a property clip carries its move, photos, length and key, like an earlier clip on the storyboard (D-081)", () => {
  const item = bankItem(record(), "https://view.test/x");
  assert.deepEqual(item.clip, { key: KEY, motion: "photo-to-photo", image: "img-12", toImage: "img-01", seconds: 5 });
  assert.equal(item.media, "video");
  assert.equal(item.approvedBy, "Preetham");
  assert.equal(item.url, "https://view.test/x");
  // A move within one photograph has no second photo; a still or a cut is not a clip to reuse.
  assert.equal(bankItem(record({ details: { motion: "dolly-in", first_frame: "img-03@1x1 https://x", last_frame: "img-03@1x1 https://x", seconds: 5 } })).clip.toImage, null);
  assert.equal(bankItem(record({ source: "cut", kind: "cut", name: "AP-FB1-V03.mp4" })).clip, null);
  assert.equal(bankItem(record({ kind: "scene-still", name: `${KEY}.png` })).media, "image");
  assert.equal(item.noReuse, null);
});

test("a clip the storyboard would not offer for reuse is shown to watch, with the reason", () => {
  // Before 3 Nov a clip recorded its photo as "img-12 (crop_x 0.47)": src/video/reuse.ts does not reuse those.
  const old = bankItem(record({ details: { shows_property: true, motion: "dolly-in", first_frame: "img-12 (crop_x 0.47) https://x", seconds: 5 } }));
  assert.equal(old.clip, null);
  assert.match(old.noReuse, /Made before clips could be reused/);
  // Still named by its move and photo on the page.
  assert.deepEqual(old.move, { motion: "dolly-in", image: "img-12", toImage: null, seconds: 5 });
  const pan = bankItem(record({ details: { shows_property: true, motion: "pan-lr", first_frame: "img-12@1x1 https://x", seconds: 5 } }));
  assert.equal(pan.clip, null);
  assert.match(pan.noReuse, /A pan/);
  assert.equal(bankItem(record({ source: "cut", kind: "cut", name: "AP-FB1-V03.mp4" })).noReuse, null);
});

test("the property list counts each section and puts the newest first", () => {
  const list = bankProperties([
    record(),
    record({ source: "cut", kind: "cut", approval: { state: "approved", at: "2026-11-20T00:00:00Z" } }),
    record({ kind: "voice" }),
    record({ group: "fictional-older-house", approval: { state: "approved", at: "2026-10-01T00:00:00Z" } }),
  ]);
  assert.deepEqual(list.map((p) => p.propertyId), ["fictional-bank-house", "fictional-older-house"]);
  assert.deepEqual(list[0].counts, { "property-clips": 1, videos: 1, statics: 0, people: 0, settings: 0 });
  assert.equal(list[0].newest, "2026-11-20T00:00:00Z");
  assert.deepEqual([{ approvedAt: "2026-10-01" }, { approvedAt: null }, { approvedAt: "2026-11-01" }].sort(newestFirst).map((x) => x.approvedAt), ["2026-11-01", "2026-10-01", null]);
});

test("a property id is one segment, never the data copies", () => {
  assert.equal(cleanBankProperty("fictional-bank-house"), "fictional-bank-house");
  assert.throws(() => cleanBankProperty("data"), /Not a property/);
  assert.throws(() => cleanBankProperty("../x"), /Not a property/);
});

test("the clips picked for a new video are saved clip keys, each once, at most 12", () => {
  assert.deepEqual(cleanSavedClips(undefined), []);
  assert.deepEqual(cleanSavedClips([KEY, KEY]), [KEY]);
  assert.throws(() => cleanSavedClips(["asset-bank/../x"]), /not a saved clip/);
  assert.throws(() => cleanSavedClips("abc"), /not a list/);
  const many = Array.from({ length: MAX_SAVED_CLIPS + 1 }, (_, i) => `${String(i).padStart(2, "0")}${KEY.slice(2)}`);
  assert.throws(() => cleanSavedClips(many), /at most 12/);
  assert.deepEqual(savedClipsQuery("fictional-bank-house", [KEY]), { group: "fictional-bank-house", source: "clip", kind: "background", "approval.state": "approved", name: { $in: [`${KEY}.mp4`] } });
});

test("the video page's note on the picked clips is cleaned", () => {
  assert.equal(cleanSavedClipsView(undefined), null);
  assert.deepEqual(cleanSavedClipsView([{ key: KEY, label: "Dolly in on img-03", shot: "two/s1", why: null, extra: 1 }]), [{ key: KEY, label: "Dolly in on img-03", shot: "two/s1", why: null }]);
});

test("a download saves under a readable name, and AI-made people and settings are marked", () => {
  const { bankFileName } = require("./assetBankService");
  assert.equal(bankFileName(record()), "FB1-V04-two-s1-photo-to-photo-img-12.mp4");
  assert.equal(bankFileName(record({ source: "cut", kind: "cut", name: "AP-FB1-V03.mp4", shot: null })), "AP-FB1-V03.mp4");
  assert.equal(bankFileName(record({ source: "ugc", kind: "cut", item: "FB1-UGC01", name: "FB1-UGC01-preview-v3.mp4" })), "FB1-UGC01-preview-v3.mp4");
  assert.equal(bankFileName(record({ source: "creative", kind: "slide", item: "fb1-s01-house-number", name: "slide-01.png" })), "fb1-s01-house-number-slide-01.png");
  assert.equal(bankFileName(record({ kind: "scene-talk", shot: "hook/presenter" })), "FB1-V04-hook-presenter-scene-talk.mp4");
  assert.equal(bankItem(record({ kind: "scene-talk" })).aiMade, true);
  assert.equal(bankItem(record({ kind: "setting" })).aiMade, true);
  assert.equal(bankItem(record()).aiMade, false);
  assert.equal(bankItem(record(), "v", "d").download, "d");
});

test("the download link is private and asks the browser to save the file under its name", async () => {
  const { downloadUrl } = require("./cutStorage");
  // Made-up settings: the link is signed on this machine and nothing is sent anywhere.
  const env = { SPACES_KEY: "test-key", SPACES_SECRET: "test-secret", SPACES_REGION: "nyc3", SPACES_BUCKET: "test-bucket" };
  const url = new URL(await downloadUrl("asset-bank/x/FB1-V04/background/a.mp4", "FB1 V04/two s1 \"x\".mp4", env));
  assert.equal(url.searchParams.get("response-content-disposition"), 'attachment; filename="FB1-V04-two-s1-x-.mp4"');
  assert.ok(url.searchParams.get("X-Amz-Signature"));
  assert.equal(url.searchParams.get("X-Amz-Expires"), "7200");
  assert.equal(await downloadUrl("k", "n.mp4", {}), null);
});
