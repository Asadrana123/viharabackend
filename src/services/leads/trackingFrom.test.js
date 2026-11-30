const test = require("node:test");
const assert = require("node:assert/strict");
const { trackingFrom } = require("./buyBox");

const req = (body = {}, headers = {}) => ({ body, headers: { "user-agent": "UA/1", ...headers }, socket: {} });

test("fbc: the cookie from the browser wins", () => {
  const t = trackingFrom(req({ fbp: "fb.1.1.2", fbc: "fb.1.5.abc" }), { fbclid: "x", ts: new Date(1000) });
  assert.equal(t.fbc, "fb.1.5.abc");
  assert.equal(t.fbp, "fb.1.1.2");
});

test("fbc is built from the visit's own time (first visit), not the time of the press", () => {
  const t = trackingFrom(req(), { fbclid: "test123", ts: new Date(1700000000000) }, { fbclid: "later", ts: new Date(1800000000000) });
  assert.equal(t.fbc, "fb.1.1700000000000.test123");
});

test("fbc falls back to the last visit when the first visit has no fbclid", () => {
  const t = trackingFrom(req(), { utm_source: "direct", ts: new Date(1700000000000) }, { fbclid: "lastclick", ts: new Date(1800000000000) });
  assert.equal(t.fbc, "fb.1.1800000000000.lastclick");
  assert.equal(trackingFrom(req(), { utm_source: "direct" }, { utm_source: "direct" }).fbc, "");
});

test("IP is the visitor's (Cloudflare's CF-Connecting-IP), and the user agent is saved", () => {
  const t = trackingFrom(req({}, { "cf-connecting-ip": "203.0.113.9" }), null, null);
  assert.equal(t.clientIp, "203.0.113.9");
  assert.equal(t.clientUserAgent, "UA/1");
});
