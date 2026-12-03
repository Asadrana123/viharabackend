const express = require("express");
const { isAuthenticated, authorizeRoles } = require("../../middleware/auth");
const {
  getPropertyFinancing, updatePropertyFinancing, getPartners, createPartner, updatePartner,
} = require("../../controller/property/financingController");

const router = express.Router();
// Partner names and terms are internal: everything here is admin only.
router.use(isAuthenticated, authorizeRoles("admin"));

router.get("/partners", getPartners);
router.post("/partners", createPartner);
router.put("/partners/:id", updatePartner);
router.get("/property/:id", getPropertyFinancing);
router.put("/property/:id", updatePropertyFinancing);

module.exports = router;
