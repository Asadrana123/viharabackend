// services/propertyFunnel/areaFactsLookup.js
//
// Picks the area numbers for one property from the loaded Signal Terminal rows. No database here.
//   home value change: the ZIP's own number, else its county, else its metro
//   unemployment, jobs, risk, disasters: the county
//   metro jobs: extra, when the metro has a number
// do_not_use (a BLS error) and no_data rows are never shown; a hidden do_not_use number is reported so the
// tab can say why it's missing. Each number keeps its source, period and credit line, and says if it is old.
const MONTHS = { jan: 1, feb: 2, mar: 3, apr: 4, may: 5, jun: 6, jul: 7, aug: 8, sep: 9, oct: 10, nov: 11, dec: 12 };

const STATES = {
  alabama: "AL", alaska: "AK", arizona: "AZ", arkansas: "AR", california: "CA", colorado: "CO", connecticut: "CT",
  delaware: "DE", "district of columbia": "DC", florida: "FL", georgia: "GA", hawaii: "HI", idaho: "ID", illinois: "IL",
  indiana: "IN", iowa: "IA", kansas: "KS", kentucky: "KY", louisiana: "LA", maine: "ME", maryland: "MD",
  massachusetts: "MA", michigan: "MI", minnesota: "MN", mississippi: "MS", missouri: "MO", montana: "MT", nebraska: "NE",
  nevada: "NV", "new hampshire": "NH", "new jersey": "NJ", "new mexico": "NM", "new york": "NY", "north carolina": "NC",
  "north dakota": "ND", ohio: "OH", oklahoma: "OK", oregon: "OR", pennsylvania: "PA", "rhode island": "RI",
  "south carolina": "SC", "south dakota": "SD", tennessee: "TN", texas: "TX", utah: "UT", vermont: "VT", virginia: "VA",
  washington: "WA", "west virginia": "WV", wisconsin: "WI", wyoming: "WY", "puerto rico": "PR",
};

const stateCode = (s) => {
  const t = String(s || "").trim();
  if (/^[a-z]{2}$/i.test(t)) return t.toUpperCase();
  return STATES[t.toLowerCase()] || null;
};

/** "12345" from "12345-6789", " 7002" etc. Null when it isn't a US ZIP. */
const zipOf = (z) => {
  const d = String(z ?? "").trim().match(/^(\d{3,5})(?:-\d{4})?$/);
  return d ? d[1].padStart(5, "0") : null;
};

/** The newest month a period string talks about, as a month count (year*12+month). "2025" counts as Dec 2025. */
function periodEnd(period) {
  const p = String(period || "");
  let best = null;
  const take = (y, m) => { const v = y * 12 + m; if (best === null || v > best) best = v; };
  for (const m of p.matchAll(/\b([A-Za-z]{3})[a-z]*\.?\s+(\d{4})\b/g)) {
    const mm = MONTHS[m[1].toLowerCase()];
    if (mm) take(Number(m[2]), mm);
  }
  for (const m of p.matchAll(/\b(\d{4})\s*Q([1-4])\b/g)) take(Number(m[1]), Number(m[2]) * 3);
  if (best === null) for (const m of p.matchAll(/\b(19|20)(\d{2})\b/g)) take(Number(m[1] + m[2]), 12);
  return best;
}

/** True when the number is more than 12 months older than the file's month ("2026-11"). Unknown dates count as old. */
function isOld(period, fileMonth) {
  const end = periodEnd(period);
  const [y, m] = String(fileMonth).split("-").map(Number);
  if (end === null || !y) return true;
  return y * 12 + m - end > 12;
}

/** The county saved on the property ("Los Angeles" + "CA") as a file id, or null. Tries County, Parish, city etc. */
function savedCountyId(property, countyByName) {
  const st = stateCode(property.state);
  if (!property.county || !st) return null;
  const base = String(property.county).trim().toLowerCase().replace(/\s+/g, " ").replace(/\s+(county|parish|borough|city)$/, "");
  return ["county", "parish", "borough", "city", ""]
    .map((w) => countyByName.get(`${base}${w ? " " + w : ""}, ${st.toLowerCase()}`)).find(Boolean) || null;
}

const FEMA = new Set(["risk_score", "inland_flood_risk", "coastal_flood_risk", "disaster_declarations_12m", "major_disasters_12m"]);

function fact(row, level, fileMonth) {
  const old = isOld(row.period, fileMonth);
  return {
    measure: row.measure, value: row.value, unit: row.unit, period: row.period, level, areaId: row.areaId,
    areaName: row.areaName, source: row.source, sourceLink: row.sourceLink, creditLine: row.creditLine, note: row.note,
    old,
    // Senior's rule (2026-11-28): ads use government numbers with source and date, nothing older than a year,
    // and no FEMA risk numbers. The Studio is not wired yet; this flag is for when it is.
    adsOk: !old && !FEMA.has(row.measure),
  };
}

/**
 * byArea: Map areaId -> Map measure -> row. countyByName: Map "los angeles county, ca" -> "county:06037".
 * property: { zipCode, county, state }. Returns { zip, countyId, metroId, matchedBy, facts, hidden, homeValues }
 * (homeValues: every level's usable home value, ZIP first, for the Studio).
 */
function lookupProperty(property, byArea, countyByName, fileMonth) {
  const zip = zipOf(property.zipCode);
  const zipRows = zip ? byArea.get(`zip:${zip}`) : null;
  const anyZipRow = zipRows ? zipRows.values().next().value : null;
  let countyId = anyZipRow ? anyZipRow.countyId : null;
  let metroId = anyZipRow ? anyZipRow.metroId : null;
  let matchedBy = zipRows ? "zip" : null;

  // The ZIP isn't in the file (PO box, typo, brand-new ZIP) or has no county: use the county saved on the property.
  if (!countyId) {
    const hit = savedCountyId(property, countyByName);
    if (hit) {
      countyId = hit;
      matchedBy = matchedBy ? "zip+saved county" : "saved county";
      const cRow = byArea.get(hit) && byArea.get(hit).values().next().value;
      metroId = metroId || (cRow ? cRow.metroId : null);
    }
  }

  const facts = [];
  const hidden = [];
  const usable = (row) => row && row.status === "ok" && row.value !== null;
  const note = (row, level) => { if (row && row.status === "do_not_use") hidden.push({ measure: row.measure, level, areaName: row.areaName, note: row.note }); };
  const get = (id, measure) => (id && byArea.get(id) ? byArea.get(id).get(measure) : null);

  // Home value: the closest area that has a usable number.
  const hv = [["zip", zip ? `zip:${zip}` : null], ["county", countyId], ["metro", metroId]]
    .map(([level, id]) => [level, get(id, "home_value_change_1y_pct")]);
  hv.forEach(([level, row]) => note(row, level));
  const firstHv = hv.find(([, row]) => usable(row));
  if (firstHv) facts.push(fact(firstHv[1], firstHv[0], fileMonth));

  for (const measure of ["unemployment_rate", "unemployment_rate_change_1y", "jobs_change_1y_pct", ...FEMA]) {
    const row = get(countyId, measure);
    note(row, "county");
    if (usable(row)) facts.push(fact(row, "county", fileMonth));
  }
  const metroJobs = get(metroId, "jobs_change_1y_pct");
  note(metroJobs, "metro");
  if (usable(metroJobs)) facts.push(fact(metroJobs, "metro", fileMonth));

  // The Studio's area lines (Creative OS, D-090) need every level's home value, not only the closest: once the
  // ZIP's yearly number is over a year old, the metro's quarterly number can still be used.
  const homeValues = hv.filter(([, row]) => usable(row)).map(([level, row]) => fact(row, level, fileMonth));

  return { zip, countyId, metroId, matchedBy, facts, hidden, homeValues };
}

/** "Los Angeles County, CA" -> "los angeles county, ca", the key lookupProperty uses for a saved county. */
const countyKey = (areaName) => String(areaName || "").trim().toLowerCase().replace(/\s+/g, " ");

module.exports = { lookupProperty, savedCountyId, isOld, periodEnd, zipOf, stateCode, countyKey };
