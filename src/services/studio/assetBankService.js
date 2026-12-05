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

/* ------------------------------------------------------------------------------------------------------------------
 * The Asset bank page (Studio > Asset bank, 2026-12-05). Preetham's answers: organised by property, approved items
 * only, and the main action is reuse ("Use in a new video"); downloads come from the Premiere layers, so the page
 * offers none. Only pictures and videos a person approved are shown: records, voices, sounds and the /data copies
 * are not items to look at.
 */

/** What the page lists: approved pictures and videos of a property (not the /data copies or files with no property). */
const BANK_QUERY = { "approval.state": "approved", group: { $nin: ["data", "no-property"] }, name: /\.(mp4|webm|mov|png|jpg|jpeg|webp)$/i };
/** The bank's sections, in the page's order. */
const BANK_SECTIONS = ["property-clips", "videos", "statics", "people", "settings"];
const PEOPLE_KINDS = new Set(["scene-talk", "scene-walk", "scene-still", "presenter", "cast-still"]);
const SETTING_KINDS = new Set(["setting", "setting-frame"]);
/** A saved clip's key in the Creative OS's clip cache (output/review/.cache/gen/<key>.mp4). */
const CLIP_KEY = /^[0-9a-f]{16,40}$/;
/** At most this many saved clips are picked for one new video. */
const MAX_SAVED_CLIPS = 12;

/** Where an approved file goes on the page, or null when it is not one the page shows. */
function bankSection(a) {
  if (a.source === "clip" && a.kind === "background") return a.details?.shows_property === false ? "settings" : "property-clips";
  if (a.source === "clip" && PEOPLE_KINDS.has(a.kind)) return "people";
  if (a.source === "clip" && SETTING_KINDS.has(a.kind)) return "settings";
  if ((a.source === "cut" || a.source === "ugc") && a.kind === "cut") return "videos";
  if (a.source === "creative" && a.kind === "slide") return "statics";
  return null;
}

/**
 * The photograph a clip's recorded frame starts from ("img-13@0.5x1.35 https://…" is img-13), read exactly as the
 * Creative OS reads it for reuse (src/video/reuse.ts). Clips from before 3 Nov record "img-12 (crop_x 0.47) …" and
 * are not offered for reuse there, so not here either: they can be watched.
 */
const imageOf = (frame) => (/^(img-[a-z0-9-]+)@/i.exec(String(frame ?? "")) || [])[1] ?? null;
/** The photograph a frame shows, in either form, only to name the clip. */
const shownImage = (frame) => (/^(img-[a-z0-9-]+)\b/i.exec(String(frame ?? "")) || [])[1] ?? null;
/** Pans are never reused (D-074). */
const PANS = new Set(["pan-lr", "pan-rl"]);

/**
 * One approved file as the page shows it, with a short-lived link to view it. A property clip also carries what
 * the storyboard shows for an earlier clip (D-081): its move, photographs and length, and its key, which a new
 * video uses to pick it.
 */
function bankItem(a, url, download = null) {
  const section = bankSection(a);
  const stem = String(a.name).replace(/\.[a-z0-9]+$/i, "");
  const motion = a.details?.motion ? String(a.details.motion) : null;
  const image = imageOf(a.details?.first_frame);
  const toImage = motion === "photo-to-photo" ? imageOf(a.details?.last_frame) : null;
  const reusable = section === "property-clips" && CLIP_KEY.test(stem) && /\.mp4$/i.test(a.name) && Boolean(motion) && !PANS.has(motion) && Boolean(image) && (motion !== "photo-to-photo" || Boolean(toImage));
  return {
    id: a.key,
    section,
    kind: a.kind,
    video: a.item,
    shot: a.shot ?? null,
    name: a.name,
    media: /\.(mp4|webm|mov)$/i.test(a.name) ? "video" : "image",
    url: url ?? null,
    // A short-lived link that saves the file as fileName (Adarsh, 2026-12-05: a Download on every item).
    download: download ?? null,
    fileName: bankFileName(a),
    // An AI-made person or setting: the platform's AI label is turned on when it is posted.
    aiMade: AI_MADE.has(section),
    test: a.test === true,
    approvedBy: a.approval?.by ?? null,
    approvedAt: a.approval?.at ?? null,
    madeBy: a.madeBy ?? null,
    madeAt: a.madeAt ?? null,
    clip: reusable ? { key: stem, motion, image, toImage, seconds: Number(a.details?.seconds) || null } : null,
    // Every property clip's move and photos, to name it on the page, reusable or not (an older record names its
    // photo as "img-12 (crop_x 0.47)").
    move: section === "property-clips" ? { motion, image: image ?? shownImage(a.details?.first_frame), toImage: motion === "photo-to-photo" ? (toImage ?? shownImage(a.details?.last_frame)) : null, seconds: Number(a.details?.seconds) || null } : null,
    // Why a property clip cannot go in a new video, in the editor's words.
    noReuse: section !== "property-clips" || reusable ? null : PANS.has(motion) ? "A pan: not used in new videos (D-074)." : "Made before clips could be reused, so it can't go in a new video.",
  };
}

/**
 * The name a download saves under, readable instead of the cache key: the video, the shot, and the move and photo
 * (LH960-V05-two-s1-dolly-in-img-03.mp4); a finished video keeps its own name (AP-LH960-V05.mp4); a slide gets its
 * creative's name in front (bb449-s22-…-slide-01.png).
 */
function bankFileName(a) {
  const ext = (/\.([a-z0-9]+)$/i.exec(String(a.name)) || [])[1]?.toLowerCase() ?? "bin";
  const section = bankSection(a);
  if (section === "videos") return a.source === "ugc" && !String(a.name).startsWith(a.item) ? `${a.item}-${a.name}` : a.name;
  if (section === "statics") return `${a.item}-${a.name}`;
  const what = section === "property-clips" ? [a.details?.motion, shownImage(a.details?.first_frame)].filter(Boolean).join("-") || a.kind : a.kind;
  return [a.item, a.shot ? String(a.shot).replace(/\//g, "-") : null, what].filter(Boolean).join("-") + `.${ext}`;
}

/** Made with AI and shown as a person or a place, not the property's own photos: the AI label goes on when posted. */
const AI_MADE = new Set(["people", "settings"]);

/** Newest approval first; a file with no date last. */
const newestFirst = (x, y) => String(y.approvedAt ?? y.approval?.at ?? "").localeCompare(String(x.approvedAt ?? x.approval?.at ?? ""));

/** The page's property list: each property with its count per section and its newest approval, newest first. */
function bankProperties(records) {
  const by = new Map();
  for (const a of records) {
    const section = bankSection(a);
    if (!section) continue;
    const p = by.get(a.group) ?? { propertyId: a.group, counts: Object.fromEntries(BANK_SECTIONS.map((s) => [s, 0])), newest: null };
    p.counts[section] += 1;
    const at = a.approval?.at ?? null;
    if (at && (!p.newest || at > p.newest)) p.newest = at;
    by.set(a.group, p);
  }
  return [...by.values()].sort((x, y) => String(y.newest ?? "").localeCompare(String(x.newest ?? "")));
}

/** A property id as the bank files it (one path segment). */
function cleanBankProperty(v) {
  const s = String(v ?? "");
  if (!SEGMENT.test(s) || ["data", "no-property"].includes(s)) throw new Error("Not a property in the asset bank.");
  return s;
}

/** The saved clips an editor picked in the asset bank for a new video: up to 12 clip keys, each once. */
function cleanSavedClips(v) {
  if (v === undefined || v === null) return [];
  if (!Array.isArray(v)) throw new Error("The picked clips are not a list.");
  const keys = [...new Set(v.map((k) => String(k ?? "").trim()))];
  if (keys.some((k) => !CLIP_KEY.test(k))) throw new Error("One of the picked clips is not a saved clip.");
  if (keys.length > MAX_SAVED_CLIPS) throw new Error(`Pick at most ${MAX_SAVED_CLIPS} clips for one video.`);
  return keys;
}

/** The bank query that finds the picked clips: approved property clips of that property. */
const savedClipsQuery = (propertyId, keys) => ({ group: propertyId, source: "clip", kind: "background", "approval.state": "approved", name: { $in: keys.map((k) => `${k}.mp4`) } });

/**
 * The picked clips as the video page shows them (from the Creative OS's view): each key, its label, and the shot it
 * went on, or why it is not in the plan.
 */
function cleanSavedClipsView(v) {
  if (!Array.isArray(v)) return null;
  const t = (x, max) => (typeof x === "string" && x.trim() ? x.trim().slice(0, max) : null);
  return v.slice(0, MAX_SAVED_CLIPS).map((c) => ({ key: t(c?.key, 40), label: t(c?.label, 300), shot: t(c?.shot, 120), why: t(c?.why, 400) }));
}

module.exports = {
  cleanAsset,
  cleanMoveFrom,
  MISFILED_PREFIX,
  MAX_BYTES,
  BANK_QUERY,
  BANK_SECTIONS,
  MAX_SAVED_CLIPS,
  bankSection,
  bankItem,
  bankFileName,
  bankProperties,
  newestFirst,
  cleanBankProperty,
  cleanSavedClips,
  savedClipsQuery,
  cleanSavedClipsView,
};
