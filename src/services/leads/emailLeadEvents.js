// services/leads/emailLeadEvents.js
//
// Brevo's email webhook (POST /api/webhooks/brevo/email) → the /deal funnel: delivered, opened, clicked, bounced,
// spam and unsubscribed on the deal sheet emails, saved as events on the lead. Matched by the Brevo message id saved
// when the email went out (dealSheet.messageIds), else by the "ref:VH-XXXX" tag. Other emails are ignored here
// (they are still stored in emailEvents, as before). Never throws.
const PropertyLead = require("../../model/leads/propertyLeadModel");
const { logLeadEvent } = require("./leadEvents");

const EVENT = {
  delivered: "email_delivered",
  opened: "email_opened",
  unique_opened: "email_opened",
  proxy_open: "email_opened",
  click: "email_clicked",
  hard_bounce: "email_bounced",
  soft_bounce: "email_bounced",
  spam: "email_spam",
  unsubscribed: "unsubscribed",
};

const tagsOf = (e) => (Array.isArray(e.tags) ? e.tags : Array.isArray(e.tag) ? e.tag : e.tag ? [e.tag] : []).map(String);

async function recordDealEmailEvents(body) {
  const items = Array.isArray(body) ? body : [body];
  let saved = 0;
  for (const e of items) {
    try {
      const event = EVENT[String(e?.event || "").toLowerCase()];
      if (!event) continue;
      const messageId = String(e["message-id"] || e.messageId || "");
      const ref = tagsOf(e).find((t) => /^ref:VH-[A-Z0-9]{4}$/i.test(t))?.slice(4).toUpperCase();
      if (!messageId && !ref) continue;
      const lead =
        (messageId && (await PropertyLead.findOne({ "dealSheet.messageIds": messageId }).select("_id propertySlug isTest isQaTest").lean())) ||
        (ref && (await PropertyLead.findOne({ ref }).select("_id propertySlug isTest isQaTest").lean()));
      if (!lead) continue;
      const at = e.ts_epoch ? new Date(Number(e.ts_epoch)) : e.ts_event ? new Date(Number(e.ts_event) * 1000) : new Date();
      const link = e.link || e.URL || "";
      const ok = await logLeadEvent(lead, event, {
        source: "brevo",
        at,
        meta: { messageId, ...(link ? { link: String(link).split("?")[0] } : {}), ...(e.template_id ? { template: e.template_id } : {}) },
        // A retried delivery is saved once.
        dedupKey: `brevo|${messageId || ref}|${event}|${at.getTime()}|${link}`,
      });
      if (ok) saved++;
    } catch (err) {
      console.error("[lead-events] Brevo event not matched:", err.message);
    }
  }
  return saved;
}

module.exports = { recordDealEmailEvents };
