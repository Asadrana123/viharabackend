// services/studio/runService.js
//
// New videos started in the Video Studio (D-035): the person who started one picks its concept and
// hook and decides Gate A; an admin may step in. What the server sends is checked and trimmed here,
// and a person's words are kept as typed. Nothing paid is started from here.

const crypto = require("node:crypto");
const { cleanSavedClipsView } = require("./assetBankService");

const STATES = new Set(["queued", "concepts", "concept-choice", "hooks", "hook-choice", "package", "gate-a", "approved", "frames", "storyboard", "generating", "clips", "ready-to-build", "building", "cut", "revision", "done", "rejected", "failed", "updating"]);
// The limit for a video (D-044). The server checks it again against what was really spent.
const VIDEO_LIMIT_USD = 15;
const SLOT = /^(animatic|cut|layers|clip-[a-z0-9-]{1,80}|frame-[a-z0-9-]{1,80}|photo-[a-z0-9-]{1,80}|music-[a-z0-9-]{1,80}|staged-[a-z0-9-]{1,80}|cast-[a-z0-9-]{1,80}|reuse-[a-f0-9]{16,40})$/;
const FRAME_KINDS = new Set(["photo", "presenter", "generated", "later", "screen"]);
const MAX_WORDS = 2000;
// The Claude models an editor may choose to write a video's concepts, hooks and plan. The choice is theirs.
const CLAUDE_MODELS = ["haiku", "sonnet", "opus"];

const clip = (value, max) => String(value ?? "").slice(0, max);

/** In the form of a Slack ts, which is what the Creative OS's requests are keyed by. */
const newRunId = (now = Date.now()) => `${Math.floor(now / 1000)}.${String(crypto.randomInt(0, 1e6)).padStart(6, "0")}`;

/** What the page needs of a concept, a hook and a plan. */
const concept = (c) => ({ id: clip(c?.id, 8), title: clip(c?.title, 200), structure: clip(c?.structure, 40), logline: clip(c?.logline, 800), look: clip(c?.look, 400), why: clip(c?.why, 800) });
const hook = (h) => ({ id: clip(h?.id, 8), visual: clip(h?.visual, 800), vo: clip(h?.vo, 800), onScreen: (Array.isArray(h?.on_screen) ? h.on_screen : []).slice(0, 2).map((l) => clip(l, 200)) });
const plan = (p) => {
  if (!p) return null;
  const list = (l) => (Array.isArray(l) ? l.slice(0, 30).map((x) => clip(x, 500)) : []);
  const items = Array.isArray(p.price?.items) ? p.price.items.slice(0, 60).map((i) => ({ what: clip(i?.what, 200), usd: Number(i?.usd) || 0, cached: Boolean(i?.cached) })) : [];
  return { beats: Number(p.beats) || 0, seconds: Number(p.seconds) || 0, errors: list(p.errors), warnings: list(p.warnings), price: { total: Number(p.price?.total) || 0, items } };
};

/** A video's costs as the server reports them: what, which tool, how much, who made it and when. */
function cleanCosts(c) {
  if (!c || typeof c !== "object") return null;
  const money = (n) => Math.round((Number(n) || 0) * 10000) / 10000;
  return {
    total: money(c.total),
    items: (Array.isArray(c.items) ? c.items.slice(0, 200) : []).map((i) => ({ what: clip(i?.what, 60), tool: clip(i?.tool, 40), usd: money(i?.usd), by: i?.by ? clip(i.by, 80) : null, at: i?.at ? clip(i.at, 40) : null, replaced: Boolean(i?.replaced), ...(i?.unreported ? { unreported: true } : {}) })),
    byTool: (Array.isArray(c.byTool) ? c.byTool.slice(0, 20) : []).map((t) => ({ tool: clip(t?.tool, 40), usd: money(t?.usd) })),
    // Items spent on with no amount reported (a Claude run stopped at its time limit): the total is less than was spent.
    unreported: Math.max(0, Math.min(200, Math.round(Number(c.unreported) || 0))),
  };
}

const MAYA_ENERGY = ["calm", "normal", "lively"];
const secs = (n) => Math.round((Number(n) || 0) * 100) / 100;

/** Maya's action on a presenter frame, as the server reports it; null for any other frame. */
/**
 * A property shot's earlier clips (Preetham, 2026-11-26; Adarsh Raut, 2026-11-27): this property's clips a person
 * approved in earlier videos, each to play before reusing it on the shot at $0, and the one in use now.
 */
const REUSE_KEY = /^[a-f0-9]{16,40}$/;
function cleanReuse(r) {
  if (!r || typeof r !== "object") return null;
  const options = (Array.isArray(r.options) ? r.options : [])
    .slice(0, 40)
    .filter((o) => REUSE_KEY.test(String(o?.key ?? "")))
    .map((o) => ({
      key: String(o.key),
      from: clip(o?.from, 40),
      shot: clip(o?.shot, 120),
      image: clip(o?.image, 40),
      toImage: o?.toImage ? clip(o.toImage, 40) : null,
      motion: clip(o?.motion, 40),
      label: clip(o?.label, 200),
      seconds: Number(o?.seconds) || null,
      approvedBy: clip(o?.approvedBy, 80),
      approvedAt: o?.approvedAt ? clip(o.approvedAt, 40) : null,
      slot: `reuse-${o.key}`,
    }));
  const current = REUSE_KEY.test(String(r.current ?? "")) ? String(r.current) : null;
  return { current, options };
}

function cleanMaya(m) {
  if (!m || typeof m !== "object") return null;
  return {
    choice: clip(m.choice, 40),
    pose: m.pose ? clip(m.pose, 300) : null,
    gesture: m.gesture ? clip(m.gesture, 300) : null,
    energy: MAYA_ENERGY.includes(m.energy) ? m.energy : "normal",
    options: Array.isArray(m.options) ? m.options.slice(0, 20).map((o) => ({ id: clip(o?.id, 40), label: clip(o?.label, 120), action: o?.action === "walk" ? "walk" : "talk", usd: Number(o?.usd) || 0 })) : [],
  };
}

const SHOT_KINDS = new Set(["photo", "clip", "screen", "maya"]);

/** The last cut's timeline, as the server reports it; null before the video is built. */
function cleanTimeline(t) {
  if (!t || typeof t !== "object" || !Array.isArray(t.beats)) return null;
  return {
    seconds: secs(t.seconds),
    outro: secs(t.outro),
    builtAt: t.built_at ? clip(t.built_at, 40) : null,
    beats: t.beats.slice(0, 20).map((b) => ({
      id: clip(b?.id, 40),
      start: secs(b?.start),
      duration: secs(b?.duration),
      voice: secs(b?.voice),
      pause: secs(b?.pause),
      hold: secs(b?.hold),
      line: clip(b?.line, 800),
      captionText: clip(b?.caption_text ?? b?.line, 800),
      headline: Array.isArray(b?.headline) && b.headline.length === 2 ? [clip(b.headline[0], 120), clip(b.headline[1], 120)] : null,
      shots: Array.isArray(b?.shots)
        ? b.shots.slice(0, 20).map((s) => ({ id: clip(s?.id, 40), ref: clip(s?.ref, 120), kind: SHOT_KINDS.has(s?.kind) ? s.kind : "photo", label: clip(s?.label, 120), start: secs(s?.start), duration: secs(s?.duration), clipSeconds: s?.clip_seconds == null ? null : secs(s.clip_seconds), movable: Boolean(s?.movable), trimIn: secs(s?.trim_in) }))
        : [],
      captions: Array.isArray(b?.captions) ? b.captions.slice(0, 60).map((c) => ({ text: clip(c?.text, 120), start: secs(c?.start), duration: secs(c?.duration) })) : [],
    })),
  };
}

/** Checks what the server says about one run, and returns the fields stored. */
function cleanUpdate(u) {
  const runId = String(u?.runId ?? "");
  const state = String(u?.state ?? "");
  if (!/^\d{6,}\.\d{1,9}$/.test(runId)) throw new Error(`"${runId}" is not a run id.`);
  if (!STATES.has(state)) throw new Error(`${runId}: unknown state "${state}".`);
  // A build refused for parts not made yet goes back to generate, whatever version the server runs.
  const unmade = state === "ready-to-build" && /generated assets are missing/i.test(String(u?.error ?? ""));
  return {
    runId,
    fields: {
      state: unmade ? "approved" : state,
      coreId: u?.coreId ? clip(u.coreId, 80) : null,
      concepts: Array.isArray(u?.concepts) ? u.concepts.slice(0, 12).map(concept) : [],
      hooks: Array.isArray(u?.hooks) ? u.hooks.slice(0, 12).map(hook) : [],
      plan: plan(u?.plan),
      // The image storyboard (D-046): one frame per shot, in order.
      frames: Array.isArray(u?.frames)
        ? u.frames.slice(0, 60).map((f) => ({
            ref: clip(f?.ref, 120),
            beat: clip(f?.beat, 40),
            kind: FRAME_KINDS.has(f?.kind) ? f.kind : "screen",
            camera: clip(f?.camera, 120),
            seconds: Number(f?.seconds) || null,
            state: clip(f?.state, 30),
            note: f?.note ? clip(f.note, 500) : null,
            usd: Number(f?.usd) || 0,
            slot: clip(f?.slot, 90),
            // D-047: the shot's photograph and camera move, and the moves the editor may choose, with their price.
            image: f?.image ? clip(f.image, 40) : null,
            choice: f?.choice ? clip(f.choice, 40) : null,
            options: Array.isArray(f?.options) ? f.options.slice(0, 12).map((o) => ({ id: clip(o?.id, 40), label: clip(o?.label, 120), usd: Number(o?.usd) || 0, invents: Boolean(o?.invents) })) : [],
            // What Maya does in her scene and what she could do instead, with its price (Dinesh, 2026-11-12).
            maya: cleanMaya(f?.maya),
            // A clip from an earlier video of this property, at $0, or null.
            reuse: cleanReuse(f?.reuse),
          }))
        : [],
      // The last cut scene by scene, for the timeline (Dinesh, 2026-11-12); null before it is built.
      timeline: cleanTimeline(u?.timeline),
      // The last change, which Undo takes back (Dinesh, 2026-11-14); null when there is none.
      undo: u?.undo && typeof u.undo === "object" ? { what: clip(u.undo.what, 400), at: clip(u.undo.at, 40), by: clip(u.undo.by, 80), count: Math.max(0, Math.min(999, Number(u.undo.count) || 0)) } : null,
      // The music now and the tracks to choose from (D-051).
      music: cleanMusic(u?.music),
      // Who makes the clips and each choice's price (D-060).
      clipProvider: cleanClipProvider(u?.clipProvider),
      // The area line (D-090): the lines that pass today, best first, and the one the video uses.
      area: cleanArea(u?.area),
      // Saved clips picked in the asset bank (2026-12-05): each one, and the shot it went on or why it did not.
      savedClipsView: cleanSavedClipsView(u?.savedClips),
      // Lines the editor saved that are longer than their cards, waiting for Yes or No (Preetham, 2026-12-03).
      linesCheck: cleanLinesCheck(u?.linesCheck),
      framesPrice: Number(u?.framesPrice) || 0,
      clips: Array.isArray(u?.clips) ? u.clips.slice(0, 100).map((c) => ({ ref: clip(c?.ref, 120), state: clip(c?.state, 30), note: c?.note ? clip(c.note, 500) : null, slot: clip(c?.slot, 90), reused: c?.reused === true, usd: Math.max(0, Number(c?.usd) || 0) })) : [],
      cut: u?.cut ? { name: clip(u.cut.name, 120), state: clip(u.cut.state, 30), seconds: Number(u.cut.seconds) || 0 } : null,
      // What the video has cost so far, item by item, and by tool.
      costs: cleanCosts(u?.costs),
      // What making the rejected clips again costs (D-046); null when none is rejected.
      remakePrice: u?.remakePrice === null || u?.remakePrice === undefined ? null : Number(u.remakePrice) || 0,
      spent: Number(u?.spent) || 0,
      error: u?.error ? clip(u.error, 2000) : null,
      // D-047: the editor's own idea and craft, the voiceover by beat, the photographs, and what is still to make.
      idea: u?.idea ? clip(u.idea, MAX_WORDS) : null,
      craft: u?.craft ? cleanCraftOrNull(u.craft) : null,
      story: Array.isArray(u?.story) ? u.story.slice(0, 20).map((b) => ({ id: clip(b?.id, 40), role: clip(b?.role, 20), vo: clip(b?.vo, 800), shown: clip(b?.shown, 800), seconds: Number(b?.seconds) || 0 })) : [],
      photos: Array.isArray(u?.photos) ? u.photos.slice(0, 60).map((p) => ({ id: clip(p?.id, 40), kind: clip(p?.kind, 20), slot: clip(p?.slot, 90) })) : [],
      todo: Array.isArray(u?.todo) ? u.todo.slice(0, 40).map((t) => clip(t, 200)) : [],
      sfx: typeof u?.sfx === "boolean" ? u.sfx : null,
      // D-056: the property's photos still to check, and how many a video may use now.
      unchecked: Array.isArray(u?.unchecked) ? u.unchecked.slice(0, 60).map((p) => ({ id: clip(p?.id, 40), slot: clip(p?.slot, 90) })) : [],
      // D-057: the buyer the editor chose, as the server has it; null on videos started before.
      buyer: u?.buyer && typeof u.buyer === "object" ? cleanBuyerOrNull(u.buyer) : null,
      // D-058: the property's new values waiting for the editor; null when the update does not say (kept as it was).
      priceChange: Array.isArray(u?.priceChange) ? u.priceChange.slice(0, 20).map((c) => ({ label: clip(c?.label, 80), factId: clip(c?.factId, 80), from: clip(c?.from, 80), to: clip(c?.to, 80) })) : null,
      // D-075: the editor's button and before and after, and the empty rooms with their furnished pictures.
      finish: u?.finish && typeof u.finish === "object" ? cleanFinishOrNull(u.finish) : null,
      staging:
        u?.staging && typeof u.staging === "object"
          ? {
              on: u.staging.on !== false,
              usdEach: Number(u.staging.usdEach) || 0,
              rooms: Array.isArray(u.staging.rooms)
                ? u.staging.rooms.slice(0, 6).map((r) => ({ image: clip(r?.image, 40), room: clip(r?.room, 60), state: ["found", "made", "approved", "declined"].includes(r?.state) ? r.state : "found", staged: r?.staged ? clip(r.staged, 40) : null, photoSlot: clip(r?.photoSlot, 90), stagedSlot: r?.stagedSlot ? clip(r.stagedSlot, 90) : null }))
                : [],
            }
          : null,
      // People besides Maya and Ollie (Preetham, 2026-12-05): saved characters, who is ticked, who the plan names.
      cast: u?.cast && typeof u.cast === "object" ? cleanCastView(u.cast) : null,
      usablePhotos: Number.isFinite(Number(u?.usablePhotos)) && u?.usablePhotos !== null && u?.usablePhotos !== undefined ? Math.max(0, Number(u.usablePhotos)) : null,
    },
  };
}

function cleanUpdates(list) {
  if (list === undefined) return [];
  if (!Array.isArray(list) || list.length > 100) throw new Error("Send at most 100 updates as a list.");
  return list.map(cleanUpdate);
}

/**
 * The fields of an update that a null or an empty list clears. Any other null means "not sent" and leaves the run as
 * it was. linesCheck (Preetham, 2026-12-04): after his Yes or No the Creative OS reports no lines waiting, and that
 * null was dropped, so the "Your line is longer than its card" pop-up came back after every click.
 */
const CLEARABLE = new Set(["error", "remakePrice", "todo", "unchecked", "linesCheck"]);

/** What of an update's fields (state taken out) to set on the run. */
function givenFields(rest) {
  return Object.fromEntries(Object.entries(rest).filter(([k, v]) => (Array.isArray(v) ? v.length : v !== null) || CLEARABLE.has(k) || (k === "priceChange" && Array.isArray(v))));
}

function cleanReady(list) {
  if (!Array.isArray(list) || list.length > 500) throw new Error("Send the properties as a list.");
  return list.map((r) => {
    const propertyId = clip(r?.propertyId, 120);
    if (!/^[a-z0-9][a-z0-9-]*$/.test(propertyId)) throw new Error(`"${propertyId}" is not a property id.`);
    return { propertyId, ready: Boolean(r?.ready), photos: Number(r?.photos) || 0, angle: r?.angle ? clip(r.angle, 60) : null, blockedBy: r?.blockedBy ? clip(r.blockedBy, 300) : null };
  });
}

/** The editor's choice of Claude model, checked. */
function cleanModel(value) {
  const model = String(value ?? "");
  if (!CLAUDE_MODELS.includes(model)) throw new Error("Choose the Claude model that writes this video: Haiku, Sonnet or Opus.");
  return model;
}

/** Why this person may not act on this run, or null. */
const actProblem = (run, user) => (user.role === "admin" || String(run.requestedBy) === String(user._id) ? null : `This is ${run.requestedByName}'s video: they make its choices.`);

const PACES = ["calm", "normal", "fast"];
const LENGTHS = [15, 20, 30, 45, 60];

/** The editor's craft choices for a video (D-040, D-047): its length, its pace and how fast Maya speaks. */
function cleanCraft(c) {
  const seconds = Number(c?.seconds);
  const pace = String(c?.pace ?? "");
  const voiceSpeed = Number(c?.voiceSpeed ?? c?.voice_speed);
  if (!LENGTHS.includes(seconds)) throw new Error(`Choose a length: ${LENGTHS.join(", ")} seconds.`);
  if (!PACES.includes(pace)) throw new Error("Choose a pace: calm, normal or fast.");
  if (!Number.isFinite(voiceSpeed) || voiceSpeed < 0.8 || voiceSpeed > 1.25) throw new Error("Maya's speed is 0.8 to 1.25.");
  return { seconds, pace, voiceSpeed: Math.round(voiceSpeed * 100) / 100 };
}
const cleanCraftOrNull = (c) => {
  try {
    return cleanCraft(c);
  } catch {
    return null;
  }
};

// D-057 (Preetham, 2026-11-18): who a video is for, from the Creative OS's ICP x awareness matrix (the editors'
// buyer segmentation matrix), with the matrix's awareness stage for each. The Creative OS checks it again.
const AWARENESS_STAGES = ["unaware", "problem_aware", "solution_aware", "product_aware", "most_aware"];
const BUYER_TYPES = [
  { id: "fix_and_flip", label: "Fix and Flippers/Uppers", stage: "solution_aware" },
  { id: "first_time_investor", label: "First-time Investor", stage: "unaware" },
  { id: "serial_investor", label: "Serial Investor", stage: "problem_aware" },
  { id: "buy_and_hold", label: "Buy & Hold / Buy and Rent", stage: "problem_aware" },
  { id: "institutional_buyer", label: "Institutional Buyer", stage: "product_aware" },
  { id: "developer_construction", label: "Developers/Construction", stage: "solution_aware" },
  { id: "homeowner", label: "First-time Homeowner/Repeat Homeowner", stage: "problem_aware" },
  { id: "realtor", label: "Realtors/Buyer's Agents", stage: "solution_aware" },
];

/** The buyer the editor chose, checked; the stage is the matrix's unless they chose another. */
function cleanBuyer(b) {
  const type = BUYER_TYPES.find((t) => t.id === String(b?.icpId ?? ""));
  if (!type) throw new Error("Choose who this video is for: one buyer type.");
  const stage = b?.stage ? String(b.stage) : type.stage;
  if (!AWARENESS_STAGES.includes(stage)) throw new Error("Choose an awareness stage: Unaware, Problem aware, Solution aware, Product aware or Most aware.");
  return { icpId: type.id, stage, label: type.label };
}

const cleanBuyerOrNull = (b) => {
  try {
    return cleanBuyer(b);
  } catch {
    return null;
  }
};

/**
 * The storytelling styles Preetham approved (D-065, config/visual-hooks.json in the Creative OS, which checks the choice
 * again). Kept in step with that file: a style approved there is added here.
 */
const STORY_STYLES = ["town-title-standing", "selfie-mic-number", "mini-story", "odd-scene-reaction", "seated-explainer", "myth-then-twist", "street-interview", "neighbours-at-fence"];

/** Where Ollie sits with Maya, the editor's choice (D-066, Preetham: "wherever the editor chooses (shoulder, beside her, in her hand, waving)"). */
const OLLIE_PLACES = ["shoulder", "beside", "hand", "waving"];

/** The editor's storytelling style and whether Maya has the owl (D-065), or null when none is chosen. */
function cleanStory(s) {
  if (!s || !s.style) return null;
  const style = String(s.style);
  if (!STORY_STYLES.includes(style)) throw new Error("Choose one of the storytelling styles shown.");
  const owl = s.owl === true;
  const place = String(s.owlPlace ?? s.owl_place ?? "shoulder");
  if (owl && !OLLIE_PLACES.includes(place)) throw new Error("Choose where Ollie is: on her shoulder, beside her, in her hand or waving.");
  return owl ? { style, owl, owl_place: place } : { style, owl };
}

/**
 * The editor's button and before and after for empty rooms (D-075, Preetham, 2026-11-26): "Explore the deal",
 * "Register to Bid", or "Comment" and a word of theirs; before and after on unless turned off.
 */
const CTA_KINDS = ["explore", "register", "comment"];
const CTA_WORD = /^[A-Za-z0-9]{2,16}( [A-Za-z0-9]{2,16})?$/;
function cleanFinish(f) {
  if (!f || typeof f !== "object") return null;
  const cta = f.cta === undefined || f.cta === null || f.cta === "" ? null : String(f.cta);
  if (cta !== null && !CTA_KINDS.includes(cta)) throw new Error("Choose the button: Explore the deal, Register to Bid, or Comment and a word.");
  const ctaWord = cta === "comment" ? String(f.ctaWord ?? f.cta_word ?? "").trim().replace(/\s+/g, " ") : null;
  if (cta === "comment" && !CTA_WORD.test(ctaWord)) throw new Error('Say the word people comment, one or two short words with letters and digits only, for example "WeHo".');
  if (ctaWord && HOOK_WORDS.test(ctaWord)) throw new Error("The comment word never says auction, bid or listing: it scares a cold reader off.");
  return { cta, ctaWord, staging: f.staging !== false };
}
const cleanFinishOrNull = (f) => {
  try {
    return cleanFinish(f);
  } catch {
    return null;
  }
};
/** The finish as the Creative OS reads it. */
const finishData = (f) => ({ ...(f.cta ? { cta: f.cta } : {}), ...(f.ctaWord ? { cta_word: f.ctaWord } : {}), staging: f.staging });

/**
 * Maya's outfit, the editor's choice at the start (D-070, Preetham, 2026-11-25: "the user should have the access of
 * choosing the outfit before working on the story"): her everyday look, or one of her outfits in the Creative OS
 * (assets/characters/maya/outfits/outfits.json). Kept in step with that file: an outfit added there is added here.
 */
// Professional outfits for normal days (Preetham, 2026-11-28: "he can pick outfits that looks professional").
const OUTFITS = ["everyday", "festive-green-turtleneck", "festive-rust-blouse", "festive-tweed-blazer", "professional-ivory-bow-blouse", "professional-green-sweater-skirt", "professional-navy-dress", "professional-knit-vest"];
function cleanOutfit(o) {
  if (o === undefined || o === null || o === "") return null;
  const id = String(o);
  if (!OUTFITS.includes(id)) throw new Error("Choose one of Maya's outfits shown.");
  return id;
}

/** What an editor gives when starting a video (D-047, D-057, D-065, D-070): an idea, craft choices, a storytelling style and Maya's outfit, all optional, and the buyer. */
function cleanStart(body) {
  const idea = String(body?.idea ?? "").trim();
  if (idea.length > MAX_WORDS) throw new Error(`Keep the idea to ${MAX_WORDS} characters.`);
  return { idea: idea || null, craft: body?.craft ? cleanCraft(body.craft) : null, buyer: body?.buyer ? cleanBuyer(body.buyer) : null, story: cleanStory(body?.story), finish: cleanFinish(body?.finish), outfit: cleanOutfit(body?.outfit) };
}
/** The craft as the Creative OS reads it. */
const craftData = (c) => ({ seconds: c.seconds, pace: c.pace, voice_speed: c.voiceSpeed });

/** The editor tells their own story instead of picking one of the concepts (D-047). */
function ideaCommand(run, body) {
  // A video that stopped before its hooks were written (no concept picked yet) takes a changed story too, so
  // the editor is never left with only Try again on the same words.
  const stoppedAtConcepts = run.state === "failed" && !(run.hooks ?? []).length && !run.plan;
  if (run.state !== "concept-choice" && !stoppedAtConcepts) throw new Error("This video is not waiting for a concept now.");
  const words = String(body?.words ?? "").trim();
  if (words.length < 10) throw new Error("Tell your story in a few lines.");
  if (words.length > MAX_WORDS) throw new Error(`At most ${MAX_WORDS} characters.`);
  return { command: { type: "idea", words }, state: "concepts", idea: words };
}

const BEFORE_PLAN = ["queued", "concepts", "concept-choice", "hooks", "hook-choice"];

/** The editor changes the button or before and after, before the plan is written (D-075). */
function finishCommand(run, body) {
  if (!BEFORE_PLAN.includes(run.state)) throw new Error("The plan is already written: ask for the change at the plan instead.");
  const finish = cleanFinish(body?.finish ?? body);
  if (!finish) throw new Error("Choose the button and whether to show before and after.");
  return { command: { type: "finish", data: { finish: finishData(finish) } }, state: run.state, finish };
}

/** The editor's Furnish click on the empty rooms, at the price shown, within the video's limit (D-075). */
function stagingMakeCommand(run, body) {
  if (!BEFORE_PLAN.includes(run.state)) throw new Error("The plan is already written, so rooms can no longer be furnished for it.");
  const staging = run.staging;
  if (!staging?.on) throw new Error("Before and after is off for this video. Turn it on first.");
  const asked = Array.isArray(body?.images) ? body.images.map((i) => clip(i, 40)) : null;
  const rooms = (staging.rooms ?? []).filter((r) => (asked ? asked.includes(r.image) && r.state !== "approved" : r.state === "found"));
  if (!rooms.length) throw new Error("There is no empty room to furnish now. Click Refresh from server to see the rooms as they are.");
  const price = rooms.length * (Number(staging.usdEach) || 0.075);
  if ((run.spent ?? 0) + price > VIDEO_LIMIT_USD) throw new Error(`This is over the $${VIDEO_LIMIT_USD} limit for a video. An admin decides what happens next.`);
  return { command: { type: "staging-make", data: asked ? { images: rooms.map((r) => r.image) } : {} }, state: run.state };
}

/** The editor's Use or Don't use on each furnished picture (D-075). Use needs their word that it adds only furniture. */
function stagingDecideCommand(run, body) {
  if (!BEFORE_PLAN.includes(run.state)) throw new Error("The plan is already written, so this can no longer change here.");
  const made = new Set((run.staging?.rooms ?? []).filter((r) => r.state === "made").map((r) => r.image));
  const list = Array.isArray(body?.decisions) ? body.decisions : [];
  if (!list.length) throw new Error("Choose Use or Don't use for each furnished picture.");
  const decisions = list.slice(0, 10).map((d) => {
    const image = clip(d?.image, 40);
    if (!made.has(image)) throw new Error(`${image || "?"} has no furnished picture waiting. Click Refresh from server.`);
    const use = d?.use === true;
    if (use && d?.faithful !== true) throw new Error("Tick the box to confirm the furnished picture adds only furniture: the room, its windows, floor and fixtures are as they are.");
    return { image, use, ...(use ? { faithful: true } : {}) };
  });
  return { command: { type: "staging-decide", data: { decisions } }, state: run.state };
}

/** Who is in the video can still change before the plan; sheets can be made until Gate A is approved. */
const BEFORE_GATE_A = [...BEFORE_PLAN, "package", "gate-a"];
const CAST_ID = /^[a-z0-9][a-z0-9-]{0,40}$/;
const CAST_STATES = ["no-brief", "presenter", "no-reference", "pending", "rejected", "approved"];

/** The People panel as the Creative OS sends it (Preetham, 2026-12-05). */
function cleanCastView(c) {
  const ids = (list, n) => (Array.isArray(list) ? list.map((x) => clip(x, 42)).filter((x) => CAST_ID.test(x)).slice(0, n) : []);
  return {
    usdEach: Number(c.usdEach) || 0.05,
    maxSheets: Math.min(4, Math.max(1, Number(c.maxSheets) || 4)),
    maxPeople: Math.min(4, Math.max(1, Number(c.maxPeople) || 4)),
    canPick: c.canPick === true,
    canMake: c.canMake === true,
    picked: ids(c.picked, 4),
    inPlan: ids(c.inPlan, 10),
    people: (Array.isArray(c.people) ? c.people : [])
      .slice(0, 60)
      .filter((p) => CAST_ID.test(String(p?.id ?? "")))
      .map((p) => ({
        id: clip(p.id, 42),
        name: clip(p.name, 80),
        idea: clip(p.idea, 1200),
        origin: ["studio", "upload", "brief"].includes(p.origin) ? p.origin : "brief",
        state: CAST_STATES.includes(p.state) ? p.state : "no-reference",
        by: clip(p.by, 80),
        sheetSlot: p.sheetSlot ? clip(p.sheetSlot, 90) : null,
        options: (Array.isArray(p.options) ? p.options : []).slice(0, 4).map((o) => ({ file: clip(o?.file, 300), slot: clip(o?.slot, 90) })),
      })),
  };
}

/**
 * The editor's Make click on a character's sheets (Preetham, 2026-12-05): a new person from a name and their idea, or
 * more sheets of one already started, with a change in their words. 1 to 4 sheets, at the price shown, within $15.
 */
function castMakeCommand(run, body) {
  if (!BEFORE_GATE_A.includes(run.state)) throw new Error("The plan is already approved, so no new person can join this video. Start a new video for them; saved characters are there for every video.");
  const cast = run.cast ?? {};
  const most = cast.maxSheets ?? 4;
  const count = Math.trunc(Number(body?.count));
  if (!(count >= 1 && count <= most)) throw new Error(`Make 1 to ${most} sheets at a time.`);
  const price = count * (Number(cast.usdEach) || 0.05);
  if ((run.spent ?? 0) + price > VIDEO_LIMIT_USD) throw new Error(`This is over the $${VIDEO_LIMIT_USD} limit for a video. An admin decides what happens next.`);
  const id = body?.id ? clip(body.id, 42) : null;
  if (id) {
    const person = (cast.people ?? []).find((p) => p.id === id);
    if (!person) throw new Error("That person is not saved. Click Refresh from server.");
    if (person.state === "approved") throw new Error(`${person.name} already has a chosen sheet.`);
    if (person.state === "no-brief") {
      // A person the plan names with no record yet (LH960-V09): described now, kept under the plan's id.
      const name = String(body?.name ?? "").trim();
      const idea = String(body?.idea ?? "").trim();
      if (!name || name.length > 40) throw new Error("Give the person a short name (up to 40 characters).");
      if (idea.length < 10 || idea.length > 800) throw new Error("Describe the person in a few words: age, look, clothes, how they carry themselves.");
      return { command: { type: "cast-make", data: { id, name, idea, count } }, state: run.state };
    }
    const change = String(body?.change ?? "").trim();
    if (change.length > 400) throw new Error("Keep the change under 400 characters.");
    return { command: { type: "cast-make", data: { id, count, ...(change ? { change } : {}) } }, state: run.state };
  }
  const name = String(body?.name ?? "").trim();
  const idea = String(body?.idea ?? "").trim();
  if (!name || name.length > 40) throw new Error("Give the person a short name (up to 40 characters).");
  if (idea.length < 10) throw new Error("Describe the person in a few words: age, look, clothes, how they carry themselves.");
  if (idea.length > 800) throw new Error("Keep the description under 800 characters.");
  return { command: { type: "cast-make", data: { name, idea, count } }, state: run.state };
}

/** The editor chooses one of a character's sheets waiting for a choice. */
function castChooseCommand(run, body) {
  if (!BEFORE_GATE_A.includes(run.state)) throw new Error("The plan is already approved, so this can no longer change here.");
  const id = clip(body?.id, 42);
  const person = (run.cast?.people ?? []).find((p) => p.id === id);
  const file = clip(body?.file, 300);
  if (!person || !person.options.some((o) => o.file === file)) throw new Error("That sheet is not waiting for a choice. Click Refresh from server.");
  return { command: { type: "cast-choose", data: { id, file } }, state: run.state };
}

/** The editor's ticks: who besides Maya and Ollie is in this video, before the plan is written. Free. */
function castPickCommand(run, body) {
  if (!BEFORE_PLAN.includes(run.state)) throw new Error("The plan is already written, so who is in it can no longer change here.");
  const most = run.cast?.maxPeople ?? 4;
  const saved = new Set((run.cast?.people ?? []).filter((p) => p.state !== "no-brief").map((p) => p.id));
  const ids = [...new Set((Array.isArray(body?.ids) ? body.ids : []).map((x) => clip(x, 42)))];
  if (ids.length > most) throw new Error(`Choose at most ${most} people for one video.`);
  for (const id of ids) if (!saved.has(id)) throw new Error("That person is not saved. Click Refresh from server.");
  return { command: { type: "cast-pick", data: { ids } }, state: run.state };
}

/**
 * The editor's own character sheet (Preetham, 2026-12-05: "they can give us their already generated character
 * sheets"): a name, a few words, the picture, and their word that it shows a made-up person (D-033).
 */
function cleanCastUpload(run, body, file) {
  if (["done", "rejected", "failed"].includes(run.state)) throw new Error("This video is finished.");
  if (!file?.buffer?.length) throw new Error("Choose the character sheet picture.");
  if (file.size > MAX_IMAGE_BYTES) throw new Error("Pictures are at most 25 MB.");
  const ext = IMAGE_TYPES[file.mimetype];
  if (!ext) throw new Error("Upload a JPEG, PNG or WebP picture.");
  const name = String(body?.name ?? "").trim();
  const idea = String(body?.idea ?? "").trim();
  if (!name || name.length > 40) throw new Error("Give the person a short name (up to 40 characters).");
  if (idea.length < 3 || idea.length > 800) throw new Error("Say in a few words who they are (under 800 characters).");
  if (String(body?.fictional) !== "true") throw new Error("Confirm the sheet shows a made-up person, not a real or famous one.");
  // For someone already on the panel without a chosen sheet (a person the plan names, or sheets not chosen yet).
  const id = body?.id ? clip(body.id, 42) : null;
  if (id) {
    const person = (run.cast?.people ?? []).find((p) => p.id === id);
    if (!person) throw new Error("That person is not saved. Click Refresh from server.");
    if (person.state === "approved") throw new Error(`${person.name} already has a chosen sheet.`);
  }
  const sha256 = crypto.createHash("sha256").update(file.buffer).digest("hex");
  return { key: `uploads/${run.runId}/cast-${sha256}${ext}`, fileName: `sheet${ext}`, name, idea, fictional: true, ...(id ? { id } : {}), contentType: file.mimetype };
}

/** The editor's craft choices, changed before the plan is written (D-047). */
function craftCommand(run, body) {
  if (!["queued", "concepts", "concept-choice", "hooks", "hook-choice"].includes(run.state)) throw new Error("The plan is already written: ask for the change at the plan instead.");
  const craft = cleanCraft(body?.craft);
  return { command: { type: "craft", data: { craft: craftData(craft) } }, state: run.state, craft };
}

const HOOK_WORDS = /\b(auctions?|bid|bids|bidding|bidders?|listings?)\b/i;

/**
 * The editor's own hook, in their words, picked by them (D-047): what Maya says and, optionally, what the viewer sees
 * first. No title lines (D-076, Preetham, 2026-11-26). Hooks never say auction, bid or listing (D-031).
 */
function hookCommand(run, body) {
  if (run.state !== "hook-choice") throw new Error("This video is not waiting for a hook now.");
  const hook = { vo: String(body?.vo ?? "").trim(), visual: String(body?.visual ?? "").trim() };
  if (!hook.vo) throw new Error("A hook needs what Maya says.");
  if (Object.values(hook).some((v) => v.length > 400)) throw new Error("Keep each part under 400 characters.");
  // A figure token such as {starting-bid} shows a figure, not the word "bid": tokens are left out of the check.
  const word = HOOK_WORDS.exec(Object.values(hook).join(" ").replace(/\{[a-z0-9-]+\}/gi, " "))?.[0];
  if (word) throw new Error(`Hooks never say "${word}": it scares a cold reader off. Say it in deal words instead.`);
  return { command: { type: "hook", data: { hook } }, state: "package" };
}

/** Lines waiting for the editor's Yes or No, as the Creative OS reports them, or null. */
function cleanLinesCheck(c) {
  if (!c || typeof c !== "object" || !Array.isArray(c.beats) || !c.beats.length) return null;
  const lines = c.lines && typeof c.lines === "object" ? Object.fromEntries(Object.entries(c.lines).slice(0, 20).map(([id, v]) => [clip(id, 40), clip(v, 800)])) : {};
  return { lines, beats: c.beats.slice(0, 20).map((b) => ({ id: clip(b?.id, 40), from: Number(b?.from) || 0, to: Number(b?.to) || 0 })), by: clip(c.by, 80), at: clip(c.at, 40) };
}

/** The editor's own voiceover lines at the plan (D-047). Figures stay in {curly braces}. */
function voCommand(run, body) {
  if (run.state !== "gate-a") throw new Error("This video is not waiting for its plan to be approved now, so its lines can no longer change here.");
  // The editor's answer to lines longer than their cards (Preetham, 2026-12-03): Yes makes the cards longer, No keeps
  // the Studio's lines.
  if (body?.answer === "extend" || body?.answer === "keep") {
    if (!run.linesCheck) throw new Error("There are no lines waiting for your answer any more. Click Refresh from server.");
    return { command: { type: "vo", data: { lines: run.linesCheck.lines, answer: body.answer } }, state: "updating" };
  }
  const lines = body?.lines && typeof body.lines === "object" ? body.lines : {};
  const story = run.story ?? [];
  const changed = Object.fromEntries(
    Object.entries(lines)
      .map(([id, v]) => [String(id), String(v ?? "").trim()])
      .filter(([id, v]) => v && story.some((b) => b.id === id && b.vo !== v))
  );
  if (!Object.keys(changed).length) throw new Error("Nothing was changed. Edit at least one of Maya's lines, then save.");
  if (Object.values(changed).some((v) => v.length > 600)) throw new Error("One of Maya's lines is over 600 characters. Keep each to what she can say in that card's time.");
  return { command: { type: "vo", data: { lines: changed } }, state: "updating" };
}

const SHOT_STATES = ["approved", "frames", "storyboard", "clips", "ready-to-build"];
// A shot's camera move or photo may also change once the cut is made and waiting for a decision (Preetham,
// 2026-11-13: the change "keeps getting rejected"): the plan is approved again under the editor's name and the
// video is put together again.
const CAMERA_STATES = [...SHOT_STATES, "cut"];

/** The editor's camera move or photograph for one shot of the property, on the storyboard (D-047). */
function shotCommand(run, body) {
  if (!CAMERA_STATES.includes(run.state)) throw new Error("A shot's camera move or photo is changed on the storyboard, or on the cut while it waits for your decision. This video is past that point.");
  const ref = String(body?.ref ?? "");
  const frame = (run.frames ?? []).find((f) => f.ref === ref);
  if (!frame || !frame.options?.length) throw new Error(`Shot ${ref} takes no camera move.`);
  // A clip from an earlier video of this property, at $0: one of the shot's own choices only.
  if (body?.reuse) {
    const key = String(body.reuse);
    if (!(frame.reuse?.options ?? []).some((o) => o.key === key)) throw new Error("That earlier clip is not one of this shot's choices any more. Refresh and choose again.");
    if (frame.reuse?.current === key) throw new Error("This shot already uses that clip.");
    return { command: { type: "shot", choice: ref, data: { reuse: key } }, state: "updating" };
  }
  const camera = body?.camera ? String(body.camera) : null;
  const image = body?.image ? String(body.image) : null;
  if (!camera && !image) throw new Error("Choose a camera move or a photograph.");
  const option = camera ? frame.options.find((o) => o.id === camera) : null;
  if (camera && !option) throw new Error(`"${camera}" does not fit this shot.`);
  if (image && !(run.photos ?? []).some((p) => p.id === image)) throw new Error(`${image} is not an approved photograph of this property.`);
  if (option && (run.spent ?? 0) + option.usd > VIDEO_LIMIT_USD) throw new Error(`This move is over the $${VIDEO_LIMIT_USD} limit for a video. Choose a free move (the ones without a price).`);
  return { command: { type: "shot", choice: ref, data: { ...(camera ? { camera } : {}), ...(image ? { image } : {}) } }, state: "updating" };
}

/**
 * What Maya does in one scene, chosen on the storyboard (Dinesh, 2026-11-12: "Can Maya have some more free
 * personality"): one of the actions the server offered for that scene, or the editor's own pose and gesture.
 */
function mayaCommand(run, body) {
  if (!SHOT_STATES.includes(run.state)) throw new Error("Maya's actions are chosen on the storyboard, before the video is built.");
  const beat = String(body?.beat ?? "");
  const frame = (run.frames ?? []).find((f) => f.beat === beat && f.maya);
  if (!frame) throw new Error(`Maya is not in the scene "${beat}", or her actions cannot be chosen there.`);
  const id = String(body?.id ?? "");
  if (id === "own") {
    const pose = String(body?.pose ?? "").trim();
    const gesture = String(body?.gesture ?? "").trim();
    const energy = String(body?.energy ?? "normal");
    if (!pose && !gesture) throw new Error("Write what Maya does: her pose, how she moves while she talks, or both.");
    if (pose.length > 300 || gesture.length > 300) throw new Error("Keep each of Maya's directions under 300 characters.");
    if (!MAYA_ENERGY.includes(energy)) throw new Error("Choose Maya's energy: calm, normal or lively.");
    return { command: { type: "maya", choice: beat, data: { id, ...(pose ? { pose } : {}), ...(gesture ? { gesture } : {}), energy } }, state: "updating" };
  }
  const option = frame.maya.options.find((o) => o.id === id);
  if (!option) throw new Error("Choose one of Maya's actions from the list, or write your own.");
  if ((run.spent ?? 0) + option.usd > VIDEO_LIMIT_USD) throw new Error(`This action is over the $${VIDEO_LIMIT_USD} limit for a video. Keep her as she is.`);
  return { command: { type: "maya", choice: beat, data: { id } }, state: "updating" };
}

const TIMELINE_STATES = ["cut", "revision", "ready-to-build"];
/** The free moves of a still photograph (the Creative OS's MOVES). */
const PHOTO_MOVES = ["push-in", "pull-out", "pan-left", "pan-right", "rise"];
/** How long the editor may hold the logo end screen (D-054). */
const OUTRO_MIN = 2.2;
const OUTRO_MAX = 5;

/**
 * The editor's timing on the timeline (Dinesh, 2026-11-12): each changed scene's pause and its shots' lengths and
 * order. Free; the server writes the plan again and puts the video together again.
 */
function timelineCommand(run, body) {
  if (!TIMELINE_STATES.includes(run.state) || !run.timeline) throw new Error("The timeline is changed once the video is put together, while its cut is waiting for a decision.");
  const given = Array.isArray(body?.beats) ? body.beats : [];
  const beats = [];
  for (const b of given.slice(0, 20)) {
    const known = run.timeline.beats.find((x) => x.id === String(b?.id ?? ""));
    if (!known) throw new Error(`There is no scene "${b?.id}" on the timeline. The page may be out of date: click Refresh from server.`);
    const out = { id: known.id };
    if (b.pause !== undefined && b.pause !== null) {
      const pause = Number(b.pause);
      if (!Number.isFinite(pause) || pause < 0 || pause > 2) throw new Error(`The pause after the line in "${known.id}" is 0 to 2 seconds.`);
      out.pause = Math.round(pause * 20) / 20;
    }
    if (Array.isArray(b.shots)) {
      const movable = known.shots.filter((s) => s.movable).map((s) => s.id);
      const ids = b.shots.slice(0, 20).map((s) => String(s?.id ?? ""));
      // A shot added on the timeline has an id starting "new-" (Dinesh, 2026-11-16); one left out is taken out.
      const isNew = (id) => /^new-\d{1,3}$/.test(id);
      if (new Set(ids).size !== ids.length || ids.some((id) => !movable.includes(id) && !isNew(id))) throw new Error(`The shots of "${known.id}" have changed. Click Refresh from server, then make your change again.`);
      if (!ids.length) throw new Error("A scene keeps at least one shot.");
      if (!movable.length && ids.some(isNew)) throw new Error("This scene is Maya's alone, so a shot cannot be added to it.");
      const photos = new Set((run.photos ?? []).map((p) => p.id));
      out.shots = b.shots.slice(0, 20).map((s) => {
        const seconds = Number(s.seconds);
        if (!Number.isFinite(seconds) || seconds < 0.3 || seconds > 20) throw new Error(`A shot is 0.3 to 20 seconds long.`);
        if (isNew(String(s.id))) {
          const image = String(s.image ?? "");
          if (!photos.has(image)) throw new Error("Choose one of the property's approved photographs for the new shot.");
          const move = s.move === undefined || s.move === null ? "push-in" : String(s.move);
          if (!PHOTO_MOVES.includes(move)) throw new Error(`A photograph's move is one of: ${PHOTO_MOVES.join(", ")}.`);
          return { id: String(s.id), seconds: Math.round(seconds * 100) / 100, image, move };
        }
        // The editor's trim (Dinesh, 2026-11-14): seconds cut from the start of a moving clip.
        if (s.trimIn === undefined || s.trimIn === null) return { id: String(s.id), seconds: Math.round(seconds * 100) / 100 };
        const shot = known.shots.find((x) => x.id === String(s.id));
        const trimIn = Number(s.trimIn);
        if (shot?.clipSeconds == null) throw new Error("Only a moving clip can be trimmed; a photograph's length is changed instead.");
        if (!Number.isFinite(trimIn) || trimIn < 0 || trimIn > shot.clipSeconds - 0.5) throw new Error(`This clip can be trimmed by 0 to ${(shot.clipSeconds - 0.5).toFixed(1)} s at its start.`);
        return { id: String(s.id), seconds: Math.round(seconds * 100) / 100, trim_in: Math.round(trimIn * 10) / 10 };
      });
    }
    // The words on screen (Dinesh, 2026-11-14: "we want to change spelling also"): the captions and the headline.
    // The Creative OS checks them like any line (no typed figures, no restricted words) before the plan changes.
    if (typeof b.captions === "string") {
      const text = b.captions.replace(/\s+/g, " ").trim();
      if (!text || text.length > 600) throw new Error("The captions of a scene are 1 to 600 characters.");
      if (text !== known.captionText) out.captions = text;
    }
    if (Array.isArray(b.headline)) {
      if (!known.headline) throw new Error("This scene has no headline to change.");
      const lines = b.headline.slice(0, 2).map((l) => String(l ?? "").replace(/\s+/g, " ").trim());
      if (lines.length !== 2 || lines.some((l) => !l || l.length > 80)) throw new Error("A headline is two lines of 1 to 80 characters.");
      if (lines[0] !== known.headline[0] || lines[1] !== known.headline[1]) out.headline = lines;
    }
    if (out.pause !== undefined || out.shots || out.captions !== undefined || out.headline) beats.push(out);
  }
  // The logo end screen's length, 2.2 to 5 s (D-054, Asad Rana, 2026-11-16).
  let outro;
  if (body?.outro !== undefined && body?.outro !== null) {
    outro = Math.round(Number(body.outro) * 10) / 10;
    if (!Number.isFinite(outro) || outro < OUTRO_MIN || outro > OUTRO_MAX) throw new Error(`The logo at the end holds for ${OUTRO_MIN} to ${OUTRO_MAX} seconds.`);
    if (Math.abs(outro - (run.timeline.outro ?? 0)) < 0.05) outro = undefined;
  }
  if (!beats.length && outro === undefined) throw new Error("Nothing was changed on the timeline. Change a shot's length, its order, a pause or the logo's length, then apply.");
  return { command: { type: "timeline", data: { beats, ...(outro !== undefined ? { outro } : {}) } }, state: "building" };
}

const MUSIC_STATES = ["approved", "frames", "storyboard", "clips", "ready-to-build", "cut", "revision"];

/**
 * Where who makes the clips may be chosen (D-060): once the storyboard is approved (Preetham, 2026-11-20: "It is better
 * to choose after approving the storyboard"), until the video is finished; not while the storyboard is drawn or checked.
 */
const PROVIDER_STATES = ["approved", "clips", "ready-to-build", "cut", "revision"];

/**
 * Who makes the video's clips (D-060, Preetham, 2026-11-20: "The choice should be made for each video"): treg or
 * Higgsfield (real camera motion on Kling 4.0 for the property's moves and aerials, Kling 3.0 for Maya's walk; Maya talks on HeyGen for every video, D-062/D-064). Free in itself: the plan is
 * written again at the new price, within the video's limit, and clips made with the other one are kept. Only a maker
 * the Creative OS offers, and has set up, can be chosen.
 */
function providerCommand(run, body) {
  if (!PROVIDER_STATES.includes(run.state)) throw new Error("Who makes the clips is chosen once the storyboard is approved, and before the video is finished.");
  const provider = String(body?.provider ?? "");
  const option = (run.clipProvider?.options ?? []).find((o) => o.id === provider);
  if (!option) throw new Error(`"${provider}" is not a clip maker this video can use. Click Refresh from server and choose again.`);
  if (!option.ready) throw new Error(`${option.label} is not set up on the video server yet. Keep the other one for now, or ask an admin to add its key.`);
  if (provider === run.clipProvider?.id) throw new Error(`The clips are already made with ${option.label}.`);
  const total = (Number(run.spent) || 0) + (Number(option.usd) || 0);
  if (total > VIDEO_LIMIT_USD) throw new Error(`Making the clips with ${option.label} would take the video to $${total.toFixed(2)}, over the $${VIDEO_LIMIT_USD} limit for a video.`);
  return { command: { type: "provider", data: { provider } }, state: "updating" };
}

/** The area line as the Creative OS reports it (D-090): each line that passes today, best first, and the one in use. */
function cleanArea(a) {
  if (!a || typeof a !== "object") return null;
  return {
    lines: Array.isArray(a.lines) ? a.lines.slice(0, 10).map((l) => ({ id: clip(l?.id, 120), text: clip(l?.text, 160), source: clip(l?.source, 80), expires: clip(l?.expires, 10) })) : [],
    chosen: a.chosen ? clip(a.chosen, 120) : null,
    off: a.off === true,
    by: a.by ? clip(a.by, 80) : null,
  };
}

const AREA_STATES = ["concept-choice", "hook-choice", "gate-a", "approved", "frames", "storyboard", "clips", "ready-to-build", "cut", "revision"];

/**
 * The editor's area line (D-090, Preetham, Dinesh, 2026-12-02): one of the lines the Creative OS offers today, or none.
 * Free; a video already put together is put together again with it. The Creative OS checks the line again.
 */
function areaCommand(run, body) {
  if (!AREA_STATES.includes(run.state)) throw new Error("The area line is chosen while the video is being made, before it is finished.");
  const line = String(body?.line ?? "").trim();
  if (line !== "none" && !(run.area?.lines ?? []).some((l) => l.id === line)) throw new Error("That area line is not one this video can use today. Click Refresh from server and choose again.");
  if (line === "none" ? run.area?.off === true : line === run.area?.chosen) throw new Error("That is the area line the video has now.");
  const built = ["cut", "revision", "ready-to-build"].includes(run.state);
  return { command: { type: "area", data: { line } }, state: built ? "building" : MUSIC_STATES.includes(run.state) ? "updating" : run.state };
}

/** Who makes the clips and each choice with what is still to make at its price, as the Creative OS reports it (D-060). */
function cleanClipProvider(p) {
  if (!p || typeof p !== "object") return null;
  return {
    id: clip(p.id, 30),
    options: Array.isArray(p.options) ? p.options.slice(0, 10).map((o) => ({ id: clip(o?.id, 30), label: clip(o?.label, 60), note: clip(o?.note, 300), ready: Boolean(o?.ready), usd: Math.round((Number(o?.usd) || 0) * 100) / 100 })) : [],
  };
}

/**
 * The editor's music (D-051, Asad Rana, 2026-11-13): a track from the library at a volume, or none. Free; a video
 * already put together is put together again with it. An uncleared track plays for review and blocks launch.
 */
function musicCommand(run, body) {
  if (!MUSIC_STATES.includes(run.state)) throw new Error("Music is chosen once the plan is approved, and before the video is finished.");
  const track = body?.track ? String(body.track) : null;
  if (track && !(run.music?.tracks ?? []).some((t) => t.id === track)) throw new Error(`"${track}" is not a track in the music library. Click Refresh from server and choose again.`);
  const volume = track ? Number(body?.volume ?? 0.16) : null;
  if (track && (!Number.isFinite(volume) || volume < 0.02 || volume > 0.5)) throw new Error("The music's volume is between 2% and 50% of the voice.");
  // Where in the track the music starts (Preetham, 2026-12-03, item 5: trim); at least 3 s of the track is left.
  const start = track ? Math.round(Math.max(0, Number(body?.start ?? 0) || 0) * 10) / 10 : 0;
  const length = (run.music?.tracks ?? []).find((t) => t.id === track)?.seconds ?? 0;
  if (track && start > 0 && length > 0 && start > length - 3) throw new Error(`This track is ${Math.round(length)} s long: start the music before ${Math.max(0, Math.floor(length - 3))} s.`);
  if (track === (run.music?.track ?? null) && (!track || (Math.abs(volume - (run.music?.volume ?? 0)) < 0.005 && Math.abs(start - (run.music?.start ?? 0)) < 0.05))) throw new Error("That is the music the video has now.");
  const built = ["cut", "revision", "ready-to-build"].includes(run.state);
  return { command: { type: "music", data: { track, ...(track ? { volume: Math.round(volume * 100) / 100, ...(start > 0 ? { start } : {}) } : {}) } }, state: built ? "building" : "updating" };
}

const TRACK_TYPES = { "audio/mpeg": ".mp3", "audio/mp3": ".mp3", "audio/wav": ".wav", "audio/x-wav": ".wav", "audio/wave": ".wav", "audio/mp4": ".m4a", "audio/x-m4a": ".m4a", "audio/aac": ".aac", "audio/ogg": ".ogg" };
const TRACK_EXT = /\.(mp3|wav|m4a|aac|ogg)$/i;

/**
 * A music track an editor adds in the Studio (D-052, Asad Rana, 2026-11-13: editors have full freedom on the
 * platform). Checked here before it is stored; the server reads it through a short-lived link. A track they say
 * they hold the licence for needs what the licence is.
 */
function cleanTrack(run, body, file) {
  if (["done", "rejected", "failed"].includes(run.state)) throw new Error("This video is finished.");
  if (!file?.buffer?.length) throw new Error("Choose an audio file.");
  if (file.size > MAX_IMAGE_BYTES) throw new Error("Tracks are at most 25 MB. Save it as an MP3.");
  const ext = TRACK_TYPES[file.mimetype] ?? (TRACK_EXT.exec(String(file.originalname ?? ""))?.[0] ?? "").toLowerCase();
  if (!ext) throw new Error("Upload an audio file: MP3, WAV, M4A, AAC or OGG.");
  const title = String(body?.title ?? "").trim();
  const source = String(body?.source ?? "").trim();
  const licence = String(body?.licence ?? "").trim();
  const licensed = String(body?.licensed) === "true";
  if (!title || title.length > 80) throw new Error("Give the track a name (up to 80 characters).");
  if (!source || source.length > 500) throw new Error("Say where the track is from: the library and its link, or who made it.");
  if (licensed && !licence) throw new Error("You said you hold the licence: say what it is and where it is kept.");
  if (licence.length > 500) throw new Error("Keep the licence under 500 characters.");
  const moods = String(body?.moods ?? "").split(",").map((m) => m.trim()).filter(Boolean).slice(0, 6).map((m) => clip(m, 30));
  const base = String(file.originalname ?? "track").replace(/\.[^.]*$/, "").replace(/[^A-Za-z0-9._-]+/g, "-").replace(/^[-.]+/, "").slice(0, 60) || "track";
  const sha256 = crypto.createHash("sha256").update(file.buffer).digest("hex");
  return { key: `uploads/${run.runId}/${sha256}${ext}`, name: `${base}${ext}`, title, source, licence: licence || null, licensed, moods, contentType: file.mimetype || "audio/mpeg" };
}

/** An editor's licence for a track already in the library (D-052). */
function trackRightsCommand(run, body) {
  const id = String(body?.id ?? "");
  const licence = String(body?.licence ?? "").trim();
  if (!(run.music?.tracks ?? []).some((t) => t.id === id)) throw new Error(`"${id}" is not in the music library. Click Refresh from server.`);
  if (!licence || licence.length > 500) throw new Error("Say what the licence is and where it is kept (up to 500 characters).");
  return { command: { type: "track", data: { clear: id, licence } }, state: run.state };
}

/** The music the server reports: the track now, its volume, and the tracks to choose from. */
function cleanMusic(m) {
  if (!m || typeof m !== "object") return null;
  return {
    track: m.track ? clip(m.track, 80) : null,
    volume: m.volume == null ? null : Number(m.volume) || 0,
    // Where in the track the music starts (item 5, 2026-12-03); 0 is the track's start.
    start: Math.max(0, Number(m.start) || 0),
    tracks: Array.isArray(m.tracks) ? m.tracks.slice(0, 100).map((t) => ({ id: clip(t?.id, 80), title: clip(t?.title, 120), moods: Array.isArray(t?.moods) ? t.moods.slice(0, 10).map((x) => clip(x, 30)) : [], seconds: Number(t?.seconds) || 0, cleared: Boolean(t?.cleared), slot: clip(t?.slot, 90) })) : [],
  };
}

const IMAGE_KINDS = ["original", "enhanced", "generated"];
const IMAGE_TYPES = { "image/jpeg": ".jpg", "image/png": ".png", "image/webp": ".webp" };
const MAX_IMAGE_BYTES = 25 * 1024 * 1024;

/**
 * An image of the property the editor uploads (D-047), approved by them as what they say it is. It may not
 * show anything the property does not have. Checked here before it is stored.
 */
function cleanImage(run, body, file) {
  if (["done", "rejected", "failed"].includes(run.state)) throw new Error("This video is finished.");
  if (!file?.buffer?.length) throw new Error("Choose an image.");
  if (file.size > MAX_IMAGE_BYTES) throw new Error("Images are at most 25 MB.");
  const ext = IMAGE_TYPES[file.mimetype];
  if (!ext) throw new Error("Upload a JPEG, PNG or WebP image.");
  const kind = String(body?.kind ?? "");
  if (!IMAGE_KINDS.includes(kind)) throw new Error("Say what the image is: a photo as it is, an edited photo, or an AI-recreated picture.");
  const alterations = String(body?.alterations ?? "").trim();
  if (kind === "enhanced" && !alterations) throw new Error("Say what you changed in the photo.");
  if (alterations.length > 500) throw new Error("Keep what you changed under 500 characters.");
  if (String(body?.faithful) !== "true") throw new Error("Confirm the image shows this property as it is: no room, building, view or renovation it does not have.");
  const base = String(file.originalname ?? "image").replace(/\.[^.]*$/, "").replace(/[^A-Za-z0-9._-]+/g, "-").replace(/^[-.]+/, "").slice(0, 60) || "image";
  const disclosure = String(body?.disclosure ?? "") === "not_required" ? "not_required" : "required";
  const sha256 = crypto.createHash("sha256").update(file.buffer).digest("hex");
  return { key: `uploads/${run.runId}/${sha256}${ext}`, name: `${base}${ext}`, kind, alterations: kind === "enhanced" ? alterations : null, disclosure: kind === "enhanced" ? disclosure : null, faithful: true, bytes: file.size, contentType: file.mimetype };
}

/** A pick of a concept or a hook, for a run waiting for one. Returns the command and the run's next state. */
function pickCommand(run, body) {
  const what = String(body?.what ?? "");
  if (what !== "concept" && what !== "hook") throw new Error("Pick a concept or a hook.");
  if (run.state !== `${what}-choice`) throw new Error(`This video is not waiting for a ${what} now.`);
  const choice = String(body?.id ?? "");
  const options = what === "concept" ? run.concepts : run.hooks;
  if (!options.some((o) => o.id === choice)) throw new Error(`There is no ${what} ${choice}.`);
  return { command: { type: "pick", what, choice }, state: what === "concept" ? "hooks" : "package" };
}

/** Gate A, with the person's words. A change or a rejection needs them. */
function gateCommand(run, body) {
  const decision = String(body?.decision ?? "");
  if (!["approve", "revise", "reject"].includes(decision)) throw new Error("Approve, ask for a change, or reject.");
  if (run.state !== "gate-a") throw new Error("This video is not waiting for its plan to be approved now.");
  const words = String(body?.words ?? "").trim();
  if (decision !== "approve" && !words) throw new Error("Say what should change, or why not.");
  if (words.length > MAX_WORDS) throw new Error(`At most ${MAX_WORDS} characters.`);
  if (decision === "approve" && run.plan?.errors?.length) throw new Error("This plan has errors, so it cannot be approved.");
  return { command: { type: "gate", decision, words }, state: decision === "revise" ? "package" : decision === "approve" ? "approved" : "rejected" };
}

/** Generate at the price shown, for an approved plan within the limit. Also a retry after a partial run. */
function generateCommand(run) {
  if (run.state !== "approved") throw new Error("This video is not waiting to generate now.");
  const price = run.plan?.price?.total ?? 0;
  if ((run.spent ?? 0) + price > VIDEO_LIMIT_USD) throw new Error(`This is over the $${VIDEO_LIMIT_USD} limit for a video. An admin decides what happens next.`);
  return { command: { type: "generate" }, state: "generating" };
}

/** The storyboard's frames, drawn at the price shown, for a storyboard plan after Gate A (D-046). */
function framesCommand(run) {
  // Also on the storyboard itself, when a picture is still to draw (e.g. after its photo was changed, or a
  // draw that failed): the editor draws the missing ones without waiting for every other decision.
  const missing = run.state === "storyboard" && (run.framesPrice ?? 0) > 0;
  if (run.state !== "frames" && !missing) throw new Error("This video is not waiting for its storyboard now.");
  if ((run.spent ?? 0) + (run.framesPrice ?? 0) > VIDEO_LIMIT_USD) throw new Error(`This is over the $${VIDEO_LIMIT_USD} limit for a video. An admin decides what happens next.`);
  return { command: { type: "frames" }, state: "generating" };
}

/** The run states after the Clips step in which an approved clip can still be changed. */
const CLIP_CHANGE_LATER = ["ready-to-build", "cut", "revision"];

/** One clip at Gate B, or one storyboard frame (D-046). A rejection says why. */
function clipCommand(run, body) {
  const board = run.state === "storyboard";
  const decision = String(body?.decision ?? "");
  // Make a change on an approved clip, also after the Clips step (Preetham, 2026-12-05, item 2): while the cut is to
  // build, to review or being revised. Not once the cut is approved.
  const later = (decision === "change" || decision === "remove") && CLIP_CHANGE_LATER.includes(run.state);
  // Remove a clip (Preetham, 2026-12-05): only the clip goes; Maya's words stay and the next clip fills its time.
  // The Creative OS refuses one it cannot remove (alone under its line, or the next clip too short), saying why.
  if (decision === "remove") {
    if (board || (run.state !== "clips" && !later)) throw new Error(run.state === "done" ? "This video is approved, so its clips cannot be changed now." : "This video is not waiting for its clips now.");
    const ref = String(body?.ref ?? "");
    const target = (run.clips ?? []).find((c) => c.ref === ref);
    if (!target) throw new Error(`There is no clip ${ref}.`);
    if (target.state === "changing") throw new Error("This clip is being made again now. Wait for it, then remove it if you still want to.");
    return { command: { type: "remove", choice: ref }, state: "updating" };
  }
  if (run.state !== "clips" && !board && !later) throw new Error(run.state === "done" ? "This video is approved, so its clips cannot be changed now." : "This video is not waiting for its clips now.");
  const list = board ? run.frames ?? [] : run.clips;
  const ref = String(body?.ref ?? "");
  const target = list.find((c) => c.ref === ref);
  if (!target) throw new Error(`There is no ${board ? "frame" : "clip"} ${ref}.`);
  if (decision === "undo") {
    // Dinesh, 2026-11-14: "there's no undo option. Or i can't cancel". Back to "to check", until it is made again.
    if (target.state === "pending") throw new Error(`This ${board ? "frame" : "clip"} has no decision to take back.`);
    const updated = list.map((c) => (c.ref === ref ? { ...c, state: "pending", note: null } : c));
    return { command: { type: "clip", choice: ref, decision: "undo" }, state: run.state, ...(board ? { frames: updated } : { clips: updated }) };
  }
  const changeApproved = decision === "change" && !board && target.state === "approved";
  if (target.state !== "pending" && !changeApproved) throw new Error(`This ${board ? "frame" : "clip"} is already ${target.state}.`);
  if (decision === "change") {
    // Preetham, 2026-12-03 (his change requests, item 3): a clip's change is taken on submit and the clip is made
    // again straight away, at the price on the button; no "rejected" state and no second click.
    if (board) throw new Error("A storyboard picture is changed with Send back, then Draw again.");
    const words = String(body?.words ?? "").trim();
    if (!words) throw new Error("Say what to change in this clip, for example \"slower dolly in, camera lower\".");
    if (words.length > 600) throw new Error("Keep the change under 600 characters: say the one or two things to change.");
    const price = (Number(target.usd) || 0) + (run.remakePrice ?? 0);
    if ((run.spent ?? 0) + price > VIDEO_LIMIT_USD) throw new Error(`This is over the $${VIDEO_LIMIT_USD} limit for a video. An admin decides what happens next.`);
    const updated = list.map((c) => (c.ref === ref ? { ...c, state: "changing", note: words } : c));
    return { command: { type: "clip", choice: ref, decision: "change", words }, state: "generating", clips: updated };
  }
  if (decision !== "approve" && decision !== "reject") throw new Error("Approve or reject.");
  const words = String(body?.words ?? "").trim();
  if (decision === "reject" && !words) throw new Error(`Say what is wrong with this ${board ? "frame" : "clip"}.`);
  const state = decision === "approve" ? "approved" : "rejected";
  // Shown at once; the server records it and confirms on its next round.
  const updated = list.map((c) => (c.ref === ref ? { ...c, state, note: words || null } : c));
  return { command: { type: "clip", choice: ref, decision, words: words.slice(0, MAX_WORDS) }, state: run.state, ...(board ? { frames: updated } : { clips: updated }) };
}

/** States where the last change can be undone: after the plan is approved, before the video is finished. */
const UNDO_STATES = ["approved", "frames", "storyboard", "clips", "ready-to-build", "cut"];

/**
 * Undo (Dinesh, 2026-11-14: "if we have done some changes and we don't like it, and we think the previous version
 * was better, there's no undo option"): back to the version before the last change.
 */
function undoCommand(run) {
  if (!UNDO_STATES.includes(run.state)) throw new Error("A change can be undone after the plan is approved and before the video is finished.");
  if (!run.undo) throw new Error("There is no earlier version of this video to go back to.");
  return { command: { type: "undo" }, state: "updating" };
}

/** Make the rejected clips again, in the words of their rejection, at the price shown (D-046). */
function remakeCommand(run) {
  const list = run.state === "storyboard" ? run.frames : run.state === "clips" ? run.clips : null;
  if (!list?.some((c) => c.state === "rejected")) throw new Error("This video has no rejected clip to make again.");
  const price = run.remakePrice ?? 0;
  if ((run.spent ?? 0) + price > VIDEO_LIMIT_USD) throw new Error(`This is over the $${VIDEO_LIMIT_USD} limit for a video. An admin decides what happens next.`);
  return { command: { type: "remake" }, state: "generating" };
}

/**
 * Runs the writing step that stopped (the concepts, the hooks or the plan) again, for example after the
 * Anthropic credits were topped up. The server works out which step it was.
 */
/** Asks the server for the video as it stands now, e.g. when the page looks out of date. Changes nothing. */
function viewCommand(run) {
  if (!run.coreId) throw new Error("This video has not started yet.");
  return { command: { type: "view" }, state: run.state };
}

function retryCommand(run) {
  if (run.state !== "failed") throw new Error("Only a stopped video can be tried again.");
  if (!run.coreId) throw new Error("This video never started. Start a new video for this property.");
  return { command: { type: "retry" }, state: "concepts" };
}

function buildCommand(run) {
  const allApproved = run.state === "clips" && run.clips?.length > 0 && run.clips.every((c) => c.state === "approved");
  if (run.state !== "ready-to-build" && !allApproved) throw new Error("This video is not ready to build.");
  return { command: { type: "build" }, state: "building" };
}

/**
 * The cut (Gate C). A change or a rejection needs the person's words. A change may name the shots to
 * make again (D-046): they go back to their clips, rejected in those words, and the cut is built again.
 */
function cutCommand(run, body) {
  if (run.state !== "cut") throw new Error("This video has no cut waiting.");
  const decision = String(body?.decision ?? "");
  if (!["approve", "revise", "reject"].includes(decision)) throw new Error("Approve, ask for a change, or reject.");
  const words = String(body?.words ?? "").trim();
  if (decision !== "approve" && !words) throw new Error("Say what should change, or why not.");
  const shots = Array.isArray(body?.shots) ? [...new Set(body.shots.map(String))] : [];
  if (shots.length && decision !== "revise") throw new Error("Shots to make again go with a change.");
  // What the change is about, from the Creative OS's layers; a change or rejection names one, or ticks a shot.
  const tags = Array.isArray(body?.tags) ? [...new Set(body.tags.map(String))] : [];
  const unknownTag = tags.find((t) => !CUT_LAYERS.includes(t));
  if (unknownTag) throw new Error(`"${unknownTag}" is not something that can change.`);
  if (decision !== "approve" && !tags.length && !shots.length) throw new Error("Choose what this is about (voice, sound, captions...), or tick the shots to make again.");
  const unknown = shots.filter((s) => !run.clips?.some((c) => c.ref === s));
  if (unknown.length) throw new Error(`There is no clip ${unknown.join(", ")}.`);
  const command = { type: "cut", decision, words: words.slice(0, MAX_WORDS), ...(shots.length ? { shots } : {}), ...(tags.length && decision !== "approve" ? { tags } : {}) };
  if (shots.length) return { command, state: "clips", clips: run.clips.map((c) => (shots.includes(c.ref) ? { ...c, state: "rejected", note: words.slice(0, 500) } : c)) };
  // A change that names no shot goes back to the plan (D-050, Dinesh: "When you make changes, it doesn't
  // happen"): Claude writes it again in the editor's words, they approve it, and the cut is built again.
  return { command, state: decision === "approve" ? "done" : decision === "reject" ? "rejected" : "package" };
}

/**
 * The video in layers for Premiere (D-050, Dinesh): the last build's footage, graphics with transparency, voice,
 * sound and captions, as one download. Nothing paid; the video stays where it is.
 */
function layersCommand(run) {
  if (!["cut", "revision", "done"].includes(run.state)) throw new Error("Layers come from a video that has been put together. Build the video first.");
  return { command: { type: "layers" }, state: run.state };
}

/** What a chat attachment may be: a photo, a PDF or a text document (D-050). */
const CHAT_TYPES = { "image/png": ".png", "image/jpeg": ".jpg", "image/webp": ".webp", "application/pdf": ".pdf", "text/plain": ".txt", "text/markdown": ".md" };
const CHAT_MAX_FILES = 5;

/**
 * A message in a video's Studio chat (D-050, Dinesh: "an intelligent chatbox ... And have a link file pin where
 * we can add, photo or document"). Claude reads the video and answers; the chat itself changes nothing.
 */
function chatMessage(run, body, files = []) {
  if (!run.coreId) throw new Error("This video has not started yet. The chat opens once its story is being written.");
  const text = String(body?.text ?? "").trim();
  if (!text && !files.length) throw new Error("Write a message, or attach a photo or a document.");
  if (text.length > MAX_WORDS) throw new Error(`A message is at most ${MAX_WORDS} characters.`);
  if (files.length > CHAT_MAX_FILES) throw new Error(`Attach at most ${CHAT_MAX_FILES} files to one message.`);
  const attachments = files.map((f) => {
    const ext = CHAT_TYPES[f.mimetype];
    if (!ext) throw new Error(`"${f.originalname}" cannot be attached: photos (PNG, JPG, WebP), PDFs and text files can.`);
    const sha256 = require("crypto").createHash("sha256").update(f.buffer).digest("hex");
    return { key: `chat/${run.runId}/${sha256}${ext}`, name: clip(f.originalname, 120), contentType: f.mimetype };
  });
  return { text: text || "(see the attached file)", attachments };
}

/** Claude's answers from the server, checked: which video, the reply, and the change it hands back. */
function cleanChats(list) {
  if (list === undefined) return [];
  if (!Array.isArray(list) || list.length > 100) throw new Error("Send at most 100 chat answers as a list.");
  return list.map((c) => {
    const runId = String(c?.runId ?? "");
    if (!/^\d{6,}\.\d{1,9}$/.test(runId)) throw new Error(`"${runId}" is not a run id.`);
    return { runId, text: clip(c?.text, 4000), change: c?.change ? clip(c.change, 2000) : null, action: cleanChatAction(c?.action) };
  });
}

const CHAT_ACTIONS = new Set(["maya", "timeline", "music", "shot", "sound"]);

/**
 * A change Claude wrote in the chat that the Studio can make at once, after the editor clicks Apply (D-051): what
 * Maya does, the timing, the music, or a shot's camera move or photograph. Only its shape is checked here; the
 * step it becomes checks it again when the editor applies it, like the same button elsewhere in the Studio.
 */
function cleanChatAction(a) {
  if (!a || typeof a !== "object" || !CHAT_ACTIONS.has(a.type)) return null;
  const label = clip(a.label, 200) || "Apply this change";
  if (a.type === "maya") return { type: "maya", label, beat: clip(a.beat, 40), id: clip(a.id, 40), ...(a.pose ? { pose: clip(a.pose, 300) } : {}), ...(a.gesture ? { gesture: clip(a.gesture, 300) } : {}), ...(MAYA_ENERGY.includes(a.energy) ? { energy: a.energy } : {}) };
  if (a.type === "sound") return typeof a.sfx === "boolean" ? { type: "sound", label, sfx: a.sfx } : null;
  if (a.type === "music") return { type: "music", label, track: a.track ? clip(a.track, 80) : null, ...(a.volume != null ? { volume: Number(a.volume) || 0.16 } : {}) };
  if (a.type === "shot") return { type: "shot", label, ref: clip(a.ref, 120), ...(a.camera ? { camera: clip(a.camera, 40) } : {}), ...(a.image ? { image: clip(a.image, 40) } : {}) };
  const beats = Array.isArray(a.beats) ? a.beats.slice(0, 20).map((b) => ({ id: clip(b?.id, 40), ...(b?.pause != null ? { pause: Number(b.pause) } : {}), ...(Array.isArray(b?.shots) ? { shots: b.shots.slice(0, 20).map((s) => ({ id: clip(s?.id, 40), seconds: Number(s?.seconds) })) } : {}) })) : [];
  return beats.length ? { type: "timeline", label, beats } : null;
}

/** States after the plan from which an editor may go back and change it (D-050). */
const REOPEN_FROM = ["approved", "frames", "storyboard", "clips", "ready-to-build", "cut", "revision"];

/**
 * Going back to change the plan from a later step, in the editor's words (D-050, Dinesh: "I can't go back and
 * fix it"). What was approved and made stays; only what the change touches is made again, after they approve
 * the plan at its new price.
 */
function reopenCommand(run, body) {
  if (!REOPEN_FROM.includes(run.state)) throw new Error(run.state === "gate-a" ? "The plan is open now: change its lines or ask for a change on it." : run.state === "done" || run.state === "rejected" ? "This video is finished. Start a new video for a new version." : "Wait until this step has finished, then go back to the plan.");
  const words = String(body?.words ?? "").trim();
  if (!words) throw new Error("Say what should change, in your words: which part, and how.");
  return { command: { type: "reopen", words: words.slice(0, MAX_WORDS) }, state: "package" };
}

/** The layers a cut change can name, as the Creative OS records them (src/video/record.ts LAYERS). */
const CUT_LAYERS = ["script", "voice", "music", "captions", "text", "pacing", "shot", "presenter", "accuracy", "cta"];

/**
 * The editor's sound effects on or off (Dinesh, 2026-11-11). A video with a cut is built again with the
 * choice; before that it applies when the video is put together.
 */
function soundCommand(run, body) {
  if (typeof body?.sfx !== "boolean") throw new Error("Turn the sound effects on or off.");
  if (!run.coreId) throw new Error("This video has not started yet.");
  if (["building", "generating", "done", "rejected"].includes(run.state)) throw new Error(run.state === "building" || run.state === "generating" ? "Wait until this step has finished, then change the sound effects." : "This video is finished.");
  const rebuild = run.state === "cut";
  return { command: { type: "sound", data: { sfx: body.sfx, rebuild } }, state: rebuild ? "building" : run.state, sfx: body.sfx };
}

/** What an editor may say a photo is (D-056); "skip" is Don't use. */
const PHOTO_CHOICES = ["original", "enhanced", "generated", "skip"];

/**
 * The editor says what each of the property's unchecked photos is (D-056, Adarsh Raut, 2026-11-18): a real
 * photo, an edited one (with what was changed), an AI image, or Don't use. The Creative OS records it under
 * their name. When the plan had stopped for the photos and none is left to check, it is written again.
 */
function photosCommand(run, body) {
  if (!run.coreId) throw new Error("This video has not started yet.");
  if (["building", "generating"].includes(run.state)) throw new Error("Wait until this step has finished, then check the photos.");
  const open = new Set((run.unchecked ?? []).map((p) => p.id));
  if (!open.size) throw new Error("This property's photos have all been checked. Click Refresh from server to see the video as it is now.");
  const list = Array.isArray(body?.photos) ? body.photos : [];
  if (!list.length || list.length > 60) throw new Error("Choose what each photo is, then save.");
  const seen = new Set();
  const photos = list.map((p) => {
    const id = clip(p?.id, 40);
    if (!open.has(id)) throw new Error(`Photo ${id || "?"} is not waiting to be checked. Click Refresh from server and check the rest.`);
    if (seen.has(id)) throw new Error(`Photo ${id} is in the list twice.`);
    seen.add(id);
    const choice = String(p?.choice ?? "");
    if (!PHOTO_CHOICES.includes(choice)) throw new Error(`Choose what photo ${id} is: a real photo, edited, an AI image, or Don't use.`);
    const alterations = String(p?.alterations ?? "").trim();
    if (choice === "enhanced" && !alterations) throw new Error(`You marked photo ${id} as edited: say what was changed in it (for example "sky replaced").`);
    return { id, choice, ...(choice === "enhanced" ? { alterations: alterations.slice(0, 300) } : {}) };
  });
  // Every photo checked on a video that stopped at the plan: the plan is written again (see the Creative OS).
  const replan = run.state === "failed" && photos.length === open.size;
  return { command: { type: "photos", data: { photos } }, state: replan ? "package" : run.state };
}

/**
 * The editor confirms the property's new starting price, estimate or sale dates (D-058, Adarsh Raut, 2026-11-18),
 * exactly as they were shown: the Creative OS refuses when the numbers changed again since. Recorded under their
 * name on the property; a video that stopped for it is written again.
 */
function priceCommand(run, body) {
  if (!run.coreId) throw new Error("This video has not started yet.");
  if (["building", "generating"].includes(run.state)) throw new Error("Wait until this step has finished, then confirm the new price.");
  const waiting = run.priceChange ?? [];
  if (!waiting.length) throw new Error("There is no price change waiting to be confirmed. Click Refresh from server to see the video as it is now.");
  const list = Array.isArray(body?.expected) ? body.expected : [];
  const same = list.length === waiting.length && waiting.every((c) => list.some((e) => String(e?.factId ?? "") === c.factId && String(e?.to ?? "") === c.to));
  if (!same) throw new Error("The new numbers on this page are out of date. Click Refresh from server, check them, then confirm.");
  const expected = waiting.map((c) => ({ fact_id: c.factId, to: c.to }));
  // A stopped video is written again from the step that stopped: the plan once there are hooks, else the hooks, else the concepts.
  const next = run.plan || (run.hooks ?? []).length ? "package" : (run.concepts ?? []).length ? "hooks" : "concepts";
  return { command: { type: "price", data: { expected } }, state: run.state === "failed" ? next : run.state };
}

function cleanSlot(slot) {
  const s = String(slot ?? "");
  if (!SLOT.test(s)) throw new Error(`"${s}" is not a file slot.`);
  return s;
}

/**
 * Where a long step is, as the Creative OS sends it (Preetham, 2026-12-03: the layers take about 5 minutes, so the
 * editor sees the step and the time left): { runId, progress } with progress null to clear it. Anything else is dropped.
 */
function cleanProgress(list) {
  if (!Array.isArray(list)) return [];
  return list.slice(0, 50).flatMap((p) => {
    const runId = clip(p?.runId, 40);
    if (!runId) return [];
    const x = p.progress;
    if (x === null) return [{ runId, progress: null }];
    if (!x || typeof x !== "object" || x.kind !== "layers") return [];
    const of = Math.max(1, Math.min(10, Number(x.of) || 1));
    const at = new Date(x.startedAt);
    return [{ runId, progress: { kind: "layers", step: Math.max(1, Math.min(of, Number(x.step) || 1)), of, label: clip(x.label, 80), startedAt: Number.isNaN(at.getTime()) ? null : at.toISOString(), expectedSeconds: Math.max(0, Math.min(3600, Number(x.expectedSeconds) || 0)) } }];
  });
}

module.exports = { cleanCastView, castMakeCommand, castChooseCommand, castPickCommand, cleanCastUpload, cleanProgress, cleanArea, areaCommand, AREA_STATES, cleanReuse, CTA_KINDS, cleanFinish, finishData, finishCommand, stagingMakeCommand, stagingDecideCommand, STORY_STYLES, OLLIE_PLACES, cleanStory, providerCommand, cleanClipProvider, priceCommand, BUYER_TYPES, AWARENESS_STAGES, cleanBuyer, photosCommand, PHOTO_CHOICES, undoCommand, UNDO_STATES, cleanTrack, trackRightsCommand, musicCommand, cleanMusic, mayaCommand, timelineCommand, cleanMaya, cleanTimeline, chatMessage, cleanChats, CHAT_TYPES, layersCommand, reopenCommand, REOPEN_FROM, soundCommand, CUT_LAYERS, viewCommand, retryCommand, cleanCraft, cleanStart, craftData, ideaCommand, craftCommand, hookCommand, voCommand, shotCommand, cleanImage, VIDEO_LIMIT_USD, CLAUDE_MODELS, cleanModel, generateCommand, framesCommand, remakeCommand, clipCommand, buildCommand, cutCommand, cleanSlot, newRunId, cleanUpdate, cleanUpdates, givenFields, cleanReady, actProblem, pickCommand, gateCommand };
