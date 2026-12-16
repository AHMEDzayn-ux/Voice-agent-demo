"use strict";

const geminiSetup = {
  model: "models/gemini-3.8-live",
  generationConfig: { responseModalities: ["AUDIO"] },
  systemInstruction: { parts: [{ text: [
    "Transcribe Sri Lankan Sinhala speech, including English words as spoken. Listen silently and preserve the caller's wording.",
    "For a clearly dictated account number, phone number, or code, write its spoken number groups as digits in order. Join them as one identifier, keeping leading zeros and any spoken letters.",
    'Examples: "බිංදු දෙකයි" gives 00. "බිංදුව, දෙක" gives 02. "එකසිය තිස් පහයි" gives 135. "තුන්සිය විසි දෙකයි" gives 322. "දෙකේම තුනයි" gives 222. "පහේ හතරයි" gives 5555.',
    "Use only the groups audible in the caller's speech. Preserve pauses and words around the identifier, keep spoken self-corrections, and leave unclear groups in words where possible.",
  ].join(" ") }] },
  inputAudioTranscription: { languageCodes: ["si"] },
  realtimeInputConfig: { automaticActivityDetection: { silenceDurationMs: 400 } },
};
const gemini4Setup = { ...geminiSetup, model: "models/gemini-4-live" };

const openaiSetup = {
  type: "transcription",
  audio: { input: {
    format: { type: "audio/pcm", rate: 24000 },
    noise_reduction: null,
    transcription: { model: "gpt-live-transcribe" },
    turn_detection: null,
  } },
};

const keyNames = { deepgram: "DEEPGRAM_API_KEY", gemini: "GOOGLE_API_KEY", openai: "OPENAI_API_KEY" };
const locales = { si: "si-LK", ta: "ta-IN", en: "en-US" };

// The benchmark's models, for live tests. Each one gives the browser a short-lived credential.
function benchmarkSetups(language) {
  return {
    geminiTranscribe: {
      model: "models/gemini-transcribe-live-1",
      generationConfig: { responseModalities: ["TEXT"] },
      inputAudioTranscription: { languageCodes: [language === "en" ? "en-US" : `${language}-LK`] },
    },
    openaiTranscribe: {
      type: "transcription",
      audio: { input: {
        format: { type: "audio/pcm", rate: 24000 },
        noise_reduction: null,
        transcription: { model: "gpt-transcribe", language },
        turn_detection: null,
      } },
    },
  };
}

async function elevenLabsToken(key) {
  const response = await fetch("https://api.elevenlabs.io/v1/single-use-token/realtime_scribe", {
    method: "POST", headers: { "xi-api-key": key }, signal: AbortSignal.timeout(10000),
  });
  if (!response.ok) throw new Error(`ElevenLabs token request returned HTTP ${response.status}.`);
  const { token } = await response.json();
  if (typeof token !== "string" || !token) throw new Error("ElevenLabs returned no usable token.");
  return token;
}

async function gladiaSession(key, language) {
  // A workspace on Gladia's US cluster needs GLADIA_API_URL=https://us.api.gladia.io.
  const base = (process.env.GLADIA_API_URL?.trim() || "https://api.gladia.io").replace(/\/+$/, "");
  const response = await fetch(`${base}/v2/live`, {
    method: "POST", headers: { "x-gladia-key": key, "Content-Type": "application/json" },
    body: JSON.stringify({
      encoding: "wav/pcm", sample_rate: 16000, bit_depth: 16, channels: 1, model: "solaria-1", endpointing: 0.4,
      language_config: { languages: [language], code_switching: true },
      messages_config: { receive_partial_transcripts: true, receive_final_transcripts: true },
    }),
    signal: AbortSignal.timeout(10000),
  });
  if (!response.ok) throw new Error(`Gladia session request returned HTTP ${response.status}.`);
  const { url } = await response.json();
  if (typeof url !== "string" || !/^wss:\/\/([\w-]+\.)*gladia\.io\//.test(url)) throw new Error("Gladia returned no usable session.");
  return url;
}

async function mintBenchmarkTokens(keys, language) {
  const setups = benchmarkSetups(language);
  const now = Date.now();
  const calls = {
    "gemini-transcribe": keys.gemini && (() => tokenRequest("Gemini", "https://generativelanguage.googleapis.com/v1beta/auth_tokens",
      { "x-goog-api-key": keys.gemini }, {
        uses: 1,
        expireTime: new Date(now + 180000).toISOString(),
        newSessionExpireTime: new Date(now + 30000).toISOString(),
        bidiGenerateContentSetup: setups.geminiTranscribe,
      }, "name")),
    "openai-transcribe": keys.openai && (() => tokenRequest("OpenAI", "https://api.openai.com/v1/realtime/client_secrets",
      { Authorization: `Bearer ${keys.openai}` }, {
        expires_after: { anchor: "created_at", seconds: 20 }, session: setups.openaiTranscribe,
      }, "value")),
    "elevenlabs-v3": keys.elevenlabs && (() => elevenLabsToken(keys.elevenlabs)),
    "elevenlabs-v2": keys.elevenlabs && (() => elevenLabsToken(keys.elevenlabs)),
    gladia: keys.gladia && (() => gladiaSession(keys.gladia, language)),
  };
  const names = Object.keys(calls).filter((name) => calls[name]);
  const results = await Promise.allSettled(names.map((name) => calls[name]()));
  const body = { tokens: {}, errors: {}, geminiTranscribeSetup: setups.geminiTranscribe, openaiTranscribeSetup: setups.openaiTranscribe };
  for (const [i, name] of names.entries()) {
    const result = results[i];
    if (result.status === "fulfilled") body.tokens[name] = result.value;
    else {
      const message = result.reason?.message ?? "";
      body.errors[name] = /^(Gemini|OpenAI|ElevenLabs|Gladia) (token|session) request returned HTTP \d+\.$|returned no usable (token|session)\.$/.test(message)
        ? message : "Could not reach the provider's token endpoint.";
    }
  }
  return body;
}

async function tokenRequest(provider, url, keyHeader, body, field) {
  const response = await fetch(url, {
    method: "POST",
    headers: { "Content-Type": "application/json", ...keyHeader },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(10000),
  });
  if (!response.ok) throw new Error(`${provider} token request returned HTTP ${response.status}.`);
  const value = (await response.json())[field];
  if (typeof value !== "string" || !value) throw new Error(`${provider} returned no usable token.`);
  return value;
}

async function mintTokens({ deepgram, gemini, openai }, liveSetup = geminiSetup, liveOpenaiSetup = openaiSetup) {
  const now = Date.now();
  const calls = [
    deepgram && tokenRequest("Deepgram", "https://api.deepgram.com/v1/auth/grant",
      { Authorization: `Token ${deepgram}` }, { ttl_seconds: 30 }, "access_token"),
    gemini && tokenRequest("Gemini", "https://generativelanguage.googleapis.com/v1beta/auth_tokens",
      { "x-goog-api-key": gemini }, {
        uses: 1,
        expireTime: new Date(now + 180000).toISOString(),
        newSessionExpireTime: new Date(now + 30000).toISOString(),
        bidiGenerateContentSetup: liveSetup,
      }, "name"),
    openai && tokenRequest("OpenAI", "https://api.openai.com/v1/realtime/client_secrets",
      { Authorization: `Bearer ${openai}` }, {
        expires_after: { anchor: "created_at", seconds: 20 }, session: liveOpenaiSetup,
      }, "value"),
  ];
  const results = await Promise.allSettled(calls);
  const body = { tokens: {}, errors: {} };
  for (const [i, name] of ["deepgram", "gemini", "openai"].entries()) {
    const result = results[i];
    if (result.status === "fulfilled") {
      if (result.value) body.tokens[name] = result.value;
      else body.errors[name] = `Set ${keyNames[name]} in Vercel to connect.`;
    } else {
      const message = result.reason?.message ?? "";
      body.errors[name] = /^(Deepgram|Gemini|OpenAI) (token request returned HTTP \d+|returned no usable token)\.$/.test(message)
        ? message : "Could not reach the provider's token endpoint.";
    }
  }
  return body;
}

async function mintAzureToken(key, region, locale = "si-LK") {
  try {
    const response = await fetch(`https://${region}.api.cognitive.microsoft.com/sts/v1.0/issueToken`, {
      method: "POST", headers: { "Ocp-Apim-Subscription-Key": key, "Content-Type": "application/x-www-form-urlencoded" },
      body: "", redirect: "error", signal: AbortSignal.timeout(7000),
    });
    if (!response.ok) return { error: `Azure token request returned HTTP ${response.status}. Check the Speech key and region.` };
    const token = (await response.text()).trim();
    return token ? { session: { token, region, locale } } : { error: "Azure returned an empty Speech token." };
  } catch {
    return { error: "Could not reach Azure's Speech token endpoint." };
  }
}

module.exports = async function liveSession(request, response) {
  response.setHeader("Cache-Control", "no-store");
  if (request.method !== "GET" && request.method !== "POST") {
    response.setHeader("Allow", "GET, POST");
    return response.status(405).json({ error: "Use GET or POST." });
  }
  if (request.headers?.["sec-fetch-site"] === "cross-site") {
    return response.status(403).json({ error: "Start the live test from the demo page." });
  }
  const keys = {
    deepgram: process.env.DEEPGRAM_API_KEY,
    gemini: process.env.GOOGLE_API_KEY || process.env.GEMINI_API_KEY,
    openai: process.env.OPENAI_API_KEY,
  };
  const groqEnabled = Boolean(process.env.GROQ_API_KEY?.trim());
  const azureKey = process.env.AZURE_SPEECH_KEY?.trim();
  const azureRegion = process.env.AZURE_SPEECH_REGION?.trim().toLowerCase();
  const azureConfigured = Boolean(azureKey && /^[a-z0-9]{2,32}$/.test(azureRegion || ""));
  const benchmarkKeys = {
    gemini: keys.gemini, openai: keys.openai,
    elevenlabs: process.env.ELEVENLABS_API_KEY?.trim(), gladia: process.env.GLADIA_API_KEY?.trim(),
  };
  const providers = Object.keys(keys).filter((name) => keys[name]);
  if (azureConfigured) providers.push("azure");
  if (keys.gemini) providers.push("gemini-transcribe");
  if (keys.openai) providers.push("openai-transcribe");
  if (benchmarkKeys.elevenlabs) providers.push("elevenlabs-v3", "elevenlabs-v2");
  if (benchmarkKeys.gladia) providers.push("gladia");
  if (groqEnabled) providers.push("groq");
  if (request.method === "GET") {
    if (keys.gemini) providers.push("gemini-4-live");
    return response.status(200).json({ providers });
  }
  const requested = request.body?.provider;
  const selected = requested === "gemini-4-live" ? "gemini" : requested;
  if (selected !== undefined && (!["azure", "gemini", "deepgram"].includes(selected) ||
    !["si", "ta", "en"].includes(request.body?.language))) {
    return response.status(400).json({ error: "Choose a supported recognizer and language." });
  }
  if (selected && !providers.includes(selected)) return response.status(503).json({ error: "That recognizer is not configured on this deployment." });
  const language = ["si", "ta", "en"].includes(request.body?.language) ? request.body.language : "si";
  const locale = { si: "si", ta: "ta-IN", en: "en-US" }[language];
  // A full live test in another language uses a plain verbatim instruction instead of the Sinhala dictation prompt.
  const liveSetup = selected === "gemini" || (!selected && language !== "si") ? {
    ...(requested === "gemini-4-live" ? gemini4Setup : geminiSetup),
    systemInstruction: { parts: [{ text: "Transcribe the caller's speech verbatim, including code-switching, dictated digits, leading zeros, and spoken self-corrections. Do not answer the caller." }] },
    inputAudioTranscription: { languageCodes: [locale] },
    realtimeInputConfig: { automaticActivityDetection: { silenceDurationMs: 850 } },
  } : geminiSetup;
  if (!providers.length && !azureKey) {
    return response.status(503).json({ error: "Configure a provider API key in Vercel to start live tests." });
  }
  const compareGemini4 = !selected && request.body?.compareGemini4 === true && Boolean(keys.gemini);
  const gemini4LiveSetup = language === "si" ? gemini4Setup : { ...liveSetup, model: gemini4Setup.model };
  // Without a hint, GPT Live Transcribe can drift into other Indic scripts on Tamil speech.
  const liveOpenaiSetup = language === "si" ? openaiSetup : { ...openaiSetup, audio: { input: {
    ...openaiSetup.audio.input, transcription: { ...openaiSetup.audio.input.transcription, languages: [language] },
  } } };
  const [result, azure, comparison, benchmark] = await Promise.all([
    mintTokens(selected ? { [selected]: keys[selected] } : keys, liveSetup, liveOpenaiSetup),
    azureConfigured && (!selected || selected === "azure") ? mintAzureToken(azureKey, azureRegion, locales[language]) : undefined,
    compareGemini4 ? mintTokens({ gemini: keys.gemini }, gemini4LiveSetup) : undefined,
    !selected && request.body?.benchmarkModels === true ? mintBenchmarkTokens(benchmarkKeys, language) : undefined,
  ]);
  if (benchmark) {
    Object.assign(result.tokens, benchmark.tokens);
    Object.assign(result.errors, benchmark.errors);
  }
  if (comparison?.tokens.gemini) result.tokens["gemini-4-live"] = comparison.tokens.gemini;
  if (comparison?.errors.gemini) result.errors["gemini-4-live"] = comparison.errors.gemini;
  if (azureKey && (!selected || selected === "azure") && !azure?.session) {
    result.errors.azure = azure?.error || "Set AZURE_SPEECH_KEY and AZURE_SPEECH_REGION in Vercel.";
  }
  const available = Object.keys(result.tokens).length || (!selected && groqEnabled) || azure?.session;
  return response.status(available ? 200 : providers.length ? 502 : 503).json({ ...result, geminiSetup: liveSetup,
    gemini4Setup: compareGemini4 ? gemini4LiveSetup : undefined, openaiSetup: liveOpenaiSetup,
    geminiTranscribeSetup: benchmark?.geminiTranscribeSetup, openaiTranscribeSetup: benchmark?.openaiTranscribeSetup, groqEnabled: !selected && groqEnabled, azureSession: azure?.session });
};
