"use strict";

// Gladia live transcription v2 (solaria-1).
const { openSocket, settle, closed } = require("../session");

module.exports = {
  rates: [8000, 16000],
  requires: ["GLADIA_API_KEY"],
  create({ spec, config, env, rate, rec }) {
    let socket;
    let fatal;
    return {
      async open() {
        // A workspace on Gladia's US cluster needs GLADIA_API_URL=https://us.api.gladia.io.
        const base = (env.GLADIA_API_URL || "https://api.gladia.io").replace(/\/+$/, "");
        const response = await fetch(`${base}/v2/live`, {
          method: "POST",
          headers: { "x-gladia-key": env.GLADIA_API_KEY, "Content-Type": "application/json" },
          body: JSON.stringify({
            encoding: "wav/pcm", sample_rate: rate, bit_depth: 16, channels: 1, model: spec.model,
            endpointing: config.stream.endpointingMs / 1000,
            language_config: { languages: spec.options.languages, code_switching: Boolean(spec.options.codeSwitching) },
            messages_config: { receive_partial_transcripts: true, receive_final_transcripts: true },
          }),
          signal: AbortSignal.timeout(config.stream.connectTimeoutMs),
        });
        const session = await response.json().catch(() => ({}));
        rec.message("init", session);
        if (!response.ok || !session.url) throw new Error(`Gladia init returned HTTP ${response.status}: ${JSON.stringify(session).slice(0, 300)}`);
        socket = await openSocket(session.url, {
          recorder: rec, timeoutMs: config.stream.connectTimeoutMs,
          onMessage(message) {
            if (message?.type === "transcript" && message.data) {
              const { id, is_final: final, utterance } = message.data;
              if (final) rec.final(utterance?.text || "", id);
              else rec.partial(utterance?.text || "", id);
            } else if (message?.type === "error" || message?.error) {
              fatal = JSON.stringify(message).slice(0, 200);
            }
          },
        });
      },
      send(bytes) {
        if (fatal) throw new Error(`Gladia ${fatal}`);
        socket.send(bytes);
      },
      async finish() {
        socket.send(JSON.stringify({ type: "stop_recording" }));
        return settle({ condition: () => closed(socket), recorder: rec, quietMs: config.stream.drainTimeoutMs, deadlineMs: config.stream.drainTimeoutMs });
      },
      backlogMs: (chunkMs) => socket?.backlogMs?.(chunkMs) ?? null,
      close() {
        socket?.terminate();
      },
    };
  },
};
