"use strict";

// Azure MAI-Transcribe-2-Streaming through its OpenAI Realtime-compatible WebSocket.
const { realtimeAdapter, sessionUpdate } = require("./openai");

module.exports = {
  rates: [16000],
  requires: ["AZURE_MAI_ENDPOINT", "AZURE_MAI_DEPLOYMENT", ["AZURE_MAI_KEY", "AZURE_SPEECH_KEY"]],
  create(ctx) {
    const { spec, env } = ctx;
    const host = env.AZURE_MAI_ENDPOINT.replace(/^https?:\/\//, "").replace(/\/.*$/, "");
    return realtimeAdapter({
      label: "Azure MAI",
      url: () => `wss://${host}/mai/v1/realtime?intent=transcription`,
      headers: () => ({ "api-key": env.AZURE_MAI_KEY || env.AZURE_SPEECH_KEY }),
      update: () => sessionUpdate(env.AZURE_MAI_DEPLOYMENT, { language: spec.options.language }),
    })(ctx);
  },
};
