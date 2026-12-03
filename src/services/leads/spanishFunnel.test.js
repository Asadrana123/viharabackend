// Spanish funnel (/deal?lang=es): the lead's language, the Spanish texts and E1 words, Brevo's LANGUAGE, and Maya's
// "1 for English, 2 for Spanish" call.
const test = require("node:test");
const assert = require("node:assert");
const { leadLanguage, esDate, esTime, esFacts, saleStart } = require("../../config/leadLanguage");
const { textBody } = require("../dealSheet/phoneCodeService");
const { buildPropertyEmailParams } = require("../propertyEmail/propertyEmailParams");
const { PROPERTY_EMAIL_TEMPLATES } = require("../../config/propertyEmailTemplates");
const { buildPropertyLeadAttributes } = require("../integrations/brevoService");
const { withLanguageMenu, callLanguageOf, wantsLanguageMenu, MENU_LINE } = require("../calling/mayaLanguage");

const elPaso = {
  _id: "p1",
  slug: "8206-loma-vista-pl-el-paso",
  street: "8206 Loma Vista Pl",
  city: "El Paso",
  state: "TX",
  zipCode: "79915",
  beds: 3,
  baths: 2,
  squareFootage: 1180,
  startBid: 250000,
  features: ["Big yard", "New roof", "Garage"],
  // Sun 6 Dec 2026, 11:00 MST
  auctionStartDate: "2026-12-06T18:00:00.000Z",
  image: "https://example.com/a.jpg",
};

test("leadLanguage: only 'es' is Spanish", () => {
  assert.strictEqual(leadLanguage("es"), "es");
  assert.strictEqual(leadLanguage(" ES "), "es");
  assert.strictEqual(leadLanguage("en"), "en");
  assert.strictEqual(leadLanguage(""), "en");
  assert.strictEqual(leadLanguage("fr"), "en");
});

test("Spanish dates, times and facts", () => {
  const dt = saleStart(elPaso.auctionStartDate, "America/Denver");
  assert.strictEqual(esDate(dt), "dom 6 de dic");
  assert.strictEqual(esTime(dt), "11 a. m. MST");
  assert.deepStrictEqual(esFacts(elPaso), ["3 rec · 2 baños", "1,180 pies²"]);
  assert.deepStrictEqual(esFacts({ beds: 1, baths: 1 }), ["1 rec · 1 baño"]);
});

test("texts: Spanish notice and code, English unchanged", () => {
  assert.strictEqual(
    textBody({ street: "8206 Loma Vista Pl", language: "es", firstName: "Ana" }),
    "Hola Ana, soy Maya, la asistente de IA de Vihara. Le enviamos por correo la ficha de 8206 Loma Vista Pl. Responda STOP para no recibir más mensajes."
  );
  assert.strictEqual(
    textBody({ street: "8206 Loma Vista Pl", code: "482913", language: "es", firstName: "Ana" }),
    "Hola Ana, soy Maya, la asistente de IA de Vihara. Le enviamos por correo la ficha de 8206 Loma Vista Pl. Su código de Vihara es 482913. Responda STOP para no recibir más mensajes."
  );
  assert.strictEqual(
    textBody({ street: "960 Larrabee St", code: "482913" }),
    "Vihara: your deal sheet for 960 Larrabee St is in your email. Your code is 482913, so Maya can call you. Reply STOP to opt out."
  );
});

test("Spanish deal sheet email (297): 293's fields, words and dates in Spanish", () => {
  const { buildSheetData, emailParamsEs } = require("../dealSheet/dealSheetData");
  assert.strictEqual(PROPERTY_EMAIL_TEMPLATES.E1es, 297);
  const lead = { ref: "VH-AAAA", fullName: "Ana Lopez", timeline: "30d", purpose: "live_in", quotePrice: 240000, language: "es",
    dealSheet: { token: "tok123456789" }, createdAt: "2026-12-01T18:00:00.000Z" };
  const p = { ...elPaso, investmentData: { valuation: { ViharaValue: 300000 } } };
  const params = buildPropertyEmailParams("E1es", p, { FIRSTNAME: "Ana", ...emailParamsEs(buildSheetData(lead, p), lead) });
  assert.strictEqual(params.AUCTION_DATE, "dom 6 de dic");
  assert.strictEqual(params.AUCTION_TIME, "11 a. m. MST");
  assert.strictEqual(params.CALL_HOLD_DATE, "vie 4 de dic");
  assert.strictEqual(params.HEADLINE_VALUE, "$60,000");
  assert.strictEqual(params.HEADLINE_LABEL, "Por debajo del valor de mercado a su precio");
  assert.strictEqual(params.FIGURES_DATE, "1 de diciembre de 2026");
  assert.strictEqual(params.YOUR_PRICE, "$240,000");
  assert.strictEqual(params.CALL_OFFER, true);
  assert.ok(params.SHEET_URL && params.BOOKING_URL);
});

test("Brevo: LANGUAGE only when the form sent one", () => {
  assert.strictEqual(buildPropertyLeadAttributes({ fullName: "Ana", language: "es" }).LANGUAGE, "ES");
  assert.strictEqual(buildPropertyLeadAttributes({ fullName: "Ana", language: "en" }).LANGUAGE, "EN");
  assert.strictEqual("LANGUAGE" in buildPropertyLeadAttributes({ fullName: "Ana" }), false);
});

// ── Maya ──────────────────────────────────────────────────────────────────────
const base = {
  variableValues: { prospect_name: "Ana" },
  firstMessage: "Hi {{prospect_name}}, this is Maya from Vihara. Is now an okay time?",
  voicemailMessage: "Hi {{prospect_name}}, voicemail.",
  endCallMessage: "Bye {{prospect_name}}.",
  messagePlan: { idleMessages: ["Still there?"], idleTimeoutSeconds: 8 },
  model: {
    provider: "openai",
    model: "x",
    messages: [{ role: "system", content: "ENGLISH SCRIPT" }],
    tools: [{ type: "function", function: { name: "findListings" }, messages: [{ type: "request-start", content: "One sec, let me check what we have." }] }],
  },
};

test("menu on for /deal leads by default; MAYA_SPANISH_MENU=off turns it off", () => {
  delete process.env.MAYA_SPANISH_MENU;
  assert.strictEqual(wantsLanguageMenu({ form: "deal" }), true);
  assert.strictEqual(wantsLanguageMenu({ form: "" }), false);
  process.env.MAYA_SPANISH_MENU = "off";
  assert.strictEqual(wantsLanguageMenu({ form: "deal" }), false);
  delete process.env.MAYA_SPANISH_MENU;
});

test("English lead: menu, keypad, hand off to Spanish Maya", () => {
  const o = withLanguageMenu(base, { assistantId: "A1", language: "en", fullName: "ana lopez", propertyShort: "eighty-two oh six Loma Vista Place" });
  assert.strictEqual(o.firstMessage, MENU_LINE);
  assert.strictEqual(o.keypadInputPlan.enabled, true);
  assert.strictEqual(o.voice, undefined); // English Maya's own voice, as today
  assert.match(o.model.messages[0].content, /^LANGUAGE CHOICE/);
  assert.match(o.model.messages[0].content, /Hi Ana, this is Maya/);
  assert.match(o.model.messages[0].content, /ENGLISH SCRIPT$/);
  assert.strictEqual(o.hooks[0].on, "customer.speech.timeout");
  const handoff = o.model.tools.find((t) => t.type === "handoff");
  assert.strictEqual(handoff.function.name, "handoff_to_spanish");
  const es = handoff.destinations[0].assistantOverrides;
  assert.strictEqual(handoff.destinations[0].assistantId, "A1");
  assert.strictEqual(es.voice.language, "es");
  assert.strictEqual(es.transcriber.provider, "deepgram");
  assert.match(es.firstMessage, /^Hola \{\{prospect_name\}\}, soy Maya, la asistente de inteligencia artificial de Vihara\. Le llamo por eighty-two oh six Loma Vista Place, la propiedad que vio\./);
  assert.match(es.model.messages[0].content, /^SWITCHING BACK[\s\S]*handoff_to_english[\s\S]*IDIOMA: ESPAÑOL/);
  assert.strictEqual(es.keypadInputPlan, undefined);
  // One way back to English, keeping the conversation, in the English voice and transcriber; no third switch.
  const backTool = es.model.tools.find((t) => t.type === "handoff");
  assert.strictEqual(backTool.function.name, "handoff_to_english");
  assert.strictEqual(backTool.destinations[0].contextEngineeringPlan.type, "all");
  const back = backTool.destinations[0].assistantOverrides;
  assert.strictEqual(back.voice.language, "en");
  assert.strictEqual(back.transcriber.model, "flux-general-en");
  assert.strictEqual(back.firstMessage, "Sure, let's continue in English.");
  assert.match(back.model.messages[0].content, /^LANGUAGE SWITCH[\s\S]*never "ocho dos cero seis"[\s\S]*LANGUAGE: ENGLISH/);
  assert.strictEqual(back.model.tools.some((t) => t.type === "handoff"), false);
  assert.strictEqual(es.model.tools[0].messages[0].content, "Un momento, déjeme revisar qué tenemos.");
  assert.strictEqual(base.firstMessage.startsWith("Hi {{prospect_name}}"), true); // base untouched
});

test("Spanish lead: starts in Spanish (voice, voicemail), 1 hands off to English", () => {
  const o = withLanguageMenu(base, { assistantId: "A1", language: "es", fullName: "Ana", propertyShort: "Loma Vista" });
  assert.strictEqual(o.firstMessage, MENU_LINE);
  assert.strictEqual(o.voice.language, "es");
  assert.match(o.voicemailMessage, /^Hola/);
  const handoff = o.model.tools.find((t) => t.type === "handoff");
  assert.strictEqual(handoff.function.name, "handoff_to_english");
  const en = handoff.destinations[0].assistantOverrides;
  assert.strictEqual(en.firstMessage, base.firstMessage);
  assert.strictEqual(en.voice.language, "en");
  assert.strictEqual(en.transcriber.model, "flux-general-en");
  const back = en.model.tools.find((t) => t.type === "handoff").destinations[0].assistantOverrides;
  assert.strictEqual(back.voice.language, "es");
  assert.strictEqual(back.firstMessage, "Claro, sigamos en español.");
});

test("the menu says its numbers as words (the Spanish voice read 1 as uno)", () => {
  assert.doesNotMatch(MENU_LINE, /\d/);
});

test("callLanguageOf: form language, switched by a handoff tool call only", () => {
  const sys = { role: "system", message: "… call the handoff_to_spanish tool …" };
  assert.strictEqual(callLanguageOf({ call: { metadata: {} } }), "");
  assert.strictEqual(callLanguageOf({ call: { metadata: { languageMenu: true, language: "en" } }, artifact: { messages: [sys] } }), "en");
  assert.strictEqual(
    callLanguageOf({
      call: { metadata: { languageMenu: true, language: "en" } },
      artifact: { messages: [sys, { role: "tool_calls", toolCalls: [{ function: { name: "handoff_to_spanish" } }] }] },
    }),
    "es"
  );
  assert.strictEqual(callLanguageOf({ call: { metadata: { languageMenu: true, language: "es" } }, messages: [] }), "es");
  assert.strictEqual(callLanguageOf({ call: { metadata: { languageMenu: false, language: "es" } } }), "es");
  // Each handoff is an activation: the test call of 3 Dec (English lead, switched to Spanish) was logged "en".
  const acts = (n) => ({ call: { metadata: { languageMenu: true, language: "en" } }, artifact: { messages: [], assistantActivations: Array(n).fill({}) } });
  assert.strictEqual(callLanguageOf(acts(1)), "en");
  assert.strictEqual(callLanguageOf(acts(2)), "es");
  assert.strictEqual(callLanguageOf(acts(3)), "en");
});

test("callback in Spanish: Spanish Maya straight away, no menu", () => {
  const { inLanguage } = require("../calling/mayaLanguage");
  const o = inLanguage(base, { language: "es", propertyShort: "Loma Vista", isCallback: true });
  assert.match(o.firstMessage, /^Hola \{\{prospect_name\}\}, soy Maya.*como me pidió, por Loma Vista/);
  assert.strictEqual(o.voice.language, "es");
  assert.strictEqual(o.keypadInputPlan, undefined);
  assert.strictEqual(o.model.tools.some((t) => t.type === "handoff"), false);
  assert.strictEqual(inLanguage(base, { language: "en", isCallback: true }), base);
});

test("deal sheet email: ADVISOR_NAME is never empty (293 would say Vin)", () => {
  const { buildSheetData, emailParams } = require("../dealSheet/dealSheetData");
  const lead = { ref: "VH-AAAA", fullName: "Ana Lopez", timeline: "30d", dealSheet: { token: "tok123456789" }, createdAt: new Date() };
  assert.strictEqual(emailParams(buildSheetData(lead, elPaso), lead).ADVISOR_NAME, "a Vihara advisor");
});

test("Brevo: property leads carry where they came from (radio = audiogo)", () => {
  const a = buildPropertyLeadAttributes({
    fullName: "Ana",
    firstTouch: { utm_source: "facebook", utm_campaign: "weho-meta" },
    lastTouch: { utm_source: "audiogo", utm_campaign: "weho-radio" },
  });
  assert.strictEqual(a.SOURCE_FIRST, "facebook");
  assert.strictEqual(a.SOURCE_LAST, "audiogo");
  assert.strictEqual(a.CAMPAIGN_LAST, "weho-radio");
  assert.strictEqual("SOURCE_LAST" in buildPropertyLeadAttributes({ fullName: "Ana", lastTouch: {} }), false);
});
