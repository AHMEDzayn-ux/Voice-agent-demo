"use strict";

const adapters = {
  deepgram: () => require("./deepgram"),
  gemini: () => require("./gemini"),
  openai: () => require("./openai"),
  "azure-mai": () => require("./azure-mai"),
  "azure-speech": () => require("./azure-speech"),
  elevenlabs: () => require("./elevenlabs"),
  gladia: () => require("./gladia"),
  sarvam: () => require("./sarvam"),
  chariot: () => require("./chariot"),
};

function hasValue(env, name) {
  return typeof env[name] === "string" && env[name].trim() !== "";
}

// Returns the adapter, or the reason the provider cannot run with this environment.
function resolve(spec, env) {
  if (spec.enabled === false) return { reason: spec.note || "disabled in config" };
  const load = adapters[spec.adapter];
  if (!load) return { reason: `no adapter named ${spec.adapter}` };
  const adapter = load();
  const missing = adapter.requires.filter((need) => (Array.isArray(need) ? !need.some((name) => hasValue(env, name)) : !hasValue(env, need)))
    .map((need) => (Array.isArray(need) ? need.join(" or ") : need));
  if (missing.length) return { reason: `missing ${missing.join(", ")}` };
  return { adapter };
}

module.exports = { resolve };
