// Manage Listings → Financing (admin only): one property's setup, and the Partners list.
const catchAsyncError = require("../../middleware/catchAsyncError");
const ErrorHandler = require("../../utils/errorhandler");
const service = require("../../services/property/financingService");
const disclaimer = require("../../services/property/financingDisclaimer");

const needId = (req, next) => service.isId(req.params.id) || void next(new ErrorHandler("Invalid id", 400));

exports.getPropertyFinancing = catchAsyncError(async (req, res, next) => {
  if (!needId(req, next)) return;
  res.json({ success: true, financing: await service.getFinancing(req.params.id) });
});

exports.updatePropertyFinancing = catchAsyncError(async (req, res, next) => {
  if (!needId(req, next)) return;
  await service.saveFinancing(req.params.id, req.body || {}, req.user);
  res.json({ success: true, financing: await service.getFinancing(req.params.id) });
});

exports.getPartners = catchAsyncError(async (req, res) => {
  res.json({ success: true, partners: await service.listPartners() });
});

exports.createPartner = catchAsyncError(async (req, res) => {
  res.status(201).json({ success: true, partner: await service.savePartner(null, req.body) });
});

exports.updatePartner = catchAsyncError(async (req, res, next) => {
  if (!needId(req, next)) return;
  res.json({ success: true, partner: await service.savePartner(req.params.id, req.body) });
});

// The financing disclaimer's words: public (the deal form), and the admin's editor in the Financing tab.
exports.getDisclaimer = catchAsyncError(async (req, res) => {
  res.set("Cache-Control", "public, max-age=60");
  res.json({ success: true, disclaimer: await disclaimer.getDisclaimer() });
});

exports.getDisclaimerForAdmin = catchAsyncError(async (req, res) => {
  res.json({ success: true, disclaimer: await disclaimer.getDisclaimerForAdmin() });
});

exports.updateDisclaimer = catchAsyncError(async (req, res) => {
  res.json({ success: true, disclaimer: await disclaimer.saveDisclaimer(req.body || {}, req.user) });
});
