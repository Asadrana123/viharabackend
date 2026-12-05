// model/studio/studioRunModel.js
const mongoose = require("mongoose");

/**
 * A new video started in the Video Studio. The work runs on the Creative OS server, which takes no
 * incoming calls, so a person's step waits here as a command until the server collects it. The
 * concepts, hooks, plan and price are the server's copy to show; the picks and Gate A are the
 * person's, under their name, and are recorded there.
 */

const commandSchema = new mongoose.Schema(
  {
    type: { type: String, enum: ["open", "pick", "gate", "frames", "generate", "remake", "clip", "build", "cut", "idea", "craft", "hook", "vo", "shot", "image", "retry", "view", "sound", "reopen", "layers", "chat", "maya", "timeline", "music", "track", "undo", "photos", "price", "provider", "finish", "staging-make", "staging-decide", "area", "cast-make", "cast-choose", "cast-pick", "cast-upload", "remove"], required: true },
    what: { type: String, default: null },
    choice: { type: String, default: null },
    decision: { type: String, default: null },
    words: { type: String, default: "" },
    // A cut revision's shots to make again (D-046).
    shots: { type: [String], default: undefined },
    // What a cut revision is about (the Creative OS's layers: voice, music, captions...).
    tags: { type: [String], default: undefined },
    // D-047: the editor's own hook, voiceover lines, camera move, craft or uploaded image, as checked.
    data: { type: mongoose.Schema.Types.Mixed, default: undefined },
    byName: { type: String, required: true },
    at: { type: Date, default: Date.now },
    doneAt: { type: Date, default: null },
  },
  { _id: true }
);

const runSchema = new mongoose.Schema(
  {
    // Also the Creative OS's request id, in the form of a Slack ts.
    runId: { type: String, required: true, unique: true },
    propertyId: { type: String, required: true },
    requestedBy: { type: mongoose.Schema.Types.ObjectId, ref: "userModel", required: true },
    requestedByName: { type: String, required: true },
    coreId: { type: String, default: null },
    // The Claude model the editor chose to write the concepts, hooks and plan; they may change it for the next step.
    // null on videos started before the choice existed: the server's default then applies.
    model: { type: String, enum: ["haiku", "sonnet", "opus", null], default: null },
    state: { type: String, required: true },
    concepts: { type: [mongoose.Schema.Types.Mixed], default: [] },
    hooks: { type: [mongoose.Schema.Types.Mixed], default: [] },
    plan: { type: mongoose.Schema.Types.Mixed, default: null },
    // The image storyboard of a storyboard plan (D-046): one frame per shot, in order, and what drawing the rest costs.
    frames: { type: [mongoose.Schema.Types.Mixed], default: [] },
    framesPrice: { type: Number, default: 0 },
    clips: { type: [mongoose.Schema.Types.Mixed], default: [] },
    cut: { type: mongoose.Schema.Types.Mixed, default: null },
    spent: { type: Number, default: 0 },
    // Where the money went, item by item and by tool, as the server last reported it.
    costs: { type: mongoose.Schema.Types.Mixed, default: null },
    // The price of making the rejected clips again (D-046); null when none is rejected.
    remakePrice: { type: Number, default: null },
    // Files in the private bucket, by slot: animatic, clip-<ref>, cut. Keys never reach a browser.
    media: { type: mongoose.Schema.Types.Mixed, default: {} },
    error: { type: String, default: null },
    // D-047: the editor's own idea and craft, the voiceover by beat, the photographs a shot may switch to,
    // what Generate still has to make, and their uploaded images. Without these fields Mongoose drops them on
    // save, so a saved length or pace never showed as saved and its button stayed live.
    idea: { type: String, default: null },
    craft: { type: mongoose.Schema.Types.Mixed, default: null },
    story: { type: [mongoose.Schema.Types.Mixed], default: [] },
    photos: { type: [mongoose.Schema.Types.Mixed], default: [] },
    todo: { type: [String], default: [] },
    // D-057: who the video is for, chosen by the editor at the start ({ icpId, stage, label }); null on older videos.
    buyer: { type: mongoose.Schema.Types.Mixed, default: null },
    // D-065: the editor's storytelling style { style, owl }, chosen when the video starts.
    storyStyle: { type: mongoose.Schema.Types.Mixed, default: null },
    // D-070: Maya's outfit, chosen when the video starts: "everyday" or an outfit id; null when left to the writer.
    outfit: { type: String, default: null },
    // D-058: the property's new starting price, estimate or sale dates, waiting for the editor to confirm (old and new).
    priceChange: { type: [mongoose.Schema.Types.Mixed], default: [] },
    // D-056: the property's photos nobody has checked yet ({ id, slot }), for the editor to check in the Studio, and
    // how many photos a video may use now. A new property's photos all start unchecked.
    unchecked: { type: [mongoose.Schema.Types.Mixed], default: [] },
    usablePhotos: { type: Number, default: 0 },
    uploads: { type: [mongoose.Schema.Types.Mixed], default: [] },
    // The editor's sound effects (whooshes, the CTA click): on unless they turned them off.
    sfx: { type: Boolean, default: true },
    // The Studio chat (D-050): the editor's messages with their attachments, and Claude's answers with a change to send.
    chat: { type: [mongoose.Schema.Types.Mixed], default: [] },
    // The last cut scene by scene, for the Studio's timeline (Dinesh, 2026-11-12); null before it is built.
    timeline: { type: mongoose.Schema.Types.Mixed, default: null },
    // The last change, which Undo takes back (Dinesh, 2026-11-14); null when there is none.
    undo: { type: mongoose.Schema.Types.Mixed, default: null },
    // The music now and the tracks to choose from (D-051).
    music: { type: mongoose.Schema.Types.Mixed, default: null },
    // D-075: the editor's button ({ cta, ctaWord, staging }) and the empty rooms with their furnished pictures.
    finish: { type: mongoose.Schema.Types.Mixed, default: null },
    staging: { type: mongoose.Schema.Types.Mixed, default: null },
    // People besides Maya and Ollie (Preetham, 2026-12-05): saved characters with their sheets, who is ticked, who the plan names.
    cast: { type: mongoose.Schema.Types.Mixed, default: null },
    // Who makes the clips, treg or Higgsfield, and each choice with its price (D-060).
    clipProvider: { type: mongoose.Schema.Types.Mixed, default: null },
    // The area line (D-090): the lines the property may show today, best first, and the one the video uses.
    area: { type: mongoose.Schema.Types.Mixed, default: null },
    // Saved clips the editor picked in the asset bank for this video (2026-12-05), and where each went in the plan.
    savedClips: { type: [String], default: [] },
    savedClipsView: { type: mongoose.Schema.Types.Mixed, default: null },
    // Where a long step is (the layers export), for the Studio's progress bar (Preetham, 2026-12-03); null when none runs.
    progress: { type: mongoose.Schema.Types.Mixed, default: null },
    // Lines longer than their cards, waiting for the editor's Yes or No (Preetham, 2026-12-03).
    linesCheck: { type: mongoose.Schema.Types.Mixed, default: null },
    // The stuck error last reported to the Problems page, so it is reported once.
    stuckReported: { type: String, default: null },
    commands: { type: [commandSchema], default: [] },
  },
  { timestamps: true }
);

module.exports = mongoose.model("StudioRun", runSchema);
