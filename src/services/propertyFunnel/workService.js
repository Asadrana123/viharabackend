// services/propertyFunnel/workService.js
//
// Property Funnel v4: everything marketing saves from the tab, on MongoDB. Port of Prajwal's server/links.ts,
// leadwork.ts, salework.ts and mapping.ts (his versions write to Postgres tables; these write to the pf_*
// collections).
//   - UTM links (Links tab)                          pf_utm_links
//   - lead owners and tasks (lead panel)             pf_lead_owners, pf_lead_tasks
//   - sale goals and jobs (Auctions tab)             pf_sale_settings, pf_sale_tasks
//   - an organic post's property, an ad's properties and stage (Data health)
// The sale itself (date, status, starting bid) is read-only here: Manage Listings owns it.
// Every function throws InputError (a plain message, HTTP 400/404/409) or returns the saved row.

const crypto = require("crypto");
const PfUtmLink = require("../../model/propertyFunnel/pfUtmLinkModel");
const PfLeadOwner = require("../../model/propertyFunnel/pfLeadOwnerModel");
const PfLeadTask = require("../../model/propertyFunnel/pfLeadTaskModel");
const PfSaleTask = require("../../model/propertyFunnel/pfSaleTaskModel");
const PfSaleSetting = require("../../model/propertyFunnel/pfSaleSettingModel");
const PfSocialPost = require("../../model/propertyFunnel/pfSocialPostModel");
const PfAd = require("../../model/propertyFunnel/pfAdModel");
const PfAdPropertyLink = require("../../model/propertyFunnel/pfAdPropertyLinkModel");
const PfAdSetStage = require("../../model/propertyFunnel/pfAdSetStageModel");
const Product = require("../../model/property/productModel");
const { buildLink, newLinkId, sameLink } = require("./utm");
const { TEAM_NAMES } = require("./team");
const adLinks = require("./adLinksService");

class InputError extends Error {
  constructor(message, status = 400, extra = {}) {
    super(message);
    this.status = status;
    this.extra = extra;
  }
}

const validDate = (s) => typeof s === "string" && !Number.isNaN(Date.parse(s));
const validRound = (r) => r === undefined || (Number.isInteger(r) && r >= 1 && r < 100);
const onTeam = (name) => TEAM_NAMES.includes(name);
const shortId = (prefix) => `${prefix}-${crypto.randomBytes(5).toString("hex").slice(0, 8)}`;

// ---------------------------------------------------------------- UTM links

const linkOut = (l) => ({
  id: l.id, name: l.name, propertyId: l.propertyId || null, preset: l.preset, channel: l.channel, destination: l.destination,
  source: l.source, medium: l.medium, campaign: l.campaign, content: l.content ?? null, term: l.term ?? null, url: l.url, urlTags: l.urlTags,
  status: l.status, notes: l.notes ?? null, sharedWith: l.sharedWith ?? null, locked: !!l.locked,
  createdBy: l.createdBy ?? null, createdAt: new Date(l.createdAt).toISOString(),
});

/** Builds the link on the server from the inputs (the browser's URL is never trusted), refuses duplicates, saves it. */
async function createLink(body, createdBy) {
  const str = (k) => (typeof body[k] === "string" ? body[k] : "");
  const built = buildLink({
    name: str("name"), preset: str("preset"), propertyId: str("propertyId") || null, destination: str("destination"),
    campaign: str("campaign"), content: str("content"), source: str("source"), term: str("term"), notes: str("notes"),
  }, newLinkId());
  if (built.errors) throw new InputError(built.errors.join(" "), 400, { errors: built.errors });
  const dup = (await PfUtmLink.find({ status: "active" }).lean()).find((l) => sameLink(l, built.link));
  if (dup) throw new InputError(`Already saved as "${dup.name}" (${dup.id}).`, 409, { existing: linkOut(dup) });
  const doc = await PfUtmLink.create({ ...built.link, status: "active", createdBy });
  return linkOut(doc.toObject());
}

/** Rename, change notes, archive or restore, set who it has been shared with, lock or unlock. A locked link can't be archived. */
async function updateLink(id, patch) {
  const cur = await PfUtmLink.findOne({ id }).lean();
  if (!cur) throw new InputError("No link with that id", 404);
  if (patch.status !== undefined && !["active", "archived"].includes(patch.status)) throw new InputError("status must be active or archived");
  const lockedAfter = patch.locked ?? !!cur.locked;
  if (patch.status === "archived" && lockedAfter) {
    throw new InputError(`Locked: shared with ${cur.sharedWith || "someone outside Vihara"}. Unlock it before archiving.`, 409);
  }
  const set = {};
  if (typeof patch.name === "string" && patch.name.trim()) set.name = patch.name.trim().replace(/\s+/g, " ").slice(0, 120);
  if (patch.notes !== undefined) set.notes = (patch.notes && String(patch.notes).trim().slice(0, 500)) || null;
  if (patch.status) set.status = patch.status;
  if (patch.sharedWith !== undefined) set.sharedWith = (patch.sharedWith && String(patch.sharedWith).trim().slice(0, 200)) || null;
  if (typeof patch.locked === "boolean") set.locked = patch.locked;
  const next = await PfUtmLink.findOneAndUpdate({ id }, { $set: set }, { new: true }).lean();
  return linkOut(next);
}

// ---------------------------------------------------------------- lead owner and tasks

async function setOwner(leadId, owner, by) {
  if (!leadId) throw new InputError("No lead");
  if (owner === null) {
    await PfLeadOwner.deleteOne({ leadId });
    return null;
  }
  if (!onTeam(owner)) throw new InputError(`${owner} isn't on the team list`);
  await PfLeadOwner.updateOne({ leadId }, { $set: { owner, setBy: by || null } }, { upsert: true });
  return owner;
}

const taskOut = (t) => ({
  id: t.id, leadId: t.leadId, title: t.title, dueAt: new Date(t.dueAt).toISOString(), doneAt: t.doneAt ? new Date(t.doneAt).toISOString() : null,
  assignee: t.assignee ?? null, createdBy: t.createdBy ?? null, createdAt: new Date(t.createdAt).toISOString(), source: t.source || "manual",
});

async function addTask(leadId, b, by) {
  const title = typeof b.title === "string" ? b.title.trim().slice(0, 200) : "";
  if (!title) throw new InputError("A task needs a title");
  if (!validDate(b.dueAt)) throw new InputError("A task needs a due date");
  const assignee = typeof b.assignee === "string" && b.assignee ? b.assignee : null;
  if (assignee && !onTeam(assignee)) throw new InputError(`${assignee} isn't on the team list`);
  const doc = await PfLeadTask.create({
    id: shortId("tk"), leadId, title, dueAt: new Date(b.dueAt), assignee, createdBy: by || null, source: b.source === "call" ? "call" : "manual",
  });
  return taskOut(doc.toObject());
}

/** Tick off / reopen, rename, move the due date, reassign, or delete (`delete: true`). */
async function updateTask(id, b) {
  if (b.title !== undefined && (typeof b.title !== "string" || !b.title.trim())) throw new InputError("Title can't be empty");
  if (b.dueAt !== undefined && !validDate(b.dueAt)) throw new InputError("Bad due date");
  if (b.assignee !== undefined && b.assignee !== null && (typeof b.assignee !== "string" || !onTeam(b.assignee))) throw new InputError("Not on the team list");
  const cur = await PfLeadTask.findOne({ id }).lean();
  if (!cur) throw new InputError("No task with that id", 404);
  if (b.delete) {
    await PfLeadTask.deleteOne({ id });
    return null;
  }
  const set = {};
  if (b.done !== undefined) set.doneAt = b.done ? cur.doneAt || new Date() : null;
  if (typeof b.title === "string") set.title = b.title.trim().slice(0, 200);
  if (b.dueAt !== undefined) set.dueAt = new Date(b.dueAt);
  if (b.assignee !== undefined) set.assignee = b.assignee || null;
  return taskOut(await PfLeadTask.findOneAndUpdate({ id }, { $set: set }, { new: true }).lean());
}

// ---------------------------------------------------------------- sale goal and jobs

/** body: { round?, registrationGoal }. The sale itself (date, status, starting bid) is refused: Manage Listings owns it. */
async function saveGoal(propertyId, b) {
  if (["saleDate", "status", "startingBid"].some((k) => k in b)) throw new InputError("The sale date, status and starting bid are edited in Manage Listings, not here.", 409);
  if (!validRound(b.round)) throw new InputError("Round must be a whole number");
  if (!("registrationGoal" in b)) throw new InputError("Send registrationGoal");
  const goal = b.registrationGoal;
  if (goal !== null && !(Number.isInteger(goal) && goal >= 0 && goal < 10000)) throw new InputError("Goal must be a whole number");
  if (!(await Product.exists({ slug: propertyId }))) throw new InputError("No property with that slug", 404);
  await PfSaleSetting.updateOne({ propertyId, round: b.round ?? 1 }, { $set: { registrationGoal: goal } }, { upsert: true });
}

const KINDS = ["VText", "Email", "Call", "Social", "Video", "Ads", "Dev", "Other"];
const saleTaskOut = (t) => ({
  id: t.id, propertyId: t.propertyId, round: t.round ?? 1, kind: t.kind, title: t.title, dueAt: new Date(t.dueAt).toISOString(),
  doneAt: t.doneAt ? new Date(t.doneAt).toISOString() : null, assignee: t.assignee ?? null, step: t.step ?? null,
  createdBy: t.createdBy ?? null, createdAt: new Date(t.createdAt).toISOString(),
});

/** Add jobs to a sale round (the whole countdown or goal plan in one call). A step already on the round is skipped. */
async function addSaleTasks(propertyId, body, by) {
  if (!validRound(body.round)) throw new InputError("Round must be a whole number");
  const round = body.round ?? 1;
  const items = body.tasks;
  if (!Array.isArray(items) || !items.length || items.length > 30) throw new InputError("Send 1 to 30 tasks");
  if (!(await Product.exists({ slug: propertyId }))) throw new InputError("No property with that slug", 404);
  const have = new Set((await PfSaleTask.find({ propertyId, round, step: { $type: "string" } }).select("step").lean()).map((t) => t.step));
  const made = [];
  for (const raw of items) {
    const title = typeof raw.title === "string" ? raw.title.trim().slice(0, 200) : "";
    if (!title) throw new InputError("A task needs a title");
    if (!validDate(raw.dueAt)) throw new InputError("A task needs a due date");
    const assignee = typeof raw.assignee === "string" && raw.assignee ? raw.assignee : null;
    if (assignee && !onTeam(assignee)) throw new InputError(`${assignee} isn't on the team list`);
    const step = typeof raw.step === "string" && raw.step ? raw.step.slice(0, 40) : null;
    if (step && have.has(step)) continue;
    if (step) have.add(step);
    made.push({
      id: shortId("st"), propertyId, round, kind: KINDS.includes(raw.kind) ? raw.kind : "Other", title, dueAt: new Date(raw.dueAt),
      assignee, step, createdBy: by || null,
    });
  }
  if (!made.length) return [];
  try {
    const docs = await PfSaleTask.insertMany(made, { ordered: false });
    return docs.map((d) => saleTaskOut(d.toObject()));
  } catch (e) {
    if (e && e.code === 11000) return []; // another request added the same steps a moment ago
    throw e;
  }
}

async function updateSaleTask(id, b) {
  if (b.title !== undefined && (typeof b.title !== "string" || !b.title.trim())) throw new InputError("Title can't be empty");
  if (b.dueAt !== undefined && !validDate(b.dueAt)) throw new InputError("Bad due date");
  if (b.kind !== undefined && !KINDS.includes(b.kind)) throw new InputError("Unknown kind");
  if (b.assignee !== undefined && b.assignee !== null && (typeof b.assignee !== "string" || !onTeam(b.assignee))) throw new InputError("Not on the team list");
  const cur = await PfSaleTask.findOne({ id }).lean();
  if (!cur) throw new InputError("No task with that id", 404);
  if (b.delete) {
    await PfSaleTask.deleteOne({ id });
    return null;
  }
  const set = {};
  if (b.done !== undefined) set.doneAt = b.done ? cur.doneAt || new Date() : null;
  if (typeof b.title === "string") set.title = b.title.trim().slice(0, 200);
  if (b.dueAt !== undefined) set.dueAt = new Date(b.dueAt);
  if (b.kind !== undefined) set.kind = b.kind;
  if (b.assignee !== undefined) set.assignee = b.assignee || null;
  return saleTaskOut(await PfSaleTask.findOneAndUpdate({ id }, { $set: set }, { new: true }).lean());
}

// ---------------------------------------------------------------- Data health: an organic post's property, an ad's properties and stage

async function setPostProperty(postId, propertyId) {
  if (propertyId !== null && typeof propertyId !== "string") throw new InputError("propertyId must be a property slug or null");
  if (propertyId && !(await Product.exists({ slug: propertyId }))) throw new InputError("No property with that slug", 400);
  const r = await PfSocialPost.updateOne(
    { postId },
    { $set: { propertyId: propertyId || null, propertyLinkedBy: propertyId ? "manual" : "auto" } },
  );
  if (!r.matchedCount) throw new InputError("No post with that id", 404);
}

/**
 * Save one ad's edits. `propertyIds` = the properties added BY HAND (links read from the ad's own URL stay).
 * `awareness` applies to the whole ad set; null clears the override.
 */
async function saveMapping(adId, body, by) {
  const ad = await PfAd.findOne({ adId: String(adId) }).lean();
  if (!ad) throw new InputError("No ad with that id. Run the ads job.", 404);
  try {
    if (body.propertyIds) await adLinks.setAdLinks(ad.adId, body.propertyIds, by);
    if (body.awareness !== undefined) await adLinks.setAdSetStage(ad.adSetId, body.awareness, by);
  } catch (e) {
    if (e instanceof adLinks.InputError) throw new InputError(e.message);
    throw e;
  }
  const [links, stage] = await Promise.all([
    PfAdPropertyLink.find({ adId: ad.adId }).select("propertyId").lean(),
    PfAdSetStage.findOne({ adSetId: ad.adSetId }).lean(),
  ]);
  return { propertyIds: links.map((l) => l.propertyId), awareness: stage ? stage.awareness : ad.awarenessAuto, adSetId: ad.adSetId };
}

module.exports = {
  InputError, createLink, updateLink, setOwner, addTask, updateTask, saveGoal, addSaleTasks, updateSaleTask, setPostProperty, saveMapping,
  linkOut, taskOut, saleTaskOut,
};
