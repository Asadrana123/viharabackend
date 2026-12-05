// Dinesh, 2026-11-12: what Maya does in a scene, chosen on the storyboard, and the timing on the timeline.
const test = require("node:test");
const assert = require("node:assert/strict");
const { cleanUpdate, cleanChats, mayaCommand, musicCommand, timelineCommand, cleanMaya, cleanTimeline, cleanSlot } = require("./runService");
const { cleanCut } = require("./cutStorage");

const run = (over = {}) => ({ runId: "1793500000.000001", state: "storyboard", spent: 0, ...over });
const maya = { choice: "to-camera", pose: null, gesture: null, energy: "normal", options: [{ id: "to-camera", label: "Speaks to camera", action: "talk", usd: 0 }, { id: "walks-in", label: "Walks toward the camera", action: "walk", usd: 0.42 }] };
const frames = [{ ref: "hook/still", beat: "hook", kind: "presenter", maya }, { ref: "b2/s1", beat: "b2", kind: "photo", maya: null }];

test("Maya's action is one the scene offers, or the editor's own, within the limit", () => {
  const r = run({ frames });
  assert.deepEqual(mayaCommand(r, { beat: "hook", id: "walks-in" }), { command: { type: "maya", choice: "hook", data: { id: "walks-in" } }, state: "updating" });
  assert.deepEqual(mayaCommand(r, { beat: "hook", id: "own", pose: " sitting on the steps ", energy: "lively" }).command.data, { id: "own", pose: "sitting on the steps", energy: "lively" });
  assert.throws(() => mayaCommand(r, { beat: "hook", id: "dance" }), /from the list/);
  assert.throws(() => mayaCommand(r, { beat: "b2", id: "walks-in" }), /not in the scene/);
  assert.throws(() => mayaCommand(r, { beat: "hook", id: "own" }), /Write what Maya does/);
  assert.throws(() => mayaCommand(r, { beat: "hook", id: "own", gesture: "x".repeat(301) }), /300/);
  assert.throws(() => mayaCommand(r, { beat: "hook", id: "own", gesture: "waves", energy: "wild" }), /energy/);
  assert.throws(() => mayaCommand({ ...r, spent: 14.9 }, { beat: "hook", id: "walks-in" }), /limit/);
  assert.throws(() => mayaCommand({ ...r, state: "cut" }, { beat: "hook", id: "walks-in" }), /storyboard/);
});

const timeline = {
  seconds: 12.2,
  outro: 2.2,
  builtAt: "2026-11-12T10:00:00.000Z",
  beats: [
    { id: "hook", shots: [{ id: "presenter", movable: false }] },
    { id: "b2", shots: [{ id: "s1", movable: true }, { id: "s2", movable: true }] },
  ],
};

test("the timing changes a scene's pause and its shots' lengths and order, once the video is put together", () => {
  const r = run({ state: "cut", timeline });
  const step = timelineCommand(r, { beats: [{ id: "b2", pause: 0.23, shots: [{ id: "s2", seconds: 1.456 }, { id: "s1", seconds: 2 }] }, { id: "hook" }] });
  assert.deepEqual(step, { command: { type: "timeline", data: { beats: [{ id: "b2", pause: 0.25, shots: [{ id: "s2", seconds: 1.46 }, { id: "s1", seconds: 2 }] }] } }, state: "building" });
  assert.throws(() => timelineCommand(r, { beats: [{ id: "hook" }] }), /Nothing was changed/);
  assert.throws(() => timelineCommand(r, { beats: [{ id: "b9", pause: 0.2 }] }), /no scene "b9"/);
  assert.throws(() => timelineCommand(r, { beats: [{ id: "b2", pause: 3 }] }), /0 to 2 seconds/);
  assert.throws(() => timelineCommand(r, { beats: [{ id: "b2", shots: [{ id: "s3", seconds: 2 }] }] }), /have changed/);
  assert.throws(() => timelineCommand(r, { beats: [{ id: "b2", shots: [{ id: "s1", seconds: 2 }, { id: "s1", seconds: 2 }] }] }), /have changed/);
  assert.throws(() => timelineCommand(r, { beats: [{ id: "hook", shots: [{ id: "presenter", seconds: 2 }] }] }), /have changed/);
  assert.throws(() => timelineCommand(r, { beats: [{ id: "b2", shots: [{ id: "s1", seconds: 0.1 }, { id: "s2", seconds: 2 }] }] }), /0.3 to 20/);
  assert.throws(() => timelineCommand({ ...r, state: "storyboard" }, { beats: [{ id: "b2", pause: 0.2 }] }), /once the video is put together/);
  assert.throws(() => timelineCommand({ ...r, timeline: null }, { beats: [{ id: "b2", pause: 0.2 }] }), /once the video is put together/);
});

test("the server's update carries Maya's options on her frame and the timeline, checked", () => {
  const u = cleanUpdate({
    runId: "1793500000.000001",
    state: "cut",
    frames: [{ ref: "hook/still", beat: "hook", kind: "presenter", maya: { ...maya, energy: "wild", options: [{ id: "x", label: "y", action: "fly", usd: "0.5" }] } }, { ref: "b2/s1", beat: "b2", kind: "photo" }],
    timeline: { seconds: 12.204, outro: 2.2, built_at: "2026-11-12T10:00:00.000Z", beats: [{ id: "b2", start: 4, duration: 6, voice: 3.85, pause: 0.15, hold: 2, line: "Three rooms.", shots: [{ id: "s1", ref: "b2/s1", kind: "clip", label: "img-02", start: 4, duration: 2, clip_seconds: 5, movable: true }, { id: "s2", ref: "b2/s2", kind: "weird", start: 6, duration: 4, clip_seconds: null, movable: 1 }], captions: [{ text: "Three", start: 4, duration: 0.5 }] }] },
  });
  assert.deepEqual(u.fields.frames[0].maya, { choice: "to-camera", pose: null, gesture: null, energy: "normal", options: [{ id: "x", label: "y", action: "talk", usd: 0.5 }] });
  assert.equal(u.fields.frames[1].maya, null);
  assert.equal(u.fields.timeline.seconds, 12.2);
  assert.equal(u.fields.timeline.builtAt, "2026-11-12T10:00:00.000Z");
  assert.deepEqual(u.fields.timeline.beats[0].shots.map((s) => [s.kind, s.clipSeconds, s.movable]), [["clip", 5, true], ["photo", null, true]]);
  assert.equal(cleanTimeline(null), null);
  assert.equal(cleanMaya(undefined), null);
});

// D-051 (Asad Rana, 2026-11-13): the editor chooses the music, and the chat's changes are made on the editor's click.
const music = { track: null, volume: null, tracks: [{ id: "placeholder-pad", title: "Pad", moods: ["warm"], seconds: 60, cleared: false, slot: "music-placeholder-pad" }] };

test("music is a track from the library at a volume, or none, once the plan is approved", () => {
  assert.deepEqual(musicCommand(run({ state: "storyboard", music }), { track: "placeholder-pad", volume: 0.2 }), { command: { type: "music", data: { track: "placeholder-pad", volume: 0.2 } }, state: "updating" });
  // A video already put together is put together again with it.
  assert.equal(musicCommand(run({ state: "cut", music }), { track: "placeholder-pad" }).state, "building");
  assert.deepEqual(musicCommand(run({ state: "cut", music: { ...music, track: "placeholder-pad", volume: 0.16 } }), { track: null }).command.data, { track: null });
  assert.throws(() => musicCommand(run({ state: "cut", music }), { track: "hit-song" }), /not a track/);
  assert.throws(() => musicCommand(run({ state: "cut", music }), { track: "placeholder-pad", volume: 0.9 }), /volume/);
  assert.throws(() => musicCommand(run({ state: "cut", music }), { track: null }), /music the video has now/);
  assert.throws(() => musicCommand(run({ state: "gate-a", music }), { track: "placeholder-pad" }), /once the plan is approved/);
  assert.throws(() => musicCommand(run({ state: "done", music }), { track: "placeholder-pad" }), /once the plan is approved/);
  // Trim (Preetham, 2026-12-03, item 5): where in the track it starts, with at least 3 s left; a new start alone is a change.
  assert.deepEqual(musicCommand(run({ state: "cut", music }), { track: "placeholder-pad", volume: 0.2, start: 12.34 }).command.data, { track: "placeholder-pad", volume: 0.2, start: 12.3 });
  assert.throws(() => musicCommand(run({ state: "cut", music }), { track: "placeholder-pad", start: 58 }), /start the music before 57 s/);
  const chosen = { ...music, track: "placeholder-pad", volume: 0.16, start: 0 };
  assert.equal(musicCommand(run({ state: "cut", music: chosen }), { track: "placeholder-pad", volume: 0.16, start: 20 }).command.data.start, 20);
  assert.throws(() => musicCommand(run({ state: "cut", music: { ...chosen, start: 20 } }), { track: "placeholder-pad", volume: 0.16, start: 20 }), /music the video has now/);
});

test("a music track is sent to the Studio to listen to before choosing", () => {
  assert.equal(cleanSlot("music-placeholder-pad"), "music-placeholder-pad");
  assert.equal(cleanCut("AT1-V01/music-placeholder-pad", { sha256: "a".repeat(64), name: "music-placeholder-pad.mp3", bytes: 1000 }).key, `cuts/AT1-V01/music-placeholder-pad/${"a".repeat(64)}.mp3`);
  assert.deepEqual(cleanUpdate({ runId: "1793500000.000001", state: "cut", music }).fields.music, { ...music, start: 0 });
  assert.equal(cleanUpdate({ runId: "1793500000.000001", state: "cut", music: { ...music, start: 12.5 } }).fields.music.start, 12.5);
});

test("Claude's chat answer keeps a change the Studio can make, and drops anything else", () => {
  const [a, b, c] = cleanChats([
    { runId: "1793500000.000001", text: "Here it is.", action: { type: "maya", label: "Maya points", beat: "hook", id: "points", energy: "lively" } },
    { runId: "1793500000.000001", text: "Hmm.", action: { type: "delete", label: "x" } },
    { runId: "1793500000.000001", text: "Faster cut.", action: { type: "timeline", beats: [{ id: "b2", pause: 0.1, shots: [{ id: "s1", seconds: 1.2 }] }] } },
  ]);
  assert.deepEqual(a.action, { type: "maya", label: "Maya points", beat: "hook", id: "points", energy: "lively" });
  assert.equal(b.action, null);
  assert.deepEqual(c.action, { type: "timeline", label: "Apply this change", beats: [{ id: "b2", pause: 0.1, shots: [{ id: "s1", seconds: 1.2 }] }] });
});

// D-052 (Asad Rana, 2026-11-13): editors add music tracks and record their licence in the Studio.
const { cleanTrack, trackRightsCommand } = require("./runService");
const audio = (over = {}) => ({ buffer: Buffer.from("ID3audio"), size: 8, mimetype: "audio/mpeg", originalname: "Calm Piano!.mp3", ...over });

test("an editor's track is an audio file with its name and source, and a licence when they say they hold one", () => {
  const t = cleanTrack(run({ state: "cut" }), { title: " Calm piano ", source: "Epidemic Sound, https://x", licensed: "true", licence: "Subscription, Drive /Music", moods: "calm, warm" }, audio());
  assert.match(t.key, /^uploads\/1793500000\.000001\/[a-f0-9]{64}\.mp3$/);
  assert.deepEqual({ ...t, key: undefined }, { key: undefined, name: "Calm-Piano-.mp3", title: "Calm piano", source: "Epidemic Sound, https://x", licence: "Subscription, Drive /Music", licensed: true, moods: ["calm", "warm"], contentType: "audio/mpeg" });
  assert.equal(cleanTrack(run({ state: "storyboard" }), { title: "Pad", source: "Made by Dinesh" }, audio({ mimetype: "application/octet-stream", originalname: "pad.wav" })).key.endsWith(".wav"), true);
  assert.throws(() => cleanTrack(run({ state: "cut" }), { title: "Pad", source: "x", licensed: "true" }, audio()), /what it is/);
  assert.throws(() => cleanTrack(run({ state: "cut" }), { title: "", source: "x" }, audio()), /name/);
  assert.throws(() => cleanTrack(run({ state: "cut" }), { title: "Pad", source: "" }, audio()), /where the track is from/);
  assert.throws(() => cleanTrack(run({ state: "cut" }), { title: "Pad", source: "x" }, audio({ mimetype: "video/mp4", originalname: "a.mp4" })), /audio file/);
  assert.throws(() => cleanTrack(run({ state: "done" }), { title: "Pad", source: "x" }, audio()), /finished/);
});

test("an editor records the licence of a track in the library", () => {
  const r = run({ state: "cut", music });
  assert.deepEqual(trackRightsCommand(r, { id: "placeholder-pad", licence: "Made in-house" }), { command: { type: "track", data: { clear: "placeholder-pad", licence: "Made in-house" } }, state: "cut" });
  assert.throws(() => trackRightsCommand(r, { id: "nope", licence: "x" }), /not in the music library/);
  assert.throws(() => trackRightsCommand(r, { id: "placeholder-pad", licence: "" }), /licence/);
});
test("a moving clip is trimmed at its start; a photograph is not (Dinesh, 2026-11-14)", () => {
  const withClip = { ...timeline, beats: [timeline.beats[0], { id: "b2", shots: [{ id: "s1", movable: true, clipSeconds: 5 }, { id: "s2", movable: true, clipSeconds: null }] }] };
  const r = run({ state: "cut", timeline: withClip });
  const step = timelineCommand(r, { beats: [{ id: "b2", shots: [{ id: "s1", seconds: 2, trimIn: 1.24 }, { id: "s2", seconds: 2 }] }] });
  assert.deepEqual(step.command.data.beats[0].shots, [{ id: "s1", seconds: 2, trim_in: 1.2 }, { id: "s2", seconds: 2 }]);
  assert.throws(() => timelineCommand(r, { beats: [{ id: "b2", shots: [{ id: "s1", seconds: 2, trimIn: 4.8 }, { id: "s2", seconds: 2 }] }] }), /0 to 4.5 s/);
  assert.throws(() => timelineCommand(r, { beats: [{ id: "b2", shots: [{ id: "s1", seconds: 2 }, { id: "s2", seconds: 2, trimIn: 1 }] }] }), /Only a moving clip/);
});

test("a shot is added from an approved photograph or taken out, and the logo holds 2.2 to 5 s (Dinesh, 2026-11-16; D-054)", () => {
  const r = run({ state: "cut", timeline, photos: [{ id: "img-03", kind: "original", slot: "photo-img-03" }] });
  const step = timelineCommand(r, { beats: [{ id: "b2", shots: [{ id: "s1", seconds: 2 }, { id: "new-1", seconds: 1.5, image: "img-03", move: "pan-left" }] }], outro: 3.46 });
  assert.deepEqual(step.command.data, { beats: [{ id: "b2", shots: [{ id: "s1", seconds: 2 }, { id: "new-1", seconds: 1.5, image: "img-03", move: "pan-left" }] }], outro: 3.5 });
  assert.equal(timelineCommand(r, { beats: [{ id: "b2", shots: [{ id: "new-1", seconds: 2, image: "img-03" }] }] }).command.data.beats[0].shots[0].move, "push-in");
  assert.throws(() => timelineCommand(r, { beats: [{ id: "b2", shots: [{ id: "new-1", seconds: 2, image: "img-09" }] }] }), /approved photographs/);
  assert.throws(() => timelineCommand(r, { beats: [{ id: "b2", shots: [{ id: "new-1", seconds: 2, image: "img-03", move: "spin" }] }] }), /move is one of/);
  assert.throws(() => timelineCommand(r, { beats: [{ id: "b2", shots: [] }] }), /at least one shot/);
  assert.throws(() => timelineCommand(r, { beats: [{ id: "hook", shots: [{ id: "new-1", seconds: 2, image: "img-03" }] }] }), /Maya's alone/);
  assert.deepEqual(timelineCommand(r, { beats: [], outro: 5 }).command.data, { beats: [], outro: 5 });
  assert.throws(() => timelineCommand(r, { beats: [], outro: 2.2 }), /Nothing was changed/);
  assert.throws(() => timelineCommand(r, { beats: [], outro: 6 }), /2.2 to 5 seconds/);
  assert.throws(() => timelineCommand(r, { beats: [], outro: 1 }), /2.2 to 5 seconds/);
});

test("the captions' spelling and the headline change on the timeline (Dinesh, 2026-11-14)", () => {
  const words = { ...timeline, beats: [{ id: "hook", captionText: "Think you cant afford it?", headline: ["Big house", "Small price"], shots: [{ id: "presenter", movable: false }] }, timeline.beats[1]] };
  const r = run({ state: "cut", timeline: words });
  const step = timelineCommand(r, { beats: [{ id: "hook", captions: "Think you can't  afford it?", headline: ["Big house", "Smaller price"] }] });
  assert.deepEqual(step.command.data.beats, [{ id: "hook", captions: "Think you can't afford it?", headline: ["Big house", "Smaller price"] }]);
  assert.throws(() => timelineCommand(r, { beats: [{ id: "hook", captions: "Think you cant afford it?" }] }), /Nothing was changed/);
  assert.throws(() => timelineCommand(r, { beats: [{ id: "b2", headline: ["a", "b"] }] }), /no headline/);
  assert.throws(() => timelineCommand(r, { beats: [{ id: "hook", headline: ["a", ""] }] }), /two lines/);
});

test("undo takes back the last change, and a clip's decision can be taken back (Dinesh, 2026-11-14)", () => {
  const { undoCommand, clipCommand } = require("./runService");
  assert.deepEqual(undoCommand(run({ state: "cut", undo: { what: "x", at: "t", by: "Dinesh", count: 1 } })), { command: { type: "undo" }, state: "updating" });
  assert.throws(() => undoCommand(run({ state: "cut", undo: null })), /no earlier version/);
  assert.throws(() => undoCommand(run({ state: "done", undo: { what: "x" } })), /before the video is finished/);
  const frames = [{ ref: "hook/still", state: "rejected", note: "can she be inside the house" }];
  const step = clipCommand(run({ state: "storyboard", frames }), { ref: "hook/still", decision: "undo" });
  assert.equal(step.command.decision, "undo");
  assert.deepEqual(step.frames, [{ ref: "hook/still", state: "pending", note: null }]);
  assert.throws(() => clipCommand(run({ state: "storyboard", frames: [{ ref: "hook/still", state: "pending" }] }), { ref: "hook/still", decision: "undo" }), /no decision to take back/);
});

test("the layers' progress is kept clean, and null clears it (Preetham, 2026-12-03)", () => {
  const { cleanProgress } = require("./runService");
  const p = { kind: "layers", step: 2, of: 4, label: "Drawing the video without text", startedAt: "2026-12-03T10:00:00.000Z", expectedSeconds: 271 };
  assert.deepEqual(cleanProgress([{ runId: "1793500000.000001", progress: p }]), [{ runId: "1793500000.000001", progress: p }]);
  assert.deepEqual(cleanProgress([{ runId: "1793500000.000001", progress: null }]), [{ runId: "1793500000.000001", progress: null }]);
  assert.deepEqual(cleanProgress([{ runId: "x", progress: { kind: "other" } }, { progress: p }, "junk"]), []);
  assert.deepEqual(cleanProgress(undefined), []);
  assert.equal(cleanProgress([{ runId: "x", progress: { ...p, step: 9, expectedSeconds: 99999, startedAt: "bad" } }])[0].progress.step, 4);
});

test("a clip's change is taken on submit and made again in one step (Preetham, 2026-12-03)", () => {
  const { clipCommand } = require("./runService");
  const clips = [{ ref: "two/s1", state: "pending", note: null, usd: 0.38 }];
  const step = clipCommand(run({ state: "clips", clips, spent: 5 }), { ref: "two/s1", decision: "change", words: "slower dolly in, camera lower" });
  assert.deepEqual(step.command, { type: "clip", choice: "two/s1", decision: "change", words: "slower dolly in, camera lower" });
  assert.equal(step.state, "generating");
  assert.equal(step.clips[0].state, "changing");
  assert.throws(() => clipCommand(run({ state: "clips", clips }), { ref: "two/s1", decision: "change", words: " " }), /what to change/);
  assert.throws(() => clipCommand(run({ state: "clips", clips, spent: 14.9 }), { ref: "two/s1", decision: "change", words: "lower" }), /limit/);
  assert.throws(() => clipCommand(run({ state: "storyboard", frames: [{ ref: "hook/still", state: "pending" }] }), { ref: "hook/still", decision: "change", words: "x" }), /Draw again/);
});

test("Make a change on an approved clip, also after the Clips step, not once the video is approved (Preetham, 2026-12-05)", () => {
  const { clipCommand } = require("./runService");
  const clips = [{ ref: "two/s1", state: "approved", note: null, usd: 0.38 }];
  for (const state of ["clips", "ready-to-build", "cut", "revision"]) {
    const step = clipCommand(run({ state, clips, spent: 5 }), { ref: "two/s1", decision: "change", words: "camera lower" });
    assert.equal(step.state, "generating", state);
    assert.equal(step.clips[0].state, "changing");
  }
  assert.throws(() => clipCommand(run({ state: "done", clips }), { ref: "two/s1", decision: "change", words: "lower" }), /approved, so its clips cannot be changed/);
  // Only a change reaches an approved clip after the Clips step; approving or rejecting there is still refused.
  assert.throws(() => clipCommand(run({ state: "cut", clips }), { ref: "two/s1", decision: "reject", words: "lower" }), /not waiting for its clips/);
  assert.throws(() => clipCommand(run({ state: "clips", clips }), { ref: "two/s1", decision: "reject", words: "lower" }), /already approved/);
  assert.throws(() => clipCommand(run({ state: "clips", clips: [{ ref: "two/s1", state: "rejected", usd: 0.38 }] }), { ref: "two/s1", decision: "change", words: "lower" }), /already rejected/);
});

test("Remove a clip: only the clip goes, Maya's words stay (Preetham, 2026-12-05)", () => {
  const { clipCommand } = require("./runService");
  const clips = [{ ref: "two/s1", state: "approved", usd: 0.38 }, { ref: "two/s2", state: "pending", usd: 0.38 }];
  for (const state of ["clips", "ready-to-build", "cut", "revision"]) {
    assert.deepEqual(clipCommand(run({ state, clips }), { ref: "two/s2", decision: "remove" }), { command: { type: "remove", choice: "two/s2" }, state: "updating" }, state);
  }
  assert.throws(() => clipCommand(run({ state: "done", clips }), { ref: "two/s1", decision: "remove" }), /approved/);
  assert.throws(() => clipCommand(run({ state: "clips", clips }), { ref: "two/s9", decision: "remove" }), /no clip/);
  assert.throws(() => clipCommand(run({ state: "clips", clips: [{ ref: "two/s1", state: "changing" }] }), { ref: "two/s1", decision: "remove" }), /being made again/);
});
