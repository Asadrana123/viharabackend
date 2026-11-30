// config/propertyEmailTemplates.js
//
// Brevo transactional templates for the backend property email sequence
// (see "Vihara Property Email System: Logic and Developer Spec", section 5).
// Marketing edits the wording in Brevo; the IDs and fields never change.
//
// Phase 1 only sends the instant emails (E1, R1, R2, PT1). The rest are listed
// so the scheduler (phase 2) and pre-market/matching (phase 3) use the same map.
// EA1, D0 and RV1 have no template yet (null = never sent).

const PROPERTY_EMAIL_TEMPLATES = {
  EA1: null,
  D0: null,
  RV1: null,
  E1: 198,
  E2: 219,
  E3: 220,
  E4: 221,
  D1: 207,
  R1: 210,
  R2: 211,
  V1: 213,
  C1: 222,
  C2: 214,
  C3: 215,
  C4: 216,
  W1: 217,
  L1: 218,
  X1: 205,
  WD1: 212,
  PT1: 208,
  // The /deal form's deal sheet email ("Backend · Property · E1 v2 Deal sheet", Prajwal 21 Nov 2026). Deal-sheet
  // sends only; everything else stays on E1 (198). While 293 is inactive in Brevo the send falls back to 198.
  E1v2: Number(process.env.DEAL_SHEET_TEMPLATE_ID) || 293,
  // Spanish /deal leads (lead.language "es", Spanish funnel, Prajwal 30 Nov 2026): "Backend · Property · E1
  // Confirmation (signup) · ES", the live 198 word for word in Spanish, same params. Sent instead of 293/198; if
  // Brevo refuses it, the English deal sheet email goes instead so the buyer still gets their sheet.
  E1es: Number(process.env.DEAL_SHEET_TEMPLATE_ID_ES) || 296,
};

module.exports = { PROPERTY_EMAIL_TEMPLATES };
