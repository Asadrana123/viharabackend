// controller/leads/leadFunnelController.js
//
// The /deal funnel (Prajwal's deal sheet tracking, 4 Dec 2026), admin only:
//   GET   /api/v1/admin/funnel?property=<slug>&from=YYYY-MM-DD&to=YYYY-MM-DD&group=day|week&exclude_test=true|false
//         unique leads per step (config/leadEvents.js order), split by language and UTM source, and per day / week
//   GET   /api/v1/admin/leads/:id/events     one lead's timeline
//   PATCH /api/v1/admin/leads/:id/test       { isTest: true|false }: mark / unmark a team test lead (and its events)
//   POST  /api/v1/admin/leads/:id/events     { event, at?, note? }: record call_held / call_no_show / won / lost
const mongoose = require("mongoose");
const catchAsyncError = require("../../middleware/catchAsyncError");
const ErrorHandler = require("../../utils/errorhandler");
const LeadEvent = require("../../model/leads/leadEventModel");
const PropertyLead = require("../../model/leads/propertyLeadModel");
const { LEAD_EVENTS, MANUAL_EVENTS } = require("../../config/leadEvents");
const { logLeadEvent } = require("../../services/leads/leadEvents");

const DAY_MS = 24 * 60 * 60 * 1000;
const isDate = (s) => /^\d{4}-\d{2}-\d{2}$/.test(String(s || ""));

/** The event filter the funnel counts from. */
function funnelMatch(q) {
  const match = {};
  if (q.property) match.propertySlug = String(q.property).trim();
  const at = {};
  if (isDate(q.from)) at.$gte = new Date(`${q.from}T00:00:00Z`);
  if (isDate(q.to)) at.$lt = new Date(new Date(`${q.to}T00:00:00Z`).getTime() + DAY_MS); // "to" is inclusive
  if (Object.keys(at).length) match.at = at;
  if (String(q.exclude_test ?? "true") !== "false") match.isTest = { $ne: true };
  return match;
}

// Steps in funnel order, each with the number of unique leads (0 for steps nobody reached).
const ordered = (rows) => {
  const by = new Map(rows.map((r) => [r._id, r.leads]));
  return LEAD_EVENTS.map((event) => ({ event, leads: by.get(event) || 0 }));
};

exports.getFunnel = catchAsyncError(async (req, res) => {
  const match = funnelMatch(req.query);
  const group = req.query.group === "week" ? "week" : "day";
  const period = group === "week"
    ? { $dateToString: { format: "%G-W%V", date: "$at" } }
    : { $dateToString: { format: "%Y-%m-%d", date: "$at" } };

  // The lead's language and UTM source, for the splits.
  const withLead = [
    { $lookup: { from: PropertyLead.collection.name, localField: "leadId", foreignField: "_id", as: "lead", pipeline: [{ $project: { language: 1, "lastTouch.utm_source": 1, "firstTouch.utm_source": 1 } }] } },
    { $set: {
      language: { $ifNull: [{ $first: "$lead.language" }, "en"] },
      utmSource: {
        $let: {
          vars: { l: { $first: "$lead" } },
          in: { $ifNull: [{ $cond: [{ $gt: ["$$l.lastTouch.utm_source", ""] }, "$$l.lastTouch.utm_source", "$$l.firstTouch.utm_source"] }, ""] },
        },
      },
    } },
  ];

  const [result] = await LeadEvent.aggregate([
    { $match: match },
    { $facet: {
      steps: [{ $group: { _id: { e: "$event", l: "$leadId" } } }, { $group: { _id: "$_id.e", leads: { $sum: 1 } } }],
      byPeriod: [
        { $group: { _id: { p: period, e: "$event", l: "$leadId" } } },
        { $group: { _id: { p: "$_id.p", e: "$_id.e" }, leads: { $sum: 1 } } },
        { $sort: { "_id.p": 1 } },
      ],
      byLanguage: [
        { $group: { _id: { e: "$event", l: "$leadId" } } },
        { $set: { leadId: "$_id.l", event: "$_id.e" } },
        ...withLead,
        { $group: { _id: { g: "$language", e: "$event" }, leads: { $sum: 1 } } },
      ],
      byUtmSource: [
        { $group: { _id: { e: "$event", l: "$leadId" } } },
        { $set: { leadId: "$_id.l", event: "$_id.e" } },
        ...withLead,
        { $group: { _id: { g: { $cond: [{ $gt: ["$utmSource", ""] }, "$utmSource", "(none)"] }, e: "$event" }, leads: { $sum: 1 } } },
      ],
    } },
  ]);

  const split = (rows, key) => {
    const out = new Map();
    for (const r of rows) {
      const k = r._id[key];
      if (!out.has(k)) out.set(k, []);
      out.get(k).push({ _id: r._id.e, leads: r.leads });
    }
    return [...out].map(([k, list]) => ({ [key === "p" ? "period" : "group"]: k, steps: ordered(list) }));
  };

  res.json({
    success: true,
    filters: { property: match.propertySlug || null, from: req.query.from || null, to: req.query.to || null, group, exclude_test: match.isTest !== undefined },
    steps: ordered(result.steps),
    by_period: split(result.byPeriod, "p"),
    by_language: split(result.byLanguage, "g"),
    by_utm_source: split(result.byUtmSource, "g"),
  });
});

async function leadOr404(id, next) {
  if (!mongoose.isValidObjectId(id)) return next(new ErrorHandler("Lead not found", 404)), null;
  const lead = await PropertyLead.findById(id).select("propertySlug isTest isQaTest ref form").lean();
  if (!lead) return next(new ErrorHandler("Lead not found", 404)), null;
  return lead;
}

exports.getLeadEvents = catchAsyncError(async (req, res, next) => {
  const lead = await leadOr404(req.params.id, next);
  if (!lead) return;
  const events = await LeadEvent.find({ leadId: lead._id }).sort({ at: 1 }).select("-dedupKey").lean();
  res.json({ success: true, lead: { _id: lead._id, ref: lead.ref || null, propertySlug: lead.propertySlug, isTest: !!lead.isTest }, events });
});

exports.setLeadTest = catchAsyncError(async (req, res, next) => {
  const lead = await leadOr404(req.params.id, next);
  if (!lead) return;
  if (typeof req.body?.isTest !== "boolean") return next(new ErrorHandler("isTest must be true or false", 400));
  const isTest = req.body.isTest;
  await PropertyLead.updateOne({ _id: lead._id }, { $set: { isTest } });
  // Keep the funnel in step: its counts read the flag on each event. A QA agent lead stays a test either way.
  await LeadEvent.updateMany({ leadId: lead._id }, { $set: { isTest: isTest || lead.isQaTest === true } });
  res.json({ success: true, isTest });
});

exports.addLeadEvent = catchAsyncError(async (req, res, next) => {
  const lead = await leadOr404(req.params.id, next);
  if (!lead) return;
  const { event, at, note } = req.body || {};
  if (!MANUAL_EVENTS.includes(event)) return next(new ErrorHandler(`event must be one of ${MANUAL_EVENTS.join(", ")}`, 400));
  const when = at ? new Date(at) : new Date();
  if (Number.isNaN(when.getTime())) return next(new ErrorHandler("at is not a date", 400));
  const saved = await logLeadEvent(lead, event, {
    source: "admin",
    at: when,
    meta: { note: note ? String(note).slice(0, 300) : undefined, by: req.user?._id ? String(req.user._id) : undefined },
  });
  if (!saved) return next(new ErrorHandler("Event not saved", 500));
  res.status(201).json({ success: true });
});
