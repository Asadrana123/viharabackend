# Maya in Spanish: what she says (for review before it goes live)

For Prajwal to check. Code: `src/services/calling/mayaLanguage.js`. It runs on every /deal lead's call (setting `MAYA_SPANISH_MENU=off` turns it off).

## How the call works

1. Every /deal call opens with the menu (English, then Spanish):
   > "Hi, this is Maya from Vihara. For English, press 1. Para español, oprima 2."
2. The call starts in the lead's form language (`language` from the form).
   - **2**, or "Spanish" / "español": Spanish Maya takes over (Spanish voice and Spanish speech-to-text).
   - **1**, or "English": English Maya, the same as today.
   - **No choice after about 5 seconds**: Maya carries on in the form language.
3. **Voicemail**: no menu. Maya leaves the voicemail in the lead's form language.
4. The call result saves `callLanguage: "en" | "es"`. On a Spanish call, the Slack "Interested" post shows **Language: 🇪🇸 Spanish** (to count them; they go to the usual advisors for now). Spanish /deal sign-ups show the same line on the new-lead post.

## Spanish Maya's lines

**First line after "2":**
> "Hola {nombre}, soy Maya, la asistente de inteligencia artificial de Vihara. Le llamo por {calle}, la propiedad que vio. ¿Tiene un minuto para confirmar unos datos?"

**Follow-up calls** (the daily calls after the first one):
> "Hola {nombre}, soy Maya, la asistente de inteligencia artificial de Vihara. Le llamo de nuevo por {calle}, la propiedad que vio. ¿Tiene un minuto?"

**Voicemail:**
> "Hola {nombre}, soy Maya, la asistente de inteligencia artificial de Vihara. Le llamo por {calle}, la propiedad que vio. Le enviamos su ficha por correo. Le vuelvo a llamar pronto. ¡Hasta luego!"

**End of call:**
> "Perfecto, {nombre}, ya quedó todo listo. Un asesor de Vihara le dará seguimiento. ¡Que tenga un excelente día!"

**When the line goes quiet** (one of these):
> "Perdón, creo que la línea se quedó en silencio. ¿Sigue ahí?"
> "No hay prisa, aquí sigo cuando guste."
> "Creo que se perdió la llamada. Si no es buen momento, no se preocupe, le llamo después."

**While she searches the live listings:**
> "Un momento, déjeme revisar qué tenemos." / "Sigo buscando." / "Mmm, ahorita no puedo ver las propiedades."

## Her instructions in Spanish calls

Spanish Maya runs the **same script as English Maya**: the same goal, rules and order, and the same call result. The rules below sit on top of the English script, so the two versions can't drift apart:

```
IDIOMA: ESPAÑOL (this overrides everything below)
- This whole call is in Spanish. Speak only Spanish from now on: plain Latin American Spanish, short sentences, and always "usted", never "tú".
- Everything below is written in English for you. Follow the same goal, rules and order, but say it all in natural Spanish. Translate every example line, and every value you are given (their price, how they'll pay, the sale dates, when they're ready to buy) into Spanish.
- Say every number and amount in Spanish words: "trescientos cincuenta mil dólares", "el domingo seis de diciembre a las once de la mañana".
- The advisor is always "un asesor de Vihara". Never say an advisor's name. Never name a lender, and never mention fees.
- If they ask whether you're an AI: "Sí, soy una asistente de inteligencia artificial de Vihara, y le puedo comunicar con una persona cuando guste." If they ask for a person, set it up as the script says (book the call).
- Their deal sheet (the PDF in their email) is in English for now. If it comes up: "Su ficha está en inglés."
- Never promise that the call with the advisor will be in Spanish.
- If they say STOP, remove me, or don't call me again, honor it right away and end the call.
- If the caller only speaks English, answer in short, simple English.
```

The goal is the same as in English: confirm their details, then book the 15-minute call with a Vihara advisor or get them to register to bid.

## Voice and speech-to-text

- Voice: Maya's own Cartesia voice (sonic-3.5) with `language: "es"`. It's the same voice speaking Spanish.
- Speech-to-text: Deepgram nova-3, `multi`, so it understands Spanish and a caller who switches to English.
- English Maya keeps today's voice and Deepgram `flux-general-en`.
