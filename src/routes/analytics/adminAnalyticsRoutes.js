const express = require("express");
const { isAuthenticated, authorizeRoles } = require("../../middleware/auth");
const { getSiteAnalytics, getPageAnalytics, getAudienceAnalytics, getMarketingPerformance, getMarketingSimulation, getMarketingAreas } = require("../../controller/analytics/adminAnalyticsController");
const pf = require("../../controller/propertyFunnel/propertyFunnelController");
const { getPropertyFunnel, getFunnelAdLinks, setFunnelAdLinks, setFunnelAdSetStage } = pf;

const multer = require("multer");
const areaFactsUpload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 40 * 1024 * 1024, files: 1 } });

const router = express.Router();

router.use(isAuthenticated, authorizeRoles("admin"));

router.get("/site", getSiteAnalytics);
router.get("/page", getPageAnalytics);
router.get("/audience", getAudienceAnalytics);
router.get("/marketing", getMarketingPerformance);
router.get("/marketing/simulation", getMarketingSimulation);
router.get("/marketing/areas", getMarketingAreas);
router.get("/property-funnel", getPropertyFunnel); // Prajwal's Property Funnel tab
// Funnel Ad Links tab: marketing links ads to properties and sets Cold / Warm / Hot.
router.get("/property-funnel/ad-links", getFunnelAdLinks);
router.put("/property-funnel/ad-links/:adId", setFunnelAdLinks);
router.put("/property-funnel/ad-sets/:adSetId/stage", setFunnelAdSetStage);
// v4: what marketing saves from the tab (links, lead owners and tasks, sale goals and jobs, post and ad properties).
router.post("/property-funnel/links", pf.createFunnelLink);
router.patch("/property-funnel/links/:id", pf.updateFunnelLink);
router.post("/property-funnel/leads/:leadId/owner", pf.setFunnelLeadOwner);
router.post("/property-funnel/leads/:leadId/tasks", pf.addFunnelLeadTask);
router.post("/property-funnel/leads/:leadId/stage", pf.setFunnelLeadStage);
router.patch("/property-funnel/tasks/:id", pf.updateFunnelLeadTask);
router.patch("/property-funnel/sales/:propertyId", pf.saveFunnelSaleGoal);
router.post("/property-funnel/sales/:propertyId/tasks", pf.addFunnelSaleTasks);
router.get("/property-funnel/sales/:propertyId/meta", pf.getFunnelSaleMeta);
router.patch("/property-funnel/sale-tasks/:id", pf.updateFunnelSaleTask);
router.patch("/property-funnel/posts/:postId", pf.setFunnelPostProperty);
router.post("/property-funnel/ads/:adId/mapping", pf.saveFunnelAdMapping);
router.post("/property-funnel/ads/:adId/tracking-tags", pf.fixFunnelAdTags);
// Signal Terminal area numbers: Asad's monthly area-facts zip (about 0.6 MB zipped, 22 MB of CSV).
router.get("/property-funnel/area-facts", pf.getFunnelAreaFacts);
router.post("/property-funnel/area-facts/upload", (req, res, next) =>
  areaFactsUpload.single("file")(req, res, (err) => {
    if (!err) return next();
    const tooBig = err.code === "LIMIT_FILE_SIZE";
    const msg = tooBig ? "That file is bigger than 40 MB. Upload the zip from the Drive folder, not something else." : "Couldn't read that upload. Try again.";
    return res.status(400).json({ success: false, error: msg, message: msg });
  }), pf.uploadFunnelAreaFacts);

module.exports = router;
