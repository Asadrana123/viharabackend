// scripts/backfillLeadEvents.js
//
// One-off (Prajwal's deal sheet tracking, 4 Dec 2026): the /deal funnel's events for leads that signed up before
// lead_events existed, from what the leads already record:
//   form_submitted    lead.createdAt
//   sheet_email_sent  dealSheet.sentAt
//   sheet_viewed      dealSheet.firstOpenedAt (when openCount > 0)
//   apply_shown       financing_disclaimer_shown_at
//   registered        an auction registration for the same property with the lead's email (its createdAt)
//   approved_to_bid   that registration, when approved (its updatedAt)
// It also marks team test leads (services/leads/testLeads.js: @vihara.ai, "+test", TEST_LEAD_PHONES) as isTest.
// Email opens / clicks, PDF downloads and bookings before today were never recorded per lead: not backfilled.
// A step the lead already has an event for is skipped, so running it twice adds nothing.
//
//   node src/scripts/backfillLeadEvents.js           # dry run, writes nothing
//   node src/scripts/backfillLeadEvents.js --apply   # writes

try { require("dotenv").config(); } catch (_) { /* env already set on Render */ }

const mongoose = require("mongoose");
const PropertyLead = require("../model/leads/propertyLeadModel");
const LeadEvent = require("../model/leads/leadEventModel");
const AuctionRegistration = require("../model/bidding/auctionRegistration");
const Product = require("../model/property/productModel");
const { logLeadEvent } = require("../services/leads/leadEvents");
const { isTestSignup } = require("../services/leads/testLeads");

const APPLY = process.argv.includes("--apply");

async function main() {
  await mongoose.connect(process.env.DB_URI);
  const leads = await PropertyLead.find({ form: "deal" })
    .select("propertySlug email phoneNormalized isTest isQaTest createdAt dealSheet financing_disclaimer_shown_at")
    .lean();
  const slugs = [...new Set(leads.map((l) => l.propertySlug))];
  const products = await Product.find({ slug: { $in: slugs } }).select("_id slug").lean();
  const productIdBySlug = new Map(products.map((p) => [p.slug, p._id]));

  const counts = {};
  let marked = 0;
  for (const lead of leads) {
    if (!lead.isTest && isTestSignup(lead)) {
      marked += 1;
      if (APPLY) await PropertyLead.updateOne({ _id: lead._id }, { $set: { isTest: true } });
      lead.isTest = true;
    }
    const have = new Set(await LeadEvent.distinct("event", { leadId: lead._id }));
    const wanted = [];
    wanted.push(["form_submitted", lead.createdAt, { source: "form" }]);
    if (lead.dealSheet?.sentAt) wanted.push(["sheet_email_sent", lead.dealSheet.sentAt, {}]);
    if (lead.dealSheet?.openCount > 0) wanted.push(["sheet_viewed", lead.dealSheet.firstOpenedAt || lead.dealSheet.lastOpenedAt, { source: "web" }]);
    if (lead.financing_disclaimer_shown_at) wanted.push(["apply_shown", lead.financing_disclaimer_shown_at, { source: "form" }]);
    const auctionId = productIdBySlug.get(lead.propertySlug);
    if (auctionId && lead.email) {
      const reg = await AuctionRegistration.findOne({ auctionId, email: new RegExp(`^${lead.email.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}$`, "i") })
        .sort({ createdAt: 1 }).select("_id status createdAt updatedAt").lean();
      if (reg) {
        wanted.push(["registered", reg.createdAt, { source: "web", dedupKey: `registered|${reg._id}`, meta: { registrationId: String(reg._id) } }]);
        if (reg.status === "approved") wanted.push(["approved_to_bid", reg.updatedAt, { source: "admin", dedupKey: `approved_to_bid|${reg._id}`, meta: { registrationId: String(reg._id) } }]);
      }
    }
    for (const [event, at, o] of wanted) {
      if (have.has(event) || !at) continue;
      counts[event] = (counts[event] || 0) + 1;
      if (APPLY) await logLeadEvent(lead, event, { source: "system", ...o, at, meta: { ...(o.meta || {}), backfill: true } });
    }
  }
  console.log(`${leads.length} /deal leads, ${marked} marked as team tests`);
  console.log(APPLY ? "Events written:" : "Events to write (dry run, nothing written):", counts);
  await mongoose.disconnect();
}

main().catch(async (err) => {
  console.error(err);
  await mongoose.disconnect();
  process.exit(1);
});
