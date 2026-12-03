// controller/studio/ugcController.js
//
// UGC videos made in the Studio (vihara.ai/studio/ugc, D-084 to D-088). As "Make a creative" (creativeController.js):
// an editor's click is stored as a step, the Creative OS server collects it on its own route (POST /studio/ugc/poll,
// with the shared key) and sends back what to show, with Maya's picture, the furnished rooms, the clips and the cut in
// the private bucket. A server without this route never asks for these steps, so the video and creative flows are
// untouched.

const mongoose = require("mongoose");
const catchAsyncError = require("../../middleware/catchAsyncError");
const ErrorHandler = require("../../utils/errorhandler");
const EditorProfile = require("../../model/studio/editorProfileModel");
const StudioUgc = require("../../model/studio/studioUgcModel");
const StudioReady = require("../../model/studio/studioReadyModel");
const { storage, cleanCut, uploadUrl, viewUrl, storedBytes } = require("../../services/studio/cutStorage");
const { newRunId, cleanProgress } = require("../../services/studio/runService");
const s = require("../../services/studio/ugcService");

/** The name a step is recorded under: the editor's Studio name, else their account's. */
async function nameOf(user) {
  const profile = await EditorProfile.findOne({ user: user._id }).select("name").lean();
  return profile?.name || user.name || user.email;
}

const FIELDS = ["ugcId", "name", "propertyId", "requestedByName", "buyer", "kind", "idea", "seconds", "outfit", "button", "state", "script", "problems", "edits", "scriptApproved", "storyboardApproved", "engines", "parts", "failed", "rooms", "cut", "layers", "progress", "music", "decision", "scriptSeconds", "price", "photoChoices", "unchecked", "usablePhotos", "priceChange", "spent", "error", "notice", "notes", "updatedAt", "createdAt"];

const ugcView = async (u) => {
  const urls = Object.fromEntries(await Promise.all(Object.entries(u.media ?? {}).map(async ([slot, m]) => [slot, await viewUrl(m.key)])));
  const pending = (u.commands ?? []).filter((x) => !x.doneAt).map((x) => ({ type: x.type, at: x.at, ...(x.data?.ref ? { ref: x.data.ref } : {}), ...(x.data?.line ? { line: x.data.line } : {}) }));
  const view = Object.fromEntries(FIELDS.map((k) => [k, u[k] ?? null]));
  return { ...view, problems: u.problems ?? [], edits: u.edits ?? [], engines: u.engines ?? {}, parts: u.parts ?? [], failed: u.failed ?? [], rooms: u.rooms ?? [], photoChoices: u.photoChoices ?? [], unchecked: u.unchecked ?? [], usablePhotos: u.usablePhotos ?? 0, priceChange: u.priceChange ?? [], notes: u.notes ?? [], spent: u.spent ?? 0, limit: u.limit ?? s.UGC_LIMIT_USD, urls, pending };
};

/** GET /api/v1/studio/ugc - the editor's UGC videos, newest first (an admin sees all), the properties to start from, and Maya's outfits. */
const listUgc = catchAsyncError(async (req, res) => {
  const isAdmin = req.user.role === "admin";
  const rows = await StudioUgc.find(isAdmin ? {} : { requestedBy: req.user._id }).sort({ createdAt: -1 }).limit(100).lean();
  const ready = await StudioReady.findOne({ key: "videos" }).lean();
  res.status(200).json({ success: true, isAdmin, ugc: await Promise.all(rows.map(ugcView)), ready: ready?.rows ?? [], checkedAt: ready?.checkedAt ?? null, outfits: s.OUTFITS, lengths: s.LENGTHS, limit: s.UGC_LIMIT_USD });
});

/** POST /api/v1/studio/ugc  { propertyId, buyer: { icpId, stage? }, kind, idea?, seconds, outfit?, button, commentWord? } */
const startUgc = catchAsyncError(async (req, res, next) => {
  let input;
  try {
    input = s.cleanUgcStart(req.body);
  } catch (e) {
    return next(new ErrorHandler(e.message, 400));
  }
  const ready = await StudioReady.findOne({ key: "videos" }).lean();
  if (!ready?.rows.some((r) => r.propertyId === input.propertyId && r.ready)) return next(new ErrorHandler("That property is not ready for new videos.", 400));
  const name = await nameOf(req.user);
  const u = await StudioUgc.create({ ugcId: newRunId(), propertyId: input.propertyId, requestedBy: req.user._id, requestedByName: name, buyer: input.buyer, kind: input.kind, idea: input.idea, seconds: input.seconds, outfit: input.outfit, button: input.button, state: "queued", limit: s.UGC_LIMIT_USD, commands: [{ type: "open", byName: name, data: s.openData(input) }] });
  res.status(201).json({ success: true, ugc: await ugcView(u.toObject()) });
});

/** One of the editor's steps on a UGC video, collected by the server. */
const ugcStep = (build) =>
  catchAsyncError(async (req, res, next) => {
    const u = await StudioUgc.findOne({ ugcId: String(req.params.id) });
    if (!u) return next(new ErrorHandler("No such UGC video.", 404));
    const problem = s.actProblem(u, req.user);
    if (problem) return next(new ErrorHandler(problem, 403));
    let step;
    try {
      step = build(u.toObject(), req.body);
    } catch (e) {
      return next(new ErrorHandler(e.message, 400));
    }
    u.commands.push({ ...step.command, byName: await nameOf(req.user) });
    u.state = step.state;
    if (step.command.type !== "view") {
      u.error = u.state === "failed" ? u.error : null;
      u.notice = null;
    }
    await u.save();
    res.status(200).json({ success: true, ugc: await ugcView(u.toObject()) });
  });

const linesForUgc = ugcStep(s.linesCommand);
const approveScriptForUgc = ugcStep(s.approveScriptCommand);
const pictureForUgc = ugcStep(s.pictureCommand);
const furnishForUgc = ugcStep(s.furnishCommand);
const roomsForUgc = ugcStep(s.roomsCommand);
const approveStoryboardForUgc = ugcStep(s.approveStoryboardCommand);
const engineForUgc = ugcStep(s.engineCommand);
const makeForUgc = ugcStep(s.makeCommand);
const clipForUgc = ugcStep(s.clipCommand);
const remakeForUgc = ugcStep(s.remakeCommand);
const shotForUgc = ugcStep(s.shotCommand);
const buildForUgc = ugcStep(s.buildCommand);
const layersForUgc = ugcStep(s.layersCommand);
const musicForUgc = ugcStep(s.musicCommand);
const cutForUgc = ugcStep(s.cutCommand);
const photosForUgc = ugcStep(s.photosCommand);
const priceForUgc = ugcStep(s.priceCommand);
const retryForUgc = ugcStep(s.retryCommand);
const viewForUgc = ugcStep(s.viewCommand);

/** POST /api/v1/studio/ugc/poll  { updates, done } - the Creative OS says what finished and collects what waits. */
const pollUgc = catchAsyncError(async (req, res, next) => {
  let updates;
  try {
    updates = s.cleanUgcUpdates(req.body?.updates);
  } catch (e) {
    return next(new ErrorHandler(e.message, 400));
  }
  const done = (Array.isArray(req.body?.done) ? req.body.done : []).map(String).filter((id) => mongoose.isValidObjectId(id));
  if (done.length) {
    const ids = done.map((id) => new mongoose.Types.ObjectId(id));
    await StudioUgc.updateMany({ "commands._id": { $in: ids } }, { $set: { "commands.$[c].doneAt": new Date() } }, { arrayFilters: [{ "c._id": { $in: ids } }] });
  }
  for (const { ugcId, fields } of updates) {
    const u = await StudioUgc.findOne({ ugcId });
    if (!u) continue;
    // A person may have clicked again since: only the latest step's result moves the state on; a stop always shows.
    const waiting = u.commands.filter((x) => !x.doneAt && x.type !== "view").length;
    const { state, ...rest } = fields;
    Object.assign(u, rest, waiting > 0 && state !== "failed" ? {} : { state });
    for (const k of ["script", "engines", "price", "cut", "layers", "music", "decision"]) if (k in rest) u.markModified(k);
    await u.save();
  }
  // Where a long step is, for the Studio's progress bar (item 4, as a property video's): set or cleared, never a change of state.
  const progress = Array.isArray(req.body?.progress) ? req.body.progress.map((p) => ({ runId: p?.ugcId, progress: p?.progress })) : [];
  for (const p of cleanProgress(progress)) await StudioUgc.updateOne({ ugcId: p.runId }, { $set: { progress: p.progress } });
  const open = await StudioUgc.find({ commands: { $elemMatch: { doneAt: null } } }).lean();
  const commands = open.flatMap((u) => u.commands.filter((x) => !x.doneAt).map((x) => ({ id: String(x._id), ugcId: u.ugcId, propertyId: u.propertyId, type: x.type, ...(x.data ? { data: x.data } : {}), byName: x.byName })));
  res.status(200).json({ success: true, commands });
});

/** POST /api/v1/studio/ugc/:id/file-link  { slot, file } - a short-lived link to upload one picture, clip or the cut. */
const ugcFileLink = catchAsyncError(async (req, res, next) => {
  if (!storage()) return next(new ErrorHandler("Storage is not set up.", 503));
  const u = await StudioUgc.findOne({ ugcId: String(req.params.id) }).select("ugcId").lean();
  if (!u) return next(new ErrorHandler("No such UGC video.", 404));
  let file;
  try {
    file = cleanCut(`ugc/${u.ugcId}/${s.cleanUgcSlot(req.body?.slot)}`, req.body?.file);
  } catch (e) {
    return next(new ErrorHandler(e.message, 400));
  }
  res.status(200).json({ success: true, uploadUrl: await uploadUrl(file.key) });
});

/** POST /api/v1/studio/ugc/:id/file  { slot, file } - the upload finished; checked before it is shown. */
const confirmUgcFile = catchAsyncError(async (req, res, next) => {
  if (!storage()) return next(new ErrorHandler("Storage is not set up.", 503));
  const u = await StudioUgc.findOne({ ugcId: String(req.params.id) });
  if (!u) return next(new ErrorHandler("No such UGC video.", 404));
  let file;
  let slot;
  try {
    slot = s.cleanUgcSlot(req.body?.slot);
    file = cleanCut(`ugc/${u.ugcId}/${slot}`, req.body?.file);
  } catch (e) {
    return next(new ErrorHandler(e.message, 400));
  }
  if ((await storedBytes(file.key)) !== file.bytes) return next(new ErrorHandler("The uploaded file is missing or not the right size.", 409));
  u.media = { ...(u.media ?? {}), [slot]: file };
  u.markModified("media");
  await u.save();
  res.status(200).json({ success: true });
});

module.exports = { listUgc, startUgc, linesForUgc, approveScriptForUgc, pictureForUgc, furnishForUgc, roomsForUgc, approveStoryboardForUgc, engineForUgc, makeForUgc, clipForUgc, remakeForUgc, shotForUgc, buildForUgc, layersForUgc, musicForUgc, cutForUgc, photosForUgc, priceForUgc, retryForUgc, viewForUgc, pollUgc, ugcFileLink, confirmUgcFile };
