// controller/propertyFunnel/propertyFunnelController.js
//
// Property Funnel admin tab (Prajwal's package, vihara-next components/admin/PropertyFunnel).
//   GET /api/v1/admin-analytics/property-funnel?days=N   admin only (routes/analytics/adminAnalyticsRoutes.js)
//   days: 14 to 400, default 60
//
// PROPERTY_FUNNEL_SOURCE=db sends the real Dataset (lib/property-funnel/contract.ts in vihara-next).
// Anything else (the default) answers { source: "sample" } and the tab shows its built-in sample data,
// so the tab works before the real data is switched on.
const catchAsyncError = require("../../middleware/catchAsyncError");
const Errorhandler = require("../../utils/errorhandler");
const { getPropertyFunnelDataset } = require("../../services/propertyFunnel/propertyFunnelService");

exports.getPropertyFunnel = catchAsyncError(async (req, res, next) => {
  res.set("Cache-Control", "no-store");
  if (process.env.PROPERTY_FUNNEL_SOURCE !== "db") {
    return res.status(200).json({ success: true, source: "sample" });
  }
  try {
    const dataset = await getPropertyFunnelDataset({ days: req.query.days });
    return res.status(200).json({ success: true, source: "db", dataset });
  } catch (error) {
    console.error("[property-funnel] build failed:", error);
    return next(new Errorhandler("Could not build the Property Funnel data right now. Try again in a minute.", 500));
  }
});

// ---------------------------------------------------------------- step 6: ad links and Cold / Warm / Hot
//   GET /api/v1/admin-analytics/property-funnel/ad-links?days=30|60|90
//   PUT /api/v1/admin-analytics/property-funnel/ad-links/:adId          { propertyIds: ["<slug>", ...] }
//   PUT /api/v1/admin-analytics/property-funnel/ad-sets/:adSetId/stage  { awareness: "Cold" | "Warm" | "Hot" | null }
const adLinks = require("../../services/propertyFunnel/adLinksService");

const adminName = (req) => [req.user && req.user.name, req.user && req.user.last_name].filter(Boolean).join(" ") || null;
const LINK_DAYS = [30, 60, 90];

async function answer(res, next, work) {
  try {
    return res.status(200).json({ success: true, ...(await work()) });
  } catch (error) {
    if (error instanceof adLinks.InputError) return next(new Errorhandler(error.message, 400));
    console.error("[property-funnel] ad links:", error);
    return next(new Errorhandler("Could not save that right now. Try again in a minute.", 500));
  }
}

exports.getFunnelAdLinks = catchAsyncError(async (req, res, next) => {
  const days = LINK_DAYS.includes(Number(req.query.days)) ? Number(req.query.days) : 30;
  return answer(res, next, () => adLinks.getAdLinks({ days }));
});

exports.setFunnelAdLinks = catchAsyncError(async (req, res, next) =>
  answer(res, next, async () => ({ links: await adLinks.setAdLinks(req.params.adId, req.body && req.body.propertyIds, adminName(req)) })));

exports.setFunnelAdSetStage = catchAsyncError(async (req, res, next) =>
  answer(res, next, () => adLinks.setAdSetStage(req.params.adSetId, req.body ? req.body.awareness : undefined, adminName(req))));

// ---------------------------------------------------------------- v4: what marketing saves from the tab
//   POST   /property-funnel/links                      { name, preset, propertyId, destination, campaign, content, source, term, notes } → 201 { link }
//   PATCH  /property-funnel/links/:id                  { name?, notes?, status?, sharedWith?, locked? } → { link }
//   POST   /property-funnel/leads/:leadId/owner        { owner: "<first name>" | null } → { owner }
//   POST   /property-funnel/leads/:leadId/tasks        { title, dueAt, assignee?, source? } → 201 { task }
//   PATCH  /property-funnel/tasks/:id                  { done?, title?, dueAt?, assignee?, delete? } → { task }
//   PATCH  /property-funnel/sales/:propertyId          { round?, registrationGoal } → { ok }
//   POST   /property-funnel/sales/:propertyId/tasks    { round?, tasks: [...] } → { tasks }
//   PATCH  /property-funnel/sale-tasks/:id             { done?, title?, dueAt?, kind?, assignee?, delete? } → { task }
//   GET    /property-funnel/sales/:propertyId/meta     ?days=30&adIds=a,b → { live }
//   PATCH  /property-funnel/posts/:postId              { propertyId: slug | null } → { ok }
//   POST   /property-funnel/ads/:adId/mapping          { propertyIds?, awareness? } → { propertyIds, awareness, adSetId }
//   POST   /property-funnel/leads/:leadId/stage        { stage: qualified|registered|bid|won, value?, undo? } → MetaStageState (sends ONE Conversions API event)
//   POST   /property-funnel/ads/:adId/tracking-tags    { name? } → { urlTags, link, created }  (Fix in Meta: changes the ad in Meta through Zernio)
const work = require("../../services/propertyFunnel/workService");
const { liveMeta } = require("../../services/propertyFunnel/liveAds");
const tagFix = require("../../services/propertyFunnel/tagFixService");
const leadStages = require("../../services/propertyFunnel/leadStageService");

/** First name only: the tab stores people by first name (lib/team.ts). */
const firstName = (req) => (req.user && req.user.name ? String(req.user.name).trim().split(/\s+/)[0] : null);

// Answers in the shape the tab reads: { error } for a problem, plus anything the screen needs ({ errors }, { existing }).
async function reply(res, next, status, run) {
  try {
    return res.status(status).json({ success: true, ...(await run()) });
  } catch (error) {
    if (error instanceof work.InputError || error instanceof adLinks.InputError) {
      const code = error.status || 400;
      return res.status(code).json({ success: false, message: error.message, error: error.message, ...(error.extra || {}) });
    }
    console.error("[property-funnel] save failed:", error);
    return next(new Errorhandler("Could not save that right now. Try again in a minute.", 500));
  }
}

exports.createFunnelLink = catchAsyncError(async (req, res, next) =>
  reply(res, next, 201, async () => ({ link: await work.createLink(req.body || {}, firstName(req)) })));

exports.updateFunnelLink = catchAsyncError(async (req, res, next) =>
  reply(res, next, 200, async () => ({ link: await work.updateLink(req.params.id, req.body || {}) })));

exports.setFunnelLeadOwner = catchAsyncError(async (req, res, next) =>
  reply(res, next, 200, async () => {
    const o = req.body && req.body.owner;
    return { owner: await work.setOwner(req.params.leadId, typeof o === "string" && o ? o : null, firstName(req)) };
  }));

exports.addFunnelLeadTask = catchAsyncError(async (req, res, next) =>
  reply(res, next, 201, async () => ({ task: await work.addTask(req.params.leadId, req.body || {}, firstName(req)) })));

exports.updateFunnelLeadTask = catchAsyncError(async (req, res, next) =>
  reply(res, next, 200, async () => ({ task: await work.updateTask(req.params.id, req.body || {}) })));

exports.saveFunnelSaleGoal = catchAsyncError(async (req, res, next) =>
  reply(res, next, 200, async () => { await work.saveGoal(req.params.propertyId, req.body || {}); return { ok: true }; }));

exports.addFunnelSaleTasks = catchAsyncError(async (req, res, next) =>
  reply(res, next, 200, async () => ({ tasks: await work.addSaleTasks(req.params.propertyId, req.body || {}, firstName(req)) })));

exports.updateFunnelSaleTask = catchAsyncError(async (req, res, next) =>
  reply(res, next, 200, async () => ({ task: await work.updateSaleTask(req.params.id, req.body || {}) })));

exports.getFunnelSaleMeta = catchAsyncError(async (req, res, next) =>
  reply(res, next, 200, async () => {
    const days = Math.min(90, Math.max(7, Number(req.query.days) || 30));
    const adIds = String(req.query.adIds || "").split(",").map((x) => x.trim()).filter(Boolean).slice(0, 200);
    return { live: await liveMeta(req.params.propertyId, adIds, days) };
  }));

// The stage state is the response itself (the lead panel reads it as is), plus success.
exports.setFunnelLeadStage = catchAsyncError(async (req, res, next) =>
  reply(res, next, 200, async () => leadStages.setStage(req.params.leadId, req.body || {}, firstName(req))));

exports.fixFunnelAdTags = catchAsyncError(async (req, res, next) =>
  reply(res, next, 200, async () => ({ ...(await tagFix.fixAdTags(req.params.adId, { name: req.body && req.body.name, createdBy: firstName(req) })), sample: false })));

exports.setFunnelPostProperty = catchAsyncError(async (req, res, next) =>
  reply(res, next, 200, async () => { await work.setPostProperty(req.params.postId, req.body ? req.body.propertyId : undefined); return { ok: true }; }));

exports.saveFunnelAdMapping = catchAsyncError(async (req, res, next) =>
  reply(res, next, 200, async () => {
    const b = req.body || {};
    const propertyIds = Array.isArray(b.propertyIds) ? b.propertyIds.filter((x) => typeof x === "string") : undefined;
    const awareness = b.awareness === null ? null : typeof b.awareness === "string" ? b.awareness : undefined;
    if (!propertyIds && awareness === undefined) throw new work.InputError("Send propertyIds or awareness");
    return work.saveMapping(req.params.adId, { propertyIds, awareness }, firstName(req));
  }));

// Sending to Meta (the lead-stage buttons and Fix in Meta) is not connected: it needs a real test against Meta first.
exports.notConnected = (what) => (req, res) =>
  res.status(501).json({ success: false, message: `${what} isn't connected yet.`, error: `${what} isn't connected yet.` });

// ---------------------------------------------------------------- area facts (Signal Terminal, government data only)
//   GET  /api/v1/admin-analytics/property-funnel/area-facts          { upload, properties: { <slug>: { facts, hidden, ... } } }
//   POST /api/v1/admin-analytics/property-funnel/area-facts/upload   multipart "file": area-facts-YYYY-MM.zip (or .csv)
// A file with any bad row is refused whole: { success: false, error, problems: [...] }, and the old month stays.
const areaFacts = require("../../services/propertyFunnel/areaFactsService");

exports.getFunnelAreaFacts = catchAsyncError(async (req, res, next) => {
  res.set("Cache-Control", "no-store");
  try {
    return res.status(200).json({ success: true, ...(await areaFacts.getAreaFacts()) });
  } catch (error) {
    console.error("[property-funnel] area facts read failed:", error);
    return next(new Errorhandler("Could not read the area numbers right now. Try again in a minute.", 500));
  }
});

exports.uploadFunnelAreaFacts = catchAsyncError(async (req, res, next) => {
  if (!req.file) {
    return res.status(400).json({ success: false, error: "Choose the area-facts zip from the Drive folder first.", message: "No file" });
  }
  try {
    const by = [req.user && req.user.name, req.user && req.user.last_name].filter(Boolean).join(" ") || (req.user && req.user.email) || null;
    const upload = await areaFacts.uploadAreaFacts(req.file.buffer, req.file.originalname, by);
    return res.status(200).json({ success: true, upload });
  } catch (error) {
    if (error instanceof areaFacts.AreaFactsError) {
      return res.status(400).json({ success: false, error: error.message, message: error.message, problems: error.problems });
    }
    console.error("[property-funnel] area facts upload failed:", error);
    return next(new Errorhandler("Could not load that file right now. The old numbers are still in place. Try again in a minute.", 500));
  }
});
