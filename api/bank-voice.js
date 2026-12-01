"use strict";

const voices = {
  si: { locale: "si-LK", voice: "si-LK-ThiliniNeural" },
  ta: { locale: "ta-LK", voice: "ta-LK-SaranyaNeural" },
  en: { locale: "en-GB", voice: "en-GB-SoniaNeural" },
};
const escapeXml = (text) => text.replace(/[<>&'"]/g, (character) =>
  ({ "<": "&lt;", ">": "&gt;", "&": "&amp;", "'": "&apos;", '"': "&quot;" })[character]);

async function azure(text, language, caller) {
  const key = process.env.AZURE_SPEECH_KEY?.trim();
  const region = process.env.AZURE_SPEECH_REGION?.trim().toLowerCase();
  if (!key || !/^[a-z0-9]{2,32}$/.test(region || "")) throw new Error("Azure TTS is not configured.");
  const { locale, voice } = voices[language];
  const speech = caller ? escapeXml(text).replaceAll("…", '<break time="900ms"/>') : escapeXml(text);
  const result = await fetch(`https://${region}.tts.speech.microsoft.com/cognitiveservices/v1`, {
    method: "POST", headers: { "Ocp-Apim-Subscription-Key": key, "Content-Type": "application/ssml+xml",
      "User-Agent": "BankingAgentDemo", "X-Microsoft-OutputFormat": "riff-24khz-16bit-mono-pcm" },
    body: `<speak version="1.0" xml:lang="${locale}"><voice name="${voice}">${speech}</voice></speak>`,
    signal: AbortSignal.timeout(13500),
  });
  if (!result.ok) throw new Error(`Azure TTS returned HTTP ${result.status}.`);
  return { audio: Buffer.from(await result.arrayBuffer()).toString("base64"), voice };
}

async function gemini(text, caller) {
  const key = process.env.GOOGLE_API_KEY || process.env.GEMINI_API_KEY;
  if (!key) throw new Error("Gemini TTS is not configured.");
  const model = "gemini-3.8-flash-lite-tts";
  const result = await fetch("https://generativelanguage.googleapis.com/v1beta/interactions", {
    method: "POST", headers: { "x-goog-api-key": key, "Content-Type": "application/json" },
    body: JSON.stringify({
      model, input: [{ type: "user_input", content: [{ type: "text",
        text: caller ? text.replaceAll("…", " <short pause> ") : text,
        annotations: [{ type: "speech_metadata", style: caller ? "Conversational caller speaking naturally with pauses." : "Clear, calm customer service voice. Read the given text verbatim." }] }] }],
      response_format: { type: "audio" }, generation_config: { speech_config: [{ voice: "Kore" }] },
    }),
    signal: AbortSignal.timeout(16000),
  });
  if (!result.ok) throw new Error(`Gemini TTS returned HTTP ${result.status}.`);
  const data = await result.json();
  const part = data.steps?.filter((step) => step.type === "model_output").flatMap((step) => step.content || [])
    .findLast((entry) => entry.type === "audio");
  if (!part?.data) throw new Error("Gemini TTS returned no audio.");
  return { audio: part.data, voice: `${model} · Kore` };
}

module.exports = async function bankVoice(request, response) {
  response.setHeader("Cache-Control", "no-store");
  if (request.method !== "POST") {
    response.setHeader("Allow", "POST");
    return response.status(405).json({ error: "Use POST." });
  }
  if (request.headers?.["sec-fetch-site"] === "cross-site") return response.status(403).json({ error: "Use the Banking agent page." });
  const { engine, language, text, caller = false } = request.body || {};
  if (!["azure", "gemini"].includes(engine) || !Object.hasOwn(voices, language) || typeof caller !== "boolean" ||
    typeof text !== "string" || !text.trim() || text.length > 650) {
    return response.status(400).json({ error: "Choose a voice and supply up to 650 characters of demo speech." });
  }
  try {
    const start = performance.now();
    const output = engine === "azure" ? await azure(text, language, caller) : await gemini(text, caller);
    if (Buffer.from(output.audio.slice(0, 24), "base64").toString("ascii", 0, 4) !== "RIFF") throw new Error("The voice provider did not return WAV audio.");
    return response.status(200).json({ ...output, ttsMs: Math.round(performance.now() - start) });
  } catch (error) {
    const known = /^(?:Azure|Gemini|The voice provider)/.test(error.message);
    return response.status(error.name === "TimeoutError" ? 504 : 502).json({
      error: known ? error.message : error.name === "TimeoutError" ? "Voice generation timed out." : "Could not reach the selected voice provider.",
    });
  }
};
