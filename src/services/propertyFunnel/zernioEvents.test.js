const test = require("node:test");
const assert = require("node:assert/strict");
const { buildStageEvent, sendEvents, failureOf, splitName, toE164 } = require("./zernioEvents");

const NOW = new Date("2026-11-27T20:00:00Z");
const lead = { id: "abc123", fullName: "Jane Q. Doe", email: "jane@example.com", phone: "+19503359940" };

test("a stage event has the kit's shape: id <leadId>_<EventName>, system_generated, country us, no value unless Purchase", () => {
  const e = buildStageEvent(lead, "QualifiedLead", { at: NOW, now: NOW });
  assert.equal(e.eventName, "QualifiedLead");
  assert.equal(e.eventId, "abc123_QualifiedLead");
  assert.equal(e.actionSource, "system_generated");
  assert.equal(e.eventTime, Math.floor(NOW.getTime() / 1000));
  assert.deepEqual(e.user, { externalId: "abc123", email: "jane@example.com", phone: "+19503359940", firstName: "Jane", lastName: "Q. Doe", country: "us" });
  assert.equal("value" in e, false);
});

test("Meta refuses events older than 7 days and a Purchase with no revenue", () => {
  assert.throws(() => buildStageEvent(lead, "QualifiedLead", { at: new Date(NOW - 8 * 86400000), now: NOW }), /7 days/);
  assert.throws(() => buildStageEvent(lead, "Purchase", { at: NOW, now: NOW }), /revenue/);
  assert.equal(buildStageEvent(lead, "Purchase", { at: NOW, now: NOW, value: 1234.567 }).value, 1234.57);
});

test("a click id from the first touch becomes Meta's fbc", () => {
  const e = buildStageEvent({ ...lead, firstTouch: { fbclid: "IwAR1", ts: new Date(1700000000000) } }, "BidPlaced", { at: NOW, now: NOW });
  assert.equal(e.user.clickIds.fbc, "fb.1.1700000000000.IwAR1");
});

test("names split into first and rest", () => {
  assert.deepEqual(splitName("  Prince  "), { firstName: "Prince", lastName: undefined });
  assert.deepEqual(splitName(""), { firstName: undefined, lastName: undefined });
});

test("Zernio answers 200 even when Meta refuses: a failed destination is a failure", () => {
  assert.equal(failureOf({ eventsReceived: 1, destinations: [{ eventsSent: 1, eventsFailed: 0 }] }), null);
  assert.match(failureOf({ eventsReceived: 1, destinations: [{ eventsSent: 0, eventsFailed: 1, failures: [{ message: "bad" }] }] }), /Meta refused/);
  assert.match(failureOf({ eventsReceived: 0, destinations: [] }), /no events/);
});

test("sending: pixel as the destination, test code only when asked, errors come back instead of throwing", async () => {
  process.env.META_PIXEL_ID = "999"; process.env.ZERNIO_PROFILE_ID = "prof1"; process.env.ZERNIO_ADS_ACCOUNT_ID = "acct1"; process.env.ZERNIO_API_KEY = "k";
  const calls = [];
  const ok = async (m, path, o) => { calls.push({ m, path, body: o.data }); return { eventsReceived: 1, destinations: [{ eventsSent: 1, eventsFailed: 0 }] }; };
  const ev = buildStageEvent(lead, "QualifiedLead", { at: NOW, now: NOW });
  assert.equal((await sendEvents([ev], { request: ok })).success, true);
  await sendEvents([ev], { request: ok, testCode: "TEST12345" });
  assert.equal(calls[0].path, "/v1/events");
  assert.equal(calls[0].body.profileId, "prof1");
  assert.deepEqual(calls[0].body.destinations, [{ accountId: "acct1", destinationId: "999" }]);
  assert.equal("testCode" in calls[0].body, false);
  assert.equal(calls[1].body.testCode, "TEST12345");
  const bad = await sendEvents([ev], { request: async () => { throw new Error("Zernio down"); } });
  assert.deepEqual([bad.success, bad.error], [false, "Zernio down"]);
});

test("phones: a +country code is kept (an Indian number stays +91), US numbers get +1, junk is dropped", () => {
  assert.equal(toE164("+919503359940"), "+919503359940");
  assert.equal(toE164("(415) 555-0100"), "+14155550100");
  assert.equal(toE164("14155550100"), "+14155550100");
  assert.equal(toE164("12345"), undefined);
  assert.equal(toE164(null), undefined);
});

test("real country from the phone; Meta lead id, browser ids, IP and user agent go on the event", () => {
  const { countryOf } = require("./zernioEvents");
  assert.equal(countryOf("+919503359940"), "in");
  assert.equal(countryOf("(415) 555-0100"), "us");
  assert.equal(countryOf(""), "us");
  const e = buildStageEvent({ ...lead, phone: "+919503359940", metaLeadId: "2585229021952512", fbp: "fb.1.1.2", fbc: "fb.1.1.3", clientIp: "1.2.3.4", clientUserAgent: "UA" }, "QualifiedLead", { at: NOW, now: NOW });
  assert.equal(e.user.country, "in");
  assert.equal(e.user.leadId, "2585229021952512");
  assert.deepEqual(e.user.clickIds, { fbc: "fb.1.1.3", fbp: "fb.1.1.2" });
  assert.equal(e.user.ipAddress, "1.2.3.4");
  assert.equal(e.user.userAgent, "UA");
  assert.deepEqual(e.platformData, { event_source: "crm", lead_event_source: "Vihara" });
  assert.equal(e.actionSource, "system_generated");
  assert.equal("platformData" in buildStageEvent(lead, "QualifiedLead", { at: NOW, now: NOW }), false);
});

test("ZERNIO_TEST_CODE (staging) becomes the test code; unset means real events", async () => {
  process.env.META_PIXEL_ID = "999"; process.env.ZERNIO_PROFILE_ID = "prof1"; process.env.ZERNIO_ADS_ACCOUNT_ID = "acct1"; process.env.ZERNIO_API_KEY = "k";
  const bodies = [];
  const ok = async (m, path, o) => { bodies.push(o.data); return { eventsReceived: 1, destinations: [{ eventsSent: 1, eventsFailed: 0 }] }; };
  const ev = buildStageEvent(lead, "QualifiedLead", { at: NOW, now: NOW });
  process.env.ZERNIO_TEST_CODE = "TESTSTAGING";
  try { await sendEvents([ev], { request: ok }); } finally { delete process.env.ZERNIO_TEST_CODE; }
  await sendEvents([ev], { request: ok });
  assert.equal(bodies[0].testCode, "TESTSTAGING");
  assert.equal("testCode" in bodies[1], false);
});
