"use strict";

const assert = require("node:assert/strict");
const { readFileSync } = require("node:fs");
const { join } = require("node:path");
const test = require("node:test");
const bankAgent = require("../api/bank-agent.js");
const bankVoice = require("../api/bank-voice.js");
const liveSession = require("../api/live-session.js");
const { readAccount } = require("../lib/bank-demo.js");

function response() {
  return {
    code: 200, headers: {},
    setHeader(name, value) { this.headers[name] = value; },
    status(code) { this.code = code; return this; },
    json(body) { this.body = body; return this; },
  };
}

async function call(handler, body, headers) {
  const result = response();
  await handler({ method: "POST", body, headers }, result);
  return result;
}

test("banking page exposes independent recognition and reply voice controls", () => {
  const file = (name) => readFileSync(join(__dirname, "../public", name), "utf8");
  const page = file("bank-agent.html");
  assert.match(file("index.html"), /href="bank-agent\.html">Banking agent/);
  assert.match(page, /id="bank-stt"[\s\S]*Gemini Live[\s\S]*Nova-3/);
  assert.match(page, /id="bank-tts"[\s\S]*Gemini Flash-Lite TTS[\s\S]*Device voice/);
  assert.match(page, /id="bank-verify-form"/);
  assert.match(page, /id="bank-demo-account"/);
  assert.match(page, /bank-audio\.js[\s\S]*bank-agent\.js/);
});

test("account extraction preserves zeros and requires a full correction in Sinhala, Tamil and English", () => {
  assert.equal(readAccount("account number එක බිංදු දෙකයි 45 88 92 10"), "0045889210");
  assert.equal(readAccount("Account number 0045889201 … ආ නෑ සොරි 00 45 88 92 10"), "0045889210");
  assert.equal(readAccount("கணக்கு எண் பூஜ்ஜியம் பூஜ்ஜியம் நான்கு ஐந்து எட்டு எட்டு ஒன்பது இரண்டு ஒன்று பூஜ்ஜியம்"), "0045889210");
  assert.equal(readAccount("Account number is zero zero four five eight eight nine two one zero"), "0045889210");
  assert.equal(readAccount("Account number 0045889201, sorry, it's 0045889210"), "0045889210");
  assert.equal(readAccount("Account number 0045889201, sorry, ending 10"), null);
  assert.equal(readAccount("NIC 0045889210"), null);
  assert.equal(readAccount("0045889210", true), "0045889210");
});

test("the bank agent verifies the spoken account before a lookup and keeps public queries available", async (t) => {
  t.mock.method(globalThis, "fetch", async () => ({ ok: false, status: 429 }));
  const turn = (transcript, session, language = "si") => call(bankAgent, { transcript, session, language });
  const verify = (session, demoCode, language = "si") => call(bankAgent, { session, demoCode, language });
  const partial = await turn("මගේ account balance එක බලන්න. account number 0045889201 — ආ නෑ, අන්තිමට 10.");
  assert.equal(partial.body.fields.account, null);
  assert.equal(partial.body.tool.status, "Waiting for verification");
  assert.doesNotMatch(partial.body.reply, /67,425/);
  const readback = await turn("බිංදු දෙකයි 45889210", partial.body.session);
  assert.equal(readback.body.confirmation, "0045889210");
  assert.match(readback.body.reply, /0 0 4 5 8 8 9 2 1 0/);
  const wrong = await verify(readback.body.session, "1357");
  assert.equal(wrong.body.tool.status, "Blocked");
  assert.doesNotMatch(wrong.body.reply, /67,425/);
  const forged = await verify(readback.body.session + "x", "2468");
  assert.equal(forged.code, 409);
  const balance = await verify(readback.body.session, "2468");
  assert.equal(balance.body.tool.name, "get_balance");
  assert.equal(balance.body.verified, "0045889210");
  assert.match(balance.body.reply, /67,425/);
  const mismatch = await turn("Check my balance for account number 0245889210.", balance.body.session, "en");
  assert.equal(mismatch.body.confirmation, "0245889210");
  assert.equal(mismatch.body.tool.status, "Waiting for verification");
  assert.equal((await verify(mismatch.body.session, "2468", "en")).body.tool.status, "Blocked");

  const dispute = await turn("මගේ credit card එකෙන් රුපියල් 28,550ක් deduct වෙලා හැබැයි merchant ට payment එක ලැබිලා නැහැ.");
  assert.equal(dispute.body.fields.amount, "28550");
  assert.equal(dispute.body.confirmation, undefined);
  assert.equal(dispute.body.tool.status, "Waiting for verification");
  const disputeAccount = await turn("0045889210", dispute.body.session);
  const checkedDispute = await verify(disputeAccount.body.session, "2468");
  assert.equal(checkedDispute.body.tool.name, "get_dispute_status");
  assert.match(checkedDispute.body.reply, /DEMO-1042/);
  const hours = await turn("வங்கிக் கிளை எந்த நேரத்தில் திறந்திருக்கும்?", undefined, "ta");
  assert.equal(hours.body.tool.name, "get_branch_hours");
  assert.equal(hours.body.verified, undefined);
});

test("only the selected STT connection is minted and Tamil is passed to Gemini Live", async (t) => {
  const prior = process.env.GOOGLE_API_KEY;
  process.env.GOOGLE_API_KEY = "fixture-google-key";
  t.after(() => { if (prior === undefined) delete process.env.GOOGLE_API_KEY; else process.env.GOOGLE_API_KEY = prior; });
  const upstream = t.mock.method(globalThis, "fetch", async (url, request) => {
    assert.match(url, /generativelanguage.*auth_tokens$/);
    const setup = JSON.parse(request.body).bidiGenerateContentSetup;
    assert.deepEqual(setup.inputAudioTranscription.languageCodes, ["ta-IN"]);
    assert.equal(setup.realtimeInputConfig.automaticActivityDetection.silenceDurationMs, 850);
    return { ok: true, json: async () => ({ name: "auth_tokens/fixture" }) };
  });
  const result = await call(liveSession, { provider: "gemini", language: "ta" });
  assert.equal(result.code, 200);
  assert.equal(upstream.mock.callCount(), 1);
  assert.deepEqual(result.body.tokens, { gemini: "auth_tokens/fixture" });
  assert.equal(result.body.azureSession, undefined);
});

test("cloud voice selection returns WAV and escapes Azure SSML", async (t) => {
  const env = Object.fromEntries(["GOOGLE_API_KEY", "AZURE_SPEECH_KEY", "AZURE_SPEECH_REGION"].map((key) => [key, process.env[key]]));
  Object.assign(process.env, { GOOGLE_API_KEY: "fixture-google", AZURE_SPEECH_KEY: "fixture-azure", AZURE_SPEECH_REGION: "eastus" });
  t.after(() => { for (const [key, value] of Object.entries(env)) { if (value === undefined) delete process.env[key]; else process.env[key] = value; } });
  const wav = Buffer.from("RIFFfixture-audio");
  t.mock.method(globalThis, "fetch", async (url, request) => {
    if (url.includes("eastus.tts")) {
      assert.match(request.body, /ta-LK-SaranyaNeural/);
      assert.match(request.body, /&lt;sample&gt;/);
      assert.match(request.body, /<break time="900ms"\/>/);
      return { ok: true, arrayBuffer: async () => wav };
    }
    assert.match(url, /generativelanguage.*interactions$/);
    assert.match(JSON.parse(request.body).model, /gemini-3\.8-flash-lite-tts/);
    return { ok: true, json: async () => ({ steps: [{ type: "model_output", content: [{ type: "audio", data: wav.toString("base64") }] }] }) };
  });
  const azure = await call(bankVoice, { engine: "azure", language: "ta", text: "<sample> …", caller: true });
  assert.equal(azure.code, 200);
  assert.equal(azure.body.voice, "ta-LK-SaranyaNeural");
  const gemini = await call(bankVoice, { engine: "gemini", language: "si", text: "ආයුබෝවන්" });
  assert.equal(gemini.code, 200);
  assert.deepEqual(Buffer.from(gemini.body.audio, "base64"), wav);
});
