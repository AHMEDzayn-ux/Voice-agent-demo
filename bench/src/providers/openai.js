"use strict";

// OpenAI realtime transcription (gpt-live-transcribe, gpt-transcribe) and the Azure MAI model,
// which uses the same Realtime protocol. Both models need the client to commit each turn, so this
// adapter uses the site's client-side pause detector and turn ordering from public/live-wire.js.
const wire = require("../../../public/live-wire.js");
const { openSocket, settle, closed } = require("../session");

function sessionUpdate(model, transcription) {
  return {
    type: "session.update",
    session: {
      type: "transcription",
      audio: {
        input: {
          format: { type: "audio/pcm", rate: 24000 },
          transcription: { model, ...transcription },
          turn_detection: null,
          noise_reduction: null,
        },
      },
    },
  };
}

function realtimeAdapter({ url, headers, update, label }) {
  return ({ config, rec }) => {
    let socket;
    let input;
    let reader;
    const committed = new Set();
    const completed = new Set();
    const intermediate = new Map();
    let fatal;
    return {
      async open() {
        input = wire.openaiInput();
        reader = wire.openaiTranscript();
        let ready;
        let failed;
        const settled = new Promise((resolve, reject) => { ready = resolve; failed = reject; });
        settled.catch(() => {}); // handled where it is awaited; avoids a crash if the socket fails first
        socket = await openSocket(url(), {
          headers: headers(), recorder: rec, timeoutMs: config.stream.connectTimeoutMs,
          onMessage(message) {
            if (!message || typeof message !== "object") return;
            if (message.type === "session.updated") ready();
            if (message.type === "error") {
              fatal = message.error?.message || message.error?.code || "session error";
              failed(new Error(`${label}: ${fatal}`));
            }
            if (message.type === "input_audio_buffer.committed" && message.item_id) {
              committed.add(message.item_id);
              rec.reserve(message.item_id);
            }
            // MAI sends a provisional suffix that replaces the previous one.
            if (message.type === "conversation.item.input_audio_transcription.intermediate") {
              const done = reader.text();
              intermediate.set(message.item_id, message.intermediate || "");
              rec.partial(`${done.interim} ${message.intermediate || ""}`.trim(), message.item_id);
              return;
            }
            for (const [, text, final] of reader.read(message, 0)) {
              if (final) {
                completed.add(message.item_id);
                rec.final(text, message.item_id);
              } else rec.partial(text, message.item_id);
            }
          },
          onClose(code, reason) { failed(new Error(`${label} closed during setup (${code} ${reason}).`)); },
        });
        socket.send(JSON.stringify(update()));
        const timer = setTimeout(() => failed(new Error(`${label} setup timed out.`)), config.stream.connectTimeoutMs);
        try {
          await settled;
        } finally {
          clearTimeout(timer);
        }
      },
      send(bytes) {
        if (fatal) throw new Error(fatal);
        const samples = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength);
        for (const packet of input.append(samples)) socket.send(packet);
      },
      async finish() {
        for (const packet of input.finish()) socket.send(packet);
        const reason = await settle({
          condition: () => closed(socket) || (committed.size > 0 && [...committed].every((id) => completed.has(id))),
          recorder: rec, quietMs: config.stream.drainTimeoutMs, deadlineMs: config.stream.drainTimeoutMs,
        });
        socket.close();
        return reason;
      },
      backlogMs: (chunkMs) => socket?.backlogMs?.(chunkMs) ?? null,
      close() {
        socket?.terminate();
      },
    };
  };
}

module.exports = {
  // openaiInput() expects 16 kHz input and resamples it to the 24 kHz these models require.
  rates: [16000],
  requires: ["OPENAI_API_KEY"],
  realtimeAdapter,
  sessionUpdate,
  create(ctx) {
    const { spec, config, env } = ctx;
    const transcription = {};
    if (spec.options.languages) transcription.languages = spec.options.languages;
    if (spec.options.language) transcription.language = spec.options.language;
    if (config.codemixPrompt) transcription.prompt = config.codemixPrompt;
    return realtimeAdapter({
      label: "OpenAI",
      url: () => "wss://api.openai.com/v1/realtime?intent=transcription",
      headers: () => ({ Authorization: `Bearer ${env.OPENAI_API_KEY}` }),
      update: () => sessionUpdate(spec.model, transcription),
    })(ctx);
  },
};
