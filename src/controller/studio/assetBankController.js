// controller/studio/assetBankController.js
//
// The asset bank's routes for the Creative OS (sync key only). The server copies each file it made into the
// private bucket through a short-lived link, then sends its record (services/studio/assetBankService.js).

const catchAsyncError = require("../../middleware/catchAsyncError");
const ErrorHandler = require("../../utils/errorhandler");
const StudioAsset = require("../../model/studio/studioAssetModel");
const { storage, uploadUrl, viewUrl, downloadUrl, storedBytes, copyObject, deleteObject } = require("../../services/studio/cutStorage");
const { cleanAsset, cleanMoveFrom, MISFILED_PREFIX, BANK_QUERY, BANK_SECTIONS, bankSection, bankItem, bankFileName, bankProperties, newestFirst, cleanBankProperty } = require("../../services/studio/assetBankService");

const checked = (req, next) => {
  try {
    return cleanAsset(req.body?.asset);
  } catch (e) {
    next(new ErrorHandler(e.message, 400));
    return null;
  }
};

/** POST /api/v1/studio/assets/known - every file already in the bank, so the server copies only what is new or changed. */
const knownAssets = catchAsyncError(async (req, res) => {
  const assets = await StudioAsset.find({}).select("key bytes sha256 -_id").lean();
  res.status(200).json({ success: true, assets });
});

/** POST /api/v1/studio/assets/link  { asset } - a short-lived link to upload one file. */
const assetLink = catchAsyncError(async (req, res, next) => {
  if (!storage()) return next(new ErrorHandler("Storage is not set up.", 503));
  const asset = checked(req, next);
  if (!asset) return;
  res.status(200).json({ success: true, key: asset.key, uploadUrl: await uploadUrl(asset.key) });
});

/** POST /api/v1/studio/assets  { asset } - the upload finished: the file is checked, then its record is kept. */
const recordAsset = catchAsyncError(async (req, res, next) => {
  if (!storage()) return next(new ErrorHandler("Storage is not set up.", 503));
  const asset = checked(req, next);
  if (!asset) return;
  if ((await storedBytes(asset.key)) !== asset.bytes) return next(new ErrorHandler("The uploaded file is missing or not the right size.", 409));
  await StudioAsset.updateOne({ key: asset.key }, { $set: { ...asset, uploadedAt: new Date() } }, { upsert: true });
  res.status(200).json({ success: true, key: asset.key });
});

/**
 * POST /api/v1/studio/assets/move  { from, asset } - a file in the misfiled folder (the 136 slides of 3 Dec) moved to
 * its right key inside the bucket: copied, the copy checked by size, its record moved, and only then the old file
 * removed. Nothing outside that folder is ever moved or removed.
 */
const moveAsset = catchAsyncError(async (req, res, next) => {
  if (!storage()) return next(new ErrorHandler("Storage is not set up.", 503));
  let from;
  try {
    from = cleanMoveFrom(req.body?.from);
  } catch (e) {
    return next(new ErrorHandler(e.message, 400));
  }
  const asset = checked(req, next);
  if (!asset) return;
  if (asset.key.startsWith(MISFILED_PREFIX)) return next(new ErrorHandler("A file is moved out of the misfiled folder, not into it.", 400));
  const old = await StudioAsset.findOne({ key: from }).lean();
  if (!old) return next(new ErrorHandler("That file is not in the bank's list.", 404));
  if (old.sha256 !== asset.sha256 || old.bytes !== asset.bytes) return next(new ErrorHandler("That is not the same file, so it is not moved.", 409));
  if ((await storedBytes(asset.key)) !== asset.bytes) await copyObject(from, asset.key);
  if ((await storedBytes(asset.key)) !== asset.bytes) return next(new ErrorHandler("The copy is missing or not the right size, so the old file is kept.", 409));
  await StudioAsset.updateOne({ key: asset.key }, { $set: { ...asset, uploadedAt: old.uploadedAt ?? new Date() } }, { upsert: true });
  await StudioAsset.deleteOne({ key: from });
  await deleteObject(from);
  res.status(200).json({ success: true, key: asset.key });
});

/* ----------------------------------------------------------------------------- The Asset bank page (2026-12-05) */

/** The fields the page reads, so a property's long records (prompts) are not loaded for the list. */
const LIST_FIELDS = "group source kind name approval.at details.shows_property -_id";

/** GET /api/v1/studio/bank - every property with approved items, its count per section, newest first. */
const bankList = catchAsyncError(async (req, res) => {
  const records = await StudioAsset.find(BANK_QUERY).select(LIST_FIELDS).lean();
  res.status(200).json({ success: true, sections: BANK_SECTIONS, properties: bankProperties(records) });
});

/** GET /api/v1/studio/bank/:propertyId - one property's approved pictures and videos, each with a 2-hour view link. */
const bankForProperty = catchAsyncError(async (req, res, next) => {
  let propertyId;
  try {
    propertyId = cleanBankProperty(req.params.propertyId);
  } catch (e) {
    return next(new ErrorHandler(e.message, 400));
  }
  const records = (await StudioAsset.find({ ...BANK_QUERY, group: propertyId }).select("-details.prompt -sha256 -__v").lean()).filter((a) => bankSection(a)).sort(newestFirst);
  const ready = Boolean(storage());
  const items = await Promise.all(records.map(async (a) => bankItem(a, ready ? await viewUrl(a.key) : null, ready ? await downloadUrl(a.key, bankFileName(a)) : null)));
  res.status(200).json({ success: true, propertyId, sections: BANK_SECTIONS, items });
});

module.exports = { knownAssets, assetLink, recordAsset, moveAsset, bankList, bankForProperty };
