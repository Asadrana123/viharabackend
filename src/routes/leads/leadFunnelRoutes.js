// routes/leads/leadFunnelRoutes.js: the /deal funnel and each lead's timeline (controller/leads/leadFunnelController.js).
// Mounted at /api/v1/admin. Admin only.
const express = require("express");
const { isAuthenticated, authorizeRoles } = require("../../middleware/auth");
const { getFunnel, getLeadEvents, setLeadTest, addLeadEvent } = require("../../controller/leads/leadFunnelController");

const router = express.Router();
// Guarded route by route, not with router.use: other routers share the /api/v1/admin prefix.
const admin = [isAuthenticated, authorizeRoles("admin")];

router.get("/funnel", ...admin, getFunnel);
router.get("/leads/:id/events", ...admin, getLeadEvents);
router.post("/leads/:id/events", ...admin, addLeadEvent);
router.patch("/leads/:id/test", ...admin, setLeadTest);

module.exports = router;
