// Marketing "Areas" view: each property's area numbers sit next to our own spend, visits and leads. No database.
const test = require("node:test");
const assert = require("node:assert/strict");
const { combineAreaRows } = require("./marketingAreasService");

const fact = (measure, value, level, extra = {}) => ({ measure, value, level, period: "2025", areaName: "Somewhere", source: "FHFA", old: false, ...extra });

const dataset = {
  properties: [
    { id: "weho", address: "960 Larrabee St", city: "West Hollywood", state: "CA", status: "live", saleDate: "2026-12-06" },
    { id: "cleveland", address: "1 Main St", city: "Cleveland", state: "OH", status: "upcoming", saleDate: null },
    { id: "nozip", address: "2 Elm St", city: "Nowhere", state: "CA", status: "live", saleDate: null },
  ],
  propertyDays: [
    { propertyId: "weho", date: "2026-11-30", channel: "Meta ads", spend: 300.5, visits: 100, leads: 2, registrations: 0 },
    { propertyId: "weho", date: "2026-12-01", channel: "Meta ads", spend: 305.41, visits: 230, leads: 1, registrations: 0 },
    { propertyId: "weho", date: "2026-12-01", channel: "Organic", spend: null, visits: null, leads: 0, registrations: 0 },
    { propertyId: "cleveland", date: "2026-12-01", channel: "Organic", spend: null, visits: null, leads: 0, registrations: 0 },
    { propertyId: "nozip", date: "2026-12-01", channel: "Meta ads", spend: 0, visits: 19, leads: 2, registrations: 0 },
  ],
};
const areas = {
  weho: { matchedBy: "zip", hidden: [], facts: [
    fact("home_value_change_1y_pct", 1.7, "county"), fact("unemployment_rate", 4.6, "county", { period: "Oct 2026" }),
    fact("unemployment_rate_change_1y", -1.4, "county"), fact("jobs_change_1y_pct", 1, "county"), fact("jobs_change_1y_pct", 0.87, "metro"),
    fact("risk_score", 100, "county"),
  ] },
  cleveland: { matchedBy: "zip", hidden: [{ measure: "unemployment_rate" }, { measure: "unemployment_rate_change_1y" }], facts: [
    fact("home_value_change_1y_pct", 2.79, "zip"), fact("jobs_change_1y_pct", -0.79, "county"),
  ] },
};

const rows = combineAreaRows(dataset, areas);
const row = (id) => rows.find((r) => r.id === id);

test("our numbers are summed over the days; spend and visits stay null when no day had them", () => {
  assert.deepEqual(row("weho").ours, { spend: 605.91, visits: 330, leads: 3, registrations: 0, costPerLead: 201.97 });
  assert.deepEqual(row("cleveland").ours, { spend: null, visits: null, leads: 0, registrations: 0, costPerLead: null });
});

test("area columns: county and metro jobs kept apart, FEMA left out of the table", () => {
  const a = row("weho").area;
  assert.equal(a.homeValue.value, 1.7);
  assert.equal(a.homeValue.level, "county");
  assert.equal(a.unemployment.period, "Oct 2026");
  assert.equal(a.jobsCounty.value, 1);
  assert.equal(a.jobsMetro.value, 0.87);
  assert.equal(Object.values(a).some((v) => v && v.value === 100), false);
});

test("a hidden BLS number is an empty cell with the reason listed, not a wrong number", () => {
  const a = row("cleveland").area;
  assert.equal(a.unemployment, null);
  assert.deepEqual(a.hidden, ["unemployment_rate", "unemployment_rate_change_1y"]);
  assert.equal(a.jobsMetro, null);
});

test("a property with no area numbers still gets a row, with area null; $0 spend means no cost per lead", () => {
  assert.equal(row("nozip").area, null);
  assert.deepEqual(row("nozip").ours, { spend: 0, visits: 19, leads: 2, registrations: 0, costPerLead: null });
  assert.equal(rows.length, 3);
});
