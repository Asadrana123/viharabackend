// scripts/textWeekendSales.js
//
// One-off, run by hand on the Render shell: Prajwal's two texts to the leads of the 5-6 Dec 2026 sales (no links).
//
//   sale     home                          text 1                  text 2                  Spanish
//   sf       241 10th St, San Francisco    Fri Dec 4, 12:00 PM PT  Sat Dec 5, 9:00 AM PT   no
//   weho     960 Larrabee St, W Hollywood   Sat Dec 5, 10:30 AM PT  Sun Dec 6, 9:00 AM PT   yes
//   elpaso   8206 Loma Vista Pl, El Paso   Sat Dec 5, 10:30 AM MT  Sun Dec 6, 9:00 AM MT   yes (cash only)
//
// Who: every lead of that home (property page, /deal and /find sign-ups: propertyLead with its slug), each phone
// number once. Test leads (QA flag, or a name starting with "test") are skipped. Spanish leads (lead.language "es") get the Spanish text where there is one.
// Someone who already got other texts from us is texted anyway.
//
// Text 2 is queued with text 1 (--text=both) and checked again at send time (routeWorker):
//   - cancelled when they replied after text 1 (origin.skipIfRepliedAfter): Maya is chatting with them instead.
//     A STOP, "remove me" or "wrong number" is a reply too; a STOP also opts them out.
//   - cancelled when text 1 did not get out (origin.afterKey): failed with no SMS copy that got out, blocked or
//     cancelled.
//
// It goes through the normal Vtext path (enqueueOutbound), so everything the other texts obey applies:
//   - Consent: the Vtext consent switch in the admin decides (user, 4 Dec 2026). ON: a number with no SMS consent
//     on file is BLOCKED. OFF: it goes out. Opt-outs and bad numbers always block.
//   - Line: iMessage first, Twilio SMS as the backup. A lead whose earlier thread is on Twilio SMS stays on it.
//   - Hours: 9 AM-8 PM in the lead's own time zone; the times above are inside that for US numbers.
//   - Pace: 3 to 5 minutes between one person and the next, from the time above.
// Each text is queued with its send time (scheduledFor), so nobody has to be awake when it goes.
//
// Safe to run twice: each phone number's text has a fixed key, so a second run adds nothing.
// A run without --send writes nothing. MUST run where DB_URI and REDIS_URL are the live ones (the Render shell).
//
//   node src/scripts/textWeekendSales.js --sale=sf --text=both          # dry run: who, what text, when (both texts)
//   node src/scripts/textWeekendSales.js --sale=sf --text=both --send   # queue both texts
//   (--text=1 or --text=2 does one of them.)
//   Options: --limit=N, --only=<phone,phone>, --at=<ISO time> (start at this time instead of the planned one)

require("dotenv").config();
const mongoose = require("mongoose");
const { DateTime } = require("luxon");
const { toUsSmsNumber } = require("../utils/usPhone");
const { nextTextingTime } = require("../utils/textingHours");
const { splitName } = require("../services/leads/buyBox");

const SALES = {
  sf: {
    slug: "241-10th-st-302-san-francisco",
    zone: "America/Los_Angeles",
    at: { 1: "2026-12-04T12:00", 2: "2026-12-05T09:00" },
    en: {
      1: (n) => `Hi ${n || "there"}, Maya here, Vihara's AI assistant. That 10th St condo you asked about sells tomorrow, starting at $795K. Still on your radar? Reply STOP to opt out.`,
      2: (n) => `Morning${n ? ` ${n}` : ""}! The 10th St condo goes at 11 today. Want a hand getting set up? Reply STOP to opt out.`,
    },
  },
  weho: {
    slug: "960-larrabee-st-west-hollywood",
    zone: "America/Los_Angeles",
    at: { 1: "2026-12-05T10:30", 2: "2026-12-06T09:00" },
    en: {
      1: (n) => `Hi ${n || "there"}, Maya here, Vihara's AI assistant. The Larrabee St condo you asked about sells tomorrow, starting at $450K. Still thinking about it? Reply STOP to opt out.`,
      2: (n) => `Morning${n ? ` ${n}` : ""}! Larrabee St goes at 11 today. Want a hand getting set up? Reply STOP to opt out.`,
    },
    es: {
      1: (n) => `Hola${n ? ` ${n}` : ""}, soy Maya, asistente de IA de Vihara. El condominio en Larrabee St que le interesó se vende mañana, desde $450K. ¿Le sigue interesando? Responda STOP para salir.`,
      2: (n) => `¡Buenos días${n ? ` ${n}` : ""}! Larrabee St se vende hoy a las 11. ¿Le ayudo a registrarse? Responda STOP para salir.`,
    },
  },
  elpaso: {
    slug: "8206-loma-vista-pl-el-paso",
    zone: "America/Denver",
    at: { 1: "2026-12-05T10:30", 2: "2026-12-06T09:00" },
    en: {
      1: (n) => `Hi ${n || "there"}, Maya here, Vihara's AI assistant. The 4-bed on Loma Vista Pl you asked about sells tomorrow, starting at $110K (cash only). Still interested? Reply STOP to opt out.`,
      2: (n) => `Morning${n ? ` ${n}` : ""}! Loma Vista Pl goes at 11 today. Want a hand getting set up? Reply STOP to opt out.`,
    },
    es: {
      1: (n) => `Hola${n ? ` ${n}` : ""}, soy Maya, asistente de IA de Vihara. La casa de 4 recámaras en Loma Vista Pl se vende mañana, desde $110K (solo efectivo). ¿Le sigue interesando? Responda STOP para salir.`,
      2: (n) => `¡Buenos días${n ? ` ${n}` : ""}! Loma Vista Pl se vende hoy a las 11. ¿Le ayudo a registrarse? Responda STOP para salir.`,
    },
  },
};

const GAP_MIN_MS = 3 * 60_000;
const GAP_MAX_MS = 5 * 60_000;
const NOT_SENT = ["failed", "blocked", "cancelled"];

const arg = (argv, name) => (argv.find((a) => a.startsWith(`--${name}=`)) || "").slice(name.length + 3);
const masked = (phone) => `${phone.slice(0, 2)}***${phone.slice(-4)}`;
const templateKey = (sale, n) => `weekend-${sale}-text${n}`;
const keyFor = (sale, n, phone) => `${templateKey(sale, n)}-${phone.replace(/\D/g, "")}`;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** The planned time of a text, as a Date (the times in SALES are the home's local time). */
const plannedAt = (sale, n) => DateTime.fromISO(SALES[sale].at[n], { zone: SALES[sale].zone }).toJSDate();

/** A lead someone on the team made to try a form: its name starts with "test" ("Test Vin", "test prajwal"). */
const isTestLead = (lead) => /^\s*test\b/i.test(String(lead.fullName || lead.firstName || ""));

/** A first name fit for a text, or "" (accents allowed, for Spanish names). */
function firstName(lead) {
  let first = splitName(lead.fullName).firstName || String(lead.firstName || "").trim();
  first = String(first || "").replace(/[.,]+$/, "");
  const emailName = String(lead.email || "").split("@")[0];
  if (!first || first === emailName || first.toLowerCase() === "there") return "";
  if (!/^\p{L}[\p{L}'’-]*$/u.test(first) || first.length < 2) return "";
  return first.charAt(0).toUpperCase() + first.slice(1).toLowerCase();
}

/** The text for one lead: Spanish when the lead is Spanish and the sale has a Spanish text. */
function textFor(sale, n, { first, language }) {
  const set = language === "es" && SALES[sale].es ? SALES[sale].es : SALES[sale].en;
  return set[n](first);
}

/** The real database and queue. Tests pass their own. */
function liveDeps() {
  const PropertyLead = require("../model/leads/propertyLeadModel");
  const Product = require("../model/property/productModel");
  const VtextMessage = require("../model/vtext/vtextMessageModel");
  const VtextContact = require("../model/vtext/vtextContactModel");
  const VtextConversation = require("../model/vtext/vtextConversationModel");
  const { enqueueOutbound } = require("../services/vtext/vtextMessageService");
  const { getSettings, isConsentRequired } = require("../services/vtext/vtextSettingsService");
  const { pingRedis } = require("../services/vtext/queue/connection");
  return {
    async loadProduct(slug) {
      return Product.findOne({ slug }).select("_id slug productName").lean();
    },
    async loadLeads(slug) {
      return PropertyLead.find({ propertySlug: slug, isQaTest: { $ne: true } })
        .select("fullName firstName phone phoneNormalized email language createdAt")
        .sort({ createdAt: 1, _id: 1 })
        .lean();
    },
    async lookups(phones, { sale, text }) {
      const contacts = await VtextContact.find({ phoneE164: { $in: phones } }).select("phoneE164 optOut consent phoneStatus lastInboundAt").lean();
      const byPhone = new Map(contacts.map((c) => [c.phoneE164, c]));
      const keys = phones.map((p) => keyFor(sale, text, p));
      const sameKey = new Set((await VtextMessage.find({ idempotencyKey: { $in: keys } }).select("idempotencyKey").lean()).map((m) => m.idempotencyKey));
      const firstTexts = new Map();
      if (text === 2) {
        const rows = await VtextMessage.find({ idempotencyKey: { $in: phones.map((p) => keyFor(sale, 1, p)) } }).select("idempotencyKey status").lean();
        for (const r of rows) firstTexts.set(r.idempotencyKey, r.status);
      }
      const convs = await VtextConversation.find({ contactId: { $in: contacts.map((c) => c._id) } }).sort({ lastMessageAt: 1 }).select("contactId channelType").lean();
      const threads = new Map();
      for (const c of convs) threads.set(String(c.contactId), { channelType: c.channelType });
      return { byPhone, sameKey, firstTexts, threads };
    },
    async consentRequired() {
      return isConsentRequired(await getSettings());
    },
    pingRedis,
    enqueueOutbound,
  };
}

/**
 * @param {object} [opts] - { argv, clock, random, gapMs, log, deps } (tests inject them; the CLI passes none)
 * @returns one run's result, or { text1, text2 } with --text=both
 */
async function run({ argv = process.argv.slice(2), clock = () => new Date(), random = Math.random, gapMs = 1000, log = console.log, deps = liveDeps() } = {}) {
  const sale = arg(argv, "sale");
  const which = arg(argv, "text");
  if (!SALES[sale]) throw new Error(`--sale must be one of: ${Object.keys(SALES).join(", ")}`);
  if (!["1", "2", "both"].includes(which)) throw new Error("--text must be 1, 2 or both");
  const common = {
    sale,
    SEND: argv.includes("--send"),
    limit: Number(arg(argv, "limit")) || 0,
    onlyPhones: arg(argv, "only").split(",").map((s) => toUsSmsNumber(s.trim())).filter(Boolean),
    now: clock(), random, gapMs, log, deps,
  };
  if (which !== "both") return runOne({ ...common, text: Number(which), atArg: arg(argv, "at") });
  // Both: text 2 is queued right after text 1, for the same people. The send-time checks (routeWorker) cancel it
  // if they reply after text 1 or text 1 does not get out.
  const text1 = await runOne({ ...common, text: 1 });
  log("\n----------------------------------------\n");
  const firstGoing = new Set((common.SEND ? text1.queued : text1.sendable).map((s) => s.phone));
  const text2 = await runOne({ ...common, text: 2, assumeFirst: firstGoing });
  return { text1, text2 };
}

async function runOne({ sale, text, SEND, limit, onlyPhones, atArg = "", assumeFirst = new Set(), now, random, gapMs, log, deps }) {
  const planned = atArg ? new Date(atArg) : plannedAt(sale, text);
  if (Number.isNaN(planned.getTime())) throw new Error("--at is not a valid time");
  const base = planned < now ? now : planned;
  const config = SALES[sale];
  const batchId = `weekend-${sale}-text${text}`;
  const out = { counted: 0, sendable: [], skipped: [], queued: [], blocked: [], failed: [] };

  const product = await deps.loadProduct(config.slug);
  if (!product) throw new Error(`No product with slug ${config.slug}.`);
  log(`Sale: ${product.productName || config.slug}. Text ${text}, planned ${DateTime.fromJSDate(planned).setZone(config.zone).toFormat("ccc LLL d, h:mm a ZZZZ")}${planned < now ? " (already past: starts now)" : ""}.`);

  const leads = await deps.loadLeads(config.slug);
  out.counted = leads.length;
  log(`Leads found: ${leads.length}`);

  // One person per phone number: the first lead with a valid number wins (a later lead's name fills a blank one).
  const byPhone = new Map();
  for (const l of leads) {
    const phone = toUsSmsNumber(l.phoneNormalized) || toUsSmsNumber(l.phone);
    const label = l.fullName || l.email || String(l._id);
    if (isTestLead(l)) { out.skipped.push({ name: label, reason: "test lead (name starts with \"test\")" }); continue; }
    if (!phone) { out.skipped.push({ name: label, reason: "not a valid US number" }); continue; }
    if (onlyPhones.length && !onlyPhones.includes(phone)) continue;
    const seen = byPhone.get(phone);
    if (seen) {
      if (!seen.first) seen.first = firstName(l);
      if (l.language === "es") seen.language = "es";
      continue;
    }
    byPhone.set(phone, { name: label, phone, first: firstName(l), language: l.language === "es" ? "es" : "en" });
  }
  const people = [...byPhone.values()];

  const look = await deps.lookups(people.map((p) => p.phone), { sale, text });
  const consentOn = await deps.consentRequired();

  let earliest = base;
  for (const p of people) {
    const contact = look.byPhone.get(p.phone);
    const skip = (reason) => out.skipped.push({ name: p.name, phone: p.phone, reason });
    if (look.sameKey.has(keyFor(sale, text, p.phone))) { skip("already queued or sent by this script"); continue; }
    if (contact?.optOut?.isOptedOut) { skip("opted out"); continue; }
    if (["bad", "invalid", "landline"].includes(contact?.phoneStatus)) { skip(`marked as a bad number (${contact.phoneStatus})`); continue; }
    if (text === 2) {
      const firstStatus = look.firstTexts.get(keyFor(sale, 1, p.phone)) || (assumeFirst.has(p.phone) ? "queued" : null);
      if (!firstStatus) { skip("did not get text 1"); continue; }
      // A failed text 1 may still have got out by its SMS copy: the send-time check decides that one.
      if (NOT_SENT.includes(firstStatus) && firstStatus !== "failed") { skip(`text 1 was ${firstStatus}`); continue; }
      if (contact?.lastInboundAt && new Date(contact.lastInboundAt) > plannedAt(sale, 1)) { skip("replied after text 1 (Maya keeps chatting)"); continue; }
    }
    if (limit > 0 && out.sendable.length >= limit) { skip("over --limit, left for a later run"); continue; }
    const thread = contact ? look.threads.get(String(contact._id)) : null;
    const sendAt = nextTextingTime(p.phone, earliest).at;
    earliest = new Date(sendAt.getTime() + GAP_MIN_MS + Math.floor(random() * (GAP_MAX_MS - GAP_MIN_MS)));
    out.sendable.push({
      ...p,
      text: textFor(sale, text, p),
      sendAt,
      consent: contact?.consent?.status || "no contact yet",
      onSms: thread?.channelType === "twilio-sms",
    });
  }

  log(consentOn
    ? "Vtext consent switch is ON: a number with no SMS consent on file will be BLOCKED."
    : "Vtext consent switch is OFF: no consent needed (opt-outs and bad numbers still block).");
  log(`\n${out.sendable.length} to text${SEND ? "" : " (DRY RUN, nothing is written)"}:`);
  for (const s of out.sendable) {
    log(`  ${s.name}  ${masked(s.phone)}  ${s.language}  consent: ${s.consent}${s.onSms ? "  (Twilio SMS, earlier thread)" : ""}  goes out ${s.sendAt.toISOString()}\n      ${s.text}`);
  }
  log(`\n${out.skipped.length} skipped:`);
  for (const s of out.skipped) log(`  ${s.name}${s.phone ? ` ${masked(s.phone)}` : ""}: ${s.reason}`);

  if (!SEND) {
    log(`\nDry run only. To queue these ${out.sendable.length} texts: node src/scripts/textWeekendSales.js --sale=${sale} --text=${text} --send (or --text=both)`);
    return out;
  }
  if (!out.sendable.length) { log("\nNothing to send."); return out; }
  if (!(await deps.pingRedis())) {
    log("\nNot sending: Redis (REDIS_URL) is not reachable, so the texts could not be queued for the workers.");
    return { ...out, refused: "redis unreachable" };
  }

  log(`\nQueuing ${out.sendable.length} texts (batch ${batchId})...`);
  for (let i = 0; i < out.sendable.length; i++) {
    const s = out.sendable[i];
    try {
      const { message, blocked, reason } = await deps.enqueueOutbound({
        to: s.phone,
        body: s.text,
        origin: {
          kind: "bulk",
          templateKey: templateKey(sale, text),
          batchId,
          propertyId: product._id,
          ...(text === 2 ? { skipIfRepliedAfter: plannedAt(sale, 1), afterKey: keyFor(sale, 1, s.phone) } : {}),
        },
        contactName: s.name,
        idempotencyKey: keyFor(sale, text, s.phone),
        scheduledFor: s.sendAt,
        channelPolicy: s.onSms ? { mode: "only", channels: ["twilio-sms"] } : undefined,
      });
      if (blocked) {
        out.blocked.push({ name: s.name, messageId: String(message._id), reason });
        log(`  BLOCKED ${s.name}: ${reason}`);
      } else {
        out.queued.push({ name: s.name, phone: s.phone, messageId: String(message._id) });
        log(`  queued  ${s.name}: message ${message._id}, goes out ${s.sendAt.toISOString()}`);
      }
    } catch (err) {
      const dup = err?.code === 11000;
      out.failed.push({ name: s.name, error: dup ? "duplicate key" : err.message });
      log(`  ${dup ? "SKIPPED (duplicate key)" : "FAILED"} ${s.name}: ${err.message}`);
    }
    if (i < out.sendable.length - 1) await sleep(gapMs);
  }
  log(`\nSummary: ${out.queued.length} queued, ${out.blocked.length} blocked, ${out.skipped.length} skipped, ${out.failed.length} failed.`);
  log(`These are only QUEUED. The Vtext workers send them at their times (Vtext dashboard, batch ${batchId}).`);
  return out;
}

module.exports = { run, textFor, firstName, plannedAt, keyFor, isTestLead, SALES };

if (require.main === module) {
  (async () => {
    await mongoose.connect(process.env.DB_URI, { serverSelectionTimeoutMS: 10000 });
    const { host, name } = mongoose.connection;
    console.log(`Database: ${name} on ${host}`);
    await run();
    await mongoose.disconnect();
    process.exit(0); // the Vtext queue keeps its Redis connection open
  })().catch((error) => {
    console.error(error);
    process.exit(1);
  });
}
