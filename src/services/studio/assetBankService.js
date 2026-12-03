// services/studio/assetBankService.js
//
// The Studio's asset bank (Adarsh, 2026-12-02): the Creative OS copies every file it made into the private Spaces
// bucket, under asset-bank/<group>/<item>/<kind>/<name>, and sends what it knows about each one. This file checks
// what it sends; the bucket keys stay on the backend (cutStorage.js).

// music: the Studio's music library, each track and its rights record (item 5, 2026-12-03), so an editor's upload
// is not kept only on the server's disk.
// build: a build page and its sounds; data: the small records on the server's /data volume (follow-up, 2026-12-03).
const SOURCES = new Set(["clip", "cut", "preproduction", "ugc", "creative", "record", "music", "build", "data"]);
const SEGMENT = /^[A-Za-z0-9][A-Za-z0-9._-]{0,150}$/;
const KIND = /^[a-z0-9][a-z0-9-]{0,40}$/;
// As the Creative OS's (src/video/asset-bank.ts): media, build pages and the data folders' records, any case.
const NAME = /^[A-Za-z0-9][A-Za-z0-9._-]{0,150}\.(mp4|webm|mov|png|jpg|jpeg|webp|gif|svg|mp3|wav|m4a|json|jsonl|html|md|txt|csv|yaml|yml|pdf)$/i;
/** The folder 136 slides landed in on 3 Dec ("[object Object]"); a file is moved only out of it. */
const MISFILED_PREFIX = "asset-bank/object-Object-/";
const SHA256 = /^[a-f0-9]{64}$/;
const APPROVAL = new Set(["approved", "rejected", "pending"]);
const MAX_BYTES = 500 * 1e6;
const MAX_DETAILS = 20000;

const text = (v, max = 300) => (typeof v === "string" && v.trim() ? v.trim().slice(0, max) : null);

function segment(v, what) {
  const s = String(v ?? "");
  if (!SEGMENT.test(s) || s.includes("..")) throw new Error(`An asset's ${what} is a plain name (letters, digits, . _ -).`);
  return s;
}

/** Checks one asset the Creative OS sends, and returns the fields stored, with its bucket key. */
function cleanAsset(a) {
  const source = String(a?.source ?? "");
  if (!SOURCES.has(source)) throw new Error(`An asset's source is one of: ${[...SOURCES].join(", ")}.`);
  const group = segment(a.group, "group");
  const item = segment(a.item, "item");
  const kind = String(a.kind ?? "");
  if (!KIND.test(kind)) throw new Error("An asset's kind is a short lowercase word.");
  const name = String(a.name ?? "");
  if (!NAME.test(name) || name.includes("..")) throw new Error("An asset is a video, image, sound or record file with a plain name.");
  const sha256 = String(a.sha256 ?? "");
  if (!SHA256.test(sha256)) throw new Error("An asset needs its SHA-256.");
  const bytes = Number(a.bytes);
  if (!Number.isInteger(bytes) || bytes < 1 || bytes > MAX_BYTES) throw new Error(`An asset is 1 byte to ${MAX_BYTES / 1e6} MB.`);

  const state = a.approval?.state;
  const approval = APPROVAL.has(state) ? { state, by: text(a.approval.by, 120), at: text(a.approval.at, 40) } : null;
  const price = Number(a.priceUsd);
  let details = a.details && typeof a.details === "object" && !Array.isArray(a.details) ? a.details : null;
  // A record that is too big is not kept whole: the file itself is in the bucket.
  if (details && JSON.stringify(details).length > MAX_DETAILS) details = { note: "Too long to keep here; see the file's own record in the bucket." };

  return {
    key: `asset-bank/${group}/${item}/${kind}/${name}`,
    source,
    group,
    item,
    kind,
    name,
    sha256,
    bytes,
    shot: text(a.shot, 80),
    approval,
    madeBy: text(a.madeBy, 120),
    madeAt: text(a.madeAt, 40),
    priceUsd: Number.isFinite(price) && price >= 0 ? price : null,
    provider: text(a.provider, 120),
    model: text(a.model, 160),
    test: a.test === true,
    details,
  };
}

/** A move's from-key: only a file in the misfiled folder, never anything else in the bucket. */
function cleanMoveFrom(from) {
  const s = String(from ?? "");
  if (!s.startsWith(MISFILED_PREFIX) || s.includes("..") || s.length > 600) throw new Error("Only a file in the misfiled folder is moved.");
  return s;
}

module.exports = { cleanAsset, cleanMoveFrom, MISFILED_PREFIX, MAX_BYTES };
