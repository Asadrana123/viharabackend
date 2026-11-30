// Property Funnel v4: the checks that run before anything is saved (no database).
const test = require("node:test");
const assert = require("node:assert/strict");
const { buildLink, newLinkId, sameLink, clean, stripTags } = require("./utm");
const work = require("./workService");

test("utm: ids look like lk-xxxxxx and never repeat", () => {
  const ids = new Set(Array.from({ length: 200 }, newLinkId));
  assert.equal(ids.size, 200);
  assert.ok([...ids].every((i) => /^lk-[a-z2-9]{6}$/.test(i)));
});

test("utm: tags follow the rules; Meta tokens stay unencoded", () => {
  const ok = buildLink({ name: " IG  bio ", preset: "instagram", propertyId: "x", destination: "https://www.vihara.ai/listing/x", campaign: "X_202611_register", content: "Bio Link" }, "lk-aaaaaa");
  assert.equal(ok.link.name, "IG bio");
  assert.equal(ok.link.urlTags, "utm_source=instagram&utm_medium=social&utm_campaign=x_202611_register&utm_content=bio-link&utm_id=lk-aaaaaa");
  const meta = buildLink({ name: "m", preset: "meta_ad", destination: "https://www.vihara.ai/listing/x", campaign: "x_202611_register" }, "lk-bbbbbb");
  assert.match(meta.link.urlTags, /utm_source=\{\{site_source_name\}\}&utm_medium=paid_social/);
  assert.match(meta.link.urlTags, /utm_content=\{\{ad\.id\}\}&utm_term=\{\{placement\}\}&utm_id=lk-bbbbbb$/);
});

test("utm: bad input is refused with a plain reason", () => {
  const bad = (over) => buildLink({ name: "n", preset: "instagram", destination: "https://www.vihara.ai/x", campaign: "x_202611_register", content: "a", ...over }, "lk-cccccc").errors;
  assert.match(bad({ campaign: "nope" })[0], /property_yyyymm_goal/);
  assert.match(bad({ destination: "http://www.vihara.ai/x" })[0], /https/);
  assert.match(bad({ destination: "https://www.vihara.ai/x?utm_source=a" })[0], /already has utm_source/);
  assert.match(bad({ name: "  " })[0], /name/);
  assert.match(bad({ preset: "nope" })[0], /where the link/);
  assert.match(bad({ preset: "partner", source: "" })[0], /source/);
});

test("utm: same page and tags is the same link, whatever the id", () => {
  const a = buildLink({ name: "a", preset: "brevo", destination: "https://www.vihara.ai/find", campaign: "vihara_202611_general", content: "hero" }, "lk-dddddd").link;
  const b = buildLink({ name: "b", preset: "brevo", destination: "https://www.vihara.ai/find", campaign: "vihara_202611_general", content: "hero" }, "lk-eeeeee").link;
  assert.ok(sameLink(a, b));
  assert.equal(clean("SF Money Season!"), "sf-money-season");
  assert.equal(stripTags("https://www.vihara.ai/x?utm_id=1&a=2#h"), "https://www.vihara.ai/x?a=2");
});

test("sale goal: the sale itself can't be edited here, and goals must be whole numbers", async () => {
  await assert.rejects(() => work.saveGoal("x", { saleDate: "2026-12-01", registrationGoal: 5 }), (e) => e.status === 409);
  await assert.rejects(() => work.saveGoal("x", { round: 0, registrationGoal: 5 }), (e) => e.status === 400);
  await assert.rejects(() => work.saveGoal("x", { registrationGoal: 1.5 }), (e) => e.status === 400);
  await assert.rejects(() => work.saveGoal("x", {}), /registrationGoal/);
});

test("owners, tasks and jobs: only people on the team list, a title and a due date are needed", async () => {
  await assert.rejects(() => work.setOwner("L1", "Nobody", "Adarsh"), /team list/);
  await assert.rejects(() => work.addTask("L1", { title: "", dueAt: new Date().toISOString() }, "A"), /title/);
  await assert.rejects(() => work.addTask("L1", { title: "Call", dueAt: "soon" }, "A"), /due date/);
  await assert.rejects(() => work.addTask("L1", { title: "Call", dueAt: new Date().toISOString(), assignee: "Nobody" }, "A"), /team list/);
  await assert.rejects(() => work.updateTask("tk-1", { title: " " }), /Title/);
  await assert.rejects(() => work.addSaleTasks("x", { tasks: [] }, "A"), /1 to 30/);
  await assert.rejects(() => work.updateSaleTask("st-1", { kind: "Nope" }), /kind/);
});
