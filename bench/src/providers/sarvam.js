"use strict";

// Sarvam AI realtime streaming STT (saaras:v4, saaras:v3-realtime).
const { openSocket, settle, closed } = require("../session");

module.exports = {
  rates: [8000, 16000],
  requires: ["SARVAM_API_KEY"],
  create({ spec, config, env, rate, rec }) {
    let socket;
    let fatal;
    let ended = false;
    return {
      async open() {
        const url = new URL("wss://api.sarvam.ai/speech-to-text-realtime/ws");
        const params = {
          language_code: spec.options.languageCode,
          model: spec.model,
          mode: spec.options.mode,
          endpointing: "vad",
          silence_duration_ms: String(config.stream.endpointingMs),
          encoding: "linear16",
          sample_rate: String(rate),
        };
        for (const [key, value] of Object.entries(params)) url.searchParams.set(key, value);
        let ready;
        let failed;
        const begun = new Promise((resolve, reject) => { ready = resolve; failed = reject; });
        begun.catch(() => {}); // handled where it is awaited; avoids a crash if the socket fails first
        socket = await openSocket(url.toString(), {
          headers: { "api-subscription-key": env.SARVAM_API_KEY }, recorder: rec, timeoutMs: config.stream.connectTimeoutMs,
          onMessage(message) {
            const event = message?.event;
            if (event === "session.begin") ready();
            else if (event === "transcript.partial") rec.partial(message.text, `u${message.utterance_idx}`);
            else if (event === "transcript.final") rec.final(message.text, `u${message.utterance_idx}`);
            else if (event === "error" && message.is_fatal !== false) {
              fatal = `${message.code}: ${message.message}`;
              failed(new Error(`Sarvam ${fatal}`));
            } else if (event === "session.end") ended = true;
          },
          onClose(code, reason) { failed(new Error(`Sarvam closed during setup (${code} ${reason}).`)); },
        });
        const timer = setTimeout(() => failed(new Error("Sarvam session did not begin.")), config.stream.connectTimeoutMs);
        try {
          await begun;
        } finally {
          clearTimeout(timer);
        }
      },
      send(bytes) {
        if (fatal) throw new Error(fatal);
        socket.send(JSON.stringify({ event: "audio_input", audio: bytes.toString("base64") }));
      },
      async finish() {
        socket.send(JSON.stringify({ event: "end" }));
        return settle({ condition: () => ended || closed(socket), recorder: rec, quietMs: config.stream.drainTimeoutMs, deadlineMs: config.stream.drainTimeoutMs });
      },
      backlogMs: (chunkMs) => socket?.backlogMs?.(chunkMs) ?? null,
      close() {
        socket?.terminate();
      },
    };
  },
};
