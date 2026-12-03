const axios = require("axios");
const { buildVariableValues } = require("./vapiPromptService");
const { buildPriorContext } = require("./callMemoryService");
const { pickCallerNumberId } = require("./callerNumberPoolService");
const { claimDailyDial, ALREADY_CALLED_TODAY } = require("./dailyDialGuard");
const { checkCallNumber } = require("./callNumberCheck");
const { pickFacetimeLine } = require("./facetime/facetimeRouter");
const { queueFacetimeCall, isFacetimeCallId, getFacetimeCall } = require("./facetime/facetimeCallService");
const { maskPhone } = require("../../utils/maskPii");
const { outboundDisabled, OUTBOUND_DISABLED_ERROR } = require("../../config/outboundSwitch");
// Shared *script* blocks — single source of truth in config/voicePromptShared.js.
// These are the blocks common to EVERY funnel; they get appended to every call
// below (idempotently), so editing one there — or adding a new one to the table
// below — reflects on every call with no prompt-file edits. The two genuinely
// per-funnel blocks (personaIntro's role, and the SIGNUP vs REGISTERED contact
// rule) are intentionally NOT imported here — they stay in each prompt file
// because they must differ per call. Path assumes services/ and config/ are
// siblings — the same dir the prompt files import from as "./voicePromptShared".
const {
  VOICEMAIL_AND_SCREENING,
  TURN_DISCIPLINE_CORE,
  PRONUNCIATION_CORE,
  HANDOFF,
  GOOD_EXAMPLES,
  BAD_EXAMPLES,
  CALLBACK_REQUESTS,
  AI_DISCLOSURE,
  OPT_OUT,
  KEEP_SHORT,
  EXPLAIN_SIMPLY,
  PLATFORM_KNOWLEDGE,
  LIVE_LISTINGS_RULES,
} = require("../../config/voicePromptShared");
const { buildListingsContext } = require("./listingSearchService");
const { wantsLanguageMenu, withLanguageMenu, inLanguage } = require("./mayaLanguage");

// Live listings on every call: the findListings tool + a short inventory block.
// MAYA_LISTINGS_ENABLED=false turns both off without a deploy.
const LISTINGS_ENABLED = String(process.env.MAYA_LISTINGS_ENABLED || "true").toLowerCase() !== "false";

const VAPI_API_KEY = process.env.VAPI_API_KEY;
const VAPI_ASSISTANT_ID = process.env.VAPI_ASSISTANT_ID;
const VAPI_PHONE_NUMBER_ID = process.env.VAPI_PHONE_NUMBER_ID;

const VAPI_MODEL_PROVIDER = process.env.VAPI_MODEL_PROVIDER || "openai";
const VAPI_MODEL = process.env.VAPI_MODEL || "gpt-5.1";

const VAPI_WEBHOOK_URL = process.env.VAPI_WEBHOOK_URL;
const VAPI_WEBHOOK_SECRET = process.env.VAPI_WEBHOOK_SECRET;

console.log("[cb-debug] vapiService loaded. VAPI_WEBHOOK_URL =", VAPI_WEBHOOK_URL || "(NOT SET)",
  "| secret set?", !!VAPI_WEBHOOK_SECRET);

// ── Conversational feel: timing, interruptions, voice ──────────────────────────
// These make Maya sound like a real person instead of a bot.
//
//   • Timing + interruption plans are SAFE on every call (no account-specific
//     IDs), so they are baked in and always applied.
//   • Voice + transcriber need provider-specific IDs tied to YOUR VAPI account,
//     so they are OPT-IN via env vars. Leave them unset and the call uses
//     whatever your VAPI assistant already has. Set them to switch to a warmer
//     voice / faster transcriber:
//        VAPI_VOICE_PROVIDER=cartesia   VAPI_VOICE_ID=<your voice id>
//        VAPI_TRANSCRIBER_PROVIDER=deepgram   VAPI_TRANSCRIBER_MODEL=nova-3
//
// Numeric feel knobs (override via env if you want to tune without a deploy):
const VAPI_LLM_TEMPERATURE = Number(process.env.VAPI_LLM_TEMPERATURE || 0.75);
const START_WAIT_SECONDS = Number(process.env.VAPI_START_WAIT_SECONDS || 0.4);
const SMART_ENDPOINTING_PROVIDER = process.env.VAPI_SMART_ENDPOINTING_PROVIDER || "livekit";
const STOP_NUM_WORDS = Number(process.env.VAPI_STOP_NUM_WORDS || 2);
const STOP_BACKOFF_SECONDS = Number(process.env.VAPI_STOP_BACKOFF_SECONDS || 1.0);

const VAPI_VOICE_PROVIDER = process.env.VAPI_VOICE_PROVIDER || "";
const VAPI_VOICE_ID = process.env.VAPI_VOICE_ID || "";
const VAPI_TRANSCRIBER_PROVIDER = process.env.VAPI_TRANSCRIBER_PROVIDER || "";
const VAPI_TRANSCRIBER_MODEL = process.env.VAPI_TRANSCRIBER_MODEL || "nova-3";

// Smart endpointing: wait while the caller is mid-thought, reply fast when they
// are clearly done — the single biggest "feels human" turn-taking win.
const START_SPEAKING_PLAN = {
  waitSeconds: START_WAIT_SECONDS,
  smartEndpointingPlan: { provider: SMART_ENDPOINTING_PROVIDER },
};

// Barge-in: stop talking almost immediately when the caller speaks, then pause
// briefly before resuming. numWords>0 avoids stopping on a stray noise/breath.
const STOP_SPEAKING_PLAN = {
  numWords: STOP_NUM_WORDS,
  backoffSeconds: STOP_BACKOFF_SECONDS,
};

// ── Silence / no-response handling ─────────────────────────────────────────────
// Feedback from a live call: when the caller went quiet for a few seconds, the
// call dropped. Fix = give people TIME and RE-PROMPT before giving up. VAPI's
// silence timer is a call-config setting the prompt cannot control, so we set it
// here; the spoken re-prompt behavior is also taught to Maya in the
// NO_RESPONSE_HANDLING block below, so config and prompt agree.
//
// Flow: after IDLE_TIMEOUT_SECONDS of silence Maya speaks an idle line ("still
// there?"); that repeats up to IDLE_MAX_COUNT times; SILENCE_TIMEOUT_SECONDS is
// the hard cap that finally ends the call. A dropped/quiet call is treated as
// no-pickup by the schedulers, so it is automatically retried at the next daily
// slot — that IS the reschedule. All env-tunable without a redeploy.
const IDLE_TIMEOUT_SECONDS = Number(process.env.VAPI_IDLE_TIMEOUT_SECONDS || 8);
const IDLE_MAX_COUNT = Number(process.env.VAPI_IDLE_MAX_COUNT || 3);
const SILENCE_TIMEOUT_SECONDS = Number(process.env.VAPI_SILENCE_TIMEOUT_SECONDS || 45);

// Gentle re-prompts spoken on silence. VAPI may pick these in any order, so each
// one stands alone and none assumes it is the first or last.
const IDLE_MESSAGES = [
  "Sorry, I think the line went quiet for a second — are you still there?",
  "No rush at all, take your time — I'm still here whenever you're ready.",
  "I might've lost you there — if now's not a great time, no worries, I can follow up and we'll pick this up later.",
];

const MESSAGE_PLAN = {
  idleMessages: IDLE_MESSAGES,
  idleMessageMaxSpokenCount: IDLE_MAX_COUNT,
  idleTimeoutSeconds: IDLE_TIMEOUT_SECONDS,
};

const buildVoice = () => {
  if (!VAPI_VOICE_PROVIDER || !VAPI_VOICE_ID) return null;
  return { provider: VAPI_VOICE_PROVIDER, voiceId: VAPI_VOICE_ID };
};

const buildTranscriber = () => {
  if (!VAPI_TRANSCRIBER_PROVIDER) return null;
  return { provider: VAPI_TRANSCRIBER_PROVIDER, model: VAPI_TRANSCRIBER_MODEL };
};

// Appended to the system prompt whenever the scheduleCallback tool is attached,
// so the agent reliably USES the tool instead of just verbally agreeing. Kept
// short and directive because the property prompts are tight scripts.
const CALLBACK_INSTRUCTION = `

## Handling callback requests (IMPORTANT)
You have a tool called scheduleCallback. If the caller asks you to call them back later — for example "call me in 5 minutes", "try me in half an hour", "call me tomorrow", or "call me at 5pm" — you MUST call the scheduleCallback function. Set delayMinutes to the number of minutes from now (convert their words into a number: "five minutes" = 5, "half an hour" = 30, "an hour" = 60). Call the tool BEFORE you say goodbye or end the call. After the tool succeeds, briefly confirm the time out loud (for example, "Got it, I'll call you back in five minutes"). Never promise a callback without calling scheduleCallback.`;

// How Maya should SOUND on the call — talk like a person, not a script reader.
// Behavioral only, appended once (idempotent).
const HUMAN_STYLE = `

## How to sound (IMPORTANT)
Talk like a real person on the phone, not a script. Use contractions and short, natural sentences. It's fine to use small natural fillers like "yeah", "right", "for sure", "got it". Don't read things out as a list. Let the caller finish; if you talk over them, stop and let them speak. Keep your energy warm and easy, like a friendly salesperson who's done this a hundred times.`;

// Silence / no-response guidance, appended to every call's system prompt
// (idempotent). Pairs with MESSAGE_PLAN + SILENCE_TIMEOUT_SECONDS above: the
// config makes VAPI wait and re-prompt instead of hanging up; this teaches Maya
// how to handle the pause conversationally and when to offer a reschedule.
const NO_RESPONSE_HANDLING = `

## If the caller goes quiet (IMPORTANT)
People need a few seconds to think — never end the call the instant there's a pause. If you ask something and the caller doesn't answer, do NOT hang up: gently check in and give them room. Re-ask your question (a little simpler the second time), and try up to three times, waiting a beat between each — for example, "Sorry, I think I lost you for a second — are you still there?" If they come back but say it's a bad time, offer to reschedule and book it with scheduleCallback. Only after three tries with no response at all should you wrap up warmly — let them know you'll follow up and try again later — then end the call.`;

// Central objection-handling guidance, appended to every call's system prompt
// (idempotent — skipped if the authored prompt already teaches objections).
// One place, every page. Behavioral only: it never invents property facts —
// specific numbers still come from the prompt's {{variables}}.
const OBJECTION_PLAYBOOK = `

## Handling objections like a top salesperson (IMPORTANT)
Never argue, never get pushy, and never sound scripted. Acknowledge the concern, give a short honest answer, then guide back toward one clear next step. Keep every reply to a sentence or two. Common objections:

- "Too good to be true / what's the catch / is this a scam?" → Understandable reaction. These are bank-owned and distressed properties sold at auction, which is why entry prices are low, and everything is verifiable on the public listing. Offer to text the listing link.
- "I already have my own agent / realtor." → Great — they can absolutely use their own agent. Vihara is the marketplace where the property is listed, not a competing agent. The point is getting them access to the deal.
- "I need financing / I'm not all cash." → It depends on the home. If this home's facts say it takes financing, name the loan types (never a lender) and say the advisor can walk them through it. If it's cash only, say so kindly and offer to have the team follow up about homes that fit how they'd like to pay. Never suggest financing for a home that isn't marked as taking it.
- "The market's bad / prices are dropping." → That's exactly why below-market, distressed entry points matter — the margin is built in at purchase. Tie back to this property's specific numbers.
- "I'm just browsing / not right now / not ready." → No pressure. Offer a low-friction next step: register for early access so they don't miss the auction date, or schedule a callback for a better time (use scheduleCallback).
- "Never heard of Vihara." → Briefly establish credibility (an AI-native auction marketplace for bank-direct and distressed properties) and point them to the live listing to see for themselves.
- "Just send me an email." → Agree to send it, but try to confirm one useful detail first (what they're looking for, or their market) so the follow-up is worthwhile, then capture the next step.

If they clearly and firmly say no or ask you to stop, respect it, thank them warmly, and end the call. Do not badger.`;

// Appended to the system prompt when we have prior-call memory for this number.
// Same idempotent-append pattern: one central place, every page benefits, no
// per-prompt edits. Empty context → empty string → prompt untouched (first-ever
// calls behave exactly as before).
// The model has no clock. Without this, "call me back at five" was turned into
// a guessed ISO time (often the wrong day or timezone). {{current_time_local}}
// and {{caller_timezone}} are filled per call in buildVariableValues.
const TIME_CONTEXT = `CALLER'S LOCAL TIME
- Right now it is {{current_time_local}} for the caller (timezone: {{caller_timezone}}).
- If they ask for a callback at a clock time ("call me at five," "tomorrow at ten"), set callAtISO to that time in THEIR timezone with the correct UTC offset. For "in ten minutes" or "in an hour," use delayMinutes instead.`;

const buildPriorContextBlock = (priorContext) => {
  const ctx = String(priorContext || "").trim();
  if (!ctx) return "";
  return `

## What you already know about this caller (from previous calls)
You have spoken with this person before. Do NOT re-introduce yourself or run the opening as if this is a first call. Reference what was already discussed naturally, the way a salesperson who remembers them would. Most recent first:
${ctx}

Use this only where it helps the conversation — never read it aloud or list it back. If anything here conflicts with what they tell you now, trust what they say now.`;
};

// ── Universal blocks appended to EVERY call's system prompt ────────────────────
// THE single place that puts a shared block on every call — every funnel, every
// follow-up, every human-requested callback, even a call with no authored prompt.
// To add a shared block in the future: define it once in
// config/voicePromptShared.js, import it above, and add one { guard, text } row
// here. It then appears on every call automatically — no prompt files to touch.
//
// Each row is appended ONLY if the authored prompt doesn't already contain it
// (idempotent guard on a distinctive phrase), so a prompt that already includes a
// block inline never gets a duplicate — the guard simply skips it there.
//
// NOT in this table on purpose: personaIntro (role differs per funnel) and the
// SIGNUP vs REGISTERED contact rule (mutually exclusive) — those stay per-prompt.
const UNIVERSAL_BLOCKS = [
  { guard: /TURN DISCIPLINE/i, text: TURN_DISCIPLINE_CORE },
  { guard: /PRONUNCIATION/i, text: PRONUNCIATION_CORE },
  { guard: /VOICEMAIL, GOOGLE VOICE & AUTOMATED SYSTEMS/i, text: VOICEMAIL_AND_SCREENING },
  { guard: /HUMAN HANDOFF & BOOKING A CALL/i, text: HANDOFF },
  { guard: /GOOD examples/, text: GOOD_EXAMPLES },
  { guard: /BAD examples/, text: BAD_EXAMPLES },
  { guard: /CALLBACK REQUESTS/i, text: CALLBACK_REQUESTS },
  { guard: /CALLER'S LOCAL TIME/, text: TIME_CONTEXT },
  { guard: /WHAT YOU KNOW ABOUT THE VIHARA PLATFORM/, text: PLATFORM_KNOWLEDGE },
  { guard: /EXPLAIN IT SO A CHILD WOULD UNDERSTAND/, text: EXPLAIN_SIMPLY },
  { guard: /##\s*How to sound/i, text: HUMAN_STYLE },
  { guard: /##\s*Handling objections/i, text: OBJECTION_PLAYBOOK },
  { guard: /##\s*If the caller goes quiet/i, text: NO_RESPONSE_HANDLING },
  { guard: /If asked whether you're an AI/i, text: AI_DISCLOSURE },
  { guard: /Honor any opt-out/i, text: OPT_OUT },
  { guard: /Keep the whole call to a few minutes/i, text: KEEP_SHORT },
];

// Join the universal blocks not already present in the given prompt, each on its
// own paragraph. Pass "" to force ALL of them (the no-authored-prompt path, where
// nothing is present yet).
const buildUniversalBlocks = (systemPrompt = "") =>
  UNIVERSAL_BLOCKS
    .filter((b) => !b.guard.test(systemPrompt))
    .map((b) => "\n\n" + String(b.text).trim())
    .join("");

const VOICEMAIL_DETECTION = {
  provider: "vapi",
  backoffPlan: { maxRetries: 5, startAtSeconds: 2, frequencySeconds: 2.5 },
  beepMaxAwaitSeconds: 25,
};

const PROPERTY = {
  address: "1496 Adeline St, Oakland, California 94607",
  type: "3-bedroom 2-bathroom REO Bank Owned Townhome",
  starting_bid: "three hundred thousand dollars",
  estimate: "six hundred sixty five thousand dollars",
  monthly_rent: "three thousand three hundred seventy one dollars",
  listing_url: "vihara.ai/listing/oakland-auction",
};

const parsePhones = (phonesStr) => {
  if (!phonesStr) return [];
  return phonesStr
    .split("|")
    .map((p) => p.trim())
    .filter((p) => p.length > 6)
    .map((p) => {
      const digits = p.replace(/\D/g, "");
      if (digits.length === 12 && digits.startsWith("91")) return `+${digits}`;
      if (digits.length === 10) return `+1${digits}`;
      if (digits.length === 11 && digits.startsWith("1")) return `+${digits}`;
      return null;
    })
    .filter(Boolean);
};

const buildCallbackTool = () => {
  if (!VAPI_WEBHOOK_URL) {
    console.log("[cb-debug] buildCallbackTool → NO URL, tool NOT attached");
    return null;
  }
  return {
    type: "function",
    async: false,
    function: {
      name: "scheduleCallback",
      description:
        "Schedule a callback when the caller asks to be called back later — e.g. 'call me in 5 minutes', 'try me in half an hour', or 'call me back at 5pm'. Convert their words into delayMinutes (minutes from now). Only use callAtISO if they name a specific clock time and you can express it as a full ISO 8601 timestamp; otherwise prefer delayMinutes.",
      parameters: {
        type: "object",
        properties: {
          delayMinutes: {
            type: "number",
            description: "Minutes from now to call back. e.g. 5, 10, 15, 30, 60. Preferred field.",
          },
          callAtISO: {
            type: "string",
            description: "Optional. An absolute ISO 8601 time to call back, only when the caller names a specific clock time.",
          },
          note: { type: "string", description: "Optional short reason the caller gave for the callback." },
        },
      },
    },
    server: {
      url: VAPI_WEBHOOK_URL,
      ...(VAPI_WEBHOOK_SECRET ? { secret: VAPI_WEBHOOK_SECRET } : {}),
    },
  };
};

// findListings: Maya searches the live listings mid-call. Answered by the same
// webhook as scheduleCallback (voiceCallbackController → listingSearchService).
// The request-start line is spoken while the search runs, so the caller never
// sits in silence.
const buildListingTool = () => {
  if (!VAPI_WEBHOOK_URL || !LISTINGS_ENABLED) return null;
  return {
    type: "function",
    async: false,
    function: {
      name: "findListings",
      description:
        "Search the homes that are live on Vihara right now. Use it when the caller asks what's available, or about a city, state, zip, budget, number of bedrooms or type of home. Fill in only what the caller said; leave the rest out.",
      parameters: {
        type: "object",
        properties: {
          city: { type: "string", description: "City or county the caller named, e.g. 'Atlanta'." },
          state: { type: "string", description: "US state, name or two-letter code, e.g. 'Georgia' or 'GA'." },
          zipCode: { type: "string", description: "Five-digit zip code, only if the caller said one." },
          maxPrice: { type: "number", description: "Highest price the caller wants to pay, in dollars, e.g. 300000." },
          minPrice: { type: "number", description: "Lowest price, in dollars, only if the caller gave one." },
          minBeds: { type: "number", description: "Minimum bedrooms." },
          minBaths: { type: "number", description: "Minimum bathrooms." },
          propertyType: { type: "string", description: "house, condo, townhome, multi-family, or land." },
        },
      },
    },
    messages: [
      { type: "request-start", content: "One sec, let me check what we have." },
      { type: "request-response-delayed", content: "Still pulling that up.", timingMilliseconds: 3000 },
      { type: "request-failed", content: "Hmm, I can't pull the listings up right this second." },
    ],
    server: {
      url: VAPI_WEBHOOK_URL,
      ...(VAPI_WEBHOOK_SECRET ? { secret: VAPI_WEBHOOK_SECRET } : {}),
    },
  };
};

// Build the model override object with the given system content, attaching
// temperature + tools consistently.
const buildModel = (systemContent, tools = []) => ({
  provider: VAPI_MODEL_PROVIDER,
  model: VAPI_MODEL,
  temperature: VAPI_LLM_TEMPERATURE,
  messages: [{ role: "system", content: systemContent }],
  ...(tools.length ? { tools } : {}),
});

// Live listings rules + the pre-call inventory block. Empty when the tool isn't
// attached (rules about a tool Maya doesn't have would make her promise searches).
const buildListingsBlock = (listingTool, listingsContext, systemPrompt = "") => {
  if (!listingTool) return "";
  const rules = /LIVE LISTINGS ON VIHARA/.test(systemPrompt) ? "" : `\n\n${LIVE_LISTINGS_RULES}`;
  const ctx = String(listingsContext || "").trim();
  return `${rules}${ctx ? `\n\nLive listings right now (from the database a moment ago):\n${ctx}` : ""}`;
};

// Language (mayaLanguage.js): a callback goes in the language its first call ended in (contact.callLanguage, no
// menu); /deal leads otherwise get "For English, press 1. Para español, oprima 2." on top.
const buildAssistantOverrides = (contact, researchSummary, property, promptConfig, priorContext = "", listingsContext = "") => {
  const overrides = buildBaseOverrides(contact, researchSummary, property, promptConfig, priorContext, listingsContext);
  if (contact.callLanguage === "es" || contact.callLanguage === "en") {
    return inLanguage(overrides, {
      language: contact.callLanguage,
      propertyShort: promptConfig?.propertyShort || "",
      isFollowUp: !!contact.isFollowUp,
      isCallback: !!contact.isCallback,
    });
  }
  if (!wantsLanguageMenu(contact) || !VAPI_ASSISTANT_ID) return overrides;
  return withLanguageMenu(overrides, {
    assistantId: VAPI_ASSISTANT_ID,
    language: contact.language,
    fullName: contact.fullName,
    propertyShort: promptConfig?.propertyShort || "",
    isFollowUp: !!contact.isFollowUp,
  });
};

const buildBaseOverrides = (contact, researchSummary, property, promptConfig, priorContext = "", listingsContext = "") => {
  const overrides = {
    // promptConfig.auctionWindow (live listing dates) → {{auction_*_local}} in
    // THIS caller's timezone.
    variableValues: buildVariableValues(contact, researchSummary, property, promptConfig?.auctionWindow),
    voicemailDetection: VOICEMAIL_DETECTION,
    // Conversational feel — applied on every call.
    startSpeakingPlan: START_SPEAKING_PLAN,
    stopSpeakingPlan: STOP_SPEAKING_PLAN,
    // Silence handling — re-prompt on quiet instead of dropping the call.
    messagePlan: MESSAGE_PLAN,
    silenceTimeoutSeconds: SILENCE_TIMEOUT_SECONDS,
  };

  // Opt-in voice / transcriber (only when env vars are set).
  const voice = buildVoice();
  if (voice) overrides.voice = voice;
  const transcriber = buildTranscriber();
  if (transcriber) overrides.transcriber = transcriber;

  const callbackTool = buildCallbackTool();
  const listingTool = buildListingTool();
  const tools = [callbackTool, listingTool].filter(Boolean);
  const priorBlock = buildPriorContextBlock(priorContext);

  if (!promptConfig) {
    // No authored prompt. Build a model override only if there's already a
    // reason to (tools and/or memory); when we do, ride the behavioral
    // blocks along so tone/objection handling stay consistent.
    if (tools.length || priorBlock) {
      const content = ((callbackTool ? CALLBACK_INSTRUCTION.trim() : "") + buildUniversalBlocks("") +
        buildListingsBlock(listingTool, listingsContext) + priorBlock).trim();
      overrides.model = buildModel(content, tools);
    }
    console.log("[cb-debug] overrides built (no promptConfig). tools?", !!(overrides.model && overrides.model.tools),
      "| priorContext?", !!priorBlock, "| voiceOverride?", !!voice);
    return overrides;
  }

  if (promptConfig.systemPrompt) {
    // Idempotent appends: each block is added only if the authored prompt
    // doesn't already cover it.
    const alreadyHasTool = /scheduleCallback/i.test(promptConfig.systemPrompt);
    const withCallback =
      callbackTool && !alreadyHasTool
        ? promptConfig.systemPrompt + CALLBACK_INSTRUCTION
        : promptConfig.systemPrompt;
    const sharedBlocks = buildUniversalBlocks(promptConfig.systemPrompt);
    const listingsBlock = buildListingsBlock(listingTool, listingsContext, promptConfig.systemPrompt);
    const systemContent = withCallback + sharedBlocks + listingsBlock + priorBlock;

    overrides.model = buildModel(systemContent, tools);
  } else if (tools.length || priorBlock) {
    const content = ((callbackTool ? CALLBACK_INSTRUCTION.trim() : "") + buildUniversalBlocks("") +
      buildListingsBlock(listingTool, listingsContext) + priorBlock).trim();
    overrides.model = buildModel(content, tools);
  }

  if (promptConfig.firstMessage) overrides.firstMessage = promptConfig.firstMessage;
  if (promptConfig.voicemailMessage) overrides.voicemailMessage = promptConfig.voicemailMessage;
  if (promptConfig.endCallMessage) overrides.endCallMessage = promptConfig.endCallMessage;

  console.log("[cb-debug] overrides built (with promptConfig). tools?", !!(overrides.model && overrides.model.tools),
    "| callbackInstructionAppended?", !!callbackTool, "| priorContext?", !!priorBlock, "| voiceOverride?", !!voice);
  return overrides;
};

const dispatchCall = async (
  phoneNumber,
  person,
  { researchSummary = "", property = PROPERTY, promptConfig = null, source = "", oncePerDay = true } = {}
) => {
  // Local runs: OUTBOUND_DISABLED=true means no real calls from this server (config/outboundSwitch.js).
  if (outboundDisabled()) {
    console.log(`⏭️  Call skipped (OUTBOUND_DISABLED): ${person.fullName} → ${maskPhone(phoneNumber)}`);
    return { success: false, phone: phoneNumber, error: OUTBOUND_DISABLED_ERROR };
  }
  // A number that can't exist, that Twilio says doesn't exist, or whose calls never connect: no call, and
  // badNumber tells the caller's list to stop calling this lead (callNumberCheck.js). Never throws.
  const numberCheck = await checkCallNumber(phoneNumber);
  if (!numberCheck.ok) {
    console.warn(`⏭️  Call skipped (${numberCheck.message}): ${person.fullName} → ${maskPhone(phoneNumber)}`);
    return { success: false, phone: phoneNumber, error: numberCheck.message, badNumber: true, badNumberReason: numberCheck.reason };
  }
  // One call per number per day (dailyDialGuard). oncePerDay=false is for calls
  // the person asked for (callbacks, a fresh sign-up) and the admin single-call
  // form — they still count as today's call.
  const dial = await claimDailyDial(phoneNumber, {
    timezone: person.timezone,
    source: source || "vihara-voice",
    enforce: oncePerDay,
  });
  if (!dial.allowed) {
    console.log(`⏭️  Call skipped (${ALREADY_CALLED_TODAY}): ${person.fullName} → ${maskPhone(phoneNumber)}`);
    return { success: false, phone: phoneNumber, error: ALREADY_CALLED_TODAY };
  }

  try {
    const metadata = {
      // Funnel tag from the caller (e.g. "nor-cal", "early-access",
      // "partner-program", "buyer-match:<id>"). Falls back to the generic tag when
      // not provided (admin single-call / campaign paths). This flows to the VAPI
      // webhook so a scheduleCallback booked mid-call knows which prompt to re-use.
      source: source || "vihara-voice",
      propertyId: property && property.id ? property.id : null,
      // Lets the webhook store a booked callback in the caller's own timezone.
      timezone: person.timezone || "",
      // Spanish funnel: the lead's form language, and whether the call opened with the language menu, so the
      // end-of-call report can tell which language the call ended in (mayaLanguage.callLanguageOf).
      ...(person.callLanguage
        ? { language: person.callLanguage === "es" ? "es" : "en", languageMenu: false }
        : person.form === "deal" && { language: person.language === "es" ? "es" : "en", languageMenu: wantsLanguageMenu(person) }),
    };

    // Live listings overview + homes that fit this lead's form answers.
    // Non-fatal and cached for a couple of minutes: "" just means no block.
    const listingsContext = LISTINGS_ENABLED && VAPI_WEBHOOK_URL ? await buildListingsContext(person) : "";

    // FaceTime test: a person in the test group, with a free Mac, gets the same
    // Maya over FaceTime audio instead. Null (the answer whenever FACETIME_ENABLED
    // is off, the admin switch is off, or anything is unsure) = call as usual.
    const facetimeLine = await pickFacetimeLine(phoneNumber);
    if (facetimeLine) {
      try {
        let ftPriorContext = "";
        try {
          ftPriorContext = await buildPriorContext(phoneNumber);
        } catch (err) {
          console.error("[cb-debug] buildPriorContext failed (non-fatal):", err.message);
        }
        return await queueFacetimeCall({
          line: facetimeLine,
          phone: phoneNumber,
          person,
          metadata,
          assistantOverrides: buildAssistantOverrides(person, researchSummary, property, promptConfig, ftPriorContext, listingsContext),
          release: dial.release,
        });
      } catch (err) {
        console.error("[facetime] could not queue the FaceTime call, calling normally:", err.message);
      }
    }

    // Caller-ID rotation: pick the least-used-today number from the pool and
    // record the use. Returns null only when every pool number has hit its
    // daily cap — in that case we skip the dial to protect number reputation.
    const phoneNumberId = await pickCallerNumberId();
    if (!phoneNumberId) {
      await dial.release(); // not dialed — doesn't count as today's call
      console.warn(`⏭️  Call skipped (all caller numbers hit daily cap): ${person.fullName} → ${maskPhone(phoneNumber)}`);
      return { success: false, phone: phoneNumber, error: "daily call cap reached on all caller numbers" };
    }

    // Pull prior-call memory for this number. Non-fatal — a lookup failure must
    // never block the call; we just dial without memory.
    let priorContext = "";
    try {
      priorContext = await buildPriorContext(phoneNumber);
    } catch (err) {
      console.error("[cb-debug] buildPriorContext failed (non-fatal):", err.message);
    }

    const assistantOverrides = buildAssistantOverrides(person, researchSummary, property, promptConfig, priorContext, listingsContext);

    console.log("[cb-debug] dispatchCall payload", JSON.stringify({
      phoneNumberId,
      metadataKeys: Object.keys(metadata || {}),
      toolsAttached: !!(assistantOverrides.model && assistantOverrides.model.tools),
      toolNames: (assistantOverrides.model?.tools || []).map((t) => t.function?.name),
      toolServerUrl: assistantOverrides.model?.tools?.[0]?.server?.url || null,
      priorContextChars: priorContext.length,
      listingsContextChars: listingsContext.length,
      voiceOverridden: !!assistantOverrides.voice,
      smartEndpointing: SMART_ENDPOINTING_PROVIDER,
    }));

    const response = await axios.post(
      "https://api.vapi.ai/call",
      {
        assistantId: VAPI_ASSISTANT_ID,
        phoneNumberId,
        metadata,
        customer: { number: phoneNumber, name: person.fullName },
        assistantOverrides,
      },
      { headers: { Authorization: `Bearer ${VAPI_API_KEY}`, "Content-Type": "application/json" } }
    );

    console.log(`✅ Call dispatched: ${person.fullName} → ${maskPhone(phoneNumber)} | from ${phoneNumberId} | Call ID: ${response.data.id}`);
    return { success: true, callId: response.data.id, phone: phoneNumber };
  } catch (err) {
    await dial.release(); // VAPI never placed the call
    const reason =
      err.response?.data?.message ||
      (Array.isArray(err.response?.data?.error) ? err.response.data.error.join(", ") : err.response?.data?.error) ||
      err.message;
    console.error(`❌ Call failed: ${person.fullName} → ${maskPhone(phoneNumber)}:`, err.response?.data || err.message);
    // Vapi refusing the number itself ("customer.number must be a valid phone number …") is a bad number too.
    const badNumber = err.response?.status === 400 && /customer\.number/i.test(String(reason));
    return { success: false, phone: phoneNumber, error: String(reason), ...(badNumber ? { badNumber: true, badNumberReason: "not-a-real-number" } : {}) };
  }
};

const getCall = async (callId) => {
  // FaceTime test: an "ft_" id is a FaceTime job. It answers in Vapi's shape, or
  // points at the real Vapi call once Maya is on one (answered, or phone fallback).
  if (isFacetimeCallId(callId)) {
    const ft = await getFacetimeCall(callId);
    if (!ft.vapiCallId) return ft;
    callId = ft.vapiCallId;
  }
  const { data } = await axios.get(`https://api.vapi.ai/call/${callId}`, {
    headers: { Authorization: `Bearer ${VAPI_API_KEY}` },
  });
  return data;
};

module.exports = { parsePhones, dispatchCall, PROPERTY, getCall, buildAssistantOverrides };
