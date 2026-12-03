const test = require("node:test");
const assert = require("node:assert/strict");
const s = require("./ugcService");

// UGC videos made in the Studio: an editor's click as a step for the Creative OS, and the server's updates.
const lines = [
  { id: "hook", speaker: "maya", words: "About {gap-pct} under value." },
  { id: "explain", speaker: "voiceover", words: "Starting at {starting-bid}.", shots: [{ photo: "img-01", move: "dolly-in" }] },
  { id: "end", speaker: "maya", words: "Explore the deal now on Vihara's website.", fixedEngine: "heygen", cutaway: null },
];
const part = (ref, over = {}) => ({ ref, what: ref, kind: "talk", made: true, usd: 1, gate: true, invents: false, decision: null, ...over });
const ugc = (over = {}) => ({ state: "script", requestedBy: "u1", requestedByName: "Preetham", script: { lines, button: "Explore the deal" }, problems: [], rooms: [], parts: [], spent: 0, limit: 15, commands: [], ...over });

test("a start names the property, the buyer, the kind, the length, the outfit and the button", () => {
  const start = s.cleanUgcStart({ propertyId: "8206-loma-vista-pl", buyer: { icpId: "fix_and_flip" }, kind: "maya-explains", seconds: 20, outfit: "everyday", button: "explore" });
  assert.deepEqual(start, { propertyId: "8206-loma-vista-pl", buyer: { icpId: "fix_and_flip", stage: "solution_aware", label: "Fix and Flippers/Uppers" }, kind: "maya-explains", idea: null, seconds: 20, outfit: null, button: "Explore the deal" });
  assert.equal(s.cleanUgcStart({ propertyId: "a-b", buyer: { icpId: "fix_and_flip" }, kind: "idea", idea: " Rent day ", seconds: 15, outfit: "professional-navy-dress", button: "comment", commentWord: "ElPaso" }).button, "Comment ElPaso");
  assert.throws(() => s.cleanUgcStart({ propertyId: "a-b", buyer: { icpId: "fix_and_flip" }, kind: "idea", seconds: 15 }), /Type your idea/);
  assert.throws(() => s.cleanUgcStart({ propertyId: "a-b", buyer: { icpId: "fix_and_flip" }, kind: "maya-explains", seconds: 25 }), /Choose a length/);
  assert.throws(() => s.cleanUgcStart({ propertyId: "a-b", buyer: { icpId: "fix_and_flip" }, kind: "maya-explains", seconds: 20, outfit: "ballgown" }), /Maya's outfits/);
  assert.throws(() => s.cleanUgcStart({ propertyId: "a-b", buyer: { icpId: "fix_and_flip" }, kind: "maya-explains", seconds: 20, button: "comment", commentWord: "El Paso" }), /one word/);
  assert.throws(() => s.cleanUgcStart({ propertyId: "a-b", buyer: { icpId: "fix_and_flip" }, kind: "maya-explains", seconds: 20, button: "Register to Bid" }), /Choose the button/);
  assert.throws(() => s.cleanUgcStart({ propertyId: "a-b", buyer: { icpId: "astronaut" }, kind: "maya-explains", seconds: 20 }), /this UGC video is for/);
  assert.deepEqual(s.openData(start), { property_id: "8206-loma-vista-pl", buyer: { icp_id: "fix_and_flip", awareness_stage: "solution_aware" }, kind: "maya-explains", idea: null, seconds: 20, outfit: null, button: "Explore the deal" });
});

test("only the person who started it, or an admin, makes its choices", () => {
  assert.equal(s.actProblem(ugc(), { _id: "u1", role: "editor" }), null);
  assert.equal(s.actProblem(ugc(), { _id: "u9", role: "admin" }), null);
  assert.match(s.actProblem(ugc(), { _id: "u2", role: "editor" }), /Preetham's UGC video/);
});

test("the editor's words change lines but never the last line, and only before the script is approved", () => {
  assert.deepEqual(s.linesCommand(ugc(), { lines: { hook: "  About {gap-pct}   below value. " } }).command, { type: "lines", data: { lines: { hook: { words: "About {gap-pct} below value." } } } });
  assert.throws(() => s.linesCommand(ugc(), { lines: { end: "Bye" } }), /set by the button/);
  assert.throws(() => s.linesCommand(ugc(), { lines: { nope: "x y" } }), /no line nope/);
  assert.throws(() => s.linesCommand(ugc(), { lines: { hook: { cutaway: "under" } } }), /no cutaway to move/);
  assert.throws(() => s.linesCommand(ugc(), { lines: { hook: "About {gap-pct} under value." } }), /Nothing changed/);
  assert.throws(() => s.linesCommand(ugc({ state: "storyboard" }), { lines: { hook: "x y" } }), /before it is approved/);
  assert.throws(() => s.linesCommand(ugc({ state: "writing" }), { lines: { hook: "x y" } }), /Claude is writing/);
  assert.throws(() => s.approveScriptCommand(ugc({ problems: ["hook: types a figure"] })), /cannot be approved.*types a figure/);
  assert.throws(() => s.approveScriptCommand(ugc({ commands: [{ type: "lines", doneAt: null }] })), /still being saved/);
  assert.deepEqual(s.approveScriptCommand(ugc()).command, { type: "approve-script" });
});

test("the storyboard: her picture and the rooms are paid on a click within the limit, then approved", () => {
  const board = (over = {}) => ugc({ state: "storyboard", parts: [part("picture", { kind: "picture", made: false, usd: 0.11, gate: false }), part("room/img-04", { kind: "room", made: false, usd: 0.08, gate: false })], rooms: [{ image: "img-04", room: "living room", state: "found" }], ...over });
  assert.deepEqual(s.pictureCommand(board()).command, { type: "picture" });
  assert.throws(() => s.pictureCommand(board({ spent: 14.95 })), /over its \$15 limit/);
  assert.throws(() => s.pictureCommand(board({ commands: [{ type: "picture", doneAt: null }] })), /being drawn/);
  assert.deepEqual(s.furnishCommand(board()).command, { type: "furnish", data: {} });
  assert.deepEqual(s.furnishCommand(board(), { images: ["img-04"] }).command, { type: "furnish", data: { images: ["img-04"] } });
  assert.throws(() => s.furnishCommand(board({ rooms: [{ image: "img-04", room: "living room", state: "approved" }] })), /no empty room left/);
  assert.throws(() => s.approveStoryboardCommand(board()), /Make Maya's picture/);
  const made = board({ parts: [part("picture", { kind: "picture", gate: false })], rooms: [{ image: "img-04", room: "living room", state: "made" }] });
  assert.throws(() => s.approveStoryboardCommand(made), /Furnish the empty living room/);
  assert.throws(() => s.roomsCommand(made, { decisions: [{ image: "img-04", use: true }] }), /Tick the box/);
  assert.deepEqual(s.roomsCommand(made, { decisions: [{ image: "img-04", use: true, faithful: true }] }).command.data, { decisions: [{ image: "img-04", use: true, faithful: true }] });
  assert.deepEqual(s.roomsCommand(made, { decisions: [{ image: "img-04", use: false }] }).command.data, { decisions: [{ image: "img-04", use: false }] });
  assert.equal(s.approveStoryboardCommand(board({ parts: [part("picture", { kind: "picture", gate: false })], rooms: [{ image: "img-04", room: "living room", state: "declined" }] })).command.type, "approve-storyboard");
});

test("HeyGen is the second choice for one of Maya's lines; the approved end line stays on HeyGen", () => {
  assert.deepEqual(s.engineCommand(ugc(), { line: "hook", engine: "heygen" }).command, { type: "engine", data: { line: "hook", engine: "heygen" } });
  assert.throws(() => s.engineCommand(ugc(), { line: "explain", engine: "heygen" }), /not one of Maya's lines/);
  assert.throws(() => s.engineCommand(ugc(), { line: "end", engine: "seedance" }), /stays on HeyGen/);
  assert.throws(() => s.engineCommand(ugc(), { line: "hook", engine: "sora" }), /Seedance or HeyGen/);
});

test("Make runs at the price the page showed, within the limit", () => {
  const ready = (over = {}) => ugc({ state: "making", parts: [part("hook/talk", { made: false, usd: 2 })], price: { left: 2, spent: 0, limit: 15 }, ...over });
  assert.deepEqual(s.makeCommand(ready(), { price: 2 }).command, { type: "make", data: { price: 2 } });
  assert.throws(() => s.makeCommand(ready(), { price: 1.5 }), /price changed to \$2.00/);
  assert.throws(() => s.makeCommand(ready({ spent: 14 }), { price: 2 }), /over its \$15 limit/);
  assert.throws(() => s.makeCommand(ready({ parts: [part("hook/talk")] }), {}), /already made/);
  assert.throws(() => s.makeCommand(ready({ state: "storyboard" }), { price: 2 }), /after its storyboard is approved/);
  assert.throws(() => s.makeCommand(ready({ commands: [{ type: "make", doneAt: null }] }), { price: 2 }), /being made/);
});

test("Gate B: each new clip is approved or sent back in the editor's words; only a talk is made again", () => {
  const c = (over = {}) => ugc({ state: "clips", parts: [part("hook/talk"), part("explain/s1", { kind: "shot", invents: true, decision: { state: "rejected" } }), part("explain/voice", { kind: "voice", gate: false })], ...over });
  assert.deepEqual(s.clipCommand(c(), { ref: "hook/talk", decision: "approve" }).command, { type: "clip", data: { ref: "hook/talk", decision: "approve" } });
  assert.throws(() => s.clipCommand(c(), { ref: "hook/talk", decision: "reject" }), /Say in a few words/);
  assert.throws(() => s.clipCommand(c(), { ref: "explain/voice", decision: "approve" }), /not a new clip/);
  assert.throws(() => s.clipCommand(c({ commands: [{ type: "clip", doneAt: null, data: { ref: "hook/talk" } }] }), { ref: "hook/talk", decision: "approve" }), /still being saved/);
  assert.throws(() => s.remakeCommand(c(), { ref: "hook/talk" }), /Send hook\/talk back first/);
  assert.throws(() => s.remakeCommand(c(), { ref: "explain/s1" }), /Change this shot/);
  assert.deepEqual(s.remakeCommand(c({ parts: [part("hook/talk", { decision: { state: "rejected" } })] }), { ref: "hook/talk" }).command, { type: "remake", data: { ref: "hook/talk" } });
  assert.throws(() => s.buildCommand(c()), /Approve every new clip first/);
  assert.throws(() => s.buildCommand(c({ parts: [part("hook/talk", { made: false })] })), /Not made yet/);
  assert.deepEqual(s.buildCommand(c({ parts: [part("hook/talk", { decision: { state: "approved" } })] })).command, { type: "build" });
});

test("Change this shot: a sent-back property shot gets another photo and move from those shown", () => {
  const c = (over = {}) => ugc({ state: "clips", photoChoices: [{ id: "img-01" }, { id: "img-03" }], parts: [part("explain/s1", { kind: "shot", invents: true, decision: { state: "rejected" } }), part("hook/talk", { decision: { state: "rejected" } }), part("tour/s1", { kind: "shot" })], ...over });
  assert.deepEqual(s.shotCommand(c(), { ref: "explain/s1", photo: "img-01", move: "dolly-in" }).command, { type: "shot", data: { ref: "explain/s1", photo: "img-01", move: "dolly-in" } });
  assert.throws(() => s.shotCommand(c(), { ref: "tour/s1", photo: "img-01", move: "push" }), /Send tour\/s1 back first/);
  assert.throws(() => s.shotCommand(c(), { ref: "hook/talk", photo: "img-01", move: "push" }), /not a property shot/);
  assert.throws(() => s.shotCommand(c(), { ref: "explain/s1", photo: "img-99", move: "push" }), /photos shown/);
  assert.throws(() => s.shotCommand(c(), { ref: "explain/s1", photo: "img-01", move: "zoom" }), /camera move/);
  assert.throws(() => s.shotCommand(c({ commands: [{ type: "shot", doneAt: null, data: { ref: "explain/s1" } }] }), { ref: "explain/s1", photo: "img-01", move: "push" }), /already being changed/);
  assert.deepEqual(s.cleanUgcUpdate({ ugcId: "1795000000.000001", state: "clips", photoChoices: [{ id: "img-01", slot: "photo-img-01", file: "/srv/x" }] }).fields.photoChoices, [{ id: "img-01", slot: "photo-img-01" }]);
});

test("layers for Premiere come from a cut that exists, one request at a time", () => {
  const r = (over = {}) => ugc({ state: "review", cut: { seconds: 18 }, ...over });
  assert.deepEqual(s.layersCommand(r()).command, { type: "layers" });
  assert.throws(() => s.layersCommand(r({ state: "clips" })), /put together/);
  assert.throws(() => s.layersCommand(r({ cut: null })), /put together/);
  assert.throws(() => s.layersCommand(r({ commands: [{ type: "layers", doneAt: null }] })), /layers for Premiere are being made/);
  assert.equal(s.cleanUgcSlot("layers"), "layers");
  assert.deepEqual(s.cleanUgcUpdate({ ugcId: "1795000000.000001", state: "review", layers: { bytes: 3, files: 9, cutAt: "t1", by: "Adarsh", file: "/srv/x.zip" } }).fields.layers, { bytes: 3, files: 9, cutAt: "t1", by: "Adarsh" });
});

// Preetham, 2026-12-03 (item 5): music for UGC videos too, with a start point, as a Studio video's D-051.
test("music is a library track at a volume and start point, or none, until the video is decided", () => {
  const tracks = [{ id: "placeholder-pad", title: "Pad", moods: ["warm"], seconds: 60, cleared: false, slot: "music-placeholder-pad" }];
  const r = (over = {}) => ugc({ state: "review", cut: { seconds: 18 }, music: { track: null, volume: null, start: 0, tracks }, ...over });
  assert.deepEqual(s.musicCommand(r(), { track: "placeholder-pad", volume: 0.2, start: 12.34 }), { command: { type: "music", data: { track: "placeholder-pad", volume: 0.2, start: 12.3 } }, state: "review" });
  assert.deepEqual(s.musicCommand(r({ state: "script" }), { track: "placeholder-pad" }).command.data, { track: "placeholder-pad", volume: 0.16, start: 0 });
  assert.deepEqual(s.musicCommand(r({ music: { track: "placeholder-pad", volume: 0.16, start: 0, tracks } }), { track: null }).command.data, { track: null });
  assert.throws(() => s.musicCommand(r(), { track: "hit-song" }), /not a track/);
  assert.throws(() => s.musicCommand(r(), { track: "placeholder-pad", volume: 0.9 }), /volume/);
  assert.throws(() => s.musicCommand(r(), { track: "placeholder-pad", start: 58 }), /start the music before 57 s/);
  assert.throws(() => s.musicCommand(r(), { track: null }), /music the video has now/);
  assert.throws(() => s.musicCommand(r({ state: "writing" }), { track: "placeholder-pad" }), /writing the script/);
  assert.throws(() => s.musicCommand(r({ decision: { state: "approved" } }), { track: "placeholder-pad" }), /already approved/);
  assert.throws(() => s.musicCommand(r({ commands: [{ type: "music", doneAt: null }] }), { track: "placeholder-pad" }), /music is being put in/);
  assert.equal(s.cleanUgcSlot("music-placeholder-pad"), "music-placeholder-pad");
  assert.deepEqual(s.cleanUgcUpdate({ ugcId: "1795000000.000001", state: "review", music: { track: "placeholder-pad", volume: 0.2, start: 12, tracks: [{ ...tracks[0], file: "/srv/pad.mp3" }] } }).fields.music, { track: "placeholder-pad", volume: 0.2, start: 12, tracks });
});

test("the cut is approved, sent back with words, or rejected; a final decision stays", () => {
  const r = (over = {}) => ugc({ state: "review", cut: { seconds: 19.8 }, ...over });
  assert.deepEqual(s.cutCommand(r(), { decision: "approve" }).command, { type: "cut", data: { decision: "approve" } });
  assert.deepEqual(s.cutCommand(r(), { decision: "revise", words: " Slower hook " }).command, { type: "cut", data: { decision: "revise", words: "Slower hook" } });
  assert.throws(() => s.cutCommand(r(), { decision: "reject" }), /what should change/);
  assert.throws(() => s.cutCommand(r({ decision: { state: "approved" } }), { decision: "reject", words: "x" }), /already approved/);
  assert.throws(() => s.cutCommand(r({ cut: null }), { decision: "approve" }), /no video waiting/);
});

test("photos, a new price and Try again", () => {
  const w = ugc({ state: "waiting", unchecked: [{ id: "img-13" }], priceChange: [{ factId: "starting-bid-2", to: "$95,000" }] });
  assert.deepEqual(s.photosCommand(w, { photos: [{ id: "img-13", choice: "original" }] }).command.data, { photos: [{ id: "img-13", choice: "original" }] });
  assert.throws(() => s.photosCommand(w, { photos: [{ id: "img-13", choice: "enhanced" }] }), /what was changed/);
  assert.deepEqual(s.priceCommand(w, { expected: [{ factId: "starting-bid-2", to: "$95,000" }] }).command.data, { changes: [{ fact_id: "starting-bid-2", to: "$95,000" }] });
  assert.throws(() => s.priceCommand(w, { expected: [] }), /out of date/);
  assert.throws(() => s.retryCommand(w), /Only a stopped/);
  const open = { property_id: "a-b", kind: "maya-explains" };
  assert.deepEqual(s.retryCommand(ugc({ state: "failed", commands: [{ type: "open", data: open, doneAt: new Date() }] })).command, { type: "retry", data: { open } });
  assert.throws(() => s.retryCommand(ugc({ state: "failed", commands: [{ type: "retry", doneAt: null }] })), /already being tried/);
});

test("an update is kept to what the page needs, and refused when it cannot be read", () => {
  const { ugcId, fields } = s.cleanUgcUpdate({
    ugcId: "1795000000.000001",
    state: "clips",
    name: "LP8206-UGC01",
    script: { button: "Explore the deal", lines: [{ id: "hook", speaker: "maya", words: "W", cutaway: { word: "under", shot: { photo: "img-01", move: "drone-rise", file: "/srv/x.mp4" } } }], secret: 1 },
    parts: [{ ref: "hook/talk", what: "hook: Maya says it", kind: "talk", made: true, usd: "2.1", gate: true, slot: "part-hook-talk", file: "/srv/output/x.mp4", key: "seedance:hook" }, { ref: "../../x", slot: "../x" }],
    rooms: [{ image: "img-04", room: "living room", state: "made", slot: "room-img-04", file: "/srv/y.png" }],
    price: { left: 0, spent: 4.6, limit: 15 },
    engines: { hook: "heygen", bad: "sora", "../x": "heygen" },
  });
  assert.equal(ugcId, "1795000000.000001");
  assert.equal(fields.name, "LP8206-UGC01");
  assert.equal("secret" in fields.script, false);
  assert.deepEqual(fields.script.lines[0].cutaway, { word: "under", shot: { photo: "img-01", move: "drone-rise" } });
  assert.equal("file" in fields.parts[0] || "key" in fields.parts[0], false);
  assert.equal(fields.parts[0].usd, 2.1);
  assert.deepEqual([fields.parts[1].ref, fields.parts[1].slot], ["unknown", null]);
  assert.equal("file" in fields.rooms[0], false);
  assert.deepEqual(fields.engines, { hook: "heygen" });
  assert.throws(() => s.cleanUgcUpdate({ ugcId: "../x", state: "clips" }), /not a UGC id/);
  assert.throws(() => s.cleanUgcUpdate({ ugcId: "1795000000.1", state: "live" }), /unknown state/);
  assert.deepEqual(s.cleanUgcUpdates(undefined), []);
  assert.equal(s.partSlot("hook/talk"), "part-hook-talk");
  assert.equal(s.cleanUgcSlot("part-hook-talk"), "part-hook-talk");
  assert.throws(() => s.cleanUgcSlot("../cut"), /not a file slot/);
});
