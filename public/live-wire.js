"use strict";

((root, factory) => {
  const wire = factory();
  if (typeof module === "object" && module.exports) module.exports = wire;
  else root.LiveWire = wire;
})(globalThis, () => {
  // `apiKey` lets a server-side client (the benchmark runner) authenticate with a key instead of a
  // short-lived browser token. The defaults keep the browser behaviour unchanged.
  function connection(provider, token, setup, { language = "si", endpointing = 400, sampleRate = 16000, apiKey } = {}) {
    if (provider === "deepgram") {
      const url = new URL("wss://api.deepgram.com/v1/listen");
      for (const [key, value] of Object.entries({
        model: "nova-3", language, encoding: "linear16", sample_rate: sampleRate,
        channels: 1, interim_results: true, endpointing, punctuate: true,
      })) url.searchParams.set(key, value);
      return { url, protocols: apiKey ? ["token", apiKey] : ["bearer", token] };
    }
    if (provider === "elevenlabs-v3" || provider === "elevenlabs-v2") {
      // `token` is a single-use realtime_scribe token minted by the server.
      const url = new URL("wss://api.elevenlabs.io/v1/speech-to-text/realtime");
      for (const [key, value] of Object.entries({
        token, model_id: provider === "elevenlabs-v3" ? "scribe_v3_live" : "scribe_v2_realtime",
        audio_format: `pcm_${sampleRate}`, language_code: language, commit_strategy: "vad",
        vad_silence_threshold_secs: String(endpointing / 1000),
        ...(provider === "elevenlabs-v3" ? { multilang_mode: "true" } : {}),
      })) url.searchParams.set(key, value);
      return { url, protocols: [], ready: (message) => message.message_type === "session_started" };
    }
    if (provider === "gladia") {
      // `token` is the session URL from Gladia's /v2/live call; it carries its own temporary token.
      return { url: new URL(token), protocols: [] };
    }
    if (provider === "openai" || provider === "openai-transcribe") {
      return {
        url: new URL("wss://api.openai.com/v1/realtime?intent=transcription"),
        protocols: ["realtime", `openai-insecure-api-key.${token}`],
        setup: JSON.stringify({ type: "session.update", session: setup }),
      };
    }
    const service = "wss://generativelanguage.googleapis.com/ws/google.ai.generativelanguage.v1beta.GenerativeService";
    const url = new URL(apiKey ? `${service}.BidiGenerateContent` : `${service}.BidiGenerateContentConstrained`);
    url.searchParams.set(apiKey ? "key" : "access_token", apiKey || token);
    return { url, protocols: [], setup: JSON.stringify({ setup }) };
  }

  function encode(bytes) {
    const data = new Uint8Array(bytes);
    let raw = "";
    for (let offset = 0; offset < data.length; offset += 16384) {
      raw += String.fromCharCode(...data.subarray(offset, offset + 16384));
    }
    return btoa(raw);
  }

  function audioPacket(provider, bytes, sampleRate = 16000) {
    if (provider === "deepgram" || provider === "gladia") return bytes;
    const data = encode(bytes);
    if (provider.startsWith("elevenlabs")) {
      return JSON.stringify({ message_type: "input_audio_chunk", audio_base_64: data, commit: false, sample_rate: sampleRate });
    }
    return JSON.stringify({ realtimeInput: { audio: { data, mimeType: `audio/pcm;rate=${sampleRate}` } } });
  }

  function endPacket(provider, sampleRate = 16000) {
    if (provider === "deepgram") return JSON.stringify({ type: "CloseStream" });
    if (provider === "gladia") return JSON.stringify({ type: "stop_recording" });
    // An empty chunk with commit=true finalizes the pending ElevenLabs segment.
    if (provider.startsWith("elevenlabs")) {
      return JSON.stringify({ message_type: "input_audio_chunk", audio_base_64: "", commit: true, sample_rate: sampleRate });
    }
    return JSON.stringify({ realtimeInput: { audioStreamEnd: true } });
  }

  // Sent while a connected stream waits for the others, so idle-timeouts do not close it.
  function keepAlivePacket(provider, sampleRate = 16000) {
    if (provider === "deepgram") return JSON.stringify({ type: "KeepAlive" });
    if (provider.startsWith("elevenlabs")) return audioPacket(provider, new Int16Array(sampleRate / 10).buffer, sampleRate);
    return null;
  }

  // A provider error message, or null. Covers the providers whose errors arrive as normal messages.
  function providerError(provider, message) {
    if (provider.startsWith("elevenlabs") && /error|exceeded|limited|overflow|exhausted|unaccepted|insufficient/.test(message.message_type || "")) {
      return message.message_type;
    }
    if (provider === "gladia" && message.type === "error") return "Gladia error";
    return null;
  }

  function transcripts(provider, message, elapsed) {
    if (provider === "deepgram" && message.type === "Results") {
      const text = message.channel?.alternatives?.[0]?.transcript;
      return text?.trim() || message.is_final ? [[elapsed, text || "", Boolean(message.is_final)]] : [];
    }
    if (provider.startsWith("elevenlabs")) {
      const final = message.message_type === "committed_transcript";
      if (!final && message.message_type !== "partial_transcript") return [];
      return message.text?.trim() || final ? [[elapsed, message.text || "", final]] : [];
    }
    if (provider === "gladia" && message.type === "transcript" && message.data) {
      const text = message.data.utterance?.text || "";
      return text.trim() || message.data.is_final ? [[elapsed, text, Boolean(message.data.is_final)]] : [];
    }
    if (provider === "gemini" || provider === "gemini-4-live" || provider === "gemini-transcribe") {
      const content = message.serverContent || {};
      return ["interimInputTranscription", "inputTranscription"].flatMap((key) => {
        const text = content[key]?.text;
        return text?.trim() ? [[elapsed, text, key === "inputTranscription"]] : [];
      });
    }
    return [];
  }

  function openaiInput() {
    let phase = 0;
    let previous;
    let noiseFloor;
    let pending = 0;
    let quietSamples = 0;
    let heardSpeech = false;

    function appendPacket(samples) {
      // Preserve the interpolation phase between 16 kHz frames, including short tails.
      const output = new Int16Array(Math.floor((samples.length * 3 + phase) / 2));
      let index = 0;
      for (const sample of samples) {
        previous ??= sample;
        phase += 3;
        while (phase >= 2) {
          phase -= 2;
          output[index++] = Math.round((sample * (3 - phase) + previous * phase) / 3);
        }
        previous = sample;
      }
      return JSON.stringify({ type: "input_audio_buffer.append", audio: encode(output.buffer) });
    }

    function commit() {
      pending = quietSamples = 0;
      heardSpeech = false;
      return JSON.stringify({ type: "input_audio_buffer.commit" });
    }

    return {
      append(bytes) {
        const samples = new Int16Array(bytes);
        let power = 0;
        for (const sample of samples) power += sample * sample;
        const rms = Math.sqrt(power / samples.length) / 32768;
        noiseFloor = Math.max(0.002, Math.min(rms, noiseFloor === undefined ? 0.025 : noiseFloor * 1.005));
        const quiet = rms < Math.max(0.01, 2 * noiseFloor);
        quietSamples = quiet ? quietSamples + samples.length : 0;
        heardSpeech ||= !quiet;
        pending += samples.length;
        const packets = [appendPacket(samples)];
        // Commit on a 400 ms pause or after 10 s of continuous audio.
        if ((heardSpeech && quietSamples >= 6400) || pending >= 160000) packets.push(commit());
        return packets;
      },
      finish() {
        if (!pending) return [];
        // Very short buffered tails need at least 100 ms to commit.
        const packets = pending < 1600 ? [appendPacket(new Int16Array(1600 - pending))] : [];
        packets.push(commit());
        return packets;
      },
    };
  }

  function openaiTranscript() {
    const items = new Map();
    const committed = new Set();
    const ordered = () => [...new Set([...committed, ...items.keys()])];
    return {
      read(message, elapsed) {
        const id = message.item_id;
        if (!id) return [];
        if (message.type === "input_audio_buffer.committed") {
          committed.add(id);
          return [];
        }
        const item = items.get(id);
        if (item?.final) return [];
        if (message.type === "conversation.item.input_audio_transcription.delta" && typeof message.delta === "string") {
          const text = (item?.text || "") + message.delta;
          items.set(id, { text, final: false });
          return text.trim() ? [[elapsed, text, false]] : [];
        }
        if (message.type === "conversation.item.input_audio_transcription.completed" && typeof message.transcript === "string") {
          items.set(id, { text: message.transcript, final: true });
          return [[elapsed, message.transcript, true]];
        }
        if (message.type === "conversation.item.input_audio_transcription.failed") {
          items.delete(id);
          return [[elapsed, "", true]];
        }
        return [];
      },
      text() {
        const raw = [];
        const interim = [];
        for (const id of ordered()) {
          const item = items.get(id);
          if (item?.text.trim()) (item.final ? raw : interim).push(item.text.trim());
        }
        return { raw: raw.join(" "), interim: interim.join(" ") };
      },
      finalIds() {
        // Completion events may arrive out of order across turns.
        return ordered().filter((id) => items.get(id)?.final);
      },
    };
  }

  return { connection, audioPacket, endPacket, keepAlivePacket, providerError, transcripts, openaiInput, openaiTranscript, encode };
});
