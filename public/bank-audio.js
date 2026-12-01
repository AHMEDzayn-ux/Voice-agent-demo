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

  function listenForSpeech(port, signal, onStart, onPacket) {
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
        let power = 0;
        const samples = new Int16Array(data);
        for (const sample of samples) power += sample * sample;
        const rms = Math.sqrt(power / samples.length) / 32768;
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
        quiet = voice ? 0 : quiet + 1;
        if (++frames >= 2250 || quiet >= 58) finish();
      };
    });
  }

  async function openRecognizer(provider, language, signal, onText, onError) {
    const sdk = provider === "azure" ? await azure.prepare() : null;
    const session = await post("/api/live-session", { provider, language }, signal);
    signal.throwIfAborted();
    if (provider === "azure") {
      return azure.connect(sdk, session.azureSession, {
        signal, onText, onError, locale: speechLocale[language], silenceMs: 850,
      });
    }
    const spec = wire.connection(provider, session.tokens?.[provider], session.geminiSetup, {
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
        if (provider === "gemini" && "setupComplete" in message) markReady();
        for (const [, text, final] of wire.transcripts(provider, message, 0)) {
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
        if (socket.readyState === WebSocket.OPEN) socket.send(wire.audioPacket(provider, packet));
      },
      async end() {
        ending = true;
        if (socket.readyState !== WebSocket.OPEN) return;
        socket.send(wire.endPacket(provider));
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

  async function playSample(context, audio, gain, client, signal, progress) {
    signal.throwIfAborted();
    const values = audio.recognition.getChannelData(0);
    const pcm = Int16Array.from(values, (value) => Math.round(Math.max(-1, Math.min(1, value)) * 32767));
    const playback = context.createBufferSource();
    playback.buffer = audio.recording;
    playback.connect(gain);
    const stop = () => playback.stop();
    const started = performance.now();
    playback.start();
    signal.addEventListener("abort", stop, { once: true });
    try {
      for (let offset = 0; offset < pcm.length; offset += 320) {
        signal.throwIfAborted();
        client.write(pcm.slice(offset, offset + 320).buffer);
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

  window.BankAudio = { post, bytes, openRecognizer, prepareSample, playSample, listenForSpeech, wait };
})();
