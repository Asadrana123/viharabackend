// controller/studio/studioController.js
//
// The Video Studio (vihara.ai/studio) for video editors: the interview, their profile and their
// notes; the videos and people's feedback on them; and for admins, the editors and the interview's
// questions. Every answer is the editor's own text, stored as typed (services/studio/interviewService.js).

const mongoose = require("mongoose");
const catchAsyncError = require("../../middleware/catchAsyncError");
const ErrorHandler = require("../../utils/errorhandler");
const EditorProfile = require("../../model/studio/editorProfileModel");
const StudioSettings = require("../../model/studio/studioSettingsModel");
const StudioVideo = require("../../model/studio/studioVideoModel");
const StudioProposal = require("../../model/studio/studioProposalModel");
const StudioRun = require("../../model/studio/studioRunModel");
const StudioReady = require("../../model/studio/studioReadyModel");
const StudioProblem = require("../../model/studio/studioProblemModel");
const StudioAsset = require("../../model/studio/studioAssetModel");
const { cleanSavedClips, savedClipsQuery } = require("../../services/studio/assetBankService");
const userModel = require("../../model/users/userModel");
const { getIoInstance } = require("../../socket/getIoInstance");
const { getAreaFacts } = require("../../services/propertyFunnel/areaFactsService");
const { CORE_QUESTIONS, CORE_KEYS } = require("../../config/studio/interviewQuestions");
const { startInterview, answerInterview, editSection, interviewStatus, syncSections, parseInterviewBlock } = require("../../services/studio/interviewService");
const { keyMatches, cleanBatch, cleanFeedback, undelivered } = require("../../services/studio/videoService");
const { storage, cleanCut, uploadUrl, viewUrl, storedBytes, putObject } = require("../../services/studio/cutStorage");
const { cleanProposals, decideProblem, canSee, cleanDecision, undeliveredDecisions } = require("../../services/studio/proposalService");
const { cleanProblem, cleanReply, problemView } = require("../../services/studio/problemService");
const { castMakeCommand, castChooseCommand, castPickCommand, cleanCastUpload, cleanProgress, areaCommand, finishCommand, stagingMakeCommand, stagingDecideCommand, finishData, providerCommand, priceCommand, photosCommand, undoCommand, cleanTrack, trackRightsCommand, musicCommand, mayaCommand, timelineCommand, chatMessage, cleanChats, layersCommand, reopenCommand, soundCommand, viewCommand, retryCommand, newRunId, cleanUpdates, givenFields, cleanReady, actProblem, pickCommand, gateCommand, generateCommand, framesCommand, remakeCommand, clipCommand, buildCommand, cutCommand, cleanSlot, cleanModel, cleanStart, craftData, ideaCommand, craftCommand, hookCommand, voCommand, shotCommand, cleanImage } = require("../../services/studio/runService");

const KEY = /^[a-z][a-z0-9-]{1,30}$/;

async function loadQuestions() {
  const doc = await StudioSettings.findOne({ key: "interview" }).lean();
  return doc?.questions?.length ? doc.questions : CORE_QUESTIONS;
}

/** The signed-in person's profile, made on first use with their account name. */
async function ownProfile(user) {
  let profile = await EditorProfile.findOne({ user: user._id });
  if (!profile) profile = new EditorProfile({ user: user._id, name: (user.name || user.email || "Editor").slice(0, 40) });
  return profile;
}

const view = (profile, questions) => {
  if (!profile) return null;
  syncSections(profile, questions);
  return { ...profile.toObject(), status: interviewStatus(profile, questions) };
};

/** GET /api/v1/studio/me */
const me = catchAsyncError(async (req, res) => {
  const questions = await loadQuestions();
  const profile = await EditorProfile.findOne({ user: req.user._id });
  res.status(200).json({
    success: true,
    user: { id: req.user._id, name: req.user.name, email: req.user.email, role: req.user.role },
    questions,
    profile: view(profile, questions),
  });
});

/** POST /api/v1/studio/interview/start */
const start = catchAsyncError(async (req, res) => {
  const questions = await loadQuestions();
  const profile = await ownProfile(req.user);
  const turn = startInterview(profile, questions);
  await profile.save();
  res.status(200).json({ success: true, ...turn, profile: view(profile, questions) });
});

/** POST /api/v1/studio/interview/answer  { text } */
const answer = catchAsyncError(async (req, res, next) => {
  const questions = await loadQuestions();
  const profile = await EditorProfile.findOne({ user: req.user._id });
  if (!profile) return next(new ErrorHandler("Start the interview first.", 400));
  let turn;
  try {
    turn = await answerInterview(profile, questions, req.body?.text);
  } catch (e) {
    return next(new ErrorHandler(e.message, 400));
  }
  await profile.save();
  res.status(200).json({ success: true, ...turn, profile: view(profile, questions) });
});

/** PUT /api/v1/studio/profile/sections/:key  { text } */
const updateSection = catchAsyncError(async (req, res, next) => {
  const questions = await loadQuestions();
  const profile = await ownProfile(req.user);
  try {
    editSection(profile, questions, req.params.key, req.body?.text);
  } catch (e) {
    return next(new ErrorHandler(e.message, 400));
  }
  await profile.save();
  res.status(200).json({ success: true, profile: view(profile, questions) });
});

/** PUT /api/v1/studio/profile/name  { name } */
const updateName = catchAsyncError(async (req, res, next) => {
  const name = String(req.body?.name ?? "").trim();
  if (!name || name.length > 40) return next(new ErrorHandler("A name of 1 to 40 characters.", 400));
  const questions = await loadQuestions();
  const profile = await ownProfile(req.user);
  profile.name = name;
  await profile.save();
  res.status(200).json({ success: true, profile: view(profile, questions) });
});

/** POST /api/v1/studio/profile/notes  { video, text } - what the editor learned or fixed on a video. */
const addNote = catchAsyncError(async (req, res, next) => {
  const text = String(req.body?.text ?? "").trim();
  if (!text) return next(new ErrorHandler("Write the note.", 400));
  const questions = await loadQuestions();
  const profile = await ownProfile(req.user);
  profile.notes.push({ video: String(req.body?.video ?? "").trim().slice(0, 80), text });
  await profile.save();
  res.status(201).json({ success: true, profile: view(profile, questions) });
});

/** GET /api/v1/studio/editors (admin) - every editor and where their interview stands. */
const listEditors = catchAsyncError(async (req, res) => {
  const questions = await loadQuestions();
  const editors = await userModel.find({ role: "editor" }).select("name email adminAccess").lean();
  const profiles = await EditorProfile.find({}).populate("user", "name email role");
  const byUser = new Map(profiles.filter((p) => p.user).map((p) => [String(p.user._id), p]));
  const rows = editors.map((u) => {
    const p = byUser.get(String(u._id));
    return { userId: u._id, email: u.email, accountName: u.name, isEditor: true, adminAccess: u.adminAccess === true, profile: p ? view(p, questions) : null };
  });
  // Admins and others who have a profile but no editor role are listed too (no admin access switch).
  for (const p of profiles) if (p.user && p.user.role !== "editor") rows.push({ userId: p.user._id, email: p.user.email, accountName: p.user.name, isEditor: false, adminAccess: false, profile: view(p, questions) });
  res.status(200).json({ success: true, questions, editors: rows });
});

/** POST /api/v1/studio/editors  { email } (admin) - gives an existing account the editor role. */
const addEditor = catchAsyncError(async (req, res, next) => {
  const email = String(req.body?.email ?? "").trim().toLowerCase();
  if (!email) return next(new ErrorHandler("The editor's account email is required.", 400));
  const user = await userModel.findOne({ email });
  if (!user) return next(new ErrorHandler("No Vihara account with that email. The editor signs up at vihara.ai first.", 404));
  if (user.role === "admin") return next(new ErrorHandler("That account is an admin; admins already see the Studio.", 400));
  user.role = "editor";
  await user.save({ validateBeforeSave: false });
  res.status(200).json({ success: true, user: { id: user._id, name: user.name, email: user.email, role: user.role } });
});

/** DELETE /api/v1/studio/editors/:userId (admin) - takes the editor role away; their profile stays. */
const removeEditor = catchAsyncError(async (req, res, next) => {
  const user = await userModel.findById(req.params.userId);
  if (!user || user.role !== "editor") return next(new ErrorHandler("Not an editor.", 404));
  const hadAccess = user.adminAccess === true;
  user.role = "user";
  // Admin dashboard access belongs to the editor role; it goes with it.
  user.adminAccess = false;
  await user.save({ validateBeforeSave: false });
  if (hadAccess) dropLiveConnections(user._id);
  res.status(200).json({ success: true });
});

/**
 * Closes a person's live connections (bids, Vtext inbox, QA), which were checked once when they opened,
 * so admin access taken away stops live updates too. A connection closed by the server stays closed
 * until the page is loaded again, and is then checked again. Requests are already checked every time.
 */
function dropLiveConnections(userId) {
  const io = getIoInstance();
  if (!io) return;
  for (const s of io.sockets.sockets.values()) if (String(s.userId) === String(userId)) s.disconnect(true);
}

/**
 * PUT /api/v1/studio/editors/:userId/admin-access  { on } (real admins only) - opens or closes the admin
 * dashboard for an editor. They stay an editor, so the Studio treats them as before (utils/adminAccess.js).
 */
const setEditorAdminAccess = catchAsyncError(async (req, res, next) => {
  if (typeof req.body?.on !== "boolean") return next(new ErrorHandler("Say on or off.", 400));
  const user = await userModel.findById(req.params.userId);
  if (!user || user.role !== "editor") return next(new ErrorHandler("Not an editor.", 404));
  user.adminAccess = req.body.on;
  user.adminAccessBy = req.user.name || req.user.email;
  user.adminAccessAt = new Date();
  await user.save({ validateBeforeSave: false });
  if (!user.adminAccess) dropLiveConnections(user._id);
  res.status(200).json({ success: true, user: { id: user._id, name: user.name, email: user.email, adminAccess: user.adminAccess } });
});

/**
 * POST /api/v1/studio/editors/:userId/import  { text } (admin) - an interview taken in Claude Code,
 * pasted from learning/video-editors.md, into the editor's profile, word for word. Refused when the
 * editor already has answers in the Studio.
 */
const importInterview = catchAsyncError(async (req, res, next) => {
  const user = await userModel.findById(req.params.userId);
  if (!user || user.role !== "editor") return next(new ErrorHandler("Not an editor.", 404));
  const questions = await loadQuestions();
  let parsed;
  try {
    parsed = parseInterviewBlock(req.body?.text, questions, user.name);
  } catch (e) {
    return next(new ErrorHandler(e.message, 400));
  }
  const profile = await ownProfile(user);
  if (profile.sections.some((s) => s.entries.length)) return next(new ErrorHandler("This editor already has answers in the Studio; nothing was imported.", 400));
  profile.name = parsed.name;
  profile.startedAt = parsed.startedAt;
  profile.interviewedAt = parsed.startedAt;
  profile.importedFrom = "claude-code";
  profile.sections = parsed.sections;
  syncSections(profile, questions);
  profile.interview.state = "done";
  await profile.save();
  res.status(200).json({ success: true, profile: view(profile, questions) });
});

/** PUT /api/v1/studio/questions  { questions } (admin) - reword or add interview questions. */
const updateQuestions = catchAsyncError(async (req, res, next) => {
  const list = Array.isArray(req.body?.questions) ? req.body.questions : null;
  if (!list || list.length < CORE_KEYS.length || list.length > 20) return next(new ErrorHandler(`Send the questions: the ${CORE_KEYS.length} core ones and up to ${20 - CORE_KEYS.length} more.`, 400));
  const clean = list.map((q) => ({ key: String(q?.key ?? "").trim(), label: String(q?.label ?? "").trim(), question: String(q?.question ?? "").trim(), usable: String(q?.usable ?? "").trim() }));
  const keys = new Set();
  for (const q of clean) {
    if (!KEY.test(q.key)) return next(new ErrorHandler(`"${q.key}" is not a valid key: lower-case letters, digits and hyphens.`, 400));
    if (keys.has(q.key)) return next(new ErrorHandler(`The key "${q.key}" is used twice.`, 400));
    keys.add(q.key);
    if (!q.label || !q.question) return next(new ErrorHandler(`"${q.key}" needs a label and a question.`, 400));
  }
  for (const core of CORE_QUESTIONS) {
    const q = clean.find((x) => x.key === core.key);
    if (!q) return next(new ErrorHandler(`The core section "${core.label}" cannot be removed.`, 400));
    // The Creative OS reads interviews by these labels (learning/video-editors.md).
    if (q.label !== core.label) return next(new ErrorHandler(`The label of "${core.key}" stays "${core.label}"; change its question instead.`, 400));
  }
  const doc = await StudioSettings.findOneAndUpdate({ key: "interview" }, { questions: clean, updatedByName: req.user.name || req.user.email }, { upsert: true, new: true });
  res.status(200).json({ success: true, questions: doc.questions });
});

/** What the Studio shows of a video: people's names, never their account ids; a link to the cut, never where it is kept. */
const videoView = async (v) => ({
  ...v,
  feedback: (v.feedback ?? []).map(({ _id, text, byName, at }) => ({ _id, text, byName, at })),
  cut: v.cut ? { name: v.cut.name, bytes: v.cut.bytes, uploadedAt: v.cut.uploadedAt } : null,
  cutUrl: await viewUrl(v.cut?.key),
});

/** An admin sees every video; an editor sees the ones they started in the Studio. */
async function visibleVideos(user) {
  if (user.role === "admin") return {};
  const own = await StudioRun.find({ requestedBy: user._id, coreId: { $ne: null } }).select("coreId").lean();
  return { coreId: { $in: own.map((r) => r.coreId) } };
}

/** GET /api/v1/studio/videos - the videos this person may see, newest build first. */
const listVideos = catchAsyncError(async (req, res) => {
  const videos = await StudioVideo.find(await visibleVideos(req.user)).sort({ lastBuildAt: -1, updatedAt: -1 }).lean();
  res.status(200).json({ success: true, videos: await Promise.all(videos.map(videoView)) });
});

/** POST /api/v1/studio/videos/:coreId/feedback  { text } - a person's words on a video. Not a gate decision. */
const addVideoFeedback = catchAsyncError(async (req, res, next) => {
  let text;
  try {
    text = cleanFeedback(req.body?.text);
  } catch (e) {
    return next(new ErrorHandler(e.message, 400));
  }
  const video = await StudioVideo.findOne({ $and: [{ coreId: String(req.params.coreId) }, await visibleVideos(req.user)] });
  if (!video) return next(new ErrorHandler("No such video.", 404));
  const profile = await EditorProfile.findOne({ user: req.user._id }).select("name").lean();
  video.feedback.push({ text, byName: profile?.name || req.user.name || req.user.email, user: req.user._id });
  await video.save();
  res.status(201).json({ success: true, video: await videoView(video.toObject()) });
});

/** The name and role a proposal is decided under. */
async function decider(user) {
  const profile = await EditorProfile.findOne({ user: user._id }).select("name").lean();
  return { role: user.role, name: profile?.name || user.name || user.email };
}

const proposalView = ({ proposalId, kind, title, proposal, limits, forEditor, status, decision }) => ({ proposalId, kind, title, proposal, limits, forEditor, status, decision: { byName: decision?.byName ?? null, words: decision?.words ?? null, at: decision?.at ?? null } });

/** GET /api/v1/studio/proposals - an editor's own; an admin sees all. */
const listProposals = catchAsyncError(async (req, res) => {
  const who = await decider(req.user);
  const rows = await StudioProposal.find({}).sort({ proposalId: -1 }).lean();
  res.status(200).json({ success: true, proposals: rows.filter((p) => canSee(p, who)).map(proposalView) });
});

/** POST /api/v1/studio/proposals/:id/decide  { decision, words } - the person's decision (D-043). */
const decideStudioProposal = catchAsyncError(async (req, res, next) => {
  let input;
  try {
    input = cleanDecision(req.body);
  } catch (e) {
    return next(new ErrorHandler(e.message, 400));
  }
  const proposal = await StudioProposal.findOne({ proposalId: String(req.params.id) });
  if (!proposal) return next(new ErrorHandler("No such proposal.", 404));
  const who = await decider(req.user);
  const problem = decideProblem(proposal, who);
  if (problem) return next(new ErrorHandler(problem, 403));
  proposal.status = input.decision === "accept" ? "accepted" : "declined";
  proposal.decision = { byName: who.name, words: input.words, at: new Date(), deliveredAt: null };
  await proposal.save();
  res.status(200).json({ success: true, proposal: proposalView(proposal.toObject()) });
});

const runView = async (r) => {
  const { cast, progress, outfit, finish, staging, storyStyle, priceChange, buyer, runId, propertyId, requestedByName, coreId, model, state, concepts, hooks, plan, error, frames, framesPrice, clips, cut, spent, costs, remakePrice, media, idea, craft, story, photos, unchecked, usablePhotos, todo, uploads, chat, commands, updatedAt, sfx, timeline, music, clipProvider, area, linesCheck, savedClips, savedClipsView } = r;
  const urls = Object.fromEntries(await Promise.all(Object.entries(media ?? {}).map(async ([slot, m]) => [slot, await viewUrl(m.key)])));
  // The person's steps the server has not finished yet, oldest first, so the page shows a click as sent and
  // keeps its button from being clicked again while it runs.
  const pending = (commands ?? []).filter((c) => !c.doneAt).map((c) => ({ type: c.type, at: c.at, ...(c.choice ? { choice: c.choice } : {}) }));
  return { cast: cast ?? null, outfit: outfit ?? null, finish: finish ?? null, staging: staging ?? null, storyStyle: storyStyle ?? null, priceChange: priceChange ?? [], buyer: buyer ?? null, runId, propertyId, requestedByName, coreId, model: model ?? null, state, concepts, hooks, plan, error, frames: frames ?? [], framesPrice: framesPrice ?? 0, clips, cut, spent, costs: costs ?? null, remakePrice: remakePrice ?? null, urls, idea: idea ?? null, craft: craft ?? null, story: story ?? [], photos: photos ?? [], unchecked: unchecked ?? [], usablePhotos: usablePhotos ?? 0, todo: todo ?? [], uploads: (uploads ?? []).map(({ name, kind, byName, at }) => ({ name, kind, byName, at })), pending, sfx: sfx !== false, chat: (chat ?? []).map(({ role, byName, text, change = null, action = null, attachments = [], at }) => ({ role, byName, text, change, action, attachments: attachments.map((x) => x.name), at })), timeline: timeline ?? null, music: music ?? null, clipProvider: clipProvider ?? null, area: area ?? null, savedClips: savedClips ?? [], savedClipsView: savedClipsView ?? null, progress: progress ?? null, linesCheck: linesCheck ?? null, layersBytes: media?.layers?.bytes ?? null, updatedAt: updatedAt ?? null };
};

/** GET /api/v1/studio/runs - the videos in progress, newest first, and the properties ready for one. */
const listRuns = catchAsyncError(async (req, res) => {
  const isAdmin = req.user.role === "admin";
  const runs = await StudioRun.find(isAdmin ? {} : { requestedBy: req.user._id }).sort({ createdAt: -1 }).limit(100).lean();
  const ready = await StudioReady.findOne({ key: "videos" }).lean();
  res.status(200).json({ success: true, isAdmin, runs: await Promise.all(runs.map(runView)), ready: ready?.rows ?? [], checkedAt: ready?.checkedAt ?? null });
});

/** POST /api/v1/studio/runs  { propertyId, model, buyer: { icpId, stage? } } - starts a video for a property the server says is ready, written by the Claude model the editor chose. */
const startRun = catchAsyncError(async (req, res, next) => {
  const propertyId = String(req.body?.propertyId ?? "");
  let model;
  let inputs;
  try {
    model = cleanModel(req.body?.model);
    inputs = cleanStart(req.body);
  } catch (e) {
    return next(new ErrorHandler(e.message, 400));
  }
  // D-057 (Preetham, 2026-11-18): every new video is made for exactly one buyer, chosen by the editor.
  if (!inputs.buyer) return next(new ErrorHandler("Choose who this video is for: one buyer type.", 400));
  const ready = await StudioReady.findOne({ key: "videos" }).lean();
  if (!ready?.rows.some((r) => r.propertyId === propertyId && r.ready)) return next(new ErrorHandler("That property is not ready for a video.", 400));
  // Saved clips the editor picked in the asset bank (2026-12-05): each an approved clip of this property there.
  let savedClips;
  try {
    savedClips = cleanSavedClips(req.body?.savedClips);
  } catch (e) {
    return next(new ErrorHandler(e.message, 400));
  }
  if (savedClips.length && (await StudioAsset.countDocuments(savedClipsQuery(propertyId, savedClips))) !== savedClips.length) return next(new ErrorHandler("One of the picked clips is not an approved clip of this property in the asset bank. Go back to the asset bank and pick again.", 400));
  const { name } = await decider(req.user);
  // D-047, D-057: the editor's own idea and craft, if given, and the buyer go with the opening step.
  const data = { ...(inputs.idea ? { idea: inputs.idea } : {}), ...(inputs.craft ? { craft: craftData(inputs.craft) } : {}), buyer: { icp_id: inputs.buyer.icpId, awareness_stage: inputs.buyer.stage }, ...(inputs.story ? { story: inputs.story } : {}), ...(inputs.finish ? { finish: finishData(inputs.finish) } : {}), ...(inputs.outfit ? { outfit: inputs.outfit } : {}), ...(savedClips.length ? { saved_clips: savedClips } : {}) };
  const run = await StudioRun.create({ runId: newRunId(), propertyId, requestedBy: req.user._id, requestedByName: name, model, state: "queued", idea: inputs.idea, craft: inputs.craft, buyer: inputs.buyer, storyStyle: inputs.story, finish: inputs.finish, outfit: inputs.outfit, savedClips, commands: [{ type: "open", byName: name, data }] });
  res.status(201).json({ success: true, run: await runView(run.toObject()) });
});

/** One of the person's steps on a run: a pick or Gate A, collected by the server. */
const runStep = (build) =>
  catchAsyncError(async (req, res, next) => {
    const run = await StudioRun.findOne({ runId: String(req.params.id) });
    if (!run) return next(new ErrorHandler("No such video.", 404));
    const problem = actProblem(run, req.user);
    if (problem) return next(new ErrorHandler(problem, 403));
    let step;
    try {
      step = build(run, req.body);
    } catch (e) {
      // A click on a step the video has moved past: the page is out of date, so say how to see where it is.
      const stale = /is not waiting for|not ready to build|has no cut waiting|has not started yet|Only a stopped video/i.test(e.message);
      return next(new ErrorHandler(stale ? `${e.message} The page may be out of date: click Refresh from server to see where the video is.` : e.message, 400));
    }
    const { name } = await decider(req.user);
    run.commands.push({ ...step.command, byName: name });
    run.state = step.state;
    run.error = null;
    if (step.clips) run.clips = step.clips;
    if (step.frames) run.frames = step.frames;
    if (step.idea) run.idea = step.idea;
    if (step.craft) run.craft = step.craft;
    if (step.finish) run.finish = step.finish;
    if (typeof step.sfx === "boolean") run.sfx = step.sfx;
    await run.save();
    res.status(200).json({ success: true, run: await runView(run.toObject()) });
  });
/** POST /api/v1/studio/runs/:id/model  { model } - the editor changes the Claude model for the video's next writing step. */
const setRunModel = catchAsyncError(async (req, res, next) => {
  const run = await StudioRun.findOne({ runId: String(req.params.id) });
  if (!run) return next(new ErrorHandler("No such video.", 404));
  const problem = actProblem(run, req.user);
  if (problem) return next(new ErrorHandler(problem, 403));
  try {
    run.model = cleanModel(req.body?.model);
  } catch (e) {
    return next(new ErrorHandler(e.message, 400));
  }
  await run.save();
  res.status(200).json({ success: true, run: await runView(run.toObject()) });
});

const pickForRun = runStep(pickCommand);
const gateForRun = runStep(gateCommand);
const generateForRun = runStep(generateCommand);
const remakeForRun = runStep(remakeCommand);
const retryForRun = runStep(retryCommand);
const viewForRun = runStep(viewCommand);
const framesForRun = runStep(framesCommand);
const clipForRun = runStep(clipCommand);
const buildForRun = runStep(buildCommand);
const cutForRun = runStep(cutCommand);
const soundForRun = runStep(soundCommand);
// D-056: the editor says what each of the property's unchecked photos is.
const photosForRun = runStep(photosCommand);
// D-075: the editor's button and before and after, their Furnish click, and Use or Don't use on each furnished picture.
const finishForRun = runStep(finishCommand);
const stagingMakeForRun = runStep(stagingMakeCommand);
const stagingDecideForRun = runStep(stagingDecideCommand);
// People besides Maya and Ollie (Preetham, 2026-12-05): make sheets, choose one, tick who is in the video.
const castMakeForRun = runStep(castMakeCommand);
const castChooseForRun = runStep(castChooseCommand);
const castPickForRun = runStep(castPickCommand);
// D-058: the editor confirms the property's new starting price, estimate or sale dates.
const priceForRun = runStep(priceCommand);
const undoForRun = runStep(undoCommand);
const reopenForRun = runStep(reopenCommand);
const layersForRun = runStep(layersCommand);
// D-047: the editor's own concept, craft, hook, voiceover lines and camera moves.
const ideaForRun = runStep(ideaCommand);
const craftForRun = runStep(craftCommand);
const hookForRun = runStep(hookCommand);
const voForRun = runStep(voCommand);
const shotForRun = runStep(shotCommand);
// Dinesh, 2026-11-12: what Maya does in a scene, and the timing on the timeline.
const mayaForRun = runStep(mayaCommand);
const timelineForRun = runStep(timelineCommand);
// D-051: the editor's music.
const musicForRun = runStep(musicCommand);
// D-060: who makes the video's clips, treg or Higgsfield.
const providerForRun = runStep(providerCommand);
// The editor's area line (D-090).
const areaForRun = runStep(areaCommand);

/** POST /api/v1/studio/runs/:id/image (multipart: image, kind, alterations, disclosure, faithful) - the editor's own image of the property (D-047). */
const imageForRun = catchAsyncError(async (req, res, next) => {
  if (!storage()) return next(new ErrorHandler("Image storage is not set up.", 503));
  const run = await StudioRun.findOne({ runId: String(req.params.id) });
  if (!run) return next(new ErrorHandler("No such video.", 404));
  const problem = actProblem(run, req.user);
  if (problem) return next(new ErrorHandler(problem, 403));
  let image;
  try {
    image = cleanImage(run, req.body, req.file);
  } catch (e) {
    return next(new ErrorHandler(e.message, 400));
  }
  await putObject(image.key, req.file.buffer, image.contentType);
  const { name } = await decider(req.user);
  const { contentType: _type, bytes: _bytes, ...data } = image;
  run.uploads = [...(run.uploads ?? []), { key: image.key, name: image.name, kind: image.kind, byName: name, at: new Date() }];
  run.commands.push({ type: "image", data, byName: name });
  run.error = null;
  await run.save();
  res.status(200).json({ success: true, run: await runView(run.toObject()) });
});

/**
 * POST /api/v1/studio/runs/:id/cast-upload (multipart: sheet, name, idea, fictional) - the editor's own character
 * sheet (Preetham, 2026-12-05). Stored in the private bucket; the server fetches it and saves it under their name.
 */
const castUploadForRun = catchAsyncError(async (req, res, next) => {
  if (!storage()) return next(new ErrorHandler("Image storage is not set up.", 503));
  const run = await StudioRun.findOne({ runId: String(req.params.id) });
  if (!run) return next(new ErrorHandler("No such video.", 404));
  const problem = actProblem(run, req.user);
  if (problem) return next(new ErrorHandler(problem, 403));
  let sheet;
  try {
    sheet = cleanCastUpload(run, req.body, req.file);
  } catch (e) {
    return next(new ErrorHandler(e.message, 400));
  }
  await putObject(sheet.key, req.file.buffer, sheet.contentType);
  const { name } = await decider(req.user);
  const { contentType: _type, ...data } = sheet;
  run.commands.push({ type: "cast-upload", data, byName: name });
  run.error = null;
  await run.save();
  res.status(200).json({ success: true, run: await runView(run.toObject()) });
});

/**
 * POST /api/v1/studio/runs/:id/track (multipart: track, title, source, licence, licensed, moods) - a music track
 * the editor adds to the library, under their name (D-052). Stored in the private bucket; the server reads it.
 */
const trackForRun = catchAsyncError(async (req, res, next) => {
  if (!storage()) return next(new ErrorHandler("File storage is not set up.", 503));
  const run = await StudioRun.findOne({ runId: String(req.params.id) });
  if (!run) return next(new ErrorHandler("No such video.", 404));
  const problem = actProblem(run, req.user);
  if (problem) return next(new ErrorHandler(problem, 403));
  let track;
  try {
    track = cleanTrack(run, req.body, req.file);
  } catch (e) {
    return next(new ErrorHandler(e.message, 400));
  }
  await putObject(track.key, req.file.buffer, track.contentType);
  const { name } = await decider(req.user);
  const { contentType: _type, ...data } = track;
  run.commands.push({ type: "track", data, byName: name });
  run.error = null;
  await run.save();
  res.status(200).json({ success: true, run: await runView(run.toObject()) });
});
// D-052: an editor's licence for a track already in the library.
const trackRightsForRun = runStep(trackRightsCommand);

/**
 * POST /api/v1/studio/runs/:id/chat (multipart: text, files) - a message in the video's chat (D-050). The
 * attachments go to the private bucket; the server reads them through short-lived links. Changes nothing.
 */
const chatForRun = catchAsyncError(async (req, res, next) => {
  const run = await StudioRun.findOne({ runId: String(req.params.id) });
  if (!run) return next(new ErrorHandler("No such video.", 404));
  const problem = actProblem(run, req.user);
  if (problem) return next(new ErrorHandler(problem, 403));
  const files = req.files ?? [];
  if (files.length && !storage()) return next(new ErrorHandler("File storage is not set up, so files cannot be attached yet.", 503));
  let message;
  try {
    message = chatMessage(run, req.body, files);
  } catch (e) {
    return next(new ErrorHandler(e.message, 400));
  }
  for (const [i, a] of message.attachments.entries()) await putObject(a.key, files[i].buffer, a.contentType);
  const { name } = await decider(req.user);
  const attachments = message.attachments.map(({ key, name: n }) => ({ key, name: n }));
  const history = (run.chat ?? []).slice(-20).map(({ role, byName, text }) => ({ role, byName, text }));
  run.chat = [...(run.chat ?? []), { role: "editor", byName: name, text: message.text, attachments, at: new Date() }].slice(-200);
  run.markModified("chat");
  run.commands.push({ type: "chat", words: message.text, data: { history, attachments }, byName: name });
  await run.save();
  res.status(200).json({ success: true, run: await runView(run.toObject()) });
});

/** Steps that change no state and no frames: a saved length, pace and voice speed, or an added image. */
const QUIET_STEPS = new Set(["craft", "image", "view", "chat", "track", "cast-pick", "cast-upload", "cast-choose"]);

/**
 * POST /api/v1/studio/runs/poll  { updates, done, ready } with the x-studio-key header. The server
 * says what finished and collects what is waiting. A step stays waiting until it says it is done.
 */
const pollRuns = catchAsyncError(async (req, res, next) => {
  let updates;
  let ready;
  let chats;
  try {
    updates = cleanUpdates(req.body?.updates);
    chats = cleanChats(req.body?.chats);
    ready = req.body?.ready === undefined ? null : cleanReady(req.body.ready);
  } catch (e) {
    return next(new ErrorHandler(e.message, 400));
  }
  // Finished steps first, so the update from a step's own finish is not taken for a newer step waiting.
  const done = (Array.isArray(req.body?.done) ? req.body.done : []).map(String).filter((id) => mongoose.isValidObjectId(id));
  if (done.length) {
    const ids = done.map((id) => new mongoose.Types.ObjectId(id));
    await StudioRun.updateMany({ "commands._id": { $in: ids } }, { $set: { "commands.$[c].doneAt": new Date() } }, { arrayFilters: [{ "c._id": { $in: ids } }] });
  }
  for (const { runId, fields } of updates) {
    // A person may have acted since: only the latest step's result moves the state on.
    const run = await StudioRun.findOne({ runId });
    if (!run) continue;
    const open = run.commands.filter((c) => !c.doneAt);
    // A saved length or an added image moves nothing on: it never holds back the server's news.
    const waiting = open.filter((c) => !QUIET_STEPS.has(c.type)).length;
    const { state, ...rest } = fields;
    // An empty list is news for "unchecked" (D-056) and "priceChange" (D-058): every photo is checked, or the new
    // price is confirmed, so the panel goes away. A null linesCheck closes the lines pop-up (givenFields).
    const given = givenFields(rest);
    // Only a picture or clip decision still waiting shows the person something newer than this update (its
    // approve or reject is set at once); any other waiting step leaves the server's frames and clips as sent.
    // Before, any waiting step kept stale frames, so a storyboard could show nothing to approve.
    if (open.some((c) => c.type === "clip")) {
      delete given.clips;
      delete given.frames;
    }
    Object.assign(run, given, waiting > 1 ? {} : { state });
    // A step that failed the same way twice is reported to the Problems page once, for an admin (D-047).
    const stuck = /^STUCK:/.test(fields.error ?? "") ? fields.error : null;
    if (stuck && run.stuckReported !== stuck) {
      await StudioProblem.create({ user: run.requestedBy, byName: `${run.requestedByName} (reported by the Studio)`, text: stuck.slice(0, 2000), video: run.coreId ?? "" });
      run.stuckReported = stuck;
    }
    await run.save();
  }
  // Where a long step is, for the Studio's progress bar (Preetham, 2026-12-03): set or cleared, never a change of state.
  for (const p of cleanProgress(req.body?.progress)) await StudioRun.updateOne({ runId: p.runId }, { $set: { progress: p.progress } });
  // Claude's answers in the chat (D-050): added to the conversation, never a change of state.
  for (const c of chats) await StudioRun.updateOne({ runId: c.runId }, { $push: { chat: { $each: [{ role: "claude", byName: "Claude", text: c.text, change: c.change, action: c.action, at: new Date() }], $slice: -200 } } });
  if (ready) await StudioReady.updateOne({ key: "videos" }, { $set: { rows: ready, checkedAt: new Date() } }, { upsert: true });
  const open = await StudioRun.find({ commands: { $elemMatch: { doneAt: null } } }).lean();
  // An uploaded image goes to the server as a short-lived link, never as its storage key (D-047).
  const dataOf = async (c) => {
    // A chat message's attachments go as short-lived links too (D-050).
    if (c.type === "chat") return { ...c.data, attachments: await Promise.all((c.data?.attachments ?? []).map(async (a) => ({ name: a.name, url: await viewUrl(a.key) }))) };
    // An uploaded image (D-047) or music track (D-052) goes as a short-lived link, never as its storage key.
    // So does an editor's own character sheet (Preetham, 2026-12-05).
    if ((c.type !== "image" && c.type !== "track" && c.type !== "cast-upload") || !c.data?.key) return c.data;
    const { key, ...rest } = c.data;
    return { ...rest, url: await viewUrl(key) };
  };
  const commands = await Promise.all(
    open.flatMap((r) => r.commands.filter((c) => !c.doneAt).map(async (c) => ({ id: String(c._id), runId: r.runId, propertyId: r.propertyId, type: c.type, what: c.what, choice: c.choice, decision: c.decision, words: c.words, ...(c.shots?.length ? { shots: c.shots } : {}), ...(c.tags?.length ? { tags: c.tags } : {}), ...(c.data ? { data: await dataOf(c) } : {}), ...(r.model ? { model: r.model } : {}), byName: c.byName })))
  );
  res.status(200).json({ success: true, commands });
});

/** POST /api/v1/studio/runs/:id/file-link  { slot, cut } - a run's animatic, clip or cut. */
const fileLink = catchAsyncError(async (req, res, next) => {
  if (!storage()) return next(new ErrorHandler("Cut storage is not set up.", 503));
  const run = await StudioRun.findOne({ runId: String(req.params.id) }).select("coreId").lean();
  if (!run?.coreId) return next(new ErrorHandler("No such video.", 404));
  let cut;
  try {
    cut = cleanCut(`${run.coreId}/${cleanSlot(req.body?.slot)}`, req.body?.cut);
  } catch (e) {
    return next(new ErrorHandler(e.message, 400));
  }
  res.status(200).json({ success: true, uploadUrl: await uploadUrl(cut.key) });
});

/** POST /api/v1/studio/runs/:id/file  { slot, cut } - the upload finished; checked before it is shown. */
const confirmFile = catchAsyncError(async (req, res, next) => {
  if (!storage()) return next(new ErrorHandler("Cut storage is not set up.", 503));
  const run = await StudioRun.findOne({ runId: String(req.params.id) });
  if (!run?.coreId) return next(new ErrorHandler("No such video.", 404));
  let cut;
  let slot;
  try {
    slot = cleanSlot(req.body?.slot);
    cut = cleanCut(`${run.coreId}/${slot}`, req.body?.cut);
  } catch (e) {
    return next(new ErrorHandler(e.message, 400));
  }
  if ((await storedBytes(cut.key)) !== cut.bytes) return next(new ErrorHandler("The uploaded file is missing or not the right size.", 409));
  run.media = { ...(run.media ?? {}), [slot]: cut };
  run.markModified("media");
  await run.save();
  res.status(200).json({ success: true });
});

/** GET /api/v1/studio/problems - this person's reports; an admin sees everyone's. */
const listProblems = catchAsyncError(async (req, res) => {
  const isAdmin = req.user.role === "admin";
  const rows = await StudioProblem.find(isAdmin ? {} : { user: req.user._id }).sort({ createdAt: -1 }).limit(200).lean();
  res.status(200).json({ success: true, isAdmin, problems: rows.map(problemView) });
});

/** POST /api/v1/studio/problems  { text, video } */
const reportProblem = catchAsyncError(async (req, res, next) => {
  let input;
  try {
    input = cleanProblem(req.body);
  } catch (e) {
    return next(new ErrorHandler(e.message, 400));
  }
  const { name } = await decider(req.user);
  const problem = await StudioProblem.create({ ...input, user: req.user._id, byName: name });
  res.status(201).json({ success: true, problem: problemView(problem.toObject()) });
});

/** POST /api/v1/studio/problems/:id/resolve  { reply } (admin) */
const resolveProblem = catchAsyncError(async (req, res, next) => {
  let reply;
  try {
    reply = cleanReply(req.body);
  } catch (e) {
    return next(new ErrorHandler(e.message, 400));
  }
  if (!mongoose.isValidObjectId(req.params.id)) return next(new ErrorHandler("No such report.", 404));
  const { name } = await decider(req.user);
  const problem = await StudioProblem.findByIdAndUpdate(req.params.id, { status: "resolved", reply, resolvedBy: name, resolvedAt: new Date() }, { new: true });
  if (!problem) return next(new ErrorHandler("No such report.", 404));
  res.status(200).json({ success: true, problem: problemView(problem.toObject()) });
});

/** The Creative OS's own routes: the shared key instead of a signed-in person. */
const requireSyncKey = (req, res, next) => {
  if (!process.env.STUDIO_SYNC_KEY) return next(new ErrorHandler("Studio video sync is not set up.", 503));
  if (!keyMatches(process.env.STUDIO_SYNC_KEY, req.get("x-studio-key"))) return next(new ErrorHandler("Wrong sync key.", 401));
  next();
};

/**
 * GET /api/v1/studio/area-facts (sync key) - each property's area numbers for the Studio's one area line
 * (Creative OS D-090): every level's home value change and the county and metro jobs change, with source and
 * period. Only these two measures: no unemployment and no FEMA numbers in creatives (editors, 2026-12-02;
 * senior, 2026-11-28). Same file and lookup as the Property Funnel's area card.
 */
const areaFactsForStudio = catchAsyncError(async (req, res) => {
  const { upload, properties } = await getAreaFacts();
  const keep = (f) => ({ measure: f.measure, level: f.level, areaId: f.areaId, areaName: f.areaName, value: f.value, unit: f.unit, period: f.period, source: f.source, sourceLink: f.sourceLink, creditLine: f.creditLine });
  const out = {};
  for (const [slug, p] of Object.entries(properties)) {
    out[slug] = {
      zip: p.zip,
      matchedBy: p.matchedBy,
      homeValues: (p.homeValues ?? []).map(keep),
      jobs: p.facts.filter((f) => f.measure === "jobs_change_1y_pct").map(keep),
    };
  }
  res.status(200).json({ success: true, upload: upload ? { month: upload.month, fileName: upload.fileName, uploadedAt: upload.uploadedAt } : null, properties: out });
});

/** POST /api/v1/studio/videos/:coreId/cut-link  { cut } - a short-lived link to upload this cut. */
const cutLink = catchAsyncError(async (req, res, next) => {
  if (!storage()) return next(new ErrorHandler("Cut storage is not set up.", 503));
  const video = await StudioVideo.findOne({ coreId: String(req.params.coreId) }).select("coreId").lean();
  if (!video) return next(new ErrorHandler("No such video.", 404));
  let cut;
  try {
    cut = cleanCut(video.coreId, req.body?.cut);
  } catch (e) {
    return next(new ErrorHandler(e.message, 400));
  }
  res.status(200).json({ success: true, uploadUrl: await uploadUrl(cut.key) });
});

/** POST /api/v1/studio/videos/:coreId/cut  { cut } - the upload finished; the file is checked before it is shown. */
const confirmCut = catchAsyncError(async (req, res, next) => {
  if (!storage()) return next(new ErrorHandler("Cut storage is not set up.", 503));
  const video = await StudioVideo.findOne({ coreId: String(req.params.coreId) });
  if (!video) return next(new ErrorHandler("No such video.", 404));
  let cut;
  try {
    cut = cleanCut(video.coreId, req.body?.cut);
  } catch (e) {
    return next(new ErrorHandler(e.message, 400));
  }
  if ((await storedBytes(cut.key)) !== cut.bytes) return next(new ErrorHandler("The uploaded file is missing or not the right size.", 409));
  video.cut = { ...cut, uploadedAt: new Date() };
  await video.save();
  res.status(200).json({ success: true });
});

/**
 * POST /api/v1/studio/videos/sync  { videos, received } with the x-studio-key header. The Creative
 * OS sends its job summaries and the ids of the feedback it has stored; the reply is the feedback
 * it has not stored yet. An id is marked delivered only once it says so, so nothing is lost if a
 * push fails halfway.
 */
const syncVideos = catchAsyncError(async (req, res, next) => {
  let rows;
  let proposals;
  try {
    rows = cleanBatch(req.body?.videos);
    proposals = cleanProposals(req.body?.proposals);
  } catch (e) {
    return next(new ErrorHandler(e.message, 400));
  }
  const now = new Date();
  if (rows.length) await StudioVideo.bulkWrite(rows.map((r) => ({ updateOne: { filter: { coreId: r.coreId }, update: { $set: { ...r, syncedAt: now } }, upsert: true } })));
  const received = (Array.isArray(req.body?.received) ? req.body.received : []).map(String).filter((id) => mongoose.isValidObjectId(id));
  if (received.length) {
    const ids = received.map((id) => new mongoose.Types.ObjectId(id));
    await StudioVideo.updateMany({ "feedback._id": { $in: ids } }, { $set: { "feedback.$[f].deliveredAt": now } }, { arrayFilters: [{ "f._id": { $in: ids } }] });
  }
  const pending = await StudioVideo.find({ "feedback.deliveredAt": null }).select("coreId feedback").lean();
  for (const { status, ...p } of proposals) {
    await StudioProposal.updateOne({ proposalId: p.proposalId }, { $set: { ...p, syncedAt: now }, $setOnInsert: { status } }, { upsert: true });
    // Decided on that side: this one is settled, and a decision made here has reached it.
    if (status !== "proposed") await StudioProposal.updateOne({ proposalId: p.proposalId }, { $set: { status, "decision.deliveredAt": now } });
  }
  const decisions = undeliveredDecisions(await StudioProposal.find({ status: { $ne: "proposed" } }).lean());
  res.status(200).json({ success: true, stored: rows.length, feedback: undelivered(pending), decisions });
});

module.exports = { castMakeForRun, castChooseForRun, castPickForRun, castUploadForRun, areaForRun, finishForRun, stagingMakeForRun, stagingDecideForRun, providerForRun, priceForRun, photosForRun, undoForRun, trackForRun, trackRightsForRun, musicForRun, mayaForRun, timelineForRun, chatForRun, layersForRun, reopenForRun, soundForRun, viewForRun, retryForRun, me, start, answer, updateSection, updateName, addNote, listEditors, addEditor, removeEditor, setEditorAdminAccess, importInterview, updateQuestions, listVideos, addVideoFeedback, syncVideos, requireSyncKey, areaFactsForStudio, cutLink, confirmCut, listProposals, decideStudioProposal, listRuns, startRun, setRunModel, pickForRun, gateForRun, generateForRun, framesForRun, remakeForRun, clipForRun, buildForRun, cutForRun, ideaForRun, craftForRun, hookForRun, voForRun, shotForRun, imageForRun, pollRuns, fileLink, confirmFile, listProblems, reportProblem, resolveProblem };
