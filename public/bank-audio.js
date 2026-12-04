"use strict";

(() => {
  const { LiveWire: wire, LiveAzure: azure } = window;
  const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
  const speechLocale = { si: "si-LK", ta: "ta-IN", en: "en-GB" };
  const novaLanguage = { si: "si", ta: "ta", en: "en" };

  async function post(path, body, signal) {
    const response = await fetch(path, { method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body), signal });
    const output = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(output.error || output.errors?.[body.provider] || Object.values(output.errors || {}).find(Boolean) || "The demo service did not respond.");
    return output;
  }

  function bytes(audio) {
    return Uint8Array.from(atob(audio), (value) => value.charCodeAt(0));
  }

  async function playVoiceStream(context, body, signal, onPlayback) {
    const started = performance.now();
    const controller = new AbortController();
    const sources = new Set();
    const cancel = () => {
      for (const source of sources) source.stop();
    };
    signal.throwIfAborted();
    signal.addEventListener("abort", cancel, { once: true });
    try {
      const response = await fetch("/api/bank-voice", { method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ ...body, stream: true }),
        signal: AbortSignal.any([signal, controller.signal, AbortSignal.timeout(18000)]),
      });
      if (!response.ok) {
        const error = await response.json().catch(() => ({}));
        throw new Error(error.error || "Voice generation failed.");
      }
      if (!response.body || !response.headers.get("Content-Type")?.includes("application/x-ndjson")) {
        throw new Error("The voice provider did not return an audio stream.");
      }
      const reader = response.body.pipeThrough(new TextDecoderStream()).getReader();
      let pending = "";
      let complete = false;
      let voice;
      let spokenText;
      let lowByte;
      let scheduledUntil = 0;
      let lastPlayback;
      function enqueue(audio) {
        const packet = bytes(audio);
        const length = Math.floor((packet.length + (lowByte === undefined ? 0 : 1)) / 2);
        if (!length) { lowByte = packet[0] ?? lowByte; return; }
        const buffer = context.createBuffer(1, length, 24000);
        const samples = buffer.getChannelData(0);
        let offset = 0;
        for (let i = 0; i < length; i++) {
          const low = lowByte ?? packet[offset++];
          const sample = (packet[offset++] << 8) | low;
          samples[i] = (sample << 16 >> 16) / 32768;
          lowByte = undefined;
        }
        lowByte = packet[offset];
        const source = context.createBufferSource();
        source.buffer = buffer;
        source.connect(context.destination);
        const now = context.currentTime;
        // Queue a small lead before playback to absorb network jitter between chunks.
        const when = scheduledUntil < now + 0.02 ? now + 0.12 : scheduledUntil;
        const first = !lastPlayback;
        lastPlayback = new Promise((resolve) => {
          source.onended = () => { sources.delete(source); source.disconnect(); resolve(); };
        });
        source.start(when);
        sources.add(source);
        scheduledUntil = when + buffer.duration;
        if (first) onPlayback(voice, performance.now() - started + (when - now) * 1000);
      }
      while (!complete) {
        const { value, done } = await reader.read();
        if (done) break;
        const lines = (pending + value).split("\n");
        pending = lines.pop();
        for (const line of lines) {
          const message = JSON.parse(line);
          if (message.error) throw new Error(message.error);
          if (message.voice) voice = message.voice;
          if (message.audio) enqueue(message.audio);
          if (message.done) {
            complete = true;
            spokenText = message.spokenText;
          }
        }
      }
      if (!complete || !lastPlayback) throw new Error("The voice stream ended before returning a complete reply.");
      await lastPlayback;
      return spokenText;
    } finally {
      controller.abort();
      cancel();
      signal.removeEventListener("abort", cancel);
    }
  }

  function speechLevel(samples) {
    let power = 0;
    for (const sample of samples) power += sample * sample;
    return Math.sqrt(power / samples.length) / 32768;
  }

  function createListeningCues(context, signal) {
    const clips = [];
    for (const name of ["hmm", "mm-hm"]) {
      fetch(`assets/bank-listening-${name}.wav`, { signal })
        .then((response) => response.ok ? response.arrayBuffer() : undefined)
        .then(async (audio) => {
          if (audio && !signal.aborted) clips.push(await context.decodeAudioData(audio));
        })
        .catch(() => {});
    }

    let playback;
    let nextClip = 0;
    let lastCue = -Infinity;
    function stop() {
      if (playback) playback.stop();
      playback = undefined;
    }
    signal.addEventListener("abort", stop, { once: true });

    return {
      startTurn() {
        let voiced = 0;
        let quiet = 0;
        let count = 0;
        return (voice) => {
          if (voice) voiced++;
          quiet = voice ? 0 : quiet + 1;
          if (signal.aborted || !clips.length || playback || count >= 2 || context.currentTime - lastCue < 12) return;
          // Frames are 20 ms. Prefer a short pause, with a softer cue for uninterrupted speech.
          const shortPause = quiet >= 7 && quiet <= 18 && voiced >= 120;
          if (!shortPause && !(voice && voiced >= 250)) return;

          const source = context.createBufferSource();
          const gain = context.createGain();
          source.buffer = clips[nextClip++ % clips.length];
          gain.gain.value = shortPause ? 0.36 : 0.24;
          source.connect(gain).connect(context.destination);
          source.onended = () => {
            source.disconnect();
            gain.disconnect();
            if (playback === source) playback = undefined;
          };
          source.start();
          playback = source;
          lastCue = context.currentTime;
          count++;
          voiced = 0;
        };
      },
      stop,
    };
  }

  function listenForSpeech(port, signal, onStart, onPacket, onVoice) {
    return new Promise((resolve, reject) => {
      if (signal.aborted) return reject(signal.reason);
      const leadIn = [];
      let noise = 0.002;
      let voiced = 0;
      let quiet = 0;
      let speaking = false;
      let frames = 0;
      function finish() {
        port.onmessage = null;
        signal.removeEventListener("abort", finish);
        if (signal.aborted) reject(signal.reason);
        else resolve();
      }
      signal.addEventListener("abort", finish, { once: true });
      port.onmessage = ({ data }) => {
        if (!(data instanceof ArrayBuffer)) return;
        const rms = speechLevel(new Int16Array(data));
        const voice = rms > Math.max(0.008, noise * 3);
        if (!speaking) {
          leadIn.push(data);
          if (leadIn.length > 14) leadIn.shift();
          voiced = voice ? voiced + 1 : 0;
          if (!voice) noise = noise * 0.96 + rms * 0.04;
          if (voiced < 4) return;
          speaking = true;
          onStart();
          for (const packet of leadIn) onPacket(packet);
          return;
        }
        onPacket(data);
        onVoice?.(voice);
        quiet = voice ? 0 : quiet + 1;
        if (++frames >= 2250 || quiet >= 58) finish();
      };
    });
  }

  async function openRecognizer(provider, language, signal, onText, onError) {
    const transport = provider === "gemini-4-live" ? "gemini" : provider;
    const sdk = provider === "azure" ? await azure.prepare() : null;
    const session = await post("/api/live-session", { provider, language }, signal);
    signal.throwIfAborted();
    if (provider === "azure") {
      return azure.connect(sdk, session.azureSession, {
        signal, onText, onError, locale: speechLocale[language], silenceMs: 850,
      });
    }
    const spec = wire.connection(transport, session.tokens?.[transport], session.geminiSetup, {
      language: novaLanguage[language], endpointing: 850,
    });
    const socket = new WebSocket(spec.url, spec.protocols);
    socket.binaryType = "arraybuffer";
    let ready = false;
    let ending = false;
    let lastText = 0;
    let closeDrain;
    const drained = new Promise((resolve) => { closeDrain = resolve; });
    await new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        reject(new Error("The recognizer did not open in time."));
        socket.close();
      }, 8000);
      const markReady = () => { ready = true; clearTimeout(timer); resolve(); };
      signal.addEventListener("abort", () => socket.close(), { once: true });
      socket.addEventListener("open", () => {
        if (spec.setup) socket.send(spec.setup);
        else markReady();
      });
      socket.addEventListener("message", ({ data }) => {
        let message;
        try { message = JSON.parse(typeof data === "string" ? data : new TextDecoder().decode(data)); }
        catch { return; }
        if (transport === "gemini" && "setupComplete" in message) markReady();
        for (const [, text, final] of wire.transcripts(transport, message, 0)) {
          if (text.trim()) lastText = performance.now();
          onText(text, final);
        }
      });
      socket.addEventListener("close", () => {
        clearTimeout(timer);
        closeDrain();
        if (!ready) reject(new Error("The recognizer closed before receiving audio."));
        else if (!ending && !signal.aborted) onError("The recognizer disconnected during the turn.");
      });
      socket.addEventListener("error", () => {
        if (!ready) reject(new Error("Could not connect to the recognizer."));
      });
    });
    return {
      write(packet) {
        if (socket.readyState === WebSocket.OPEN) socket.send(wire.audioPacket(transport, packet));
      },
      async end() {
        ending = true;
        if (socket.readyState !== WebSocket.OPEN) return;
        socket.send(wire.endPacket(transport));
        if (provider === "deepgram") await Promise.race([drained, wait(5000)]);
        else {
          const start = performance.now();
          while (!signal.aborted && socket.readyState === WebSocket.OPEN &&
            performance.now() - start < 6500 && performance.now() - Math.max(start, lastText) < 2500) await wait(125);
        }
        socket.close();
      },
    };
  }

  async function prepareSample(context, source, signal) {
    const raw = source instanceof ArrayBuffer ? source
      : await fetch(source, { signal }).then((response) => {
        if (!response.ok) throw new Error("Could not load the sample recording.");
        return response.arrayBuffer();
      });
    const decoded = await context.decodeAudioData(raw);
    const offline = new OfflineAudioContext(1, Math.ceil(decoded.duration * 16000), 16000);
    const sound = offline.createBufferSource();
    sound.buffer = decoded;
    sound.connect(offline.destination);
    sound.start();
    return { recording: decoded, recognition: await offline.startRendering() };
  }

  async function playSample(context, audio, gain, client, signal, progress, onVoice) {
    signal.throwIfAborted();
    const values = audio.recognition.getChannelData(0);
    const pcm = Int16Array.from(values, (value) => Math.round(Math.max(-1, Math.min(1, value)) * 32767));
    const playback = context.createBufferSource();
    playback.buffer = audio.recording;
    playback.connect(gain);
    const stop = () => playback.stop();
    const started = performance.now();
    let noise = 0.002;
    playback.start();
    signal.addEventListener("abort", stop, { once: true });
    try {
      for (let offset = 0; offset < pcm.length; offset += 320) {
        signal.throwIfAborted();
        const frame = pcm.slice(offset, offset + 320);
        client.write(frame.buffer);
        if (onVoice) {
          const rms = speechLevel(frame);
          const voice = rms > Math.max(0.008, noise * 3);
          if (!voice) noise = noise * 0.96 + rms * 0.04;
          onVoice(voice);
        }
        if (offset % 3200 === 0) progress(offset / 16000, audio.recording.duration);
        const next = Math.min(offset + 320, pcm.length) / 16;
        const delay = next - (performance.now() - started);
        if (delay > 0) await wait(delay);
      }
      signal.throwIfAborted();
      progress(audio.recording.duration, audio.recording.duration);
    } finally {
      signal.removeEventListener("abort", stop);
      if (signal.aborted) playback.disconnect();
    }
  }

  window.BankAudio = { post, bytes, playVoiceStream, openRecognizer, prepareSample, playSample, listenForSpeech, createListeningCues, wait };
})();
