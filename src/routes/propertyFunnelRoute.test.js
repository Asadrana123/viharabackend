// Property Funnel route (AC-7, our version): only admins can read GET /api/v1/admin-analytics/property-funnel.
// No database: the user lookup is stubbed.
const test = require("node:test");
const assert = require("node:assert/strict");
const express = require("express");
const cookieParser = require("cookie-parser");
const jwt = require("jsonwebtoken");

process.env.secret = "property-funnel-test-secret";

const userModel = require("../model/users/userModel");

const ADMIN = { _id: "64b7f0f0f0f0f0f0f0f0f0a1", role: "admin" };
const BUYER = { _id: "64b7f0f0f0f0f0f0f0f0a2", role: "user" };
userModel.findById = async (id) => [ADMIN, BUYER].find((u) => u._id === String(id)) || null;

const app = express();
app.use(cookieParser());
app.use(express.json());
app.use("/api/v1/admin-analytics", require("./analytics/adminAnalyticsRoutes"));
app.use(require("../middleware/error"));

let server, base;
test.before(async () => {
  server = app.listen(0);
  await new Promise((r) => server.once("listening", r));
  base = `http://127.0.0.1:${server.address().port}`;
});
test.after(() => server.close());

const URL_PATH = "/api/v1/admin-analytics/property-funnel";
const as = (user) => ({ cookie: `token=${jwt.sign({ id: user._id }, process.env.secret)}` });
const get = (headers = {}) => fetch(base + URL_PATH, { headers });

test("signed out: 401, no data", async () => {
  const res = await get();
  assert.equal(res.status, 401);
  assert.equal((await res.json()).source, undefined);
});

test("signed in but not an admin: 403, no data", async () => {
  const res = await get(as(BUYER));
  assert.equal(res.status, 403);
  assert.equal((await res.json()).source, undefined);
});

test("admin, PROPERTY_FUNNEL_SOURCE unset: tells the tab to show its sample", async () => {
  delete process.env.PROPERTY_FUNNEL_SOURCE;
  const res = await get(as(ADMIN));
  assert.equal(res.status, 200);
  assert.equal(res.headers.get("cache-control"), "no-store");
  assert.deepEqual(await res.json(), { success: true, source: "sample" });
});

test("ad links and Cold / Warm / Hot can't be read or changed by a non-admin or when signed out", async () => {
  const put = (path, headers = {}) => fetch(base + path, { method: "PUT", headers: { "content-type": "application/json", ...headers }, body: JSON.stringify({ propertyIds: ["x"], awareness: "Hot" }) });
  assert.equal((await fetch(base + "/api/v1/admin-analytics/property-funnel/ad-links")).status, 401);
  assert.equal((await fetch(base + "/api/v1/admin-analytics/property-funnel/ad-links", { headers: as(BUYER) })).status, 403);
  assert.equal((await put("/api/v1/admin-analytics/property-funnel/ad-links/123")).status, 401);
  assert.equal((await put("/api/v1/admin-analytics/property-funnel/ad-links/123", as(BUYER))).status, 403);
  assert.equal((await put("/api/v1/admin-analytics/property-funnel/ad-sets/456/stage", as(BUYER))).status, 403);
});

test("v4: every save route (links, owners, tasks, sale goals and jobs, posts, ad mapping) is admin-only", async () => {
  const P = "/api/v1/admin-analytics/property-funnel";
  const routes = [
    ["POST", "/links"], ["PATCH", "/links/lk-abc"], ["POST", "/leads/1/owner"], ["POST", "/leads/1/tasks"], ["POST", "/leads/1/stage"],
    ["PATCH", "/tasks/tk-1"], ["PATCH", "/sales/x"], ["POST", "/sales/x/tasks"], ["GET", "/sales/x/meta"], ["PATCH", "/sale-tasks/st-1"],
    ["PATCH", "/posts/p1"], ["POST", "/ads/1/mapping"], ["POST", "/ads/1/tracking-tags"],
  ];
  for (const [method, path] of routes) {
    const call = (headers = {}) => fetch(base + P + path, { method, headers: { "content-type": "application/json", ...headers }, body: method === "GET" ? undefined : "{}" });
    assert.equal((await call()).status, 401, `${method} ${path} signed out`);
    assert.equal((await call(as(BUYER))).status, 403, `${method} ${path} non-admin`);
  }
});

test("v4: the two sends that touch Meta refuse a bad request for an admin (nothing is sent)", async () => {
  const P = "/api/v1/admin-analytics/property-funnel";
  const post = (path, body) => fetch(base + P + path, { method: "POST", headers: { "content-type": "application/json", ...as(ADMIN) }, body: JSON.stringify(body) });
  const stage = await post("/leads/not-an-id/stage", { stage: "nope" });
  assert.equal(stage.status, 400);
  assert.match((await stage.json()).error, /stage must be/);
  assert.equal((await post("/leads/not-an-id/stage", { stage: "won" })).status, 400); // no revenue
  assert.equal((await post("/leads/not-an-id/stage", { stage: "qualified" })).status, 404); // no such lead
});

test("area facts: reading and uploading are admin-only; an admin upload with no file is refused before anything is saved", async () => {
  const P = "/api/v1/admin-analytics/property-funnel/area-facts";
  assert.equal((await fetch(base + P)).status, 401);
  assert.equal((await fetch(base + P, { headers: as(BUYER) })).status, 403);
  const up = (headers = {}, body) => fetch(base + P + "/upload", { method: "POST", headers, body });
  assert.equal((await up()).status, 401);
  assert.equal((await up(as(BUYER))).status, 403);
  const form = new FormData();
  form.append("note", "no file here");
  const res = await up(as(ADMIN), form);
  assert.equal(res.status, 400);
  assert.match((await res.json()).error, /Choose the area-facts zip/);
});

test("marketing areas table is admin-only", async () => {
  const P = "/api/v1/admin-analytics/marketing/areas";
  assert.equal((await fetch(base + P)).status, 401);
  assert.equal((await fetch(base + P, { headers: as(BUYER) })).status, 403);
});
