// model/studio/studioUgcModel.js
const mongoose = require("mongoose");

/**
 * UGC videos made in the Studio (vihara.ai/studio/ugc, D-084 to D-088). As a StudioCreative: the work runs on the
 * Creative OS server, which takes no incoming calls, so a person's step waits here as a command until the server
 * collects it (POST /studio/ugc/poll). The script, parts and cut are the server's copy to show; every approval and
 * decision is the person's, under their name, and is recorded there. Its own collection: video runs are untouched.
 */

const commandSchema = new mongoose.Schema(
  {
    type: {
      type: String,
      enum: ["open", "view", "retry", "lines", "approve-script", "picture", "furnish", "rooms", "approve-storyboard", "engine", "make", "clip", "remake", "shot", "build", "layers", "music", "cut", "photos", "price"],
      required: true,
    },
    data: { type: mongoose.Schema.Types.Mixed, default: undefined },
    byName: { type: String, required: true },
    at: { type: Date, default: Date.now },
    doneAt: { type: Date, default: null },
  },
  { _id: true }
);

const ugcSchema = new mongoose.Schema(
  {
    // Also the Creative OS's request id, in the form of a Slack ts.
    ugcId: { type: String, required: true, unique: true },
    // The video's name on its files (LH960-UGC01), given by the server when it opens.
    name: { type: String, default: null },
    propertyId: { type: String, required: true },
    requestedBy: { type: mongoose.Schema.Types.ObjectId, ref: "userModel", required: true },
    requestedByName: { type: String, required: true },
    // The editor's choices at the start (D-057 buyer, D-084 kind and length, D-085 outfit, D-086 button).
    buyer: { type: mongoose.Schema.Types.Mixed, required: true },
    kind: { type: String, enum: ["maya-explains", "idea"], required: true },
    idea: { type: String, default: null },
    seconds: { type: Number, required: true },
    outfit: { type: String, default: null },
    button: { type: String, required: true },
    // queued, waiting, writing, script, storyboard, making, clips, review, failed (ugcService.js).
    state: { type: String, required: true },
    script: { type: mongoose.Schema.Types.Mixed, default: null },
    problems: { type: [String], default: [] },
    edits: { type: [mongoose.Schema.Types.Mixed], default: [] },
    scriptApproved: { type: mongoose.Schema.Types.Mixed, default: null },
    storyboardApproved: { type: mongoose.Schema.Types.Mixed, default: null },
    engines: { type: mongoose.Schema.Types.Mixed, default: {} },
    // Every part in order (her picture, rooms, each line's voice, talk and shots), with its price and decision.
    parts: { type: [mongoose.Schema.Types.Mixed], default: [] },
    failed: { type: [mongoose.Schema.Types.Mixed], default: [] },
    rooms: { type: [mongoose.Schema.Types.Mixed], default: [] },
    cut: { type: mongoose.Schema.Types.Mixed, default: null },
    decision: { type: mongoose.Schema.Types.Mixed, default: null },
    // The cut in layers for Premiere ({ bytes, files, cutAt, by }), only while it belongs to the cut shown.
    layers: { type: mongoose.Schema.Types.Mixed, default: null },
    // The music now and the library's tracks to choose from ({ track, volume, start, tracks }, item 5, 2026-12-03).
    music: { type: mongoose.Schema.Types.Mixed, default: null },
    // Where the layers export is, for the progress bar ({ kind, step, of, label, startedAt, expectedSeconds }); null when none runs.
    progress: { type: mongoose.Schema.Types.Mixed, default: null },
    scriptSeconds: { type: Number, default: null },
    price: { type: mongoose.Schema.Types.Mixed, default: null },
    // The photos a sent-back shot may be changed to ("Change this shot").
    photoChoices: { type: [mongoose.Schema.Types.Mixed], default: [] },
    // The property's photos nobody has checked yet (D-056) and its new price waiting for a person (D-058).
    unchecked: { type: [mongoose.Schema.Types.Mixed], default: [] },
    usablePhotos: { type: Number, default: 0 },
    priceChange: { type: [mongoose.Schema.Types.Mixed], default: [] },
    spent: { type: Number, default: 0 },
    limit: { type: Number, default: null },
    error: { type: String, default: null },
    // The last step that was refused, in the editor's words; cleared by their next step.
    notice: { type: String, default: null },
    notes: { type: [String], default: [] },
    // Files in the private bucket, by slot (picture, room-<img>, part-<line>-<part>, photo-<img>, reuse-<key>, cut).
    // Keys never reach a browser.
    media: { type: mongoose.Schema.Types.Mixed, default: {} },
    commands: { type: [commandSchema], default: [] },
  },
  { timestamps: true }
);

module.exports = mongoose.model("StudioUgc", ugcSchema);
