// The /deal form's text (deal sheet notice or code) goes iMessage first since 4 Dec 2026, Twilio SMS as the backup.
// The buyer is waiting on the form and a code lasts 10 minutes, so:
//   - it is routed like any other text (no channel pin): iMessage first;
//   - sent by iMessage, a receipt check is scheduled 45 seconds later for a code text, 2 minutes for the notice
//     (not the 10-minute sweep);
//   - that check, with no receipt, sends the SMS copy (auto mode);
//   - the SMS copy is never held for texting hours, unlike other texts.
// Uses a throwaway local Mongo database and fake queues and Mac; skipped when no local Mongo is running.
// Nothing here talks to BlueBubbles, Twilio or Slack.
const test = require("node:test");
const assert = require("node:assert/strict");
const mongoose = require("mongoose");

process.env.VTEXT_SECRETS_KEY = "00".repeat(32); // throwaway key, test process only
process.env.VTEXT_ENABLE_SLACK_ALERTS = "false";

// Fake the queues BEFORE any module destructures them.
const queues = require("./queue/queues");
const routeJobs = [];
const maintenanceJobs = [];
queues.getRouteQueue = () => ({ add: async (name, data, opts) => (routeJobs.push({ name, data, opts }), { id: opts?.jobId }) });
queues.getMaintenanceQueue = () => ({ add: async (name, data, opts) => (maintenanceJobs.push({ name, data, opts }), { id: opts?.jobId }) });
queues.getLineQueue = () => ({ getJob: async () => null, getJobs: async () => [], add: async () => ({}) });

const VtextMessage = require("../../model/vtext/vtextMessageModel");
const VtextContact = require("../../model/vtext/vtextContactModel");
const VtextLine = require("../../model/vtext/vtextLineModel");
const { encryptCredentials } = require("../../utils/secretBox");
const { selectLine } = require("./vtextRouter");
const { processSendJob } = require("./workers/lineSendWorker");
const { runUnconfirmedSendSweep } = require("./workers/maintenanceWorker");
const { isDealSheetText, isDealCodeText, dealTextWaitSec, waitLabel, checkGuards } = require("./vtextSmsFallbackService");
const { JOB_HANDLERS } = require("./workers/maintenanceWorker");
const { getAdapter } = require("./channels/registry");
const { getRedisClient, getSubscriberClient } = require("./queue/connection");

const DB_URI = "mongodb://127.0.0.1:27017/vihara_deal_text_fallback_test";
const IMESSAGE = "imessage-bluebubbles";
const CODE_TEXT = "Vihara: your deal sheet for 960 Larrabee St is in your email. Your code is 482913, so Maya can call you. Reply STOP to opt out.";

let mongoUp = false;
let imessageLine;
let counter = 0;

test.before(async () => {
  try {
    await mongoose.connect(DB_URI, { serverSelectionTimeoutMS: 2000 });
    await Promise.all(Object.values(mongoose.models).map((model) => model.init()));
    mongoUp = true;
  } catch {
    mongoUp = false;
    return;
  }
  imessageLine = await VtextLine.create({
    name: "iMessage test line", channelType: IMESSAGE, address: "vtext@example.test", webhookKey: "dealim", status: "active",
    config: { serverUrl: "http://127.0.0.1:1" }, credentials: encryptCredentials({ password: "x" }),
  });
  await VtextLine.create({
    name: "Twilio test line", channelType: "twilio-sms", address: "+15559876543", webhookKey: "dealtw", status: "active",
    config: { messagingServiceSid: `MG${"a".repeat(32)}` }, credentials: encryptCredentials({ accountSid: `AC${"b".repeat(32)}`, authToken: "t" }),
  });
});

test.after(async () => {
  if (mongoUp) await mongoose.connection.dropDatabase();
  await mongoose.disconnect();
  await getRedisClient().quit().catch(() => {});
  await getSubscriberClient().quit().catch(() => {});
});

test.beforeEach(() => {
  process.env.VTEXT_SMS_FALLBACK_ENABLED = "true";
  process.env.VTEXT_SMS_FALLBACK_NO_RECEIPT_MODE = "auto";
  delete process.env.VTEXT_DEAL_TEXT_UNCONFIRMED_MIN;
  delete process.env.VTEXT_DEAL_CODE_WAIT_SEC;
  routeJobs.length = 0;
  maintenanceJobs.length = 0;
});

const newContact = (fields = {}) => {
  counter += 1;
  return VtextContact.create({ phoneE164: `+1212555${String(4000 + counter)}`, phoneStatus: "valid", source: "admin", consent: { status: "opted-in" }, ...fields });
};
const iMessageText = (contact, templateKey, fields = {}) => {
  counter += 1;
  return VtextMessage.create({
    direction: "out", contactId: contact._id, lineId: imessageLine._id, channelType: IMESSAGE, body: CODE_TEXT,
    status: "assigned", assignedAt: new Date(), idempotencyKey: `deal-${counter}`, origin: { kind: "automation", templateKey }, ...fields,
  });
};

// ---- pure ----

test("isDealSheetText: only the /deal texts (English and Spanish, code and notice)", () => {
  for (const key of ["deal-sheet-code", "deal-sheet-code-es", "deal-sheet-notice", "deal-sheet-notice-es"]) {
    assert.equal(isDealSheetText({ origin: { templateKey: key } }), true, key);
  }
  for (const key of ["form-intro-partner", "facebook-form-intro", "property-signup-quote", undefined]) {
    assert.equal(isDealSheetText({ origin: { templateKey: key } }), false, String(key));
  }
  assert.equal(isDealSheetText(null), false);
});

test("the /deal receipt wait: 45 seconds for a code text, 2 minutes for the notice, both changeable", () => {
  const code = { origin: { templateKey: "deal-sheet-code" } };
  const codeEs = { origin: { templateKey: "deal-sheet-code-es" } };
  const notice = { origin: { templateKey: "deal-sheet-notice" } };
  assert.equal(isDealCodeText(code), true);
  assert.equal(isDealCodeText(codeEs), true);
  assert.equal(isDealCodeText(notice), false);
  assert.equal(dealTextWaitSec(code), 45);
  assert.equal(dealTextWaitSec(codeEs), 45);
  assert.equal(dealTextWaitSec(notice), 120);
  process.env.VTEXT_DEAL_CODE_WAIT_SEC = "30";
  process.env.VTEXT_DEAL_TEXT_UNCONFIRMED_MIN = "1";
  assert.equal(dealTextWaitSec(code), 30);
  assert.equal(dealTextWaitSec(notice), 60);
  process.env.VTEXT_DEAL_CODE_WAIT_SEC = "nonsense";
  process.env.VTEXT_DEAL_TEXT_UNCONFIRMED_MIN = "nonsense";
  assert.equal(dealTextWaitSec(code), 45);
  assert.equal(dealTextWaitSec(notice), 120);
  assert.equal(waitLabel(45), "45 seconds");
  assert.equal(waitLabel(120), "2 minutes");
});

// ---- routing ----

test("routing: a /deal text with no channel pin tries the iMessage line first", async (t) => {
  if (!mongoUp) return t.skip("no local Mongo");
  const contact = await newContact();
  const result = await selectLine(
    { channelPolicy: { mode: "any", channels: [] }, excludeLineIds: [], isReplyToInbound: false, createdAt: new Date(), origin: { templateKey: "deal-sheet-code" } },
    contact
  );
  assert.equal(String(result.line?._id), String(imessageLine._id));
});

// ---- sending: the 45-second / 2-minute check is scheduled ----

test("send: a /deal code text by iMessage schedules its receipt check 45 seconds later, the notice 2 minutes; other texts none", async (t) => {
  if (!mongoUp) return t.skip("no local Mongo");
  const adapter = getAdapter(IMESSAGE);
  const realSend = adapter.send;
  adapter.send = async () => ({ providerMessageId: `BB-${Date.now()}-${Math.random()}` });
  try {
    const contact = await newContact();
    const deal = await iMessageText(contact, "deal-sheet-code");
    await processSendJob(imessageLine._id, { data: { messageId: String(deal._id), reservationDay: "2026-12-04" } });
    assert.equal((await VtextMessage.findById(deal._id)).status, "accepted");
    assert.equal(maintenanceJobs.length, 1);
    assert.equal(maintenanceJobs[0].name, "deal-text-receipt-check");
    assert.equal(maintenanceJobs[0].data.messageId, String(deal._id));
    assert.equal(maintenanceJobs[0].opts.delay, 45_000);
    assert.equal(maintenanceJobs[0].data.waitSec, 45);

    const notice = await iMessageText(await newContact(), "deal-sheet-notice");
    await processSendJob(imessageLine._id, { data: { messageId: String(notice._id), reservationDay: "2026-12-04" } });
    assert.equal(maintenanceJobs.length, 2);
    assert.equal(maintenanceJobs[1].opts.delay, 2 * 60_000);

    const other = await iMessageText(await newContact(), "form-intro-newDeals");
    await processSendJob(imessageLine._id, { data: { messageId: String(other._id), reservationDay: "2026-12-04" } });
    assert.equal(maintenanceJobs.length, 2, "no early check for a normal form text");
  } finally {
    adapter.send = realSend;
  }
});

// ---- the check itself ----

test("check: a code text still has no receipt after 45 seconds, so it is marked and its SMS copy goes", async (t) => {
  if (!mongoUp) return t.skip("no local Mongo");
  const adapter = getAdapter(IMESSAGE);
  const realFetch = adapter.fetchMessageStatus;
  adapter.fetchMessageStatus = async () => []; // the Mac has no news about it either
  try {
    const contact = await newContact();
    const deal = await iMessageText(contact, "deal-sheet-code", { status: "accepted", provider: { messageId: "BB-DEAL-1" }, sentAt: new Date(Date.now() - 45_000) });
    // The real job handler, with the data lineSendWorker gives it.
    const marked = await JOB_HANDLERS["deal-text-receipt-check"]({ data: { messageId: String(deal._id), waitSec: 45 } });
    assert.equal(marked, 1);
    const after = await VtextMessage.findById(deal._id);
    assert.equal(after.status, "unknown");
    assert.match(after.error.message, /after 45 seconds/);
    const copy = await VtextMessage.findOne({ fallbackOf: deal._id });
    assert.ok(copy, "the SMS copy is queued");
    assert.equal(copy.body, CODE_TEXT, "same words, same code");
    assert.deepEqual(copy.channelPolicy.channels, ["twilio-sms"]);
  } finally {
    adapter.fetchMessageStatus = realFetch;
  }
});

test("check: a /deal text that was delivered in the meantime is left alone", async (t) => {
  if (!mongoUp) return t.skip("no local Mongo");
  const contact = await newContact();
  const deal = await iMessageText(contact, "deal-sheet-code", { status: "delivered", provider: { messageId: "BB-DEAL-2" }, sentAt: new Date(Date.now() - 2 * 60_000) });
  assert.equal(await runUnconfirmedSendSweep({ messageId: String(deal._id), minutes: 2 }), 0);
  assert.equal(await VtextMessage.findOne({ fallbackOf: deal._id }), null);
});

// ---- texting hours ----

test("hours: a /deal text's SMS copy goes at once at night; another text's copy waits for the morning", async (t) => {
  if (!mongoUp) return t.skip("no local Mongo");
  const night = new Date("2026-12-04T07:00:00Z"); // 2 AM in New York (212)
  const contact = await newContact();
  const deal = await iMessageText(contact, "deal-sheet-code", { status: "unknown", sentAt: new Date(night.getTime() - 2 * 60_000) });
  const dealGuard = await checkGuards(deal, contact, { now: night, trigger: "no-receipt-auto" });
  assert.equal(dealGuard.ok, true);
  assert.equal(dealGuard.scheduledFor, undefined, "no hold for the /deal copy");

  const form = await iMessageText(contact, "form-intro-newDeals", { status: "unknown", sentAt: new Date(night.getTime() - 2 * 60_000) });
  const formGuard = await checkGuards(form, contact, { now: night, trigger: "no-receipt-auto" });
  assert.equal(formGuard.ok, true);
  assert.ok(formGuard.scheduledFor > night, "a normal text's copy waits for 9 AM");
});
