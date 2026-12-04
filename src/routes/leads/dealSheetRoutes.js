// routes/leads/dealSheetRoutes.js
//
// Mounted at /api/v1/deal-sheet. Read by the website's vihara.ai/s/<token> page and vihara.ai/b/<ref> redirect
// (controller/leads/dealSheetController.js).
const express = require("express");
const formRateLimit = require("../../middleware/formRateLimit");
const { getDealSheet, getDealSheetPdf, getBookingLink, getApplyLink } = require("../../controller/leads/dealSheetController");

const router = express.Router();

// Before /:token, which would otherwise take "book" as a token.
router.get("/book/:ref", formRateLimit({ name: "deal-book", max: 30 }), getBookingLink);
// vihara.ai/apply/<ref>: the lender application of the lead's loan, looked up now (dealSheetController.getApplyLink).
// Called server to server by vihara.ai/apply/<ref>, so every buyer shares the website's IP here: a high cap. It only
// gives back the lender's public application link.
router.get("/apply/:ref", formRateLimit({ name: "deal-apply", max: 600 }), getApplyLink);
router.get("/:token/pdf", formRateLimit({ name: "deal-pdf", max: 20 }), getDealSheetPdf);
router.get("/:token", getDealSheet);

module.exports = router;
