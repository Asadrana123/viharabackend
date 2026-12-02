// Area facts: Asad's monthly file is checked whole, and each property gets the right numbers. No database.
const test = require("node:test");
const assert = require("node:assert/strict");
const zlib = require("zlib");
const { parseAreaFacts, monthFromName, AreaFactsError, COLUMNS } = require("./areaFactsParse");
const { lookupProperty, isOld, periodEnd, zipOf, countyKey } = require("./areaFactsLookup");

const HEAD = COLUMNS.join(",");
const line = (o) => COLUMNS.map((c) => {
  const v = String(o[c] ?? "");
  return /[",\n]/.test(v) ? `"${v.replace(/"/g, '""')}"` : v;
}).join(",");
const base = { unit: "percent", source: "BLS LAUS", source_link: "https://www.bls.gov/lau/", credit_line: "Source: BLS.", note: "" };
const ROWS = [
  { ...base, area_id: "zip:44105", area_name: "ZIP 44105", area_level: "zip", county_id: "county:39035", metro_id: "cbsa:17410", measure: "home_value_change_1y_pct", value: "2.79", period: "2025", status: "ok", source: "FHFA House Price Index" },
  { ...base, area_id: "zip:90069", area_name: "ZIP 90069", area_level: "zip", county_id: "county:06037", metro_id: "cbsa:31080", measure: "home_value_change_1y_pct", value: "", period: "2025", status: "no_data" },
  { ...base, area_id: "zip:77345", area_name: "ZIP 77345", area_level: "zip", county_id: "county:48201", metro_id: "cbsa:26420", measure: "home_value_change_1y_pct", value: "-7.99", period: "2024", status: "ok" },
  { ...base, area_id: "county:06037", area_name: "Los Angeles County, CA", area_level: "county", county_id: "", metro_id: "cbsa:31080", measure: "home_value_change_1y_pct", value: "1.7", period: "2025", status: "ok" },
  { ...base, area_id: "county:06037", area_name: "Los Angeles County, CA", area_level: "county", county_id: "", metro_id: "cbsa:31080", measure: "unemployment_rate", value: "4.6", period: "Oct 2026", status: "ok" },
  { ...base, area_id: "county:06037", area_name: "Los Angeles County, CA", area_level: "county", county_id: "", metro_id: "cbsa:31080", measure: "risk_score", value: "100", period: "December 2025 version", status: "ok", credit_line: "This product uses the Federal Emergency Management Agency's National Risk Index, but is not endorsed by FEMA." },
  { ...base, area_id: "county:39035", area_name: "Cuyahoga County, OH", area_level: "county", county_id: "", metro_id: "cbsa:17410", measure: "unemployment_rate", value: "2", period: "Sep 2026", status: "do_not_use", note: "Do not use: possible BLS error, waiting for revision." },
  { ...base, area_id: "county:39035", area_name: "Cuyahoga County, OH", area_level: "county", county_id: "", metro_id: "cbsa:17410", measure: "jobs_change_1y_pct", value: "-0.79", period: "Mar 2026 vs Mar 2025", status: "ok", source: "BLS QCEW" },
  { ...base, area_id: "cbsa:17410", area_name: "Cleveland, OH Metro Area", area_level: "metro", county_id: "", metro_id: "", measure: "jobs_change_1y_pct", value: "0.4", period: "Oct 2026 vs Oct 2025", status: "ok", source: "BLS CES" },
  { ...base, area_id: "cbsa:31080", area_name: "Los Angeles-Long Beach-Anaheim, CA Metro Area", area_level: "metro", county_id: "", metro_id: "", measure: "home_value_change_1y_pct", value: "", period: "2026 Q3 vs 2025 Q3", status: "no_data" },
];
const csv = (rows = ROWS, head = HEAD) => Buffer.from([head, ...rows.map(line)].join("\n") + "\n");

// A one-file zip built by hand (deflated), the way Drive serves Asad's file.
function zipOf1(name, data, extra = []) {
  const files = [[name, data], ...extra];
  const locals = []; const centrals = []; let offset = 0;
  for (const [n, d] of files) {
    const comp = zlib.deflateRawSync(d);
    const nameBuf = Buffer.from(n);
    const local = Buffer.alloc(30); local.writeUInt32LE(0x04034b50, 0); local.writeUInt16LE(8, 8);
    local.writeUInt32LE(comp.length, 18); local.writeUInt32LE(d.length, 22); local.writeUInt16LE(nameBuf.length, 26);
    const central = Buffer.alloc(46); central.writeUInt32LE(0x02014b50, 0); central.writeUInt16LE(8, 10);
    central.writeUInt32LE(comp.length, 20); central.writeUInt32LE(d.length, 24); central.writeUInt16LE(nameBuf.length, 28);
    central.writeUInt32LE(offset, 42);
    locals.push(local, nameBuf, comp); centrals.push(central, nameBuf);
    offset += 30 + nameBuf.length + comp.length;
  }
  const cd = Buffer.concat(centrals);
  const end = Buffer.alloc(22); end.writeUInt32LE(0x06054b50, 0); end.writeUInt16LE(files.length, 8); end.writeUInt16LE(files.length, 10);
  end.writeUInt32LE(cd.length, 12); end.writeUInt32LE(offset, 16);
  return Buffer.concat([...locals, cd, end]);
}

const refused = (fn, re) => assert.throws(fn, (e) => e instanceof AreaFactsError && (!re || re.test([e.message, ...e.problems].join(" | "))));

test("file name gives the month; anything else is refused", () => {
  assert.deepEqual(monthFromName("area-facts-2026-11.zip"), { month: "2026-11", version: 1 });
  assert.deepEqual(monthFromName("area-facts-2026-11-v2.zip"), { month: "2026-11", version: 2 });
  assert.equal(monthFromName("area-facts-2026-13.zip"), null);
  assert.equal(monthFromName("area-facts-properties-2026-11.csv"), null);
  refused(() => parseAreaFacts(csv(), "facts.csv"), /file name/);
});

test("a good zip loads: rows, month and counts", () => {
  const out = parseAreaFacts(zipOf1("area-facts-2026-11.csv", csv()), "area-facts-2026-11.zip");
  assert.equal(out.month, "2026-11");
  assert.equal(out.rows.length, ROWS.length);
  assert.deepEqual(out.summary, { rows: 10, zip: 3, county: 5, metro: 2, ok: 7, do_not_use: 1, no_data: 2 });
  const z = out.rows.find((r) => r.areaId === "zip:90069");
  assert.equal(z.value, null);
  assert.equal(z.countyId, "county:06037");
});

test("the same CSV uploaded on its own (not zipped) loads too", () => {
  assert.equal(parseAreaFacts(csv(), "area-facts-2026-11.csv").rows.length, ROWS.length);
});

test("a zip with no CSV, or two, is refused", () => {
  refused(() => parseAreaFacts(zipOf1("readme.txt", Buffer.from("hi")), "area-facts-2026-11.zip"), /exactly one CSV/);
  refused(() => parseAreaFacts(zipOf1("a.csv", csv(), [["b.csv", csv()]]), "area-facts-2026-11.zip"), /holds 2/);
  refused(() => parseAreaFacts(Buffer.from("not a zip"), "area-facts-2026-11.zip"), /isn't a zip/);
});

test("changed columns: nothing loads", () => {
  refused(() => parseAreaFacts(csv(ROWS, HEAD.replace(",note", "")), "area-facts-2026-11.csv"), /columns don't match/);
});

test("one bad row refuses the whole file and says which row", () => {
  const bad = [...ROWS];
  bad[4] = { ...bad[4], value: "4.6%" };
  bad[5] = { ...bad[5], status: "maybe" };
  bad[6] = { ...bad[6], area_id: "county:39035x" };
  bad[1] = { ...bad[1], value: "3" }; // no_data with a value
  bad.push({ ...ROWS[0] }); // the same area and measure twice
  bad.push({ ...ROWS[0], area_id: "zip:44106", measure: "zillow_value" });
  bad.push({ ...ROWS[0], area_id: "zip:44107", value: "" }); // ok but empty
  try {
    parseAreaFacts(csv(bad), "area-facts-2026-11.csv");
    assert.fail("should refuse");
  } catch (e) {
    assert.ok(e instanceof AreaFactsError);
    const all = e.problems.join(" | ");
    for (const want of [/Row 6: value "4.6%"/, /Row 7: status "maybe"/, /Row 8: area_id "county:39035x"/, /Row 3: status is no_data but there is a value/,
      /zip:44105 has home_value_change_1y_pct twice/, /unknown measure "zillow_value"/, /status is ok but the value is empty/]) {
      assert.match(all, want);
    }
  }
});

test("periods: newest month and 'older than a year'", () => {
  assert.equal(periodEnd("Sep 2026"), 2026 * 12 + 9);
  assert.equal(periodEnd("Mar 2026 vs Mar 2025"), 2026 * 12 + 3);
  assert.equal(periodEnd("2026 Q3 vs 2025 Q3"), 2026 * 12 + 9);
  assert.equal(periodEnd("Nov 2025 - Oct 2026"), 2026 * 12 + 10);
  assert.equal(periodEnd("December 2025 version"), 2025 * 12 + 12);
  assert.equal(periodEnd("2025"), 2025 * 12 + 12);
  assert.equal(isOld("2025", "2026-11"), false); // FHFA's yearly number is 11 months old
  assert.equal(isOld("2024", "2026-11"), true); // Kingwood
  assert.equal(isOld("Mar 2026 vs Mar 2025", "2026-11"), false);
  assert.equal(isOld("", "2026-11"), true);
  assert.equal(zipOf("07002"), "07002");
  assert.equal(zipOf("7002"), "07002");
  assert.equal(zipOf("90069-1234"), "90069");
  assert.equal(zipOf("abc"), null);
});

// byArea / countyByName as the service builds them.
function index(rows) {
  const parsed = parseAreaFacts(csv(rows), "area-facts-2026-11.csv").rows;
  const byArea = new Map();
  for (const r of parsed) {
    if (!byArea.has(r.areaId)) byArea.set(r.areaId, new Map());
    byArea.get(r.areaId).set(r.measure, r);
  }
  const countyByName = new Map(parsed.filter((r) => r.level === "county").map((r) => [countyKey(r.areaName), r.areaId]));
  return [byArea, countyByName];
}
const [byArea, countyByName] = index(ROWS);
const look = (p) => lookupProperty(p, byArea, countyByName, "2026-11");
const pick = (out, measure, level) => out.facts.find((f) => f.measure === measure && (!level || f.level === level));

test("ZIP with its own home value: ZIP number, county jobs, metro jobs; a do_not_use number is hidden and reported", () => {
  const out = look({ zipCode: "44105", county: "Cuyahoga", state: "OH" });
  assert.equal(out.matchedBy, "zip");
  assert.equal(out.countyId, "county:39035");
  assert.equal(pick(out, "home_value_change_1y_pct").level, "zip");
  assert.equal(pick(out, "home_value_change_1y_pct").value, 2.79);
  assert.equal(pick(out, "jobs_change_1y_pct", "county").value, -0.79);
  assert.equal(pick(out, "jobs_change_1y_pct", "metro").value, 0.4);
  assert.equal(pick(out, "unemployment_rate"), undefined);
  assert.deepEqual(out.hidden.map((h) => h.measure), ["unemployment_rate"]);
});

test("ZIP marked no_data: home value falls back to the county (metro has none), FEMA keeps its credit and stays out of ads", () => {
  const out = look({ zipCode: "90069" });
  const hv = pick(out, "home_value_change_1y_pct");
  assert.equal(hv.level, "county");
  assert.equal(hv.value, 1.7);
  assert.equal(hv.adsOk, true);
  const risk = pick(out, "risk_score");
  assert.match(risk.creditLine, /not endorsed by FEMA/);
  assert.equal(risk.adsOk, false);
  assert.equal(pick(out, "unemployment_rate").value, 4.6);
});

test("an old number is shown but marked old and not for ads", () => {
  const hv = pick(look({ zipCode: "77345" }), "home_value_change_1y_pct");
  assert.equal(hv.value, -7.99);
  assert.equal(hv.old, true);
  assert.equal(hv.adsOk, false);
});

test("ZIP not in the file: the county saved on the property is used (full state names and 'County' handled)", () => {
  const out = look({ zipCode: "99999", county: "Los Angeles County", state: "California" });
  assert.equal(out.matchedBy, "saved county");
  assert.equal(out.countyId, "county:06037");
  assert.equal(pick(out, "unemployment_rate").value, 4.6);
});

test("nothing to go on: empty, no crash", () => {
  const out = look({ zipCode: null, county: "Costa", state: "CA" });
  assert.equal(out.countyId, null);
  assert.deepEqual(out.facts, []);
});

test("homeValues: every level's usable home value, closest first, for the Studio's area lines", () => {
  // 90069: ZIP no_data, LA County 1.7, LA metro no_data -> only the county.
  assert.deepEqual(look({ zipCode: "90069" }).homeValues.map((f) => [f.level, f.value]), [["county", 1.7]]);
  // 44105: the ZIP has its own number; the Property Funnel card still shows only the closest one.
  const out = look({ zipCode: "44105", county: "Cuyahoga", state: "OH" });
  assert.equal(out.homeValues[0].level, "zip");
  assert.equal(out.facts.filter((f) => f.measure === "home_value_change_1y_pct").length, 1);
  assert.deepEqual(look({ zipCode: null, county: "Costa", state: "CA" }).homeValues, []);
});
