"use strict";

// ElevenLabs Scribe realtime (scribe_v3_live, scribe_v2_realtime).
const { openSocket, settle, closed } = require("../session");

const errorTypes = new Set(["error", "auth_error", "quota_exceeded", "commit_throttled", "unaccepted_terms", "rate_limited",
  "queue_overflow", "resource_exhausted", "session_time_limit_exceeded", "input_error", "invalid_request",
  "chunk_size_exceeded", "insufficient_audio_activity", "transcriber_error"]);

module.exports = {
  rates: [8000, 16000],
  requires: ["ELEVENLABS_API_KEY"],
  create({ spec, config, env, rate, rec }) {
    let socket;
    let fatal;
    let segment = 0;
    let lastCommitAfterEnd = false;
    let ended = false;
    return {
      async open() {
        const url = new URL("wss://api.elevenlabs.io/v1/speech-to-text/realtime");
        const params = {
          model_id: spec.model,
          audio_format: `pcm_${rate}`,
          language_code: spec.options.languageCode,
          commit_strategy: "vad",
          vad_silence_threshold_secs: String(config.stream.endpointingMs / 1000),
          ...(spec.options.multilang ? { multilang_mode: "true" } : {}),
        };
        for (const [key, value] of Object.entries(params)) url.searchParams.set(key, value);
        let ready;
        let failed;
        const started = new Promise((resolve, reject) => { ready = resolve; failed = reject; });
        started.catch(() => {}); // handled where it is awaited; avoids a crash if the socket fails first
        socket = await openSocket(url.toString(), {
          headers: { "xi-api-key": env.ELEVENLABS_API_KEY }, recorder: rec, timeoutMs: config.stream.connectTimeoutMs,
          onMessage(message) {
            const type = message?.message_type;
            if (type === "session_started") ready();
            else if (type === "partial_transcript") rec.partial(message.text, `s${segment}`);
            else if (type === "committed_transcript") {
              rec.final(message.text, `s${segment++}`);
              if (ended) lastCommitAfterEnd = true;
            } else if (errorTypes.has(type)) {
              fatal = `${type}: ${message.error || ""}`;
              failed(new Error(`ElevenLabs ${fatal}`));
            }
          },
          onClose(code, reason) { failed(new Error(`ElevenLabs closed during setup (${code} ${reason}).`)); },
        });
        const timer = setTimeout(() => failed(new Error("ElevenLabs session did not start.")), config.stream.connectTimeoutMs);
        try {
          await started;
        } finally {
          clearTimeout(timer);
        }
      },
      // ElevenLabs closes a session that receives nothing for 15 s, so send short silence while waiting.
      idle() {
        if (socket?.readyState === 1) socket.send(JSON.stringify({ message_type: "input_audio_chunk", audio_base_64: Buffer.alloc(rate / 10 * 2).toString("base64"), commit: false, sample_rate: rate }));
      },
      send(bytes) {
        if (fatal) throw new Error(fatal);
        socket.send(JSON.stringify({ message_type: "input_audio_chunk", audio_base_64: bytes.toString("base64"), commit: false, sample_rate: rate }));
      },
      async finish() {
        ended = true;
        // An empty chunk with commit=true finalizes whatever is still pending.
        socket.send(JSON.stringify({ message_type: "input_audio_chunk", audio_base_64: "", commit: true, sample_rate: rate }));
        const reason = await settle({ condition: () => lastCommitAfterEnd || closed(socket), recorder: rec, quietMs: 3000, deadlineMs: config.stream.drainTimeoutMs });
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
