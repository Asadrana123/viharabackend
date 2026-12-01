// services/propertyFunnel/areaFactsService.js
//
// Load Asad's monthly area-facts file into Mongo, and read the area numbers for every property.
//   uploadAreaFacts(buffer, fileName, by)  check the whole file, then swap it in (old batch deleted after)
//   getAreaFacts()                         { upload, properties: { <slug>: lookup } } for the Property Funnel tab
const crypto = require("crypto");
const PfAreaFact = require("../../model/propertyFunnel/pfAreaFactModel");
const PfAreaFactUpload = require("../../model/propertyFunnel/pfAreaFactUploadModel");
const Product = require("../../model/property/productModel");
const { parseAreaFacts, AreaFactsError } = require("./areaFactsParse");
const { lookupProperty, savedCountyId, zipOf, countyKey } = require("./areaFactsLookup");

const CHUNK = 5000;

const activeUpload = () => PfAreaFactUpload.findOne({ status: "loaded" }).sort({ loadedAt: -1 }).lean();

const publicUpload = (u) => u && {
  fileName: u.fileName, month: u.month, version: u.version, summary: u.summary,
  uploadedBy: u.uploadedBy, uploadedAt: u.uploadedAt, loadedAt: u.loadedAt,
};

async function uploadAreaFacts(buffer, fileName, uploadedBy) {
  const batch = crypto.randomUUID();
  let parsed;
  try {
    parsed = parseAreaFacts(buffer, fileName);
  } catch (e) {
    if (e instanceof AreaFactsError) {
      await PfAreaFactUpload.create({ batch, fileName, status: "refused", problems: [e.message, ...e.problems].slice(0, 25), uploadedBy });
    }
    throw e;
  }

  const current = await activeUpload();
  const key = (u) => `${u.month}|${String(u.version).padStart(3, "0")}`;
  if (current && key(parsed) < key(current)) {
    const msg = `This file is for ${parsed.month}${parsed.version > 1 ? ` (v${parsed.version})` : ""}, but ${current.month}${current.version > 1 ? ` (v${current.version})` : ""} is already loaded. Upload the newest file from the Drive folder.`;
    await PfAreaFactUpload.create({ batch, fileName, month: parsed.month, version: parsed.version, status: "refused", problems: [msg], uploadedBy });
    throw new AreaFactsError(msg);
  }

  await PfAreaFactUpload.create({ batch, fileName, month: parsed.month, version: parsed.version, status: "loading", summary: parsed.summary, uploadedBy });
  try {
    for (let i = 0; i < parsed.rows.length; i += CHUNK) {
      await PfAreaFact.insertMany(parsed.rows.slice(i, i + CHUNK).map((r) => ({ ...r, batch })), { ordered: false });
    }
    // Switch over: the new batch becomes the one we read, then the old rows go.
    await PfAreaFactUpload.updateOne({ batch }, { $set: { status: "loaded", loadedAt: new Date() } });
    await PfAreaFactUpload.updateMany({ status: "loaded", batch: { $ne: batch } }, { $set: { status: "replaced" } });
    await PfAreaFact.deleteMany({ batch: { $ne: batch } });
  } catch (e) {
    // Half-written: drop this batch, the previous month stays as it was.
    await PfAreaFact.deleteMany({ batch }).catch(() => {});
    await PfAreaFactUpload.updateOne({ batch }, { $set: { status: "refused", problems: [`Saving failed: ${e.message}`] } }).catch(() => {});
    throw e;
  }
  return publicUpload(await PfAreaFactUpload.findOne({ batch }).lean());
}

async function getAreaFacts() {
  const upload = await activeUpload();
  if (!upload) return { upload: null, properties: {} };
  const { batch, month } = upload;

  const products = await Product.find({ slug: { $nin: [null, ""] }, isTestProperty: { $ne: true } })
    .select("slug zipCode county state").lean();

  // Step 1: each property's ZIP row tells us its county and metro.
  const zipIds = [...new Set(products.map((p) => zipOf(p.zipCode)).filter(Boolean).map((z) => `zip:${z}`))];
  const zipRows = await PfAreaFact.find({ batch, areaId: { $in: zipIds } }).lean();

  // For properties whose ZIP isn't in the file: county names, so the saved county can be matched.
  const countyNames = await PfAreaFact.aggregate([
    { $match: { batch, level: "county" } },
    { $group: { _id: "$areaId", name: { $first: "$areaName" } } },
  ]);
  const countyByName = new Map(countyNames.map((c) => [countyKey(c.name), c._id]));

  // Step 2: every row for those counties and metros, plus the saved county of any property whose ZIP gave none.
  const ids = new Set(zipIds);
  zipRows.forEach((r) => { if (r.countyId) ids.add(r.countyId); if (r.metroId) ids.add(r.metroId); });
  const countyFromZip = new Set(zipRows.filter((r) => r.countyId).map((r) => r.areaId));
  for (const p of products) {
    const z = zipOf(p.zipCode);
    if (z && countyFromZip.has(`zip:${z}`)) continue;
    const id = savedCountyId(p, countyByName);
    if (id) ids.add(id);
  }
  const rows = await PfAreaFact.find({ batch, areaId: { $in: [...ids] } }).lean();

  const byArea = new Map();
  for (const r of rows) {
    if (!byArea.has(r.areaId)) byArea.set(r.areaId, new Map());
    byArea.get(r.areaId).set(r.measure, r);
  }
  // A county matched by name needs its metro rows too.
  const metroIds = [...new Set(rows.filter((r) => r.level === "county" && r.metroId && !byArea.has(r.metroId)).map((r) => r.metroId))];
  if (metroIds.length) {
    for (const r of await PfAreaFact.find({ batch, areaId: { $in: metroIds } }).lean()) {
      if (!byArea.has(r.areaId)) byArea.set(r.areaId, new Map());
      byArea.get(r.areaId).set(r.measure, r);
    }
  }

  const properties = {};
  for (const p of products) properties[p.slug] = lookupProperty(p, byArea, countyByName, month);
  return { upload: publicUpload(upload), properties };
}

module.exports = { uploadAreaFacts, getAreaFacts, AreaFactsError };
