// controller/studio/assetBankController.js
//
// The asset bank's routes for the Creative OS (sync key only). The server copies each file it made into the
// private bucket through a short-lived link, then sends its record (services/studio/assetBankService.js).

const catchAsyncError = require("../../middleware/catchAsyncError");
const ErrorHandler = require("../../utils/errorhandler");
const StudioAsset = require("../../model/studio/studioAssetModel");
const { storage, uploadUrl, storedBytes } = require("../../services/studio/cutStorage");
const { cleanAsset } = require("../../services/studio/assetBankService");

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

module.exports = { knownAssets, assetLink, recordAsset };
