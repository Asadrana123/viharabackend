// The /deal funnel's steps (Prajwal's PROMPT-deal-sheet-tracking, 4 Dec 2026), in funnel order. Saved per lead in
// model/leads/leadEventModel.js; GET /api/v1/admin/funnel counts unique leads per step.
const LEAD_EVENTS = [
  "form_submitted", "form_repeat",
  "sheet_email_sent", "email_delivered", "email_opened", "email_clicked", "email_bounced", "email_spam", "unsubscribed",
  "sheet_viewed", "pdf_downloaded",
  "call_booked", "call_rescheduled", "call_cancelled", "call_held", "call_no_show",
  "registered", "approved_to_bid",
  "apply_shown", "apply_clicked",
  "bid_placed", "won", "lost",
];
const EVENT_SOURCES = ["form", "email", "sheet", "web", "brevo", "calcom", "admin", "system"];
// Steps an admin may record by hand on a lead (Admin → the lead's timeline).
const MANUAL_EVENTS = ["call_held", "call_no_show", "won", "lost"];

module.exports = { LEAD_EVENTS, EVENT_SOURCES, MANUAL_EVENTS };
