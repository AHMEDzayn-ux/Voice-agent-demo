"use strict";

// Google Gemini Live transcription (gemini-transcribe-live-1), through public/live-wire.js.
const wire = require("../../../public/live-wire.js");
const { openSocket, settle, closed } = require("../session");

function setupFor(model, languageCodes) {
  return {
    model: `models/${model}`,
    generationConfig: { responseModalities: ["TEXT"] },
    inputAudioTranscription: { languageCodes },
  };
}

async function connect({ spec, config, env, rec }, languageCodes) {
  const setup = setupFor(spec.model, languageCodes);
  const { url, setup: setupMessage } = wire.connection("gemini", null, setup, { apiKey: env.GOOGLE_API_KEY || env.GEMINI_API_KEY });
  let ready;
  let failed;
  const settled = new Promise((resolve, reject) => { ready = resolve; failed = reject; });
  settled.catch(() => {}); // handled where it is awaited; avoids a crash if the socket fails first
  const socket = await openSocket(url.toString(), {
    recorder: rec, timeoutMs: config.stream.connectTimeoutMs,
    onMessage(message) {
      if (message && typeof message === "object" && "setupComplete" in message) ready();
      for (const [, text, final] of wire.transcripts("gemini", message || {}, 0)) {
        if (final) rec.final(text);
        else rec.partial(text);
      }
    },
    onClose(code, reason) { failed(new Error(`Gemini closed during setup (${code} ${reason}).`)); },
  });
  socket.send(setupMessage);
  const timer = setTimeout(() => failed(new Error("Gemini setup timed out.")), config.stream.connectTimeoutMs);
  try {
    await settled;
  } finally {
    clearTimeout(timer);
  }
  return socket;
}

module.exports = {
  rates: [8000, 16000],
  requires: [["GOOGLE_API_KEY", "GEMINI_API_KEY"]],
  create(ctx) {
    const { spec, config, rate, rec } = ctx;
    let socket;
    return {
      async open() {
        const attempts = [spec.options.languageCodes, spec.options.fallbackLanguageCodes].filter(Boolean);
        let lastError;
        for (const codes of attempts) {
          try {
            socket = await connect(ctx, codes);
            rec.meta.languageCodes = codes;
            return;
          } catch (error) {
            lastError = error;
          }
        }
        throw lastError;
      },
      send(bytes) {
        socket.send(wire.audioPacket("gemini", bytes, rate));
      },
      async finish() {
        socket.send(wire.endPacket("gemini"));
        // Gemini keeps the session open after the stream ends; wait for the results to stop.
        const reason = await settle({ condition: () => closed(socket), recorder: rec, quietMs: 3000, deadlineMs: config.stream.drainTimeoutMs });
        socket.close();
        return reason;
      },
      backlogMs: (chunkMs) => socket?.backlogMs?.(chunkMs) ?? null,
      close() {
        socket?.terminate();
      },
    };
  },
};
