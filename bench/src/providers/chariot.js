"use strict";

// Chariot-1-ASR realtime (high_accuracy and balanced modes).
const { openSocket, settle, closed } = require("../session");

module.exports = {
  rates: [8000, 16000],
  requires: ["CHARIOT_API_KEY"],
  create({ spec, config, env, rate, rec }) {
    let socket;
    let fatal;
    let partial = "";
    let segment = 0;
    let done = false;
    return {
      async open() {
        const url = new URL("wss://api.chariot.in/v1/asr/ws");
        const params = {
          audio_format: `pcm_${rate}`,
          language: spec.options.language,
          mode: spec.options.mode,
          style: spec.options.style,
          commit_strategy: "vad",
          silence_duration_ms: String(config.stream.endpointingMs),
        };
        for (const [key, value] of Object.entries(params)) url.searchParams.set(key, value);
        let ready;
        let failed;
        const started = new Promise((resolve, reject) => { ready = resolve; failed = reject; });
        started.catch(() => {}); // handled where it is awaited; avoids a crash if the socket fails first
        socket = await openSocket(url.toString(), {
          headers: { "chariotai-api-key": env.CHARIOT_API_KEY }, recorder: rec, timeoutMs: config.stream.connectTimeoutMs,
          onMessage(message) {
            const type = message?.type;
            if (type === "session.started") ready();
            else if (type === "transcript.delta") {
              partial += message.text || "";
              rec.partial(partial, `c${segment}`);
            } else if (type === "transcript.committed") {
              rec.final(message.text, `c${segment++}`);
              partial = "";
            } else if (type === "transcript.done") {
              if (message.text?.trim()) rec.final(message.text, `c${segment++}`);
              partial = "";
              done = true;
            } else if (type === "error" && message.code) {
              fatal = `${message.code}: ${message.message}`;
              failed(new Error(`Chariot ${fatal}`));
            }
          },
          onClose(code, reason) { failed(new Error(`Chariot closed during setup (${code} ${reason}).`)); },
        });
        const timer = setTimeout(() => failed(new Error("Chariot session did not start.")), config.stream.connectTimeoutMs);
        try {
          await started;
        } finally {
          clearTimeout(timer);
        }
      },
      send(bytes) {
        if (fatal) throw new Error(fatal);
        socket.send(bytes);
      },
      async finish() {
        socket.send(JSON.stringify({ type: "input.done" }));
        return settle({ condition: () => done || closed(socket), recorder: rec, quietMs: config.stream.drainTimeoutMs, deadlineMs: config.stream.drainTimeoutMs });
      },
      backlogMs: (chunkMs) => socket?.backlogMs?.(chunkMs) ?? null,
      close() {
        socket?.terminate();
      },
    };
  },
};
