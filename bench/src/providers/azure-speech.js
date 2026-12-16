"use strict";

// Azure Speech standard real-time recognition, through the site's recognizer in public/live-azure.js.
const sdk = require("microsoft-cognitiveservices-speech-sdk");
const azure = require("../../../public/live-azure.js");

// Same short-lived token the site's /api/live-session route issues.
async function issueToken(key, region) {
  const response = await fetch(`https://${region}.api.cognitive.microsoft.com/sts/v1.0/issueToken`, {
    method: "POST",
    headers: { "Ocp-Apim-Subscription-Key": key, "Content-Type": "application/x-www-form-urlencoded" },
    body: "",
    signal: AbortSignal.timeout(10000),
  });
  if (!response.ok) throw new Error(`Azure token request returned HTTP ${response.status}.`);
  return (await response.text()).trim();
}

module.exports = {
  rates: [8000, 16000],
  requires: ["AZURE_SPEECH_KEY", "AZURE_SPEECH_REGION"],
  create({ spec, config, env, rate, rec }) {
    let client;
    let error;
    const controller = new AbortController();
    return {
      async open() {
        const region = env.AZURE_SPEECH_REGION.trim().toLowerCase();
        const token = await issueToken(env.AZURE_SPEECH_KEY.trim(), region);
        rec.meta.region = region;
        client = await azure.connect(sdk, { token, region }, {
          signal: controller.signal,
          locale: spec.options.locale,
          silenceMs: config.stream.endpointingMs,
          sampleRate: rate,
          onText(text, final) {
            rec.message("in", { text, final });
            if (final) rec.final(text);
            else rec.partial(text);
          },
          onError(message) { error = message; rec.message("error", message); },
        });
      },
      send(bytes) {
        if (error) throw new Error(error);
        client.write(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength));
      },
      async finish() {
        const timeout = new Promise((resolve) => setTimeout(() => resolve("deadline"), config.stream.drainTimeoutMs));
        const result = await Promise.race([client.end().then((completed) => (completed ? "done" : "closed")), timeout]);
        controller.abort();
        return result;
      },
      close() {
        controller.abort();
      },
    };
  },
};
