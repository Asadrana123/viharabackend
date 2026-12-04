// Tests for scripts/textWeekendSales.js (Prajwal's two texts for the 5-6 Dec 2026 sales) and the send-time check
// that cancels a second text when the person replied after the first (routeWorker, origin.skipIfRepliedAfter).
const { test } = require("node:test");
const assert = require("node:assert/strict");
const mongoose = require("mongoose");
const { run, textFor, firstName, plannedAt, keyFor, isTestLead } = require("../../scripts/textWeekendSales");

const NOW = new Date("2026-12-04T18:00:00Z"); // Fri 10 AM PT, before every planned time
const PRODUCT = { _id: "p1", slug: "x", productName: "Test home" };
const lead = (n, phone, over = {}) => ({ _id: `l${n}`, fullName: `${["Ann", "Ben", "Cara"][n - 1]} Smith`, phone, phoneNormalized: phone, email: `p${n}@x.com`, language: "en", createdAt: new Date(2026, 10, n), ...over });
const LEADS = [lead(1, "+14155550101"), lead(2, "+13105550102", { language: "es", fullName: "josé garcía" }), lead(3, "+12135550103")];

function fakeDeps(over = {}) {
  const calls = [];
  return {
    calls,
    deps: {
      loadProduct: async () => PRODUCT,
      loadLeads: async () => LEADS,
      lookups: async () => ({ byPhone: new Map(), sameKey: new Set(), firstTexts: new Map(), threads: new Map() }),
      consentRequired: async () => false,
      pingRedis: async () => true,
      enqueueOutbound: async (a) => { calls.push(a); return { message: { _id: `m${calls.length}` } }; },
      ...over,
    },
  };
}
const go = (deps, argv, clock = () => NOW) => run({ argv, clock, random: () => 0, gapMs: 0, log: () => {}, deps });

// ---- wording ----

test("Prajwal's wording, with no links; Spanish only where the sale has it", () => {
  assert.equal(textFor("sf", 1, { first: "Leah", language: "en" }), "Hi Leah, Maya here, Vihara's AI assistant. That 10th St condo you asked about sells tomorrow, starting at $795K. Still on your radar? Reply STOP to opt out.");
  assert.equal(textFor("sf", 1, { first: "Leah", language: "es" }), textFor("sf", 1, { first: "Leah", language: "en" }), "SF has no Spanish text");
  assert.equal(textFor("weho", 2, { first: "Ana", language: "es" }), "¡Buenos días Ana! Larrabee St se vende hoy a las 11. ¿Le ayudo a registrarse? Responda STOP para salir.");
  assert.match(textFor("elpaso", 1, { first: "Ana", language: "en" }), /\$110K \(cash only\)/);
  assert.match(textFor("elpaso", 1, { first: "Ana", language: "es" }), /solo efectivo/);
  for (const sale of ["sf", "weho", "elpaso"]) for (const n of [1, 2]) for (const language of ["en", "es"]) {
    assert.doesNotMatch(textFor(sale, n, { first: "Ana", language }), /http|vihara\.ai/);
  }
});

test("no first name: Hi there, Morning!, Hola, and ¡Buenos días! (never a stray space)", () => {
  assert.match(textFor("sf", 1, { first: "", language: "en" }), /^Hi there, Maya here/);
  assert.match(textFor("sf", 2, { first: "", language: "en" }), /^Morning! The 10th St/);
  assert.match(textFor("weho", 1, { first: "", language: "es" }), /^Hola, soy Maya/);
  assert.match(textFor("weho", 2, { first: "", language: "es" }), /^¡Buenos días! Larrabee/);
});

test("first names: accents kept, emails and initials dropped", () => {
  assert.equal(firstName({ fullName: "josé garcía" }), "José");
  assert.equal(firstName({ fullName: "JOHN SMITH" }), "John");
  assert.equal(firstName({ fullName: "j." }), "");
  assert.equal(firstName({ fullName: "", firstName: "steve", email: "steve@x.com" }), "");
});

test("test leads are skipped: a name starting with \"test\", any case", async () => {
  assert.equal(isTestLead({ fullName: "Test Vin" }), true);
  assert.equal(isTestLead({ fullName: "test prajwal" }), true);
  assert.equal(isTestLead({ fullName: "TEST" }), true);
  assert.equal(isTestLead({ fullName: "Testa Rossi" }), false, "a real name that only starts with the letters");
  assert.equal(isTestLead({ fullName: "Ann Test" }), false);
  const { deps, calls } = fakeDeps({ loadLeads: async () => [...LEADS, lead(1, "+17019236106", { fullName: "test prajwal" })] });
  const out = await go(deps, ["--sale=weho", "--text=1", "--send"]);
  assert.equal(calls.length, 3);
  assert.ok(out.skipped.some((s) => /test lead/.test(s.reason)));
});

test("planned times are the home's local time", () => {
  assert.equal(plannedAt("sf", 1).toISOString(), "2026-12-04T20:00:00.000Z"); // Fri 12 PM PT
  assert.equal(plannedAt("sf", 2).toISOString(), "2026-12-05T17:00:00.000Z"); // Sat 9 AM PT
  assert.equal(plannedAt("weho", 1).toISOString(), "2026-12-05T18:30:00.000Z"); // Sat 10:30 AM PT
  assert.equal(plannedAt("elpaso", 1).toISOString(), "2026-12-05T17:30:00.000Z"); // Sat 10:30 AM MT
  assert.equal(plannedAt("elpaso", 2).toISOString(), "2026-12-06T16:00:00.000Z"); // Sun 9 AM MT
});

// ---- the run ----

test("dry run queues nothing; bad --sale or --text refuses", async () => {
  const { deps, calls } = fakeDeps();
  const out = await go(deps, ["--sale=weho", "--text=1"]);
  assert.equal(out.sendable.length, 3);
  assert.equal(calls.length, 0);
  await assert.rejects(go(deps, ["--sale=nyc", "--text=1"]), /--sale/);
  await assert.rejects(go(deps, ["--sale=sf", "--text=3"]), /--text/);
});

test("--send: text 1 at the planned time, 3+ minutes apart, Spanish for a Spanish lead, the home on the text", async () => {
  const { deps, calls } = fakeDeps();
  await go(deps, ["--sale=weho", "--text=1", "--send"]);
  assert.equal(calls.length, 3);
  assert.equal(calls[0].scheduledFor.toISOString(), "2026-12-05T18:30:00.000Z");
  assert.equal(calls[1].scheduledFor - calls[0].scheduledFor, 180000);
  assert.match(calls[1].body, /^Hola José, soy Maya/);
  assert.equal(calls[0].idempotencyKey, "weekend-weho-text1-14155550101");
  assert.equal(calls[0].origin.propertyId, "p1");
  assert.equal(calls[0].origin.skipIfRepliedAfter, undefined, "text 1 always goes");
});

test("a planned time already past starts now", async () => {
  const { deps, calls } = fakeDeps();
  const late = new Date("2026-12-04T20:30:00Z"); // 12:30 PM PT, after SF text 1's noon
  await go(deps, ["--sale=sf", "--text=1", "--send"], () => late);
  assert.equal(calls[0].scheduledFor.toISOString(), late.toISOString());
});

test("text 2: only people whose text 1 went out and who have not replied; it carries the reply check", async () => {
  const contacts = new Map([
    ["+14155550101", { _id: "c1" }],
    ["+13105550102", { _id: "c2", lastInboundAt: new Date("2026-12-04T21:00:00Z") }], // replied after SF text 1
  ]);
  const firstTexts = new Map([
    [keyFor("sf", 1, "+14155550101"), "delivered"],
    [keyFor("sf", 1, "+13105550102"), "delivered"],
    [keyFor("sf", 1, "+12135550103"), "blocked"],
  ]);
  const { deps, calls } = fakeDeps({ lookups: async () => ({ byPhone: contacts, sameKey: new Set(), firstTexts, threads: new Map() }) });
  const out = await go(deps, ["--sale=sf", "--text=2", "--send"]);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].to, "+14155550101");
  assert.equal(calls[0].origin.skipIfRepliedAfter.toISOString(), plannedAt("sf", 1).toISOString());
  assert.equal(calls[0].origin.afterKey, keyFor("sf", 1, "+14155550101"));
  assert.deepEqual(out.skipped.map((s) => s.reason).sort(), ["replied after text 1 (Maya keeps chatting)", "text 1 was blocked"]);
});

test("text 2: a failed text 1 is left to the send-time check (its SMS copy may have got out)", async () => {
  const firstTexts = new Map(LEADS.map((l) => [keyFor("sf", 1, l.phone), "failed"]));
  const { deps, calls } = fakeDeps({ lookups: async () => ({ byPhone: new Map(), sameKey: new Set(), firstTexts, threads: new Map() }) });
  await go(deps, ["--sale=sf", "--text=2", "--send"]);
  assert.equal(calls.length, 3);
});

test("--text=both: text 1 then text 2 for the same people, text 2 at its own time with both checks", async () => {
  const { deps, calls } = fakeDeps();
  const out = await go(deps, ["--sale=elpaso", "--text=both", "--send"]);
  assert.equal(out.text1.queued.length, 3);
  assert.equal(out.text2.queued.length, 3);
  const second = calls.filter((c) => c.origin.templateKey === "weekend-elpaso-text2");
  assert.equal(second.length, 3);
  // Sun 9 AM MT is 8 AM for this 415 (California) number, so it waits for 9 AM there: the lead's own hours win.
  assert.equal(second[0].scheduledFor.toISOString(), "2026-12-06T17:00:00.000Z");
  assert.equal(second[0].origin.afterKey, "weekend-elpaso-text1-14155550101");
  assert.match(second[1].body, /^¡Buenos días José!/);

  const dry = fakeDeps();
  const plan = await go(dry.deps, ["--sale=weho", "--text=both"]);
  assert.equal(plan.text2.sendable.length, 3, "the dry run shows text 2 for everyone text 1 would reach");
  assert.equal(dry.calls.length, 0);
});

test("opted out, bad numbers and repeats are skipped; an SMS thread stays on Twilio", async () => {
  const contacts = new Map([
    ["+14155550101", { _id: "c1", optOut: { isOptedOut: true } }],
    ["+13105550102", { _id: "c2", phoneStatus: "landline" }],
    ["+12135550103", { _id: "c3" }],
  ]);
  const { deps, calls } = fakeDeps({
    loadLeads: async () => [...LEADS, lead(1, "+14155550101")],
    lookups: async () => ({ byPhone: contacts, sameKey: new Set(), firstTexts: new Map(), threads: new Map([["c3", { channelType: "twilio-sms" }]]) }),
  });
  await go(deps, ["--sale=elpaso", "--text=1", "--send"]);
  assert.equal(calls.length, 1);
  assert.deepEqual(calls[0].channelPolicy, { mode: "only", channels: ["twilio-sms"] });
});

// ---- the send-time check (routeWorker), with a throwaway local Mongo; skipped when none is running ----

test("routeWorker cancels a text 2 when the person replied after text 1, or text 1 did not get out", async (t) => {
  const queues = require("../vtext/queue/queues");
  queues.getRouteQueue = () => ({ add: async () => ({}) });
  const VtextMessage = require("../../model/vtext/vtextMessageModel");
  const VtextContact = require("../../model/vtext/vtextContactModel");
  const { processRouteJob } = require("./workers/routeWorker");
  try {
    await mongoose.connect("mongodb://127.0.0.1:27017/vihara_weekend_sales_test", { serverSelectionTimeoutMS: 2000 });
  } catch {
    return t.skip("no local Mongo");
  }
  try {
    const anchor = new Date("2026-12-04T20:00:00Z");
    const contact = await VtextContact.create({ phoneE164: "+14155550199", phoneStatus: "valid", source: "admin", lastInboundAt: new Date(anchor.getTime() + 60_000) });
    const msg = await VtextMessage.create({
      direction: "out", contactId: contact._id, body: "Morning!", status: "queued", idempotencyKey: "weekend-test-1",
      origin: { kind: "bulk", templateKey: "weekend-sf-text2", skipIfRepliedAfter: anchor },
    });
    await processRouteJob({ data: { messageId: String(msg._id) } });
    const after = await VtextMessage.findById(msg._id);
    assert.equal(after.status, "cancelled");
    assert.match(after.statusHistory.at(-1).detail, /replied since the first text/);

    // Text 1 failed and its SMS copy failed too: text 2 is cancelled.
    const quiet = await VtextContact.create({ phoneE164: "+14155550198", phoneStatus: "valid", source: "admin" });
    const first = await VtextMessage.create({ direction: "out", contactId: quiet._id, body: "Hi", status: "failed", idempotencyKey: "weekend-test-first" });
    await VtextMessage.create({ direction: "out", contactId: quiet._id, body: "Hi", status: "failed", idempotencyKey: "weekend-test-first-sms", fallbackOf: first._id });
    const second = await VtextMessage.create({
      direction: "out", contactId: quiet._id, body: "Morning!", status: "queued", idempotencyKey: "weekend-test-2",
      origin: { kind: "bulk", templateKey: "weekend-sf-text2", skipIfRepliedAfter: anchor, afterKey: "weekend-test-first" },
    });
    await processRouteJob({ data: { messageId: String(second._id) } });
    const cancelled = await VtextMessage.findById(second._id);
    assert.equal(cancelled.status, "cancelled");
    assert.match(cancelled.statusHistory.at(-1).detail, /first text did not go out/);

    // Text 1 failed on iMessage but its SMS copy was delivered: text 2 is not cancelled by this check.
    const quiet2 = await VtextContact.create({ phoneE164: "+14155550197", phoneStatus: "valid", source: "admin" });
    const first2 = await VtextMessage.create({ direction: "out", contactId: quiet2._id, body: "Hi", status: "failed", idempotencyKey: "weekend-test-first2" });
    await VtextMessage.create({ direction: "out", contactId: quiet2._id, body: "Hi", status: "delivered", idempotencyKey: "weekend-test-first2-sms", fallbackOf: first2._id });
    const third = await VtextMessage.create({
      direction: "out", contactId: quiet2._id, body: "Morning!", status: "queued", idempotencyKey: "weekend-test-3",
      origin: { kind: "bulk", templateKey: "weekend-sf-text2", skipIfRepliedAfter: anchor, afterKey: "weekend-test-first2" },
    });
    await processRouteJob({ data: { messageId: String(third._id) } });
    const went = await VtextMessage.findById(third._id);
    assert.notEqual(went.status, "cancelled");
  } finally {
    await mongoose.connection.dropDatabase();
    await mongoose.disconnect();
  }
});
