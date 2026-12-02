require('dotenv').config();
// Before anything else loads: with OUTBOUND_DISABLED=true (local runs) no email, text, call or Slack post
// leaves this server (config/outboundSwitch.js).
require('./config/outboundSwitch').installOutboundGuards();
// Dates, times and numbers in US English whatever the machine's language (config/usLocale.js).
require('./config/usLocale');
const http = require('http');
const app = require('./app');
const initSocketServer = require('./socket/socketServer');
const { setIoInstance } = require('./socket/getIoInstance');
const { startEarlyAccessCallScheduler } = require('./services/calling/earlyAccessCallScheduler');
const { startGeorgiaStCallScheduler } = require('./services/calling/georgiaStCallScheduler');
const { startRensselaerAveCallScheduler } = require('./services/calling/rensselaerAveCallScheduler');
const { startPartnerCallScheduler } = require('./services/calling/partnerCallScheduler');
const { startNorCalCallScheduler } = require('./services/calling/norCalCallScheduler');
const { startNewDealsCallScheduler, startFacebookFormCallScheduler } = require('./services/calling/newDealsCallScheduler');
const { startLandingFormCallScheduler } = require('./services/calling/landingFormCallScheduler');
const { startToorakLeadPoller } = require('./services/leads/toorakLeadPoller');
const { startToorakCallScheduler } = require('./services/calling/toorakCallScheduler');
const { startVoiceCallbackScheduler } = require('./services/calling/voiceCallbackScheduler'); // ← ADD
const { startPropertyCallScheduler } = require('./services/calling/propertyCallScheduler'); // unified /auction/:slug scheduler
const { startCalcomReminderScheduler } = require('./services/calcom/calcomReminderScheduler');
const { startMatchCallScheduler } = require('./services/buyerMatch/matchCallService'); // admin-started Buyer Match calls
const { startBrevoBackfillJob } = require('./jobs/brevoBackfillJob'); // ← ADD
const { startAuctionCloseJob } = require('./jobs/auctionCloseJob');
const { startMarketSyncJob } = require('./jobs/marketSyncJob');
const { startPropertyImportWorker } = require('./services/property/propertyImportQueueService');
const { startVtextWorkersInProcess } = require('./workers/vtextWorker');
const { startVtextSocketBridge } = require('./socket/vtextSocketBridge');
const { startVtextWatchdog } = require('./services/vtext/vtextWatchdogService');
const { startMetaAdsReportJob } = require('./jobs/metaAdsReportJob');
const { startGaReportJob } = require('./jobs/gaReportJob');
const { startAdsLoopJob } = require('./jobs/adsLoopJob');
const { startRepairJob } = require('./jobs/repairJob');
const { startSignupDoctorJob } = require('./jobs/signupDoctorJob');
const { startPropertyFunnelJob } = require('./jobs/propertyFunnelJob');
const { startFacetimeSweep } = require('./services/calling/facetime/facetimeSweep');
const { outboundDisabled } = require('./config/outboundSwitch');

const PORT = process.env.PORT || 8000;

// Create HTTP server
const server = http.createServer(app);

// Initialize Socket.IO
const io = initSocketServer(server);
setIoInstance(io)

// Start server
server.listen(PORT, () => {
  console.log(`Server running on port ${PORT}`);
 // Daily Brevo email-event backfill at 09:00 IST (patches gaps the webhook missed).
  startBrevoBackfillJob();
  // Close ended auctions + email sellers every minute, even if no one is watching.
  startAuctionCloseJob();
  // Every job below calls or texts real people. OUTBOUND_DISABLED=true (local runs) skips them all
  // (config/outboundSwitch.js).
  if (outboundDisabled()) {
    console.log('[outbound] OUTBOUND_DISABLED=true: call and text jobs not started; calls, texts, emails and Slack posts are blocked.');
  } else {
    // Start the early-access daily 1:32 PM callback scheduler (every-minute sweep).
    startEarlyAccessCallScheduler();

    // Property auction daily 1:32 PM local callback schedulers.
    startGeorgiaStCallScheduler();
    startRensselaerAveCallScheduler();

    // Partner Program daily 1:32 PM local callback scheduler.
    startPartnerCallScheduler();

    // Northern California early-access daily local callback scheduler
    // (11:00 AM / 2:30 PM / 6:00 PM in the lead's timezone).
    startNorCalCallScheduler();
    startNewDealsCallScheduler();
    // Facebook / Instagram instant-form leads (same daily loop, own collection).
    startFacebookFormCallScheduler();
    // Toorak lead forms: every 15 minutes, pick up any lead the Zernio webhook missed; and Maya's
    // 3 attempts (call_consent only, 8 AM–9 PM local).
    startToorakLeadPoller();
    startToorakCallScheduler();
    // Forms on landing pages made in Admin → Landing Pages (same daily loop).
    startLandingFormCallScheduler();

    // Human-requested callbacks ("call me back in 10 minutes"). Dials at the exact
    // time asked, then falls into the daily 1:32 PM retry loop on no-answer.
    startVoiceCallbackScheduler();

    // Unified scheduler for every /auction/:slug landing page. New properties need
    // no new scheduler — this one sweeps the shared propertyLeadModel collection.
    startPropertyCallScheduler();
    // /deal leads: Maya's one call to an unconfirmed number, 30 min after sign-up (services/dealSheet/dealSignupCall.js).
    require("./services/dealSheet/dealSignupCall").startDealCallSweep();

    // Buyer Match calls an admin started: 12:30 PM + 6:00 PM buyer-local, up to 7 days.
    startMatchCallScheduler();

    // Cal.com advisor-call reminders as Vtext texts (every-minute sweep).
    // Off unless CALCOM_REMINDERS_ENABLED=true and VTEXT_ENABLED=true.
    startCalcomReminderScheduler();

    // FaceTime test: catches FaceTime calls a Mac didn't finish (falls back to a phone call)
    // and Macs that stopped checking in. Off unless FACETIME_ENABLED=true.
    startFacetimeSweep();
  }

  // Weekly market data refresh of every linked property the admin hasn't paused,
  // plus a daily status check that posts sold / off-market properties to Slack.
  startMarketSyncJob();

  // Property Importer queue: market data links an admin queued, scraped one at a time.
  startPropertyImportWorker();

  // Vtext (in-house iMessage/SMS infra): fully inert unless VTEXT_ENABLED=true.
  // In production the worker runs as a separate Render process
  // (src/workers/vtextWorker.js); set VTEXT_RUN_WORKERS_IN_PROCESS=true
  // for local dev / a tiny pilot to boot it inside this same process instead.
  // OUTBOUND_DISABLED=true keeps them off too: the workers are what actually send texts.
  if (process.env.VTEXT_ENABLED === 'true' && process.env.VTEXT_RUN_WORKERS_IN_PROCESS === 'true' && !outboundDisabled()) {
    startVtextWorkersInProcess().catch((err) => {
      console.error('[vtext] failed to start in-process workers:', err);
    });
  }
  // The socket bridge always belongs to the WEB process (it owns the live
  // socket.io connections) regardless of where the workers themselves run —
  // unlike the workers-in-process flag above, this doesn't depend on it.
  if (process.env.VTEXT_ENABLED === 'true') {
    startVtextSocketBridge(io);
    // Slack alert when Redis or the workers stop. Lives here, not in the workers, so it can
    // still speak when they are the thing that died.
    startVtextWatchdog();
  }

  // Daily 9:00 AM IST Meta Ads performance report + AI suggestions to Slack.
  startMetaAdsReportJob();

  // Daily 4:00 PM IST website report (Google Analytics 4 numbers + AI summary) to Slack.
  startGaReportJob();
  // Meta Ads Loop (Zernio + Slack approvals): daily pull, heartbeat, weekly list.
  // Off unless ADS_LOOP_ENABLED=true.
  startAdsLoopJob();

  // Repair agent: daily 08:30 IST tracking + landing page checks; fixes wait for Go in Slack.
  // Off unless REPAIR_AGENT_ENABLED=true.
  startRepairJob();

  // Sign-up doctor: daily 07:45 IST, finds ad landing pages with visitors but few
  // sign-ups and posts the likely reasons to Slack. Report only.
  // Off unless SIGNUP_DOCTOR_ENABLED=true.
  startSignupDoctorJob();

  // Property Funnel tab: Meta ads, GA4, Clarity, Sanity and organic posts into the pf_* collections.
  // Off unless PROPERTY_FUNNEL_SYNC_ENABLED=true.
  startPropertyFunnelJob();
});
