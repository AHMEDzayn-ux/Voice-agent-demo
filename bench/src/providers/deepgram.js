"use strict";

// Deepgram nova-3, through the site's connection code in public/live-wire.js.
const wire = require("../../../public/live-wire.js");
const { openSocket, settle, closed } = require("../session");

module.exports = {
  rates: [8000, 16000],
  requires: ["DEEPGRAM_API_KEY"],
  create({ spec, config, env, rate, rec }) {
    let socket;
    let keepAlive;
    let streaming = false;
    return {
      async open() {
        const { url, protocols } = wire.connection("deepgram", null, null, {
          language: spec.options.language, endpointing: config.stream.endpointingMs, sampleRate: rate, apiKey: env.DEEPGRAM_API_KEY,
        });
        socket = await openSocket(url.toString(), {
          protocols, recorder: rec, timeoutMs: config.stream.connectTimeoutMs,
          onMessage(message) {
            if (message?.type !== "Results") return;
            const key = `${message.start}`;
            for (const [, text, final] of wire.transcripts("deepgram", message, 0)) {
              if (final) rec.final(text, key);
              else rec.partial(text, key);
            }
          },
        });
        // Deepgram closes an idle stream; keep it open while the other providers connect.
        keepAlive = setInterval(() => {
          if (!streaming && socket.readyState === 1) socket.send(JSON.stringify({ type: "KeepAlive" }));
        }, 3000);
      },
      send(bytes) {
        streaming = true;
        socket.send(wire.audioPacket("deepgram", bytes, rate));
      },
      async finish() {
        clearInterval(keepAlive);
        socket.send(wire.endPacket("deepgram"));
        return settle({ condition: () => closed(socket), recorder: rec, quietMs: config.stream.drainTimeoutMs, deadlineMs: config.stream.drainTimeoutMs });
      },
      backlogMs: (chunkMs) => socket?.backlogMs?.(chunkMs) ?? null,
      close() {
        clearInterval(keepAlive);
        socket?.terminate();
      },
    };
  },
};
