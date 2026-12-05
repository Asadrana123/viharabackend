// routes/studio/studioRoutes.js - the Video Studio (vihara.ai/studio)
const express = require("express");
const multer = require("multer");
const { isAuthenticated, authorizeRoles, onlyRealAdmins } = require("../../middleware/auth");
const c = require("../../controller/studio/studioController");
const cr = require("../../controller/studio/creativeController");
const ugc = require("../../controller/studio/ugcController");
const estimates = require("../../controller/studio/estimateController");
const assets = require("../../controller/studio/assetBankController");

const router = express.Router();
// An editor's image of the property (D-047): held in memory, checked, then stored in the private bucket.
// A chat message's photos and documents (D-050).
const chatUpload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 25 * 1024 * 1024, files: 5 } });
const imageUpload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 25 * 1024 * 1024, files: 1 } });
// The Estimate page's video, static or carousel: on disk, not in memory (a video can be big).
const estimateUpload = multer({ storage: multer.diskStorage({}), limits: { fileSize: 300 * 1024 * 1024, files: 10 } });

// The Creative OS, with its shared key, before the sign-in check below.
router.post("/videos/sync", c.requireSyncKey, c.syncVideos);
// Each property's area numbers for the Studio's one area line (Creative OS D-090).
router.get("/area-facts", c.requireSyncKey, c.areaFactsForStudio);
router.post("/videos/:coreId/cut-link", c.requireSyncKey, c.cutLink);
router.post("/videos/:coreId/cut", c.requireSyncKey, c.confirmCut);
router.post("/runs/poll", c.requireSyncKey, c.pollRuns);
router.post("/runs/:id/file-link", c.requireSyncKey, c.fileLink);
router.post("/runs/:id/file", c.requireSyncKey, c.confirmFile);
// Statics made in the Studio: the Creative OS asks for these on their own route.
router.post("/creatives/poll", c.requireSyncKey, cr.pollCreatives);
router.post("/creatives/:id/file-link", c.requireSyncKey, cr.creativeFileLink);
router.post("/creatives/:id/file", c.requireSyncKey, cr.confirmCreativeFile);
// UGC videos made in the Studio (D-084): the Creative OS asks for these on their own route.
router.post("/ugc/poll", c.requireSyncKey, ugc.pollUgc);
router.post("/ugc/:id/file-link", c.requireSyncKey, ugc.ugcFileLink);
router.post("/ugc/:id/file", c.requireSyncKey, ugc.confirmUgcFile);
// The asset bank: the Creative OS copies every file it made into the bucket (controller/studio/assetBankController.js).
router.post("/assets/known", c.requireSyncKey, assets.knownAssets);
router.post("/assets/link", c.requireSyncKey, assets.assetLink);
router.post("/assets", c.requireSyncKey, assets.recordAsset);
router.post("/assets/move", c.requireSyncKey, assets.moveAsset);

// Editors and admins.
router.use(isAuthenticated, authorizeRoles("editor", "admin"));
router.get("/me", c.me);
// The Asset bank page (2026-12-05): approved pictures and videos by property, to look at and reuse.
router.get("/bank", assets.bankList);
router.get("/bank/:propertyId", assets.bankForProperty);
router.post("/interview/start", c.start);
router.post("/interview/answer", c.answer);
router.put("/profile/name", c.updateName);
router.put("/profile/sections/:key", c.updateSection);
router.post("/profile/notes", c.addNote);
router.get("/videos", c.listVideos);
router.post("/videos/:coreId/feedback", c.addVideoFeedback);
router.get("/runs", c.listRuns);
router.post("/runs", c.startRun);
router.post("/runs/:id/model", c.setRunModel);
router.post("/runs/:id/pick", c.pickForRun);
router.post("/runs/:id/gate", c.gateForRun);
router.post("/runs/:id/generate", c.generateForRun);
router.post("/runs/:id/remake", c.remakeForRun);
// A stopped writing step (concepts, hooks, plan) run again, e.g. after the credits were topped up.
router.post("/runs/:id/retry", c.retryForRun);
router.post("/runs/:id/view", c.viewForRun);
router.post("/runs/:id/frames", c.framesForRun);
router.post("/runs/:id/clip", c.clipForRun);
router.post("/runs/:id/build", c.buildForRun);
router.post("/runs/:id/cut", c.cutForRun);
// D-047: the editor's own concept, craft, hook, voiceover lines, camera moves and images.
router.post("/runs/:id/idea", c.ideaForRun);
router.post("/runs/:id/craft", c.craftForRun);
router.post("/runs/:id/sound", c.soundForRun);
// D-056: the editor checks the property's photos.
router.post("/runs/:id/photos", c.photosForRun);
// D-075: the editor's button and before and after for empty rooms.
router.post("/runs/:id/finish", c.finishForRun);
router.post("/runs/:id/staging/make", c.stagingMakeForRun);
router.post("/runs/:id/staging/decide", c.stagingDecideForRun);
// People besides Maya and Ollie (Preetham, 2026-12-05): make character sheets, choose one, upload one, tick who is in.
router.post("/runs/:id/cast/make", c.castMakeForRun);
router.post("/runs/:id/cast/choose", c.castChooseForRun);
router.post("/runs/:id/cast/pick", c.castPickForRun);
router.post("/runs/:id/cast/upload", imageUpload.single("sheet"), c.castUploadForRun);
// D-058: the editor confirms the property's new price.
router.post("/runs/:id/price", c.priceForRun);
router.post("/runs/:id/undo", c.undoForRun);
router.post("/runs/:id/reopen", c.reopenForRun);
router.post("/runs/:id/layers", c.layersForRun);
router.post("/runs/:id/chat", chatUpload.array("files", 5), c.chatForRun);
router.post("/runs/:id/hook", c.hookForRun);
router.post("/runs/:id/vo", c.voForRun);
router.post("/runs/:id/shot", c.shotForRun);
// Dinesh, 2026-11-12: what Maya does in a scene, and the timing on the timeline.
router.post("/runs/:id/maya", c.mayaForRun);
router.post("/runs/:id/timeline", c.timelineForRun);
// D-051: the editor's music.
router.post("/runs/:id/music", c.musicForRun);
// D-060: who makes the video's clips, treg or Higgsfield.
router.post("/runs/:id/provider", c.providerForRun);
router.post("/runs/:id/area", c.areaForRun);
// D-052: a music track the editor adds, and an editor's licence for a track in the library.
router.post("/runs/:id/track", imageUpload.single("track"), c.trackForRun);
router.post("/runs/:id/track-rights", c.trackRightsForRun);
router.post("/runs/:id/image", imageUpload.single("image"), c.imageForRun);
// Statics made in the Studio (vihara.ai/studio/creatives).
router.get("/creatives", cr.listCreatives);
router.post("/creatives", cr.startCreative);
router.post("/creatives/:id/hook", cr.hookForCreative);
router.post("/creatives/:id/area", cr.areaForCreative);
router.post("/creatives/:id/make", cr.makeForCreative);
// A carousel's options written again by Claude, around the editor's own words (D-059).
router.post("/creatives/:id/write", cr.writeForCreative);
router.post("/creatives/:id/decide", cr.decideForCreative);
router.post("/creatives/:id/revise", cr.reviseForCreative);
router.post("/creatives/:id/photos", cr.photosForCreative);
router.post("/creatives/:id/price", cr.priceForCreative);
router.post("/creatives/:id/retry", cr.retryForCreative);
router.post("/creatives/:id/view", cr.viewForCreative);
// UGC videos made in the Studio (vihara.ai/studio/ugc, D-084 to D-088).
router.get("/ugc", ugc.listUgc);
router.post("/ugc", ugc.startUgc);
router.post("/ugc/:id/lines", ugc.linesForUgc);
router.post("/ugc/:id/approve-script", ugc.approveScriptForUgc);
router.post("/ugc/:id/picture", ugc.pictureForUgc);
router.post("/ugc/:id/furnish", ugc.furnishForUgc);
router.post("/ugc/:id/rooms", ugc.roomsForUgc);
router.post("/ugc/:id/approve-storyboard", ugc.approveStoryboardForUgc);
router.post("/ugc/:id/engine", ugc.engineForUgc);
router.post("/ugc/:id/make", ugc.makeForUgc);
router.post("/ugc/:id/clip", ugc.clipForUgc);
router.post("/ugc/:id/remake", ugc.remakeForUgc);
router.post("/ugc/:id/shot", ugc.shotForUgc);
router.post("/ugc/:id/build", ugc.buildForUgc);
router.post("/ugc/:id/layers", ugc.layersForUgc);
router.post("/ugc/:id/music", ugc.musicForUgc);
router.post("/ugc/:id/cut", ugc.cutForUgc);
router.post("/ugc/:id/photos", ugc.photosForUgc);
router.post("/ugc/:id/price", ugc.priceForUgc);
router.post("/ugc/:id/retry", ugc.retryForUgc);
router.post("/ugc/:id/view", ugc.viewForUgc);
router.get("/problems", c.listProblems);
router.post("/problems", c.reportProblem);
router.post("/problems/:id/resolve", onlyRealAdmins, c.resolveProblem);
// How a new video, static or carousel may do on Meta before it goes live.
router.get("/estimates", estimates.listEstimates);
router.get("/estimates/ads", estimates.listLinkableAds);
router.post("/estimates", estimateUpload.array("files", 10), estimates.createFromUpload);
router.post("/estimates/video/:coreId", estimates.createFromStudioVideo);
router.get("/estimates/:id", estimates.getEstimate);
router.post("/estimates/:id/link", estimates.linkEstimate);
router.get("/proposals", c.listProposals);
router.post("/proposals/:id/decide", c.decideStudioProposal);

// Admins only: real admins, never an editor with admin dashboard access (utils/adminAccess.js),
// so the Studio stays exactly as it was for every editor.
router.get("/editors", onlyRealAdmins, c.listEditors);
router.post("/editors", onlyRealAdmins, c.addEditor);
router.delete("/editors/:userId", onlyRealAdmins, c.removeEditor);
router.put("/editors/:userId/admin-access", onlyRealAdmins, c.setEditorAdminAccess);
router.post("/editors/:userId/import", onlyRealAdmins, c.importInterview);
router.put("/questions", onlyRealAdmins, c.updateQuestions);

module.exports = router;
