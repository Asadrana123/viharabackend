// services/calling/mayaLanguage.js
//
// Maya's "1 for English, 2 for Spanish" (Spanish funnel, Prajwal's PROMPT-spanish-funnel.md, 30 Nov 2026).
// /deal leads only. On by default; MAYA_SPANISH_MENU=off turns it off without a code change.
//
//   Opening (every call):  "Hi, this is Maya from Vihara. For English, press 1. Para español, oprima 2."
//   The call STARTS in the lead's form language (lead.language). Keypad presses reach the model as
//   "User's Keypad Entry: N" (keypadInputPlan). Choosing the OTHER language (the key, or saying "Spanish" /
//   "español" / "English") makes the model call the handoff tool, which swaps to Maya in that language: the same
//   assistant with a Spanish (or English) voice, transcriber, prompt and opening line. Choosing the language the
//   call is already in, or no choice after about 5 seconds, carries on in it.
//   Voicemail: no menu, Vapi leaves voicemailMessage, already in the lead's language.
//   Switching back (test call, 3 Dec 2026: "Can we go back to English?" got English words in the Spanish voice and
//   transcriber, the street still in Spanish): the switched-to Maya can hand back ONCE, keeping the conversation, to
//   Maya in the first language with that language's voice, transcriber and prompt. No third switch.
//
// Spanish Maya keeps ONE prompt: the English script with a Spanish block on top that tells her to run the same
// script in Spanish ("usted", AI disclosure, never a lender, never fees, the advisor is "un asesor de Vihara").
// The end-of-call report shows which language the call ended in (callLanguageOf → CallLog.callLanguage).

const MENU_ON = () => String(process.env.MAYA_SPANISH_MENU || "").trim().toLowerCase() !== "off";

// Maya's own voice (the saved assistant's Cartesia voice). Sonic 3.x speaks any supported language with any voice
// through voice.language, so Spanish Maya is the same voice in Spanish.
const VOICE_PROVIDER = process.env.MAYA_VOICE_PROVIDER || "cartesia";
const VOICE_MODEL = process.env.MAYA_VOICE_MODEL || "sonic-3.5";
const VOICE_ID = process.env.MAYA_VOICE_ID || "8d2c9eda-31df-477a-9eb6-df6f00b82845";
// Spanish speech to text: Deepgram nova-3 "multi" also follows a caller who slips into English.
const ES_TRANSCRIBER = { provider: "deepgram", model: process.env.MAYA_ES_TRANSCRIBER_MODEL || "nova-3", language: process.env.MAYA_ES_TRANSCRIBER_LANGUAGE || "multi" };
// English: what the saved assistant uses today (only sent when the English Maya is a handoff target from Spanish).
const EN_TRANSCRIBER = { provider: "deepgram", model: process.env.MAYA_EN_TRANSCRIBER_MODEL || "flux-general-en", language: "en" };
const NO_CHOICE_SECONDS = Number(process.env.MAYA_LANGUAGE_WAIT_SECONDS || 5);

// Numbers as words: the Spanish voice read "press 1" as "press uno" on Spanish leads' calls.
const MENU_LINE = "Hi, this is Maya from Vihara. For English, press one. Para español, oprima dos.";

const HANDOFF_NAME = { es: "handoff_to_spanish", en: "handoff_to_english" };
const LANGUAGE_NAME = { es: "Spanish", en: "English" };

const firstNameOf = (fullName) => {
  const f = String(fullName || "").trim().split(/\s+/)[0] || "";
  return f ? f.charAt(0).toUpperCase() + f.slice(1) : "";
};

/** Should this call get the language menu? */
function wantsLanguageMenu(person = {}) {
  return MENU_ON() && person.form === "deal";
}

// ── Spanish words ─────────────────────────────────────────────────────────────

function spanishLines({ propertyShort, isFollowUp, isCallback = false }) {
  const what = propertyShort ? `${propertyShort}, la propiedad que vio` : "la propiedad que vio";
  return {
    firstMessage: isCallback
      ? `Hola {{prospect_name}}, soy Maya, la asistente de inteligencia artificial de Vihara. Le llamo de nuevo, como me pidió, por ${what}. ¿Es buen momento?`
      : isFollowUp
      ? `Hola {{prospect_name}}, soy Maya, la asistente de inteligencia artificial de Vihara. Le llamo de nuevo por ${what}. ¿Tiene un minuto?`
      : `Hola {{prospect_name}}, soy Maya, la asistente de inteligencia artificial de Vihara. Le llamo por ${what}. ¿Tiene un minuto para confirmar unos datos?`,
    voicemailMessage: `Hola {{prospect_name}}, soy Maya, la asistente de inteligencia artificial de Vihara. Le llamo por ${what}. Le enviamos su ficha por correo. Le vuelvo a llamar pronto. ¡Hasta luego!`,
    endCallMessage: "Perfecto, {{prospect_name}}, ya quedó todo listo. Un asesor de Vihara le dará seguimiento. ¡Que tenga un excelente día!",
  };
}

const ES_IDLE_MESSAGES = [
  "Perdón, creo que la línea se quedó en silencio. ¿Sigue ahí?",
  "No hay prisa, aquí sigo cuando guste.",
  "Creo que se perdió la llamada. Si no es buen momento, no se preocupe, le llamo después.",
];

// The tools' spoken status lines, in Spanish.
const ES_TOOL_LINES = {
  "One sec, let me check what we have.": "Un momento, déjeme revisar qué tenemos.",
  "Still pulling that up.": "Sigo buscando.",
  "Hmm, I can't pull the listings up right this second.": "Mmm, ahorita no puedo ver las propiedades.",
};

const SPANISH_BLOCK = `IDIOMA: ESPAÑOL (this overrides everything below)
- This whole call is in Spanish. Speak only Spanish from now on: plain Latin American Spanish, short sentences, and always "usted", never "tú".
- Everything below is written in English for you. Follow the same goal, rules and order, but say it all in natural Spanish. Translate every example line, and every value you are given (their price, how they'll pay, the sale dates, when they're ready to buy) into Spanish.
- Say every number and amount in Spanish words: "trescientos cincuenta mil dólares", "el domingo seis de diciembre a las once de la mañana".
- The advisor is always "un asesor de Vihara". Never say an advisor's name. Never name a lender, and never mention fees.
- If they ask whether you're an AI: "Sí, soy una asistente de inteligencia artificial de Vihara, y le puedo comunicar con una persona cuando guste." If they ask for a person, set it up as the script says (book the call).
- Their deal sheet (the PDF in their email) is in English for now. If it comes up: "Su ficha está en inglés."
- Never promise that the call with the advisor will be in Spanish.
- If they say STOP, remove me, or don't call me again, honor it right away and end the call.
- If the caller only speaks English, answer in short, simple English.`;

const ENGLISH_BLOCK = `LANGUAGE: ENGLISH
- The caller chose English. This whole call is in English.`;

// The start of the call: the menu has just played.
function menuBlock({ startLanguage, opener }) {
  const other = startLanguage === "es" ? "en" : "es";
  const otherKeys =
    other === "es" ? `"2", or they say "Spanish" or "español", or they answer in Spanish` : `"1", or they say "English" or "inglés", or they answer in English`;
  const sameKeys = startLanguage === "es" ? `"2", or "español"` : `"1", or "English"`;
  return `LANGUAGE CHOICE (the very start of the call; this overrides everything below)
- Your first line already asked: "${MENU_LINE}" Do not ask it again.
- Keypad presses reach you as "User's Keypad Entry: <digits>".
- ${otherKeys} → call the ${HANDOFF_NAME[other]} tool straight away. Don't say anything yourself first.
- Only switch on a clear choice: the key, the language's name, or a whole sentence clearly in ${LANGUAGE_NAME[other]}. One unclear word, noise, or another language (Hindi, Chinese, …) is not a choice: carry on in ${LANGUAGE_NAME[startLanguage]}.
- ${sameKeys}, or anything else (they say hello, ask who this is, or stay quiet) → carry on in ${LANGUAGE_NAME[startLanguage]}: start with your opening line, "${opener}", then follow the script.
- Once the call is going, never bring the language choice up again.`;
}

// ── Building the call ─────────────────────────────────────────────────────────

const voiceFor = (language) => ({ provider: VOICE_PROVIDER, model: VOICE_MODEL, voiceId: VOICE_ID, language });

const spanishTools = (tools = []) =>
  tools.map((t) => (t?.messages ? { ...t, messages: t.messages.map((m) => ({ ...m, content: ES_TOOL_LINES[m.content] || m.content })) } : t));

/**
 * Overrides for Maya in `language`, from the English call's overrides (same tools, variables and plans).
 * @param {object} base      the English assistantOverrides (variableValues, model, firstMessage, …)
 * @param {"en"|"es"} language
 * @param {object} lines     { firstMessage, voicemailMessage, endCallMessage } for that language
 * @param {string} extraTop  text to put above the system prompt (the menu block on the first member)
 */
function overridesIn(base, language, lines, extraTop = "") {
  const system = base.model?.messages?.find((m) => m.role === "system")?.content || "";
  const top = [extraTop, language === "es" ? SPANISH_BLOCK : ENGLISH_BLOCK].filter(Boolean).join("\n\n");
  const model = base.model
    ? {
        ...base.model,
        messages: [{ role: "system", content: `${top}\n\n${system}` }],
        ...(base.model.tools ? { tools: language === "es" ? spanishTools(base.model.tools) : base.model.tools } : {}),
      }
    : undefined;
  return {
    ...base,
    ...(model ? { model } : {}),
    ...lines,
    ...(language === "es"
      ? {
          voice: voiceFor("es"),
          transcriber: ES_TRANSCRIBER,
          messagePlan: { ...(base.messagePlan || {}), idleMessages: ES_IDLE_MESSAGES },
        }
      : {}),
  };
}

// The switched-to Maya, if the caller asks for the first language again mid-call.
function switchBackBlock(to) {
  return `SWITCHING BACK (this overrides everything below)
- If the caller asks to go back to ${LANGUAGE_NAME[to]} (they say "${to === "en" ? "English" : "español"}", press ${to === "en" ? "1" : "2"}, or keep talking in ${LANGUAGE_NAME[to]}), call the ${HANDOFF_NAME[to]} tool straight away. Don't say anything yourself first, and don't answer in ${LANGUAGE_NAME[to]} yourself.`;
}

// Maya back in the first language, mid-call: she keeps the conversation and carries on from where it was.
function resumeBlock(language) {
  return language === "es"
    ? `CAMBIO DE IDIOMA (this overrides everything below)
- The caller just asked to continue in Spanish. Everything said so far is above. Do not greet again and do not restart: pick up the script from where the call was, in Spanish only.
- Say the address, prices and dates in Spanish words, even if they were said in English before.`
    : `LANGUAGE SWITCH (this overrides everything below)
- The caller just asked to continue in English. Everything said so far is above. Do not greet again and do not restart: pick up the script from where the call was, in English only.
- Say the address, prices and dates in English, even if they were said in Spanish before (8206 is "eighty-two oh six", never "ocho dos cero seis").`;
}
const RESUME_LINE = { en: "Sure, let's continue in English.", es: "Claro, sigamos en español." };

/** The handoff tool to Maya in `to`. keepContext: she keeps the conversation (a switch back mid-call). */
function handoffTool(assistantId, to, destinationOverrides, { keepContext = false } = {}) {
  return {
    type: "handoff",
    function: { name: HANDOFF_NAME[to] },
    destinations: [
      {
        type: "assistant",
        assistantId,
        description: `The caller chose ${LANGUAGE_NAME[to]}: ${to === "es" ? 'pressed 2, or said "Spanish" / "español"' : 'pressed 1, or said "English"'}, or is answering in ${LANGUAGE_NAME[to]}.`,
        // The first switch: Maya in the new language starts fresh with her own prompt and opening line (nothing has
        // been said yet). A switch back keeps the conversation, so she carries on instead of starting over.
        contextEngineeringPlan: { type: keepContext ? "all" : "none" },
        assistantOverrides: destinationOverrides,
      },
    ],
  };
}

/**
 * Turn an English call's overrides into the language-menu call. Returns new overrides; `base` is untouched.
 * @param {object} base  buildAssistantOverrides' result (English)
 * @param {object} o
 * @param {string} o.assistantId     VAPI_ASSISTANT_ID (the handoff target is the same Maya with other overrides)
 * @param {"en"|"es"} o.language     the lead's form language: the call starts in it
 * @param {string} o.fullName        for the no-choice line
 * @param {string} [o.propertyShort] the street as Maya says it
 * @param {boolean} [o.isFollowUp]
 */
function withLanguageMenu(base, { assistantId, language, fullName, propertyShort = "", isFollowUp = false }) {
  const start = language === "es" ? "es" : "en";
  const other = start === "es" ? "en" : "es";
  const en = { firstMessage: base.firstMessage || "", voicemailMessage: base.voicemailMessage, endCallMessage: base.endCallMessage };
  const es = spanishLines({ propertyShort, isFollowUp });
  const lines = { en, es };

  // Maya back in the first language (the end of the line: no further switch). Spanish sets its own voice and
  // transcriber in overridesIn; English must say it explicitly, since the Maya it takes over from is Spanish.
  const back = overridesIn(base, start, { ...lines[start], firstMessage: RESUME_LINE[start] }, resumeBlock(start));
  if (start === "en") {
    back.voice = voiceFor("en");
    back.transcriber = EN_TRANSCRIBER;
  }

  // The language they can switch to: its own opening line, no menu, no keypad, no hooks; one way back.
  const target = overridesIn(base, other, lines[other], switchBackBlock(start));
  if (other === "en") {
    // The first member is Spanish (its voice and transcriber are overridden), so say English back explicitly.
    target.voice = voiceFor("en");
    target.transcriber = EN_TRANSCRIBER;
  }
  if (target.model) target.model = { ...target.model, tools: [...(target.model.tools || []), handoffTool(assistantId, start, back, { keepContext: true })] };

  // The first member: the menu line, then the lead's language.
  const name = firstNameOf(fullName);
  const opener = String(lines[start].firstMessage || "").replace(/\{\{\s*prospect_name\s*\}\}/g, name);
  const first = overridesIn(base, start, lines[start], menuBlock({ startLanguage: start, opener }));
  first.firstMessage = MENU_LINE;
  first.keypadInputPlan = { enabled: true, timeoutSeconds: 2, delimiters: ["#"] };
  // No choice after ~5 seconds: Maya carries on in the lead's language (once; later silences use the idle lines).
  first.hooks = [
    {
      on: "customer.speech.timeout",
      options: { timeoutSeconds: NO_CHOICE_SECONDS, triggerMaxCount: 1, triggerResetMode: "never" },
      do: [
        {
          type: "say",
          prompt:
            start === "es"
              ? `Si todavía no han elegido idioma, continúe en español con su saludo: "${opener}". Si la llamada ya empezó, pregunte brevemente si siguen en la línea.`
              : `If no language has been chosen yet, carry on in English with your opening line: "${opener}". If the call is already under way, briefly check they're still there.`,
        },
      ],
    },
  ];
  const tools = [...(first.model?.tools || []), handoffTool(assistantId, other, target)];
  if (first.model) first.model = { ...first.model, tools };
  return first;
}

/**
 * A call in one fixed language, no menu: a callback goes in the language the first call ended in (Prajwal,
 * 1 Dec 2026: a Spanish caller never gets an English callback). English = the call as it is today.
 * @param {object} base  buildAssistantOverrides' result (English)
 * @param {object} o
 * @param {"en"|"es"} o.language
 * @param {string} [o.propertyShort]
 * @param {boolean} [o.isFollowUp]
 * @param {boolean} [o.isCallback]
 */
function inLanguage(base, { language, propertyShort = "", isFollowUp = false, isCallback = false }) {
  if (language !== "es") return base;
  return overridesIn(base, "es", spanishLines({ propertyShort, isFollowUp, isCallback }));
}

/**
 * The language a finished call ended in: the form language, switched by each handoff the model made.
 * Each handoff is a new assistant activation, so their count says how many times it switched. The messages after a
 * first switch don't hold the tool call (the new Maya starts with no history), so they are only the fallback.
 * @param {object} message  Vapi end-of-call-report message
 * @returns {"en"|"es"|""}  "" when the call had no language menu
 */
function callLanguageOf(message = {}) {
  const meta = message.call?.metadata || {};
  if (!meta.languageMenu) return meta.language === "es" ? "es" : "";
  let lang = meta.language === "es" ? "es" : "en";
  const activations = message.artifact?.assistantActivations || message.call?.artifact?.assistantActivations;
  if (Array.isArray(activations) && activations.length > 1) {
    return (activations.length - 1) % 2 === 1 ? (lang === "es" ? "en" : "es") : lang;
  }
  const msgs = message.artifact?.messages || message.messages || [];
  for (const m of Array.isArray(msgs) ? msgs : []) {
    // Tool calls only: the system prompt names the handoff tools too.
    if (!m || !(m.toolCalls || m.tool_calls || /tool_call/.test(String(m.role || "")))) continue;
    const s = JSON.stringify(m.toolCalls || m.tool_calls || m);
    if (s.includes(HANDOFF_NAME.es)) lang = "es";
    else if (s.includes(HANDOFF_NAME.en)) lang = "en";
  }
  return lang;
}

module.exports = { wantsLanguageMenu, withLanguageMenu, inLanguage, callLanguageOf, spanishLines, MENU_LINE, HANDOFF_NAME, SPANISH_BLOCK };
