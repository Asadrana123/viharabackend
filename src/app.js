// Dates, times and numbers in US English whatever the machine's language (config/usLocale.js).
require('./config/usLocale');
const express = require('express');
const bodyParser = require('body-parser');
const cookieParser = require('cookie-parser');
const mongoose = require('mongoose');
const cors = require("cors");

const app = express();

// Import CORS configuration
const { expressCorsOptions, dropPreviewCookies } = require("./config/corsConfig");

// Import routes
const userRoutes = require("./routes/users/userRoutes");
const adminRoutes = require("./routes/users/adminRoutes");
const productRoutes = require("./routes/property/productRoutes");
const financingRoutes = require("./routes/property/financingRoutes");
const contactRoutes = require("./routes/integrations/contactRoutes");
const sellPropertyRoutes = require("./routes/property/sellPropertyRoutes");
const saveSearchRoutes = require("./routes/property/savedSearch");
const auctionRegistrationRoutes = require("./routes/bidding/auctionRegistrationRoutes");
const biddingRoutes = require("./routes/bidding/biddingRoutes");
const ebookRoutes = require("./routes/integrations/eBookRoutes");
const userPreferencesRoutes = require("./routes/users/userPreferencesRoutes");
const unsubscribeRoutes = require("./routes/integrations/unsubscribeRoutes");
const renovationRoutes = require("./routes/property/renovationRoutes");
const investmentCalculatorRoutes = require("./routes/property/investmentCalculatorRoutes");
const coreLogicRoutes = require("./routes/property/coreLogicRoutes");
const errorMiddleware = require("./middleware/error");
const landingPageLeadRoutes = require("./routes/leads/landingPageLeadRoutes");
const vapiRoutes = require("./routes/calling/vapiRoutes");
const voiceCallbackRoutes = require("./routes/calling/voiceCallbackRoutes"); // ← ADD
const sellerRoutes = require("./routes/property/sellerRoutes");
const contentRoutes = require("./routes/integrations/contentRoutes"); // ← ADD
const careerRoutes=require('./routes/users/careerRoutes');
const facebookRoutes = require("./routes/leads/facebookRoutes");
const metaCapiRoutes = require("./routes/integrations/metaCapiRoutes");
const { startRenovationCleanupJob } = require('./jobs/renovationCleanupJob');
const leadCallRoutes = require("./routes/calling/leadCallRoutes");
const personaLeadRoutes = require("./routes/leads/personaLeadRoutes");
const earlyAccessLeadRoutes = require("./routes/leads/earlyAccessLeadRoutes");
const georgiaStLeadRoutes = require("./routes/leads/georgiaStLeadRoutes");
const rensselaerAveLeadRoutes = require("./routes/leads/rensselaerAveLeadRoutes");
const partnerLeadRoutes = require("./routes/leads/partnerLeadRoutes");
const norCalLeadRoutes = require("./routes/leads/norCalLeadRoutes");
const buyerListLeadRoutes = require("./routes/leads/buyerListLeadRoutes");
const newDealsLeadRoutes = require("./routes/leads/newDealsLeadRoutes");
// Facebook / Instagram instant-form leads (admin list; they arrive via the Zernio webhook).
const facebookFormLeadRoutes = require("./routes/leads/facebookFormLeadRoutes");
// Forms on landing pages made in Admin → Landing Pages (/lp/<slug>).
const landingFormLeadRoutes = require("./routes/leads/landingFormLeadRoutes");
// Home page popup form (name, email, cash / financing).
const homePopupLeadRoutes = require("./routes/leads/homePopupLeadRoutes");
const rb2bRoutes = require("./routes/leads/rb2bRoutes");
const brevoWebhookRoutes = require("./routes/integrations/brevoWebhookRoutes");
const leadNoteRoutes = require("./routes/leads/leadNoteRoutes");
const interestedLeadRoutes = require("./routes/leads/interestedLeadRoutes");
const allLeadsRoutes = require("./routes/leads/allLeadsRoutes");
const testLeadRoutes = require("./routes/leads/testLeadRoutes");
const renovationContractorLeadRoutes = require("./routes/leads/renovationContractorLeadRoutes");
const stopCallingRoutes = require("./routes/calling/stopCallingRoutes");
const leadDeleteRoutes = require("./routes/leads/leadDeleteRoutes");
const propertyImportRoutes = require("./routes/property/propertyImportRoutes");
// Unified property auction landing pages (/auction/:slug) — one route for every property.
const propertyLeadRoutes = require("./routes/leads/propertyLeadRoutes");
const dealSheetRoutes = require("./routes/leads/dealSheetRoutes");
const leadFunnelRoutes = require("./routes/leads/leadFunnelRoutes");
const realtorRoutes = require("./routes/users/realtorRoutes");
// Outbound SMS + Email admin campaigns — new, separate feature. Does not
// touch/import anything under routes/calling.
const outboundRoutes = require("./routes/outbound/outboundRoutes");
// Enrichment Lists — new, separate feature that sits alongside Outbound and
// the calling admin panel. Does not touch/import anything under
// routes/calling or routes/outbound.
const enrichmentRoutes = require("./routes/enrichment/enrichmentRoutes");
// Property Marketing Engine (admin-only): brief, copy, compliance, approval.
const marketingEngineRoutes = require("./routes/marketing/marketingEngineRoutes");
const buyerMatchRoutes = require("./routes/leads/buyerMatchRoutes");
// Vtext — in-house two-way iMessage (later: +SMS) infra, replacing Brevo's
// 10DLC-registered SMS. Inert unless VTEXT_ENABLED=true (see
// controller/vtext/vtextAdminController.js). Does not touch/import
// anything under routes/outbound or routes/calling. See sendify-infra.md
// (the planning doc itself kept its original filename — not part of this rename).
const vtextAdminRoutes = require("./routes/vtext/vtextAdminRoutes");
const vtextWebhookRoutes = require("./routes/vtext/vtextWebhookRoutes");
// QA agent (admin-only): plain-language test requests, plan approval, results.
const qaAdminRoutes = require("./routes/qa/qaAdminRoutes");
// QA worker API — token-authenticated, inert until QA_AGENT_TOKEN is set.
const qaAgentRoutes = require("./routes/qa/qaAgentRoutes");
// Admin global search + "Ask AI" (Claude answering questions from the DB, read-only).
const adminAskRoutes = require("./routes/adminAsk/adminAskRoutes");
const studioRoutes = require("./routes/studio/studioRoutes");
const adminAnalyticsRoutes = require("./routes/analytics/adminAnalyticsRoutes");
const spendRoutes = require("./routes/usage/spendRoutes");
// Brand Kit: the colours, fonts and messaging every page uses (public read, admin edit).
const brandKitRoutes = require("./routes/brand/brandKitRoutes");
// Design agent (admin-only): Claude redesigns pages → Vercel preview → approve to go live.
const designAdminRoutes = require("./routes/design/designAdminRoutes");
const { recoverDesignJobs } = require("./services/design/designJobService");
// Meta Ads Loop: Slack approvals (events, buttons, /adsloop), health, admin endpoints.
const adsLoopRoutes = require("./routes/adsLoop/adsLoopRoutes");
const googleSlidesRoutes = require("./routes/slides/googleSlidesRoutes");
// Zernio webhooks (signed): comment.received drives the Instagram comment auto-reply.
const zernioWebhookRoutes = require("./routes/social/zernioWebhookRoutes");
// Cal.com webhooks (signed): advisor-call bookings, for the Vtext reminder texts.
const calcomWebhookRoutes = require("./routes/integrations/calcomWebhookRoutes");
const { recoverAdsLoop } = require("./jobs/adsLoopJob");
const { recoverRepairJob } = require("./jobs/repairJob");
// Middleware
// Basic security headers. Not helmet: its cross-origin defaults could block the website
// loading from the API or break the Google sign-in redirect.
app.disable("x-powered-by");
app.use((req, res, next) => {
  res.set({
    "X-Content-Type-Options": "nosniff",
    "X-Frame-Options": "DENY", // nothing embeds API pages (unsubscribe etc.) in a frame
    "Content-Security-Policy": "frame-ancestors 'none'",
    "Referrer-Policy": "no-referrer", // unsubscribe links carry an email address
  });
  next();
});
app.use(dropPreviewCookies); // preview sites always count as logged out (see corsConfig)
app.use(cookieParser());
app.use(require("./middleware/hideServerErrors")); // no raw internal error text to visitors on 500s
app.use(cors(expressCorsOptions));
app.use(bodyParser.json({ limit: "5mb", verify: (req, res, buf) => { req.rawBody = buf; } }));
app.use(require("./middleware/stripMongoOperators")); // no $-operators from visitors reach MongoDB
// MongoDB Connection with Connection Pooling
mongoose.connect(process.env.DB_URI, {
  maxPoolSize: 50,
  minPoolSize: 10,
  serverSelectionTimeoutMS: 5000,
  socketTimeoutMS: 45000,
  retryWrites: true,
  w: 'majority'
})
  .then(() => {
    console.log('MongoDB Connected with pool size: 50');
    // Start the hourly cleanup of unsaved renovation records.
    startRenovationCleanupJob();
    // Pick up design requests that were mid-way when the server last stopped.
    recoverDesignJobs();
    // Ads loop: restart cut-off creative builds and replay missed Slack replies / ✅.
    recoverAdsLoop().catch((err) => console.error("[adsLoop] recovery:", err.message));
    // Repair agent: retry fixes cut off by a restart.
    recoverRepairJob().catch((err) => console.error("[repair] recovery:", err.message));
    // Sign-up doctor: reports cut off by a restart say so in their Slack thread.
    require("./services/conversion/conversionService").recoverSignupDoctor().catch((err) => console.error("[signup-doctor] recovery:", err.message));
    // Read the website's page list now so Design Studio opens quickly.
    if (require("./services/design/githubService").hasWebsiteToken()) {
      require("./services/design/pageDiscovery").discoverPages().catch((err) => console.error("[design] page discovery:", err.message));
    }
  })
  .catch(err => console.log('MongoDB Connection Error:', err));

// Home route
app.get("/", (req, res) => {
  res.status(200).send("Server is running!");
});

// API Routes
app.use('/api/v1/user', userRoutes);
app.use('/api/v1/admin', adminRoutes);
app.use('/api/v1/product', productRoutes);
app.use('/api/v1/financing', financingRoutes); // Manage Listings → Financing (admin only)
app.use("/api/saveContact", contactRoutes);
app.use("/api/sellProperty", sellPropertyRoutes);
app.use("/api/user/save-searches", saveSearchRoutes);
app.use('/api/auction-registration', auctionRegistrationRoutes);
app.use('/api/bidding', biddingRoutes);
app.use("/api/ebook", ebookRoutes);
app.use("/api/v1/user", userPreferencesRoutes);
app.use("/api", unsubscribeRoutes);
app.use("/api/property-renovation", renovationRoutes);
app.use('/api/v1/investment-calculator', investmentCalculatorRoutes);
app.use("/api/v1/corelogic", coreLogicRoutes);
app.use("/api/landing/", landingPageLeadRoutes);
app.use("/api/vapi", voiceCallbackRoutes); // MUST be before vapiRoutes — keeps /webhook open
app.use("/api/vapi", vapiRoutes);
app.use("/api/v1/seller", sellerRoutes);
app.use("/api/facebook", facebookRoutes);
app.use("/api/content", contentRoutes); // ← ADD
app.use("/api/careers", careerRoutes); // ← ADD
app.use("/api/v1/lead", leadCallRoutes);
app.use("/api/capi", metaCapiRoutes);
app.use("/api/v1/persona-lead", personaLeadRoutes);
app.use("/api/v1/early-access", earlyAccessLeadRoutes);
app.use("/api/v1/georgia-st", georgiaStLeadRoutes);
app.use("/api/v1/rensselaer-ave", rensselaerAveLeadRoutes);
app.use("/api/v1/partner", partnerLeadRoutes);
app.use("/api/v1/nor-cal", norCalLeadRoutes);
app.use("/api/v1/buyer-list", buyerListLeadRoutes);
app.use("/api/v1/new-deals", newDealsLeadRoutes);
app.use("/api/v1/facebook-leads", facebookFormLeadRoutes);
app.use("/api/v1/landing-forms", landingFormLeadRoutes);
app.use("/api/v1/home-popup", homePopupLeadRoutes);
app.use("/api/v1/rb2b", rb2bRoutes);
app.use("/api/webhooks/brevo", brevoWebhookRoutes);
app.use("/api/v1/lead-notes", leadNoteRoutes);
app.use("/api/v1/interested-leads", interestedLeadRoutes);
app.use("/api/v1/all-leads", allLeadsRoutes);
app.use("/api/v1/test-leads", testLeadRoutes);
app.use("/api/v1/renovation-contractor-leads", renovationContractorLeadRoutes);
app.use("/api/v1/lead-calling", stopCallingRoutes);
app.use("/api/v1/admin-leads", leadDeleteRoutes);
app.use("/api/v1/property-import", propertyImportRoutes);
// Unified property auction leads (every /auction/:slug page). One mount, forever.
app.use("/api/v1/property-lead", propertyLeadRoutes);
app.use("/api/v1/deal-sheet", dealSheetRoutes);
app.use("/api/v1/admin", leadFunnelRoutes); // the /deal funnel + lead timelines (admin only)
app.use("/api/v1/realtor", realtorRoutes);
app.use("/api/v1/outbound", outboundRoutes);
app.use("/api/v1/enrichment", enrichmentRoutes);
app.use("/api/v1/marketing-engine", marketingEngineRoutes);
app.use("/api/v1/buyer-match", buyerMatchRoutes);
app.use("/api/v1/vtext", vtextAdminRoutes);
app.use("/api/webhooks/vtext", vtextWebhookRoutes);
app.use("/api/v1/qa", qaAdminRoutes);
app.use("/api/v1/qa-agent", qaAgentRoutes);
app.use("/api/v1/admin-ask", adminAskRoutes);
app.use("/api/v1/studio", studioRoutes); // Video Studio (vihara.ai/studio): editor interviews and profiles
app.use("/api/v1/admin-analytics", adminAnalyticsRoutes);
app.use("/api/v1/admin-spend", spendRoutes); // AI Spend: what each feature spends on AI (admin page tab)
app.use("/api/v1/brand-kit", brandKitRoutes);
app.use("/api/v1/design", designAdminRoutes);
app.use("/api/v1/ads-loop", adsLoopRoutes);
app.use("/api/v1/google-slides", googleSlidesRoutes);
// FaceTime test (Maya over FaceTime audio via a Mac). Inert unless FACETIME_ENABLED=true.
app.use("/api/v1/facetime", require("./routes/calling/facetimeRoutes"));
app.use("/api/webhooks/zernio", zernioWebhookRoutes);
app.use("/api/webhooks/calcom", calcomWebhookRoutes);

// D7 (sendify-infra.md §2): fail loudly at boot if CHANNEL_TYPES has an enum
// entry with no registered adapter, rather than discovering it the first
// time someone tries to use that channel. Gated behind VTEXT_ENABLED so
// the feature stays fully inert (no extra startup work at all) when off.
if (process.env.VTEXT_ENABLED === 'true') {
  require('./services/vtext/channels/registry').assertRegistryMatchesEnum();
}
// Error Middleware
app.use(errorMiddleware);

module.exports = app;
