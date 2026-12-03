// services/studio/ugcService.js
//
// UGC videos made in the Studio (vihara.ai/studio/ugc, D-084 to D-088): Maya at home with a small mic, talking to
// camera, with real property shots cut in. What an editor's click becomes as a step for the Creative OS server,
// checked against what the page last showed, and what the server sends back, kept to what the page needs. The
// Creative OS checks every step again (src/loop/studio-ugc.ts); these checks only keep a stale, doubled or
// out-of-turn click from being queued. Nothing paid is started from here: a paid step waits for the server.

const { cleanBuyer, cleanMusic } = require("./runService");

/** What one UGC video may spend across retries (the Creative OS's UGC_LIMIT_USD, as D-044 for a video). */
const UGC_LIMIT_USD = 15;
const KINDS = ["maya-explains", "idea"];
const LENGTHS = [15, 20, 30, 45];
const EXPLORE = "Explore the deal";
/**
 * Maya's outfits (Creative OS assets/characters/maya/outfits/outfits.json), kept in step with that file. Her everyday
 * look is no outfit: the approved "at home with mic" picture as it is ($0).
 */
const OUTFITS = [
  { id: "professional-ivory-bow-blouse", name: "Ivory bow blouse", mood: "professional" },
  { id: "professional-green-sweater-skirt", name: "Green sweater, cream skirt", mood: "professional" },
  { id: "professional-navy-dress", name: "Navy dress", mood: "professional" },
  { id: "professional-knit-vest", name: "Knit vest, white shirt", mood: "professional" },
  { id: "festive-green-turtleneck", name: "Green turtleneck", mood: "festive" },
  { id: "festive-rust-blouse", name: "Rust satin blouse", mood: "festive" },
  { id: "festive-tweed-blazer", name: "Tweed blazer, burgundy top", mood: "festive" },
];
// queued: waiting for the server; waiting: photos or a new price to check first; writing: Claude writes the script;
// script: the editor edits and approves it; storyboard: her picture, the rooms and the shots; making: the storyboard is
// approved and Make is offered; clips: the parts are made, each new clip waits for a decision; review: the cut.
const STATES = ["queued", "waiting", "writing", "script", "storyboard", "making", "clips", "review", "failed"];
const ENGINES = ["seedance", "heygen"];
const PART_KINDS = ["picture", "room", "voice", "talk", "shot"];
const PHOTO_CHOICES = ["original", "enhanced", "generated", "skip"];
const UGC_ID = /^\d{6,}\.\d{1,9}$/;
const LINE_ID = /^[a-z][a-z0-9-]{0,15}$/;
const IMAGE_ID = /^img-[a-z0-9-]{1,40}$/;
const PART_REF = /^(picture|room\/img-[a-z0-9-]{1,40}|[a-z][a-z0-9-]{0,15}\/(voice|talk|cutaway|s[1-8]))$/;
const SLOT = /^(cut|layers|picture|room-[a-z0-9-]{1,80}|part-[a-z0-9-]{1,80}|photo-[a-z0-9-]{1,80}|reuse-[a-f0-9]{16,40}|music-[a-z0-9-]{1,80})$/;

const clip = (value, max) => String(value ?? "").slice(0, max);
const strings = (list, n, max) => (Array.isArray(list) ? list.slice(0, n).map((s) => clip(s, max)) : []);
const words = (value) => String(value ?? "").replace(/\s+/g, " ").trim();
const slotOrNull = (s) => (SLOT.test(String(s ?? "")) ? String(s) : null);
const stampOrNull = (x) => (x && typeof x === "object" ? { by: clip(x.by, 80), at: clip(x.at, 40) } : null);

/** The file slot a part's clip is stored under: "hook/talk" -> "part-hook-talk". */
const partSlot = (ref) => `part-${String(ref).replace(/\//g, "-")}`;

const isButton = (b) => b === EXPLORE || /^Comment [A-Za-z0-9]{2,16}$/.test(b);

/**
 * What an editor gives when starting: the property, the buyer (D-057), the kind (Maya explains, or their short idea
 * for Claude to write from), the length, Maya's outfit (none = her everyday look) and the button (D-086).
 */
function cleanUgcStart(body) {
  const propertyId = clip(body?.propertyId, 120);
  if (!/^[a-z0-9][a-z0-9-]*$/.test(propertyId)) throw new Error("Choose a property.");
  let buyer;
  try {
    buyer = cleanBuyer(body?.buyer);
  } catch (e) {
    throw new Error(e.message.replace("this video is", "this UGC video is"));
  }
  const kind = String(body?.kind ?? "");
  if (!KINDS.includes(kind)) throw new Error('Choose "Maya explains" or "Your idea".');
  const idea = String(body?.idea ?? "").trim();
  if (idea.length > 1000) throw new Error("Keep your idea to 1000 characters.");
  if (kind === "idea" && !idea) throw new Error("Type your idea for the video in a few words, so Claude can write the script from it.");
  const seconds = Number(body?.seconds);
  if (!LENGTHS.includes(seconds)) throw new Error(`Choose a length: ${LENGTHS.join(", ")} seconds.`);
  const o = body?.outfit === undefined || body?.outfit === null || body?.outfit === "" || body?.outfit === "everyday" ? null : String(body.outfit);
  if (o && !OUTFITS.some((x) => x.id === o)) throw new Error("Choose one of Maya's outfits shown.");
  const button = buttonOf(body);
  return { propertyId, buyer, kind, idea: idea || null, seconds, outfit: o, button };
}

/** The button from the page's choice: Explore the deal, or Comment and one word (2 to 16 letters or numbers). */
function buttonOf(body) {
  if (body?.button === "comment") {
    const word = String(body?.commentWord ?? "").trim();
    if (!/^[A-Za-z0-9]{2,16}$/.test(word)) throw new Error('Type one word for "Comment" (2 to 16 letters or numbers, no spaces), like ElPaso.');
    return `Comment ${word}`;
  }
  if (body?.button === "explore" || body?.button === undefined || body?.button === null) return EXPLORE;
  const b = String(body.button).trim();
  if (!isButton(b)) throw new Error('Choose the button: "Explore the deal", or "Comment" and one word.');
  return b;
}

/** The open step as the Creative OS reads it (ugc-open's JSON). */
const openData = (input) => ({ property_id: input.propertyId, buyer: { icp_id: input.buyer.icpId, awareness_stage: input.buyer.stage }, kind: input.kind, idea: input.idea, seconds: input.seconds, outfit: input.outfit, button: input.button });

/** Only the person who started it, or an admin, makes its choices (D-035). */
const actProblem = (u, user) => (user.role === "admin" || String(u.requestedBy) === String(user._id) ? null : `This is ${u.requestedByName}'s UGC video: they make its choices.`);

const openSteps = (u, types) => (u.commands ?? []).filter((x) => !x.doneAt && (!types || types.includes(x.type)));
// Steps that run for a while on the server, during which nothing else is sent.
const LONG = ["make", "picture", "furnish", "build", "layers", "music"];
const LONG_WORDS = { make: "The video's parts are being made", picture: "Maya's picture is being drawn", furnish: "The empty rooms are being furnished", build: "The video is being put together", layers: "The layers for Premiere are being made", music: "The music is being put in" };

function notBusy(u) {
  if (u.state === "queued") throw new Error("This UGC video has not started yet. Wait a moment, then click Refresh from server.");
  if (u.state === "writing") throw new Error("Claude is writing the script. Wait for it, then try again.");
  const long = openSteps(u, LONG)[0];
  if (long) throw new Error(`${LONG_WORDS[long.type]}. Wait for it, then try again.`);
}

function inState(u, states, why) {
  notBusy(u);
  if (!states.includes(u.state)) throw new Error(why);
}

const limitOf = (u) => u.limit ?? UGC_LIMIT_USD;
function withinLimit(u, usd, what) {
  const limit = limitOf(u);
  const spent = Number(u.spent) || 0;
  if (spent + usd > limit + 1e-9) throw new Error(`${what} would take this video to $${(spent + usd).toFixed(2)}, over its $${limit} limit ($${spent.toFixed(2)} spent). Ask an admin.`);
}

const linesOf = (u) => u.script?.lines ?? [];
const partOf = (u, ref) => {
  const p = (u.parts ?? []).find((x) => x.ref === String(ref ?? ""));
  if (!p) throw new Error(`${clip(ref, 40) || "That part"} is not a part of this video. Click Refresh from server.`);
  return p;
};

/**
 * The editor's own words for one or more lines, and where a line's cutaway now cuts in. Figures stay tokens like
 * {starting-bid}; the Creative OS refuses a typed figure or one not on the record. Maya's last line is set by the
 * button (D-086).
 */
function linesCommand(u, body) {
  inState(u, ["script"], "The script can be changed before it is approved.");
  const lines = linesOf(u);
  const given = body?.lines && typeof body.lines === "object" && !Array.isArray(body.lines) ? body.lines : null;
  if (!given || !Object.keys(given).length) throw new Error("Change a line, then save.");
  const lastId = lines.at(-1)?.id;
  const out = {};
  for (const [id, e] of Object.entries(given).slice(0, 10)) {
    const line = lines.find((l) => l.id === id);
    if (!line) throw new Error(`There is no line ${clip(id, 16)} in this script. Click Refresh from server.`);
    const w = e && typeof e === "object" ? e.words : e;
    const cut = e && typeof e === "object" ? e.cutaway : undefined;
    const next = {};
    if (w !== undefined) {
      if (id === lastId) throw new Error("Maya's last line is set by the button you chose. Change the button to change it.");
      const t = words(w);
      if (t.length < 2) throw new Error(`${id}: write the line first.`);
      if (t.length > 400) throw new Error(`${id}: keep a line to 400 characters.`);
      if (t !== line.words) next.words = t;
    }
    if (cut !== undefined) {
      if (!line.cutaway) throw new Error(`${id} has no cutaway to move.`);
      const c = words(cut);
      if (!c || c.length > 40) throw new Error(`${id}: name the word the cutaway starts at.`);
      if (c !== line.cutaway.word) next.cutaway = c;
    }
    if (Object.keys(next).length) out[id] = next;
  }
  if (!Object.keys(out).length) throw new Error("Nothing changed. Change a line, then save.");
  return { command: { type: "lines", data: { lines: out } }, state: u.state };
}

function approveScriptCommand(u) {
  inState(u, ["script"], "There is no script waiting for your approval. Click Refresh from server.");
  if ((u.problems ?? []).length) throw new Error(`The script cannot be approved as it stands: ${u.problems[0]}`);
  if (openSteps(u, ["lines"]).length) throw new Error("Your words are still being saved. Wait a moment, then approve.");
  return { command: { type: "approve-script" }, state: u.state };
}

/** Maya's picture in the chosen outfit, on the editor's click at the price shown (her everyday look is free). */
function pictureCommand(u) {
  inState(u, ["storyboard"], "Her picture is made on the storyboard, after the script is approved.");
  const p = partOf(u, "picture");
  if (p.made) throw new Error("Maya's picture is already made.");
  withinLimit(u, Number(p.usd) || 0, "Her picture");
  return { command: { type: "picture" }, state: u.state };
}

/** Furnish the empty rooms not furnished yet, or the ones the editor names again (D-086), at the price shown. */
function furnishCommand(u, body) {
  inState(u, ["storyboard"], "Rooms are furnished on the storyboard, after the script is approved.");
  const rooms = u.rooms ?? [];
  const asked = Array.isArray(body?.images) ? [...new Set(strings(body.images, 10, 50))] : null;
  let todo;
  if (asked && asked.length) {
    todo = asked.map((image) => {
      const r = rooms.find((x) => x.image === image);
      if (!r) throw new Error(`${image} is not one of this video's empty rooms.`);
      if (r.state === "approved") throw new Error(`The ${r.room}'s furnished picture is already on the property.`);
      return r;
    });
  } else todo = rooms.filter((x) => x.state === "found");
  if (!todo.length) throw new Error("There is no empty room left to furnish.");
  const usd = todo.reduce((n, r) => n + (Number((u.parts ?? []).find((p) => p.ref === `room/${r.image}`)?.usd) || 0), 0);
  withinLimit(u, usd, "Furnishing");
  return { command: { type: "furnish", data: asked && asked.length ? { images: todo.map((r) => r.image) } : {} }, state: u.state };
}

/** Use or Don't use for each furnished picture; Use needs the editor's tick that it adds only furniture (D-075). */
function roomsCommand(u, body) {
  inState(u, ["storyboard"], "Furnished pictures are decided on the storyboard.");
  const made = new Set((u.rooms ?? []).filter((r) => r.state === "made").map((r) => r.image));
  const known = new Set((u.rooms ?? []).map((r) => r.image));
  const list = Array.isArray(body?.decisions) ? body.decisions : [];
  if (!list.length) throw new Error("Choose Use or Don't use for each furnished picture.");
  const decisions = list.slice(0, 10).map((d) => {
    const image = clip(d?.image, 50);
    if (!known.has(image)) throw new Error(`${image || "?"} is not one of this video's empty rooms.`);
    const use = d?.use === true;
    if (use && !made.has(image)) throw new Error(`${image} has no furnished picture waiting. Click Furnish first.`);
    if (use && d?.faithful !== true) throw new Error("Tick the box to confirm the furnished picture adds only furniture: the room, its windows, floor and fixtures are as they are.");
    return { image, use, ...(use ? { faithful: true } : {}) };
  });
  return { command: { type: "rooms", data: { decisions } }, state: u.state };
}

function approveStoryboardCommand(u) {
  inState(u, ["storyboard"], "There is no storyboard waiting for your approval. Click Refresh from server.");
  const p = (u.parts ?? []).find((x) => x.ref === "picture");
  if (p && !p.made) throw new Error("Make Maya's picture in the outfit first, so you can see her before anything else is made.");
  const open = (u.rooms ?? []).filter((r) => r.state === "found" || r.state === "made");
  if (open.length) throw new Error(`Furnish the empty ${open.map((r) => r.room).join(" and ")} and decide on ${open.length > 1 ? "each picture" : "the picture"} first.`);
  if (openSteps(u, ["rooms"]).length) throw new Error("Your decision on the rooms is still being saved. Wait a moment, then approve.");
  return { command: { type: "approve-storyboard" }, state: u.state };
}

/** HeyGen as the second choice for one of Maya's lines (Preetham, 2026-11-28), or back to Seedance. */
function engineCommand(u, body) {
  inState(u, ["script", "storyboard", "making", "clips"], "The talk is chosen before the video is put together.");
  const line = linesOf(u).find((l) => l.id === String(body?.line ?? ""));
  if (!line || line.speaker !== "maya") throw new Error(`${clip(body?.line, 16) || "That"} is not one of Maya's lines on camera.`);
  const engine = String(body?.engine ?? "");
  if (!ENGINES.includes(engine)) throw new Error("Choose Seedance or HeyGen.");
  if (engine === "seedance" && line.fixedEngine === "heygen") throw new Error("This line uses the recording Preetham approved by ear, which only HeyGen can lip-sync to. It stays on HeyGen.");
  return { command: { type: "engine", data: { line: line.id, engine } }, state: u.state };
}

/** Make: every part not made yet, at the price shown, within the limit; only on the editor's click. */
function makeCommand(u, body) {
  inState(u, ["making", "clips"], "The video is made after its storyboard is approved.");
  const left = Number(u.price?.left) || 0;
  if (!(u.parts ?? []).some((p) => !p.made)) throw new Error("Every part is already made.");
  // The page sends the price it showed: a price that changed since is shown again before anything is paid for.
  if (body?.price !== undefined && Math.abs(Number(body.price) - left) > 0.005) throw new Error(`The price changed to $${left.toFixed(2)}. Click Refresh from server, check it, then click Make.`);
  withinLimit(u, left, "Making this");
  return { command: { type: "make", data: { price: left } }, state: u.state };
}

/** Gate B: the editor's decision on one new clip; a drone rise is a close-match decision (D-020); a reject says why. */
function clipCommand(u, body) {
  inState(u, ["clips", "review"], "Clips are decided once they are made.");
  const p = partOf(u, body?.ref);
  if (!p.gate) throw new Error(`${p.ref} is not a new clip of this video.`);
  if (!p.made) throw new Error(`${p.ref} has not been made yet.`);
  const decision = String(body?.decision ?? "");
  if (!["approve", "reject"].includes(decision)) throw new Error("Choose Approve or Send back.");
  const w = String(body?.words ?? "").trim().slice(0, 1000);
  if (decision === "reject" && !w) throw new Error("Say in a few words what is wrong with it, so it can be made again the right way.");
  if (openSteps(u, ["clip"]).some((s) => s.data?.ref === p.ref)) throw new Error(`Your decision on ${p.ref} is still being saved. Wait a moment.`);
  return { command: { type: "clip", data: { ref: p.ref, decision, ...(w ? { words: w } : {}) } }, state: u.state };
}

/** A sent-back talk made again on the next Make; a property shot is changed in the script instead. */
function remakeCommand(u, body) {
  inState(u, ["clips", "review"], "Clips are made again once they are made.");
  const p = partOf(u, body?.ref);
  if (!p.gate || !p.made) throw new Error(`${p.ref} is not a made clip of this video.`);
  if (p.decision?.state !== "rejected") throw new Error(`Send ${p.ref} back first, in your words, before it is made again.`);
  if (p.kind === "shot") throw new Error("A property shot is made again by changing it: choose another photo or camera move with Change this shot.");
  return { command: { type: "remake", data: { ref: p.ref } }, state: u.state };
}

const MOVES = ["dolly-in", "dolly-out", "push", "drone-rise"];

/**
 * "Change this shot": a property shot the editor sent back gets another photo and camera move (Adarsh Raut,
 * 2026-11-28, after a drone rise gave the El Paso house a roof it does not have). The next Make makes only it.
 */
function shotCommand(u, body) {
  inState(u, ["clips", "review"], "A shot is changed once the clips are made.");
  const p = partOf(u, body?.ref);
  if (p.kind !== "shot") throw new Error(`${p.ref} is not a property shot. Only a property shot is changed this way.`);
  if (p.decision?.state !== "rejected") throw new Error(`Send ${p.ref} back first, in your words, before you change it.`);
  if (openSteps(u, ["shot"]).some((s) => s.data?.ref === p.ref)) throw new Error(`${p.ref} is already being changed. Wait for it.`);
  const photo = String(body?.photo ?? "");
  if (!(u.photoChoices ?? []).some((x) => x.id === photo)) throw new Error("Choose one of the property's photos shown.");
  const move = String(body?.move ?? "");
  if (!MOVES.includes(move)) throw new Error("Choose a camera move: dolly in, dolly out, slow push or drone rise.");
  return { command: { type: "shot", data: { ref: p.ref, photo, move } }, state: u.state };
}

/** The cut, once every part is made and every new clip approved. */
function buildCommand(u) {
  inState(u, ["clips", "review"], "The video is put together after its parts are made.");
  const parts = u.parts ?? [];
  const missing = parts.filter((p) => !p.made);
  if (missing.length) throw new Error(`Not made yet: ${missing.map((p) => p.what).join("; ")}. Click Make first.`);
  const waiting = parts.filter((p) => p.gate && p.decision?.state !== "approved");
  if (waiting.length) throw new Error(`Approve every new clip first: ${waiting.map((p) => p.what).join("; ")}.`);
  return { command: { type: "build" }, state: u.state };
}

/** The cut in layers for Premiere (D-050 for UGC): free, from the last build; the video stays where it is. */
function layersCommand(u) {
  inState(u, ["review"], "Layers come from a video that has been put together. Put it together first.");
  if (!u.cut) throw new Error("Layers come from a video that has been put together. Click Refresh from server.");
  return { command: { type: "layers" }, state: u.state };
}

/**
 * The editor's music (Preetham, 2026-12-03, item 5: music for UGC videos too, as a Studio video's D-051): a library
 * track at a volume and start point, or none. Free; a video already put together is put together again with it.
 */
function musicCommand(u, body) {
  inState(u, ["script", "storyboard", "making", "clips", "review"], "Music is chosen once the script is written, and before the video is decided.");
  if (u.decision?.state === "approved" || u.decision?.state === "rejected") throw new Error(`This video is already ${u.decision.state}, so its music stays as it is.`);
  const tracks = u.music?.tracks ?? [];
  const track = body?.track ? String(body.track) : null;
  const t = track ? tracks.find((x) => x.id === track) : null;
  if (track && !t) throw new Error(`"${clip(track, 80)}" is not a track in the music library. Click Refresh from server and choose again.`);
  const volume = track ? Number(body?.volume ?? 0.16) : null;
  if (track && (!Number.isFinite(volume) || volume < 0.02 || volume > 0.5)) throw new Error("The music's volume is between 2% and 50% of the voice.");
  const start = track ? Math.round(Math.max(0, Number(body?.start ?? 0) || 0) * 10) / 10 : 0;
  if (t && start > 0 && t.seconds > 0 && start > t.seconds - 3) throw new Error(`This track is ${Math.round(t.seconds)} s long: start the music before ${Math.max(0, Math.floor(t.seconds - 3))} s.`);
  const now = u.music ?? {};
  if (track === (now.track ?? null) && (!track || (Math.abs(volume - (now.volume ?? 0)) < 0.005 && Math.abs(start - (now.start ?? 0)) < 0.05))) throw new Error("That is the music the video has now.");
  return { command: { type: "music", data: { track, ...(track ? { volume: Math.round(volume * 100) / 100, start } : {}) } }, state: u.state };
}

/** The editor's decision on the cut, in their words: approve, ask for changes (back to the script), or reject. */
function cutCommand(u, body) {
  inState(u, ["review"], "There is no video waiting for your decision.");
  if (!u.cut) throw new Error("There is no video waiting for your decision. Click Refresh from server.");
  if (u.decision?.state === "approved" || u.decision?.state === "rejected") throw new Error(`This video is already ${u.decision.state}, which is final. Start a new UGC video instead.`);
  const decision = String(body?.decision ?? "");
  if (!["approve", "revise", "reject"].includes(decision)) throw new Error("Choose Approve, Ask for changes or Reject.");
  const w = String(body?.words ?? "").trim().slice(0, 1500);
  if (decision !== "approve" && !w) throw new Error("Say in a few words what should change.");
  return { command: { type: "cut", data: { decision, ...(w ? { words: w } : {}) } }, state: u.state };
}

/** D-056: the editor says what each unchecked photo of the property is. */
function photosCommand(u, body) {
  notBusy(u);
  const open = new Set((u.unchecked ?? []).map((p) => p.id));
  if (!open.size) throw new Error("This property's photos have all been checked. Click Refresh from server.");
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
  return { command: { type: "photos", data: { photos } }, state: u.state };
}

/** D-058: the editor confirms the property's new price exactly as they were shown it. */
function priceCommand(u, body) {
  notBusy(u);
  const waiting = u.priceChange ?? [];
  if (!waiting.length) throw new Error("There is no price change waiting to be confirmed. Click Refresh from server.");
  const list = Array.isArray(body?.expected) ? body.expected : [];
  const same = list.length === waiting.length && waiting.every((w) => list.some((e) => String(e?.factId ?? "") === w.factId && String(e?.to ?? "") === w.to));
  if (!same) throw new Error("The new numbers on this page are out of date. Click Refresh from server, check them, then confirm.");
  return { command: { type: "price", data: { changes: waiting.map((w) => ({ fact_id: w.factId, to: w.to })) } }, state: u.state };
}

/**
 * Try again on a stopped video. It carries the start's own details, so a video the server refused to open (a property
 * not available yet) is opened then; a script that failed its checks is written again.
 */
function retryCommand(u) {
  if (u.state !== "failed") throw new Error("Only a stopped UGC video can be tried again.");
  if (openSteps(u, ["retry"]).length) throw new Error("It is already being tried again. Wait for it.");
  const open = (u.commands ?? []).find((x) => x.type === "open")?.data;
  return { command: { type: "retry", ...(open ? { data: { open } } : {}) }, state: u.state };
}

const viewCommand = (u) => ({ command: { type: "view" }, state: u.state });

const cleanShot = (s) => {
  if (s?.reuse) return /^[0-9a-f]{16,40}$/.test(String(s.reuse)) ? { reuse: String(s.reuse) } : null;
  if (!IMAGE_ID.test(String(s?.photo ?? ""))) return null;
  return { photo: String(s.photo), move: clip(s.move, 20), ...(s.room ? { room: clip(s.room, 32) } : {}) };
};

/** One of the server's updates, kept to what the page needs. Keys and paths on the server never reach a browser. */
function cleanUgcUpdate(x) {
  const ugcId = String(x?.ugcId ?? "");
  if (!UGC_ID.test(ugcId)) throw new Error(`"${clip(ugcId, 40)}" is not a UGC id.`);
  if (!STATES.includes(x?.state)) throw new Error(`"${clip(x?.state, 20)}" is an unknown state.`);
  const has = (k) => x[k] !== undefined && x[k] !== null;
  const f = { state: x.state, error: x.error ? clip(x.error, 4000) : null };
  if (has("name")) f.name = /^[A-Z0-9]{2,16}-UGC\d{2}$/.test(String(x.name)) ? String(x.name) : null;
  if (has("notice")) f.notice = clip(x.notice, 2000);
  if (Array.isArray(x.notes)) f.notes = strings(x.notes, 10, 600);
  if (x.script === null) f.script = null;
  else if (x.script && typeof x.script === "object")
    f.script = {
      summary: x.script.summary ? clip(x.script.summary, 400) : null,
      button: clip(x.script.button, 40),
      lines: (Array.isArray(x.script.lines) ? x.script.lines : []).slice(0, 10).map((l) => ({
        id: LINE_ID.test(String(l?.id ?? "")) ? String(l.id) : "line",
        speaker: l?.speaker === "voiceover" ? "voiceover" : "maya",
        words: clip(l?.words, 600),
        spoken: l?.spoken ? clip(l.spoken, 600) : null,
        fixedEngine: l?.fixedEngine === "heygen" ? "heygen" : null,
        cutaway: l?.cutaway ? { word: clip(l.cutaway.word, 40), shot: cleanShot(l.cutaway.shot) } : null,
        shots: (Array.isArray(l?.shots) ? l.shots : []).slice(0, 8).map(cleanShot).filter(Boolean),
      })),
    };
  if (Array.isArray(x.problems)) f.problems = strings(x.problems, 20, 600);
  if (Array.isArray(x.edits)) f.edits = x.edits.slice(-40).map((e) => ({ line: clip(e?.line, 16), from: clip(e?.from, 600), to: clip(e?.to, 600), by: clip(e?.by, 80), at: clip(e?.at, 40) }));
  if (x.scriptApproved !== undefined) f.scriptApproved = stampOrNull(x.scriptApproved);
  if (x.storyboardApproved !== undefined) f.storyboardApproved = stampOrNull(x.storyboardApproved);
  if (x.engines && typeof x.engines === "object") f.engines = Object.fromEntries(Object.entries(x.engines).slice(0, 10).filter(([k, v]) => LINE_ID.test(k) && ENGINES.includes(v)));
  if (Array.isArray(x.parts))
    f.parts = x.parts.slice(0, 60).map((p) => ({
      ref: PART_REF.test(String(p?.ref ?? "")) ? String(p.ref) : "unknown",
      what: clip(p?.what, 200),
      kind: PART_KINDS.includes(p?.kind) ? p.kind : "shot",
      made: p?.made === true,
      usd: Number(p?.usd) || 0,
      gate: p?.gate === true,
      invents: p?.invents === true,
      slot: slotOrNull(p?.slot),
      decision: p?.decision ? { state: p.decision.state === "approved" ? "approved" : "rejected", by: clip(p.decision.by, 80), at: clip(p.decision.at, 40), words: p.decision.words ? clip(p.decision.words, 1000) : null } : null,
    }));
  if (Array.isArray(x.failed)) f.failed = x.failed.slice(0, 40).map((p) => ({ ref: clip(p?.ref, 40), why: clip(p?.why, 600) }));
  if (Array.isArray(x.rooms))
    f.rooms = x.rooms.slice(0, 10).map((r) => ({ image: clip(r?.image, 50), room: clip(r?.room, 32), state: ["found", "made", "approved", "declined"].includes(r?.state) ? r.state : "found", slot: slotOrNull(r?.slot), by: r?.by ? clip(r.by, 80) : null, at: r?.at ? clip(r.at, 40) : null }));
  if (x.cut === null) f.cut = null;
  else if (x.cut && typeof x.cut === "object") f.cut = { seconds: Number(x.cut.seconds) || 0, builtAt: clip(x.cut.builtAt, 40), by: clip(x.cut.by, 80) };
  if (x.layers === null) f.layers = null;
  else if (x.layers && typeof x.layers === "object") f.layers = { bytes: Number(x.layers.bytes) || 0, files: Number(x.layers.files) || 0, cutAt: clip(x.layers.cutAt, 40), by: clip(x.layers.by, 80) };
  if (x.music === null) f.music = null;
  else if (x.music && typeof x.music === "object") f.music = cleanMusic(x.music);
  if (x.decision === null) f.decision = null;
  else if (x.decision && typeof x.decision === "object") f.decision = { state: ["approved", "revise", "rejected"].includes(x.decision.state) ? x.decision.state : "revise", by: clip(x.decision.by, 80), at: clip(x.decision.at, 40), words: x.decision.words ? clip(x.decision.words, 1500) : null };
  if (has("scriptSeconds")) f.scriptSeconds = Number(x.scriptSeconds) || 0;
  if (x.price === null) f.price = null;
  else if (x.price && typeof x.price === "object") f.price = { left: Number(x.price.left) || 0, spent: Number(x.price.spent) || 0, limit: Number(x.price.limit) || UGC_LIMIT_USD };
  if (has("spent")) f.spent = Number(x.spent) || 0;
  if (has("limit")) f.limit = Number(x.limit) || UGC_LIMIT_USD;
  if (Array.isArray(x.photoChoices)) f.photoChoices = x.photoChoices.slice(0, 40).map((p) => ({ id: clip(p?.id, 40), slot: slotOrNull(p?.slot) }));
  if (Array.isArray(x.unchecked)) f.unchecked = x.unchecked.slice(0, 60).map((p) => ({ id: clip(p?.id, 40), slot: slotOrNull(p?.slot) }));
  if (has("usablePhotos")) f.usablePhotos = Number(x.usablePhotos) || 0;
  if (Array.isArray(x.priceChange)) f.priceChange = x.priceChange.slice(0, 10).map((p) => ({ label: clip(p?.label, 80), factId: clip(p?.factId, 80), from: clip(p?.from, 80), to: clip(p?.to, 80) }));
  if (x.buyer && typeof x.buyer === "object") f.buyer = { icpId: clip(x.buyer.icpId, 40), stage: clip(x.buyer.stage, 40), label: clip(x.buyer.label, 120) };
  return { ugcId, fields: f };
}

function cleanUgcUpdates(list) {
  if (list === undefined || list === null) return [];
  if (!Array.isArray(list) || list.length > 200) throw new Error("Send the updates as a list.");
  return list.map(cleanUgcUpdate);
}

function cleanUgcSlot(slot) {
  const s = String(slot ?? "");
  if (!SLOT.test(s)) throw new Error(`"${clip(s, 100)}" is not a file slot.`);
  return s;
}

module.exports = {
  UGC_LIMIT_USD,
  OUTFITS,
  LENGTHS,
  EXPLORE,
  partSlot,
  cleanUgcStart,
  openData,
  actProblem,
  linesCommand,
  approveScriptCommand,
  pictureCommand,
  furnishCommand,
  roomsCommand,
  approveStoryboardCommand,
  engineCommand,
  makeCommand,
  clipCommand,
  remakeCommand,
  shotCommand,
  buildCommand,
  layersCommand,
  musicCommand,
  cutCommand,
  photosCommand,
  priceCommand,
  retryCommand,
  viewCommand,
  cleanUgcUpdate,
  cleanUgcUpdates,
  cleanUgcSlot,
};
