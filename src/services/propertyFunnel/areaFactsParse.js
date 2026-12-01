// services/propertyFunnel/areaFactsParse.js
//
// Reads Asad's monthly Signal Terminal file (area-facts-YYYY-MM.zip, or the CSV inside it) and checks every row
// before anything is saved. One bad row refuses the whole file: we never load half a month.
// The file layout was agreed with Asad on 2026-12-01 (brain: Work/Vihara/Projects/Property Funnel/Area facts.md).
// Government data only (BLS, FHFA, FEMA). No database here, so it is easy to test.
const zlib = require("zlib");
const Papa = require("papaparse");

const COLUMNS = ["area_id", "area_name", "area_level", "county_id", "metro_id", "measure", "value", "unit", "period",
  "source", "source_link", "credit_line", "status", "note"];
const MEASURES = ["home_value_change_1y_pct", "unemployment_rate", "unemployment_rate_change_1y", "jobs_change_1y_pct",
  "risk_score", "inland_flood_risk", "coastal_flood_risk", "disaster_declarations_12m", "major_disasters_12m"];
const STATUSES = ["ok", "do_not_use", "no_data"];
const ID_FORMAT = { zip: /^zip:\d{5}$/, county: /^county:\d{5}$/, metro: /^cbsa:\d{5}$/ };
const FILE_NAME = /^area-facts-(\d{4})-(\d{2})(?:-v(\d+))?\.(zip|csv)$/i;
const MAX_PROBLEMS = 20;

class AreaFactsError extends Error {
  constructor(message, problems = []) {
    super(message);
    this.problems = problems;
  }
}

/** "area-facts-2026-11.zip" -> { month: "2026-11", version: 1 }. Asad keeps this name every month. */
function monthFromName(name) {
  const m = FILE_NAME.exec(String(name || "").trim());
  if (!m || Number(m[2]) < 1 || Number(m[2]) > 12) return null;
  return { month: `${m[1]}-${m[2]}`, version: m[3] ? Number(m[3]) : 1 };
}

/** The one CSV inside a zip, read with Node's own zlib (stored or deflated entries). */
function csvFromZip(buf) {
  // End of central directory: the last "PK\x05\x06" in the file.
  let eocd = -1;
  for (let i = buf.length - 22; i >= Math.max(0, buf.length - 65557); i--) {
    if (buf.readUInt32LE(i) === 0x06054b50) { eocd = i; break; }
  }
  if (eocd < 0) throw new AreaFactsError("That file isn't a zip we can open. Upload the zip from the Drive folder as it is.");
  const count = buf.readUInt16LE(eocd + 10);
  let at = buf.readUInt32LE(eocd + 16);
  const csvs = [];
  for (let n = 0; n < count; n++) {
    if (buf.readUInt32LE(at) !== 0x02014b50) throw new AreaFactsError("The zip looks damaged. Download it from Drive again.");
    const method = buf.readUInt16LE(at + 10);
    const size = buf.readUInt32LE(at + 20);
    const nameLen = buf.readUInt16LE(at + 28);
    const extraLen = buf.readUInt16LE(at + 30);
    const commentLen = buf.readUInt16LE(at + 32);
    const local = buf.readUInt32LE(at + 42);
    const name = buf.toString("utf8", at + 46, at + 46 + nameLen);
    if (/\.csv$/i.test(name) && !name.startsWith("__MACOSX/")) csvs.push({ name, method, size, local });
    at += 46 + nameLen + extraLen + commentLen;
  }
  if (csvs.length !== 1) throw new AreaFactsError(`The zip should hold exactly one CSV file, and it holds ${csvs.length}.`);
  const e = csvs[0];
  if (buf.readUInt32LE(e.local) !== 0x04034b50) throw new AreaFactsError("The zip looks damaged. Download it from Drive again.");
  const start = e.local + 30 + buf.readUInt16LE(e.local + 26) + buf.readUInt16LE(e.local + 28);
  const data = buf.subarray(start, start + e.size);
  if (e.method === 0) return data.toString("utf8");
  if (e.method === 8) return zlib.inflateRawSync(data).toString("utf8");
  throw new AreaFactsError("The zip uses a packing method we can't open. Ask Asad for a normal zip.");
}

/**
 * Check the whole file. Returns { month, version, rows, summary } or throws AreaFactsError with a list of problems.
 * rows are plain objects ready to save: { areaId, areaName, level, countyId, metroId, measure, value, unit, period,
 * source, sourceLink, creditLine, status, note }.
 */
function parseAreaFacts(buf, fileName) {
  const named = monthFromName(fileName);
  if (!named) throw new AreaFactsError(`The file name should be area-facts-YYYY-MM.zip (for example area-facts-2026-11.zip). This one is "${fileName}".`);
  const text = /\.zip$/i.test(fileName) ? csvFromZip(buf) : buf.toString("utf8");
  const parsed = Papa.parse(text.replace(/^﻿/, ""), { header: true, skipEmptyLines: true });
  const fields = parsed.meta.fields || [];
  if (fields.join(",") !== COLUMNS.join(",")) {
    throw new AreaFactsError("The columns don't match the agreed layout, so nothing was loaded. Ask Asad if the file changed.", [
      `Expected: ${COLUMNS.join(", ")}`, `Got: ${fields.join(", ")}`]);
  }
  const problems = [];
  const problem = (line, what) => { if (problems.length < MAX_PROBLEMS) problems.push(`Row ${line}: ${what}`); };
  const rows = [];
  const counts = { zip: 0, county: 0, metro: 0, ok: 0, do_not_use: 0, no_data: 0 };
  const seen = new Set();
  parsed.data.forEach((r, i) => {
    const line = i + 2; // row 1 is the header
    const level = r.area_level;
    if (!ID_FORMAT[level]) return problem(line, `area_level "${level}" should be zip, county or metro`);
    if (!ID_FORMAT[level].test(r.area_id)) problem(line, `area_id "${r.area_id}" isn't in the ${level} format`);
    if (r.county_id && !ID_FORMAT.county.test(r.county_id)) problem(line, `county_id "${r.county_id}" isn't like county:39035`);
    if (r.metro_id && !ID_FORMAT.metro.test(r.metro_id)) problem(line, `metro_id "${r.metro_id}" isn't like cbsa:17410`);
    if (!MEASURES.includes(r.measure)) problem(line, `unknown measure "${r.measure}"`);
    if (!STATUSES.includes(r.status)) problem(line, `status "${r.status}" should be ok, do_not_use or no_data`);
    let value = null;
    if (r.value !== "") {
      value = Number(r.value);
      if (!/^-?\d+(\.\d+)?$/.test(r.value) || !Number.isFinite(value)) problem(line, `value "${r.value}" isn't a plain number`);
    }
    if (r.status === "ok" && value === null) problem(line, "status is ok but the value is empty");
    if (r.status === "no_data" && value !== null) problem(line, "status is no_data but there is a value");
    const key = `${r.area_id}|${r.measure}`;
    if (seen.has(key)) problem(line, `${r.area_id} has ${r.measure} twice`);
    seen.add(key);
    counts[level] += 1;
    if (counts[r.status] !== undefined) counts[r.status] += 1;
    rows.push({
      areaId: r.area_id, areaName: r.area_name, level, countyId: r.county_id || null, metroId: r.metro_id || null,
      measure: r.measure, value, unit: r.unit, period: r.period, source: r.source, sourceLink: r.source_link,
      creditLine: r.credit_line, status: r.status, note: r.note || "",
    });
  });
  if (parsed.errors.length) problems.unshift(...parsed.errors.slice(0, 5).map((e) => `Row ${(e.row ?? 0) + 2}: ${e.message}`));
  if (!rows.length) problems.push("The file has no rows.");
  if (problems.length) {
    throw new AreaFactsError(`Found problems in the file, so nothing was loaded (${problems.length >= MAX_PROBLEMS ? "first " : ""}${problems.length} shown).`, problems);
  }
  return { ...named, rows, summary: { rows: rows.length, ...counts } };
}

module.exports = { parseAreaFacts, monthFromName, csvFromZip, AreaFactsError, COLUMNS, MEASURES };
