const express = require("express");
const { isAuthenticated, authorizeRoles } = require("../../middleware/auth");
const {
  getPropertyFinancing, updatePropertyFinancing, getPartners, createPartner, updatePartner,
  getDisclaimer, getDisclaimerForAdmin, updateDisclaimer,
} = require("../../controller/property/financingController");

const router = express.Router();
// Public: the disclaimer's words, for the deal form on properties with financing on. Nothing internal in it.
router.get("/disclaimer", getDisclaimer);

// Partner names and terms are internal: everything else here is admin only.
router.use(isAuthenticated, authorizeRoles("admin"));

router.get("/disclaimer/admin", getDisclaimerForAdmin);
router.put("/disclaimer", updateDisclaimer);

router.get("/partners", getPartners);
router.post("/partners", createPartner);
router.put("/partners/:id", updatePartner);
router.get("/property/:id", getPropertyFinancing);
router.put("/property/:id", updatePropertyFinancing);

module.exports = router;
