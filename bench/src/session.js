"use strict";

const WebSocket = require("ws");

// Monotonic high-resolution clock on the runner, in milliseconds.
const origin = process.hrtime.bigint();
const now = () => Number(process.hrtime.bigint() - origin) / 1e6;

// Collects what one provider returned during one attempt.
// Times are milliseconds on the runner clock; the runner converts them to stream time.
class Recorder {
  constructor() {
    this.events = [];
    this.raw = [];
    this.finals = new Map();
    this.counter = 0;
    this.meta = {};
  }

  // Keeps finals in the order their audio was committed, even if results arrive out of order.
  reserve(key) {
    if (!this.finals.has(key)) this.finals.set(key, null);
  }

  partial(text, key) {
    if (typeof text === "string" && text.trim()) this.events.push({ t: now(), kind: "partial", text, key });
  }

  final(text, key = `auto-${this.counter++}`) {
    const value = typeof text === "string" ? text : "";
    this.events.push({ t: now(), kind: "final", text: value, key });
    // A later final for the same segment replaces the earlier one.
    this.finals.set(key, value);
  }

  message(direction, data) {
    this.raw.push({ t: now(), direction, data });
  }

  transcript() {
    return [...this.finals.values()].filter((text) => text && text.trim()).map((text) => text.trim()).join(" ");
  }
}

// Opens a WebSocket and resolves once it is open. Messages are parsed as JSON when possible.
// Compression is off: it adds per-message work and delay, and audio barely compresses.
function openSocket(url, { headers, protocols, onMessage, onClose, recorder, timeoutMs = 15000 } = {}) {
  return new Promise((resolve, reject) => {
    const socket = new WebSocket(url, protocols, { headers, handshakeTimeout: timeoutMs, perMessageDeflate: false });
    meter(socket);
    let opened = false;
    socket.on("open", () => {
      opened = true;
      resolve(socket);
    });
    socket.on("message", (data) => {
      // Some providers (Gemini) send JSON in binary frames, so always try to decode.
      const text = data.toString("utf8");
      let message;
      try { message = JSON.parse(text); } catch { message = /^[\x09\x0A\x0D\x20-\x7E -￿]*$/u.test(text) ? text : `<binary ${data.length} bytes>`; }
      recorder?.message("in", message);
      onMessage?.(message);
    });
    socket.on("unexpected-response", (request, response) => {
      let body = "";
      response.on("data", (chunk) => { body += chunk; });
      response.on("end", () => reject(new Error(`HTTP ${response.statusCode} on connect: ${body.slice(0, 300)}`)));
    });
    socket.on("error", (error) => {
      if (!opened) reject(error);
    });
    socket.on("close", (code, reason) => {
      recorder?.message("close", { code, reason: reason.toString() });
      onClose?.(code, reason.toString());
      if (!opened) reject(new Error(`Socket closed before opening (${code} ${reason}).`));
    });
  });
}

// Resolves when `condition()` becomes true, when the provider stays quiet for `quietMs`
// after `since`, or at the deadline. Returns the reason.
function settle({ condition = () => false, recorder, quietMs = 2500, deadlineMs = 8000 }) {
  const start = now();
  return new Promise((resolve) => {
    const timer = setInterval(() => {
      const lastHeard = Math.max(start, recorder.raw.at(-1)?.t ?? 0);
      if (condition()) finish("done");
      else if (now() - lastHeard >= quietMs) finish("quiet");
      else if (now() - start >= deadlineMs) finish("deadline");
    }, 20);
    function finish(reason) {
      clearInterval(timer);
      resolve(reason);
    }
  });
}

// Tracks outgoing message sizes so the runner can tell how much audio is still queued locally.
// backlogMs() converts bytes waiting in the socket buffer into milliseconds of audio.
function meter(socket) {
  const send = socket.send.bind(socket);
  let bytes = 0;
  let audioMessages = 0;
  socket.send = (data, ...rest) => {
    bytes += typeof data === "string" ? Buffer.byteLength(data) : data.byteLength ?? data.length ?? 0;
    audioMessages++;
    return send(data, ...rest);
  };
  socket.backlogMs = (chunkMs) => (audioMessages ? (socket.bufferedAmount / (bytes / audioMessages)) * chunkMs : 0);
  return socket;
}

function closed(socket) {
  return !socket || socket.readyState === WebSocket.CLOSED;
}

module.exports = { now, Recorder, openSocket, settle, closed, meter, WebSocket };
