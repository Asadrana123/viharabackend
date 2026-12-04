// controller/brevoWebhookController.js
const catchAsyncError = require("../../middleware/catchAsyncError");
const { safeEqual } = require("../../utils/safeEqual");
const { ingestBrevoEvents } = require("../../services/integrations/emailEventsService");
const { handleDeliverabilityEvents } = require("../../services/propertyEmail/propertyEmailService");
const { recordDealEmailEvents } = require("../../services/leads/emailLeadEvents");

// Brevo does NOT sign its webhooks, so the endpoint URL is the security boundary.
// We add a shared-secret check: the token must arrive either as ?token=... or an
// `x-webhook-token` header and match BREVO_WEBHOOK_SECRET. If the env var is
// unset, every request is refused: an open endpoint would let anyone post fake
// unsubscribes and bounces.
const WEBHOOK_SECRET = process.env.BREVO_WEBHOOK_SECRET || "";

const isAuthorized = (req) => {
  if (!WEBHOOK_SECRET) {
    console.warn("⚠️  BREVO_WEBHOOK_SECRET unset — refusing the email webhook.");
    return false;
  }
  const token = req.query.token || req.get("x-webhook-token") || "";
  return safeEqual(token, WEBHOOK_SECRET);
};

/**
 * POST /api/webhooks/brevo/email   (public — Brevo pushes here)
 *
 * Saves each delivered/opened/clicked/... event Brevo sends. Always answers 200
 * on a well-formed request so Brevo doesn't retry; a real DB error throws out of
 * ingestBrevoEvents → catchAsyncError → 500, which is exactly when we WANT Brevo
 * to retry the delivery.
 */
const handleEmailWebhook = catchAsyncError(async (req, res) => {
  if (!isAuthorized(req)) {
    return res.status(401).json({ success: false, message: "Unauthorized" });
  }

  const result = await ingestBrevoEvents(req.body);
  // Hard bounce / spam complaint / unsubscribe → close that contact's
  // property email lead records (never throws).
  await handleDeliverabilityEvents(req.body);
  // Deal sheet emails → events on the /deal lead (the funnel). Never throws.
  await recordDealEmailEvents(req.body);
  return res.status(200).json({ success: true, ...result });
});

/**
 * GET /api/webhooks/brevo/email
 * Health check so you can confirm the URL is live in a browser before pasting it
 * into Brevo. Brevo itself only ever POSTs.
 */
const ping = (req, res) => res.status(200).json({ ok: true });

module.exports = { handleEmailWebhook, ping };
