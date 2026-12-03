// model/studio/studioAssetModel.js
const mongoose = require("mongoose");

/**
 * One file in the Studio's asset bank (Adarsh, 2026-12-02): every paid clip, still, voice, finished video, UGC
 * file, creative and video record the Creative OS made, copied into the private Spaces bucket under
 * asset-bank/<group>/<item>/<kind>/<name>. The Creative OS sends what it knows about the file (its own records);
 * nothing here is guessed. Rejected takes and test videos are kept too (Adarsh, 2026-12-02).
 */

const approvalSchema = new mongoose.Schema(
  {
    // approved, rejected or pending, as decided in the Creative OS (Gate B, a UGC clip, a cut).
    state: { type: String, default: null },
    by: { type: String, default: null },
    at: { type: String, default: null },
  },
  { _id: false }
);

const studioAssetSchema = new mongoose.Schema(
  {
    key: { type: String, required: true, unique: true },
    // clip, cut, preproduction, ugc, creative, record, or music (the Studio's music library).
    source: { type: String, required: true, index: true },
    // The property id, or "no-property" for cast and other files that show none.
    group: { type: String, required: true, index: true },
    // The video (core id), the UGC video or the creative job it belongs to.
    item: { type: String, required: true, index: true },
    // What the file is: background, scene-talk, voice, cast-still, cut, storyboard, furnished, slide, ...
    kind: { type: String, required: true, index: true },
    name: { type: String, required: true },
    sha256: { type: String, required: true },
    bytes: { type: Number, required: true },
    shot: { type: String, default: null },
    approval: { type: approvalSchema, default: null },
    madeBy: { type: String, default: null },
    madeAt: { type: String, default: null },
    priceUsd: { type: Number, default: null },
    provider: { type: String, default: null },
    model: { type: String, default: null },
    // A test video (its plan says it is not for publishing): kept and usable, shown as a test.
    test: { type: Boolean, default: false },
    // The rest of the Creative OS's own record for the file (prompt, seconds, references), as sent.
    details: { type: mongoose.Schema.Types.Mixed, default: null },
    uploadedAt: { type: Date, default: Date.now },
  },
  { timestamps: true, collection: "studioassets" }
);

module.exports = mongoose.models.StudioAsset || mongoose.model("StudioAsset", studioAssetSchema);
