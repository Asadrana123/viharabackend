const test = require("node:test");
const assert = require("node:assert/strict");
const { matchLead, answersFromMetaForm, mergePeople, buildPastMatchRows } = require("./pastMatches");

const NOW = new Date("2026-11-27T12:00:00Z");
const home = (over = {}) => ({
  id: "a", state: "MD", type: "single_family", beds: 3, startingBid: 100000, marketEstimate: null, rentEstimate: null,
  occupancy: "vacant", financeability: "unknown", saleStart: new Date("2026-12-01T12:00:00Z"), saleEnd: new Date("2026-12-02T12:00:00Z"), status: "upcoming", ...over,
});
const lead = (answers, over = {}) => ({ entryPropertyIds: [], answers, ...over });

test("same state as the property; 'Other' skips the check; no state asked skips it too", () => {
  const props = [home({ id: "md" }), home({ id: "ca", state: "CA" })];
  assert.deepEqual(matchLead(lead({ states: ["MD"] }), props, { now: NOW }).map((m) => m.propertyId), ["md"]);
  assert.equal(matchLead(lead({ states: ["OTHER"] }), props, { now: NOW }).length, 2);
  assert.equal(matchLead(lead({ states: [] }), props, { now: NOW }).length, 2);
});

test("starting bid at or under their highest budget; no limit when none given", () => {
  const props = [home({ id: "ok", startingBid: 150000 }), home({ id: "over", startingBid: 150001 })];
  assert.deepEqual(matchLead(lead({ budgetMax: 150000 }), props, { now: NOW }).map((m) => m.propertyId), ["ok"]);
  assert.equal(matchLead(lead({ budgetMax: null }), props, { now: NOW }).length, 2);
});

test("someone buying to live in: occupied homes and multi-family are left out; others keep them", () => {
  const props = [home({ id: "occ", occupancy: "occupied" }), home({ id: "multi", type: "multi_family" }), home({ id: "ok" })];
  assert.deepEqual(matchLead(lead({ purpose: "live_in" }), props, { now: NOW }).map((m) => m.propertyId), ["ok"]);
  assert.equal(matchLead(lead({ purpose: "rental" }), props, { now: NOW }).length, 3);
});

test("a requested type and bedroom minimum filter the homes", () => {
  const props = [home({ id: "big", beds: 4 }), home({ id: "small", beds: 2 }), home({ id: "condo", type: "condo", beds: 4 })];
  const r = { types: ["single_family"], bedsMin: 3 };
  assert.deepEqual(matchLead(lead({ request: r }), props, { now: NOW }).map((m) => m.propertyId), ["big"]);
});

test("the home they came in for skips the filters, and the occupied flag shows on it", () => {
  const props = [home({ id: "mine", state: "CA", occupancy: "occupied", startingBid: 900000 })];
  const [m] = matchLead(lead({ states: ["MD"], budgetMax: 100000, purpose: "live_in" }, { entryPropertyIds: ["mine"] }), props, { now: NOW });
  assert.equal(m.origin, "entry");
  assert.ok(m.score >= 100);
  assert.deepEqual(m.flags, ["occupied"]);
});

test("score and reasons as in the kit: in-state 15, uses most of budget 10, move-in 20, 3+ beds 5, soonest sale up to 5", () => {
  const [m] = matchLead(lead({ states: ["MD"], budgetMax: 150000, purpose: "live_in" }), [home({ financeability: "owner_ready" })], { now: NOW });
  assert.deepEqual(m.reasons, ["in MD", "uses most of their budget", "move-in condition"]);
  assert.equal(m.score, 15 + 10 + 20 + 5 + 5); // sale in 4 days: 5 - floor(4/7)
  assert.equal(m.origin, "rules");
});

test("a loan buyer on a cash-only home is flagged, not removed; a low offer is flagged", () => {
  const [m] = matchLead(lead({ pay: "loan", offerPrice: 50000 }), [home({ financeability: "cash_bridge_only" })], { now: NOW });
  assert.deepEqual(m.flags, ["loan_buyer_on_cash_only_home", "offer_below_starting_bid"]);
});

test("homes that are ended or past their sale are not matched; the ad's home gets its bonus and origin", () => {
  const props = [home({ id: "gone", status: "ended" }), home({ id: "late", saleEnd: new Date("2026-11-01T00:00:00Z") }), home({ id: "ad" })];
  const ms = matchLead(lead({}), props, { now: NOW, adPropertyIds: ["ad"] });
  assert.deepEqual(ms.map((m) => [m.propertyId, m.origin]), [["ad", "ad"]]);
});

test("at most 3 are kept, best first, ranked from 1", () => {
  const props = ["a", "b", "c", "d", "e"].map((id, i) => home({ id, saleStart: new Date(NOW.getTime() + (i + 1) * 9 * 86400000) }));
  const ms = matchLead(lead({}), props, { now: NOW });
  assert.deepEqual(ms.map((m) => [m.propertyId, m.rank]), [["a", 1], ["b", 2], ["c", 3]]);
});

test("Meta form answers map as in the kit", () => {
  assert.deepEqual(answersFromMetaForm({ markets: "maryland", price_range: "100k_150k", buying_for: "first_home", how_pay: "financing" }),
    { states: ["MD"], purpose: "first_home", pay: "loan", budgetMax: 150000 });
  assert.deepEqual(answersFromMetaForm({ price_range: "500k_plus" }).budgetMax, null);
});

test("one person who filled in two forms is one lead; their entry homes add up", () => {
  const rows = [
    { leadId: "1", name: "Sam", phone: "(310) 555-0100", email: "S@x.com", createdAt: "2026-10-01T00:00:00Z", entryPropertyIds: ["a"], answers: { states: ["MD"] } },
    { leadId: "2", name: "Sam", phone: "310-555-0100", email: "s@x.com", createdAt: "2026-11-01T00:00:00Z", entryPropertyIds: ["b"], answers: { budgetMax: 200000 } },
  ];
  const [p, ...rest] = mergePeople(rows);
  assert.equal(rest.length, 0);
  assert.deepEqual(p.entryPropertyIds.sort(), ["a", "b"]);
  assert.deepEqual([p.answers.states, p.answers.budgetMax], [["MD"], 200000]);
  assert.equal(p.firstSeenAt, "2026-10-01T00:00:00Z");
});

test("the page rows: their own home is not a past match; contact columns stay unknown; opt-outs and owners come through", () => {
  const people = mergePeople([{ leadId: "1", name: "Sam", phone: "3105550100", email: "s@x.com", createdAt: "2026-10-01T00:00:00Z", entryPropertyIds: ["mine"], answers: { states: ["MD"], budgetMax: 150000 } }]);
  const props = [home({ id: "mine" }), home({ id: "other" })];
  const { rows, saved } = buildPastMatchRows(people, props, { now: NOW, optedOut: new Set([people[0].key]), ownerByLead: new Map([["1", "Preetham"]]) });
  assert.equal(saved.length, 2); // both kept, like lead_matches
  assert.equal(rows.length, 1);
  const r = rows[0];
  assert.equal(r.propertyId, "other");
  assert.equal(r.firstPropertyId, "mine");
  assert.deepEqual([r.emailedAt, r.textedAt, r.calledAt, r.respondedAt, r.registeredAt], [null, null, null, null, null]);
  assert.deepEqual([r.optedOut, r.owner, r.phone], [true, "Preetham", "(310) 555-0100"]);
});

test("a state read off the home they came for says so in the reasons, and never reads as 'in MD'", () => {
  const [m] = matchLead(lead({ states: ["MD"], stateFromHome: true }), [home()], { now: NOW });
  assert.ok(m.reasons.includes("state from the home they came for"));
  assert.ok(!m.reasons.some((r) => /^in [A-Z]{2}$/.test(r)));
});

test("property-page leads: state from their home, quoted price is not a budget; a form that gave a state and budget wins", () => {
  const { answersFromProfile } = require("./pastMatches");
  const a = answersFromProfile({ leadType: "property", locations: [{ state: "CA" }], budget: { min: null, max: 115000 }, buyerType: "owner" });
  assert.deepEqual([a.states, a.stateFromHome, a.budgetMax], [["CA"], true, null]);
  const people = mergePeople([
    { leadId: "1", name: "Sam", phone: "3105550100", email: "s@x.com", createdAt: "2026-11-20T00:00:00Z", entryPropertyIds: ["a"], answers: a },
    { leadId: "2", name: "Sam", phone: "3105550100", email: "s@x.com", createdAt: "2026-10-01T00:00:00Z", entryPropertyIds: [], answers: { states: ["MD"], budgetMax: 200000 } },
  ]);
  assert.deepEqual([people[0].answers.states, !!people[0].answers.stateFromHome, people[0].answers.budgetMax], [["MD"], false, 200000]);
});
