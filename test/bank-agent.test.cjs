"use strict";

const assert = require("node:assert/strict");
const { EventEmitter } = require("node:events");
const { readFileSync } = require("node:fs");
const { join } = require("node:path");
const test = require("node:test");
const { runInNewContext } = require("node:vm");
const bankAgent = require("../api/bank-agent.js");
const bankVoice = require("../api/bank-voice.js");
const liveSession = require("../api/live-session.js");
const { readAccount } = require("../lib/bank-demo.js");
const publicFile = (name) => join(__dirname, "../public", name);
const references = { window: {} };
const sampleCalls = {
  southern_accent: "My internet is down. Account number 0045-8892-10. Please send a technician at 09:30. Sorry, make it 10:30.",
  upcountry_accent: "Please deliver my prescription. NIC 196523401189. Sorry, 196523401198. Phone number 071 458 9920. හෙට 11.00ට කලින් delivery කරන්න.",
  urban_fast: "The credit card payment of රුපියල් 28,550 ක was debited but not received by the merchant. NIC 942561234V. Sorry, the last digits are 1235V.",
};
runInNewContext(readFileSync(publicFile("recorded-scenarios.js"), "utf8"), references);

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
  assert.match(page, /id="bank-stt"[\s\S]*Gemini 4 Live[\s\S]*Nova-3/);
  assert.match(page, /id="bank-stt"[^>]*>\s*<option value="azure" selected>Azure Speech/);
  assert.match(page, /id="bank-tts"[\s\S]*Gemini Flash-Lite TTS[\s\S]*Device voice/);
  assert.match(page, /id="bank-tts"[^>]*>\s*<option value="gemini-live" selected>Gemini 3\.8 Live[\s\S]*Gemini 4 Live/);
  assert.match(page, /id="bank-verify"[^>]*>Yes, that’s right/);
  assert.doesNotMatch(page, /Demo code|id="bank-code"/i);
  assert.match(page, /id="bank-demo-account"/);
  assert.match(page, /value="microphone">Live microphone/);
  assert.match(page, /id="bank-mic"[^>]*hidden[^>]*>Start mic call/);
  assert.match(page, /id="bank-sample-audio"[^>]*>Start recorded call/);
  assert.doesNotMatch(page, /id="bank-sample-stop"/);
  assert.match(page, /id="bank-sample-progress"/);
  assert.match(page, /id="bank-sample-volume"/);
  assert.match(page, /id="bank-stop"[^>]*>End call/);
  assert.doesNotMatch(page, /Finish turn/);
  assert.match(page, /bank-audio\.js[\s\S]*bank-agent\.js/);
});

test("microphone endpoint keeps short pauses and automatically ends on sustained quiet", async () => {
  const context = { window: {}, ArrayBuffer, Int16Array };
  runInNewContext(readFileSync(publicFile("bank-audio.js"), "utf8"), context);
  const { listenForSpeech } = context.window.BankAudio;
  const port = {};
  const stop = new AbortController();
  let started = 0;
  let sent = 0;
  const feed = (amplitude, count) => {
    for (let frame = 0; frame < count; frame++) port.onmessage?.({ data: new Int16Array(320).fill(amplitude).buffer });
  };
  const turn = listenForSpeech(port, stop.signal, () => started++, () => sent++);
  feed(0, 30);
  feed(1000, 2);
  feed(0, 7);
  assert.equal(started, 0);
  feed(1000, 20);
  feed(0, 30);
  feed(1000, 15);
  assert.equal(started, 1);
  assert.equal(typeof port.onmessage, "function");
  assert.ok(sent > 65);
  feed(0, 60);
  await turn;
  assert.equal(port.onmessage, null);
  const next = listenForSpeech(port, stop.signal, () => started++, () => sent++);
  feed(1000, 8);
  assert.equal(started, 2);
  stop.abort();
  await assert.rejects(next, { name: "AbortError" });
  assert.equal(port.onmessage, null);
});

test("listening cues acknowledge longer turns without holding or ending microphone audio", async () => {
  const played = [];
  const context = { window: {}, ArrayBuffer, Int16Array, fetch: async () => ({
    ok: true, arrayBuffer: async () => new ArrayBuffer(1),
  }) };
  runInNewContext(readFileSync(publicFile("bank-audio.js"), "utf8"), context);
  const { createListeningCues, listenForSpeech } = context.window.BankAudio;
  const audio = {
    currentTime: 0,
    decodeAudioData: async (clip) => clip,
    createGain: () => ({ gain: {}, connect() {}, disconnect() {} }),
    createBufferSource() {
      return {
        connect(gain) { this.gain = gain; return gain; },
        disconnect() {},
        start() { played.push(this); },
        stop() { this.stopped = true; this.onended(); },
      };
    },
  };
  const stop = new AbortController();
  const cues = createListeningCues(audio, stop.signal);
  await new Promise((ready) => setImmediate(ready));
  const port = {};
  const feed = (amplitude, count) => {
    for (let frame = 0; frame < count; frame++) {
      audio.currentTime += 0.02;
      port.onmessage?.({ data: new Int16Array(320).fill(amplitude).buffer });
    }
  };
  let sent = 0;
  const listen = () => listenForSpeech(port, stop.signal, () => {}, () => sent++, cues.startTurn()).finally(cues.stop);
  const shortTurn = listen();
  feed(1000, 60);
  feed(0, 58);
  await shortTurn;
  assert.equal(played.length, 0);

  const longTurn = listen();
  feed(1000, 130);
  assert.equal(played.length, 0);
  feed(0, 8);
  assert.equal(played.length, 1);
  const sentAtCue = sent;
  feed(1000, 40);
  assert.equal(sent - sentAtCue, 40);
  assert.equal(typeof port.onmessage, "function");
  played[0].onended();
  feed(1000, 600);
  assert.equal(played.length, 2);
  assert.ok(played[1].gain.gain.value < played[0].gain.gain.value);
  feed(0, 58);
  await longTurn;
  assert.equal(played[1].stopped, true);
  assert.equal(port.onmessage, null);
});

test("a caller can confirm or correct a number and accept a slot by speaking", async (t) => {
  t.mock.method(globalThis, "fetch", async () => ({ ok: false, status: 429 }));
  const turn = async (transcript, session, language = "en") =>
    (await call(bankAgent, { transcript, session, language })).body;
  const noOffer = await turn("Yes.");
  assert.equal(noOffer.tool, undefined);
  const capabilities = await turn("ඔයාට මොකක්ද කරන්න පුළුවන්.", undefined, "si");
  assert.equal(capabilities.intent, "conversation");
  assert.match(capabilities.reply, /ගිණුමේ ශේෂය/);
  assert.equal(capabilities.tool, undefined);
  const first = await turn(sampleCalls.southern_accent);
  assert.equal(first.confirmation, "0045889210");
  assert.match(first.reply, /Is that right\?/);
  const otherTopic = await turn("What are your branch hours?", first.session);
  assert.equal((await turn("Yes.", otherTopic.session)).offer, undefined);
  const wrong = await turn("No, that’s wrong.", first.session);
  assert.equal(wrong.confirmation, undefined);
  assert.equal(wrong.offer, undefined);
  const restated = await turn("It's 0045889210.", wrong.session);
  assert.equal(restated.confirmation, "0045889210");
  const verified = await turn("Yeah, that's right.", restated.session);
  assert.equal(verified.planner, "Number readback");
  assert.equal(verified.offer.time, "10:30");
  const declined = await turn("No, don't book it.", verified.session);
  assert.notEqual(declined.tool?.name, "confirm_demo_slot");
  const booked = await turn("Yes, please confirm the visit.", verified.session);
  assert.match(booked.tool.result, /NET-DEMO-217-CONF/);
  const repeated = await turn("Yes.", booked.session);
  assert.notEqual(repeated.tool?.name, "confirm_demo_slot");
  const clinic = await turn(sampleCalls.upcountry_accent, undefined, "si");
  const corrected = await turn("No, it's 196523401198.", clinic.session, "si");
  assert.equal(corrected.confirmation, "196523401198");
  const verifiedClinic = await turn("ඔව්, ඒක හරි.", corrected.session, "si");
  assert.equal(verifiedClinic.offer.time, "10:15");
  const bookedClinic = await turn("ஆம்.", verifiedClinic.session, "ta");
  assert.match(bookedClinic.tool.result, /RX-DEMO-108-CONF/);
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

test("the exact Sinhala account reply with ඔව් and mixed digits completes the readback", async (t) => {
  t.mock.method(globalThis, "fetch", async () => ({ ok: false, status: 429 }));
  const turn = async (transcript, session) =>
    (await call(bankAgent, { transcript, session, language: "si" })).body;
  const initial = await turn("මගේ account balance එක බලන්න පුළුවන්ද?");
  assert.equal(initial.tool.status, "Waiting for confirmation");
  const reply = "ඔව් බින්දුවයි බින්දුවයි හතරයි පහයි අටයි අටයි නමයයි දෙකයි එකයි 0.";
  assert.equal(readAccount(reply, true), "0045889210");
  const readback = await turn(reply, initial.session);
  assert.equal(readback.confirmation, "0045889210");
  assert.equal(readback.planner, "Spoken account number");
  assert.match(readback.reply, /0 0 4 5 8 8 9 2 1 0/);
  assert.doesNotMatch(readback.reply, /67,425/);
  const balance = await turn("ඔව්, ඒක හරි.", readback.session);
  assert.match(balance.reply, /67,425/);
});

test("a Sinhala balance request keeps the account volunteered up front and accepts an ending correction", async (t) => {
  t.mock.method(globalThis, "fetch", async () => ({ ok: false, status: 429 }));
  const turn = async (transcript, session) =>
    (await call(bankAgent, { transcript, session, language: "si" })).body;
  const full = await turn("මගේ අකවුන්ට් බැලන්ස් 1 බලන්න පුළුවන්ද කවුරු බැලන්ස් 1 බින්දුවයි බින්දුවයි හතරයි පහයි අටයි අටයි නමයයි දෙකයි බිංදුවයි 1 අණ සොරි බින්දුවයි බින්දුවයි හතරයි පහයි අටයි අටයි නමයයි දෙකයි එකයි 0.");
  assert.equal(full.confirmation, "0045889210");
  assert.match(full.reply, /0 0 4 5 8 8 9 2 1 0/);
  assert.match((await turn("හරි.", full.session)).reply, /67,425/);
  assert.equal((await turn("Can you check my balance? 0045889210.")).confirmation, "0045889210");

  const request = await turn("මගේ ගිණුමේ ශේෂය කීයද?");
  const suffix = "ආ නෑ අන්තිමට එන්න ඕනි. 2 1 0.";
  assert.equal((await turn(suffix, request.session)).confirmation, undefined);
  const earlier = await turn("0045889201.", request.session);
  assert.equal(earlier.confirmation, "0045889201");
  const correction = await turn(suffix, earlier.session);
  assert.equal(correction.confirmation, "0045889210");
  assert.equal(correction.planner, "Spoken account correction");
  assert.match(correction.reply, /අන්තිමට 2 1 0/);
  assert.doesNotMatch(correction.reply, /0 0 4 5 8 8 9/);
  assert.doesNotMatch(correction.reply, /67,425/);
  assert.match((await turn("හරි.", correction.session)).reply, /67,425/);
  assert.equal((await turn("No, the last three digits should be two one zero.", earlier.session)).confirmation, "0045889210");
  assert.equal((await turn("The last four digits are 210.", earlier.session)).confirmation, undefined);
  assert.equal((await turn("What’s my balance? My phone number is 0714589920.")).confirmation, undefined);
  assert.equal((await turn("My balance? 10045889210.")).confirmation, undefined);
});

test("pending NIC collection uses unlabeled dictation, corrections and missing-prefix answers", async (t) => {
  t.mock.method(globalThis, "fetch", async () => ({ ok: false, status: 429 }));
  const turn = async (transcript, session, language = "si") =>
    (await call(bankAgent, { transcript, session, language })).body;

  const opening = await turn("ක්රෙඩිට් කාඩ් එකේ ට්රාන්ස්සිශන් 1 ගැන පොඩ්ඩක් දැන ගන්න ඕන.");
  assert.equal(opening.intent, "dispute");
  const exact = "ඒ 94 යි 25 යි 60 එකයි x 200 තිස් හතරයි වි අණ සොරෙක් අන්තිමට එන්න ඕනෙ එකයි දෙකයි තුනයි පහවී එන්න ඕනෙ.";
  const proposed = await turn(exact, opening.session);
  assert.equal(proposed.confirmation, "942561235V");
  assert.equal(proposed.fields.nicEnding, "1235V");
  assert.equal(proposed.fields.nicReassembled, true);
  assert.equal(proposed.tool.status, "Waiting for confirmation");
  assert.doesNotMatch(proposed.reply, /DEMO-1042/);
  assert.match((await turn("හරි.", proposed.session)).reply, /DEMO-1042/);

  const ending = await turn("අන්තිමට 1 2 3 5 වී.", opening.session);
  assert.equal(ending.confirmation, undefined);
  assert.match(ending.reply, /මුල් ඉලක්කම් 5/);
  assert.doesNotMatch((await turn("ඔව්.", ending.session)).reply, /DEMO-1042/);
  const supplied = await turn("නවය හතර දෙක පහ හය.", ending.session);
  assert.equal(supplied.confirmation, "942561235V");
  assert.match((await turn("ඔව්.", supplied.session)).reply, /DEMO-1042/);

  const other = await turn("eight one two three four five six seven eight X", opening.session, "en");
  assert.equal(other.confirmation, "812345678X");
  const changed = await turn("Actually, it ends in 3 2 1 7 X.", other.session, "en");
  assert.equal(changed.confirmation, "812343217X");
  assert.equal((await turn("The last three digits are 4 7 X.", other.session, "en")).confirmation, undefined);
  const absent = await turn("Yes.", changed.session, "en");
  assert.equal(absent.tool.status, "Number not found");
  const mismatch = await turn("812346 X, last digits 1235 V.", opening.session, "en");
  assert.equal(mismatch.confirmation, undefined);
  assert.match(mismatch.reply, /first 5 digits/);

  const clinic = await turn("Could you check my prescription?", undefined, "en");
  const clinicNumber = await turn("1 9 6 5 2 3 4 0 1 1 8 9", clinic.session, "en");
  assert.equal(clinicNumber.confirmation, "196523401189");
  const clinicCorrection = await turn("The last two digits are 9 8.", clinicNumber.session, "en");
  assert.equal(clinicCorrection.confirmation, "196523401198");
  assert.equal((await turn("Yes.", clinicCorrection.session, "en")).tool.name, "get_prescription_delivery");
  assert.equal((await turn("Phone number 196523401198.", clinic.session, "en")).confirmation, undefined);
});

test("Sinhala grouped NICs resolve from recording and following turns during a model outage", async (t) => {
  t.mock.method(globalThis, "fetch", async () => ({ ok: false, status: 429 }));
  const turn = async (transcript, session) =>
    (await call(bankAgent, { transcript, session, language: "si" })).body;
  const recording = "හැමෝම මට මගේ ක්රෙඩිට් කාඩ් එකේ ට්රාන්ස් ඇක්ෂන් එකක් ගැන පොඩ්ඩක් දැනගන්න ඕනෙ. ඊයේ හවස හතරයි 45 ට විතර මම ඔන්ලයින් පේමන්ට් එකක් කළා. රුපියල් 28,000 පන්සිය පනහක්. ඒක මගේ ෆෝන් එකෙන් ඩී ඩක් වෙලා තියෙනවා. හැබැයි මර්චන්ට් එකට ගිහින් නැහැ කියලා ඇප් එකේ පෙන්නන්නේ. මගේ එන් අයි සී නම් 2 ක් ඉන්න පොඩ්ඩක් 94 යි 25 යි 60 එකයි 200 තිස් හතරයි වී. ආ නෑ සොරි අන්තිමට එක් දොළහයි තිස් පහයි වෙන්ඩ ඕනෙ. මගේ ඊමේල් 1 නිමල් ජයසූරිය අසූ අටයි ඇත් ජීමේල් ඩොට් කොම් එකට චෙක් කරල කියන්නකො මොකද වෙලා තියෙන්නේ කියලා. මම අදම 1 සෙට් කරගන්න ඕනේ මට.";
  const first = await turn(recording);
  assert.equal(first.confirmation, "942561235V");
  assert.equal(first.fields.nicEnding, "1235");
  assert.equal(first.fields.amount, "28550");
  assert.match((await turn("හරි.", first.session)).tool.result, /DEMO-1042.*28,550/);

  const initial = await turn("Could you check my card payment dispute?");
  const partial = await turn("අන්තිමට තිස් පහයි.", initial.session);
  assert.equal(partial.confirmation, undefined);
  const unsure = "හ්ම් අයිඩී කායික යන්නද වුණි.";
  const fallback = await turn(unsure, partial.session);
  assert.equal(fallback.dialogue.source, "fallback");
  const restated = await turn("අනූ හතරයි විසිපහයි 60 එකයි 235 යි වි.", fallback.session);
  assert.equal(restated.confirmation, "942561235V");
  assert.doesNotMatch(restated.reply, /DEMO-1042/);
  assert.match((await turn("හරි.", restated.session)).tool.result, /DEMO-1042/);

  const separate = await turn("අසූදෙකයි තිස්හතයි දහතුනයි පනස්නවයයි එකයි වී.", initial.session);
  assert.equal(separate.confirmation, "823713591V");
  assert.equal((await turn("හරි.", separate.session)).tool.status, "Number not found");
});

test("the dialogue model uses previous context to choose a different move for the same unclear words", async (t) => {
  const oldKey = process.env.GOOGLE_API_KEY;
  process.env.GOOGLE_API_KEY = "fixture";
  t.after(() => {
    if (oldKey === undefined) delete process.env.GOOGLE_API_KEY;
    else process.env.GOOGLE_API_KEY = oldKey;
  });
  const context = [];
  t.mock.method(globalThis, "fetch", async (_url, request) => {
    const body = JSON.parse(request.body);
    const input = JSON.parse(body.contents[0].parts[0].text);
    let output = JSON.stringify({ intent: input.activeRequest ? "help" : "dispute", reply: "" });
    if (body.generationConfig.responseJsonSchema.properties.action) {
      context.push(input);
      let move;
      if (input.candidate) move = { action: "confirm_number", reply: "Is the number right?" };
      else if (input.missingLeadingDigits && !input.previousCaller) move = { action: "ask_missing_prefix", reply: "What is the beginning?" };
      else if (input.previousMove === "offer_alternative") move = { action: "wait", reply: "Take your time. I’m here when you have it." };
      else if (input.previousMove === "clarify") move = { action: "offer_alternative", reply: "Would your account number be easier to find?" };
      else move = { action: "clarify", reply: "Could you give me the number on your identity card?" };
      output = JSON.stringify(move);
    }
    return { ok: true, json: async () => ({ candidates: [{ content: { parts: [{ text: output }] } }] }) };
  });
  const turn = async (transcript, session) =>
    (await call(bankAgent, { transcript, session, language: "en" })).body;
  const first = await turn("I have a card payment dispute.");
  const repeat = await turn("Hmm.", first.session);
  const wait = await turn("Hmm.", repeat.session);
  assert.deepEqual([first, repeat, wait].map((r) => r.dialogue.action), ["clarify", "offer_alternative", "wait"]);
  assert.equal(context[1].previousReply, first.reply);
  assert.equal(context[2].previousReply, repeat.reply);
  assert.equal(context[2].previousCaller, "Hmm.");
  assert.equal(context[1].transcript, context[2].transcript);
  assert.equal(wait.verified, undefined);
  const proposed = await turn("942561235V", wait.session);
  assert.equal(proposed.dialogue.action, "confirm_number");
  assert.match(proposed.reply, /9 4 2 5 6 1 2 3 5 V/);
  assert.equal(proposed.tool.status, "Waiting for confirmation");
  assert.match((await turn("Yes.", proposed.session)).tool.result, /DEMO-1042/);
  const partial = await turn("I have a card payment dispute. My NIC ends in 1235V.");
  assert.equal(partial.dialogue.action, "ask_missing_prefix");
  assert.match(partial.reply, /first 5 digits/);
  assert.equal(partial.confirmation, undefined);
});

test("the model handles noisy audio checks in call context, then resumes the service request", async (t) => {
  const oldKey = process.env.GOOGLE_API_KEY;
  process.env.GOOGLE_API_KEY = "fixture";
  t.after(() => {
    if (oldKey === undefined) delete process.env.GOOGLE_API_KEY;
    else process.env.GOOGLE_API_KEY = oldKey;
  });
  const decisions = [];
  t.mock.method(globalThis, "fetch", async (_url, request) => {
    const body = JSON.parse(request.body);
    const input = JSON.parse(body.contents[0].parts[0].text);
    const schema = body.generationConfig.responseJsonSchema.properties;
    if (schema.intent) decisions.push(input);
    const output = schema.action
      ? { action: input.candidate ? "confirm_number" : "repeat_readback", reply: "මට ඇහුණේ [NUMBER]. ඒක හරිද?" }
      : !schema.intent
        ? { reply: "ඔව්, ඔයා කියන දේ ඇහෙනවා." }
      : input.transcript.includes("ගහනවද")
        ? { intent: "conversation", reply: "ඔబව මට ඇසෙනවා." }
      : input.transcript.includes("ගිණුමේ ශේෂය")
        ? { intent: "balance", reply: "" }
        : input.transcript.includes("ඇහෙනවද") || input.transcript.includes("गाना")
          ? { intent: "conversation", reply: "ඔව්, ඔයා කියන දේ ඇහෙනවා." }
          : { intent: "help", reply: "මට හරියට තේරුණේ නැහැ. ටිකක් විස්තර කරන්න පුළුවන්ද?" };
    return { ok: true, json: async () => ({ candidates: [{ content: { parts: [{ text: JSON.stringify(output) }] } }] }) };
  });
  const turn = async (transcript, session) => (await call(bankAgent, { transcript, session, language: "si", source: "microphone" })).body;
  const first = await turn("කථා කරන ගහනවද?");
  const repeated = await turn("මං කතා කරන 1 ඇහෙනවද?", first.session);
  const differentScript = await turn("कथा करने का गाना?", repeated.session);
  for (const reply of [first, repeated, differentScript]) {
    assert.equal(reply.intent, "conversation");
    assert.equal(reply.dialogue.action, "respond");
    assert.equal(reply.reply, "ඔව්, ඔයා කියන දේ ඇහෙනවා.");
    assert.equal(reply.tool, undefined);
  }
  assert.equal(decisions[1].source, "microphone");
  assert.equal(decisions[1].replyLanguage, "Sinhala");
  assert.equal(decisions[1].previousCaller, "කථා කරන ගහනවද?");
  assert.equal(decisions[1].previousReply, first.reply);
  const request = await turn("මගේ ගිණුමේ ශේෂය බලන්න. Account number 0045889210.", differentScript.session);
  assert.equal(request.confirmation, "0045889210");
  const aside = await turn("මං කතා කරන 1 ඇහෙනවද?", request.session);
  assert.equal(aside.intent, "conversation");
  assert.equal(decisions.at(-1).activeRequest, "balance");
  const reRead = await turn("ඔව්.", aside.session);
  assert.equal(reRead.dialogue.action, "repeat_readback");
  assert.equal(reRead.verified, undefined);
  const lookup = await turn("ඔව්.", reRead.session);
  assert.equal(lookup.tool.name, "get_balance");
  assert.match(lookup.reply, /67,425/);
});

test("the bank agent shares the recording catalog but lists no benchmark recordings", () => {
  const { recordings } = references.window.RecordedScenarios;
  // Benchmark recordings carry no bank scenario, so the bank agent's picker skips them.
  assert.ok(recordings.every((entry) => entry.scenario === undefined));
  const page = readFileSync(publicFile("bank-agent.html"), "utf8");
  assert.match(page, /id="bank-recorded-sources"/);
  assert.match(page, /recorded-scenarios\.js[\s\S]*bank-agent\.js/);
  assert.match(readFileSync(publicFile("index.html"), "utf8"), /recorded-scenarios\.js[\s\S]*live\.js/);
});

test("sample calls take separate confirmed paths and apply the spoken corrections", async (t) => {
  t.mock.method(globalThis, "fetch", async () => ({ ok: false, status: 429 }));
  const turn = (transcript, session) => call(bankAgent, { language: "en", transcript, session });
  const verify = (session) => turn("Yes, that’s right.", session);
  const confirm = (session) => call(bankAgent, { language: "en", session, confirmSlot: true });

  const southern = (await turn(sampleCalls.southern_accent)).body;
  assert.equal(southern.intent, "technician");
  assert.equal(southern.confirmation, "0045889210");
  assert.equal(southern.fields.visitTime, "10:30");
  assert.equal(southern.offer, undefined);
  assert.equal((await confirm(southern.session)).body.tool, undefined);
  const outage = (await verify(southern.session)).body;
  assert.equal(outage.offer.time, "10:30");
  assert.match((await confirm(outage.session)).body.tool.result, /NET-DEMO-217-CONF/);
  const badAccount = (await turn(sampleCalls.southern_accent.replace("0045-8892-10", "0245-8892-10"))).body;
  assert.equal((await verify(badAccount.session)).body.tool.status, "Number not found");

  const upcountry = (await turn(sampleCalls.upcountry_accent)).body;
  assert.equal(upcountry.intent, "prescription");
  assert.equal(upcountry.confirmation, "196523401198");
  assert.equal(upcountry.fields.phone, "0714589920");
  assert.equal(upcountry.fields.deadline, "11:00");
  const delivery = (await verify(upcountry.session)).body;
  assert.equal(delivery.offer.time, "10:15");
  assert.match(delivery.tool.result, /Callback number matches/);
  assert.match((await confirm(delivery.session)).body.tool.result, /RX-DEMO-108-CONF/);
  const impossible = (await turn("Delivery before 10:00.", delivery.session)).body;
  assert.equal(impossible.tool.status, "Deadline unavailable");
  assert.equal(impossible.offer, null);

  const urban = (await turn(sampleCalls.urban_fast)).body;
  assert.equal(urban.intent, "dispute");
  assert.equal(urban.confirmation, "942561235V");
  assert.equal(urban.fields.amount, "28550");
  assert.match((await verify(urban.session)).body.tool.result, /DEMO-1042.*28,550/);
  const partial = (await turn(sampleCalls.urban_fast.replace("942561234V", "94V"))).body;
  assert.equal(partial.confirmation, undefined);
  assert.equal(partial.tool.status, "Waiting for confirmation");

  const azureAmount = (await turn(sampleCalls.urban_fast.replace("28,550 ක", "28,000 පන්සිය පනහක්"))).body;
  assert.equal(azureAmount.fields.amount, "28550");
  const missingPhone = (await turn(sampleCalls.upcountry_accent.replace("071 458 9920", "071 458").replace("11.00ට", "11 ට"))).body;
  assert.equal(missingPhone.fields.deadline, "11:00");
  const needsPhone = (await verify(missingPhone.session)).body;
  assert.equal(needsPhone.tool.status, "Clarification needed");
  const recovered = (await turn("Phone number 071 458 9920. Delivery before 11:00.", needsPhone.session)).body;
  assert.equal(recovered.offer.time, "10:15");
  const missingVisit = (await turn("My router is offline. Account number 0045889210. Can you send a technician?")).body;
  const needsVisitTime = (await verify(missingVisit.session)).body;
  assert.equal(needsVisitTime.tool.status, "Clarification needed");
  assert.equal((await turn("Tomorrow at 10:30.", needsVisitTime.session)).body.offer.time, "10:30");
});

test("the bank agent confirms the spoken account before a lookup and keeps public queries available", async (t) => {
  t.mock.method(globalThis, "fetch", async () => ({ ok: false, status: 429 }));
  const turn = (transcript, session, language = "si") => call(bankAgent, { transcript, session, language });
  const verify = (session, language = "si") => turn("Yes.", session, language);
  const partial = await turn("මගේ account balance එක බලන්න. account number 0045889201 — ආ නෑ, අන්තිමට 10.");
  assert.equal(partial.body.fields.account, null);
  assert.equal(partial.body.tool.status, "Waiting for confirmation");
  assert.doesNotMatch(partial.body.reply, /67,425/);
  const readback = await turn("බිංදු දෙකයි 45889210", partial.body.session);
  assert.equal(readback.body.confirmation, "0045889210");
  assert.match(readback.body.reply, /0 0 4 5 8 8 9 2 1 0/);
  const wrong = await turn("1357", readback.body.session);
  assert.equal(wrong.body.tool.status, "Waiting for confirmation");
  assert.doesNotMatch(wrong.body.reply, /67,425/);
  const forged = await verify(readback.body.session + "x");
  assert.equal(forged.code, 409);
  const balance = await verify(readback.body.session);
  assert.equal(balance.body.tool.name, "get_balance");
  assert.equal(balance.body.verified, "0045889210");
  assert.match(balance.body.reply, /67,425/);
  const mismatch = await turn("Check my balance for account number 0245889210.", balance.body.session, "en");
  assert.equal(mismatch.body.confirmation, "0245889210");
  assert.equal(mismatch.body.tool.status, "Waiting for confirmation");
  assert.equal((await verify(mismatch.body.session, "en")).body.tool.status, "Number not found");

  const dispute = await turn("මගේ credit card එකෙන් රුපියල් 28,550ක් deduct වෙලා හැබැයි merchant ට payment එක ලැබිලා නැහැ.");
  assert.equal(dispute.body.fields.amount, "28550");
  assert.equal(dispute.body.confirmation, undefined);
  assert.equal(dispute.body.tool.status, "Waiting for confirmation");
  const disputeAccount = await turn("0045889210", dispute.body.session);
  const checkedDispute = await verify(disputeAccount.body.session);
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
  assert.equal(result.body.geminiSetup.model, "models/gemini-3.8-live");
  assert.deepEqual(result.body.tokens, { gemini: "auth_tokens/fixture" });
  assert.equal(result.body.azureSession, undefined);
  const live4 = await call(liveSession, { provider: "gemini-4-live", language: "ta" });
  assert.equal(live4.code, 200);
  assert.equal(upstream.mock.callCount(), 2);
  assert.equal(live4.body.geminiSetup.model, "models/gemini-4-live");
  assert.deepEqual(JSON.parse(upstream.mock.calls[1].arguments[1].body).bidiGenerateContentSetup, live4.body.geminiSetup);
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

test("Gemini Live reads the agent reply and combines its PCM chunks into a 24 kHz WAV", async (t) => {
  const prior = process.env.GOOGLE_API_KEY;
  process.env.GOOGLE_API_KEY = "fixture-google";
  t.after(() => { if (prior === undefined) delete process.env.GOOGLE_API_KEY; else process.env.GOOGLE_API_KEY = prior; });
  let socket;
  let streaming = false;
  let finishTurn;
  class LiveSocket extends EventTarget {
    constructor(url, options) {
      super();
      assert.match(url, /\.BidiGenerateContent$/);
      assert.equal(options.headers["x-goog-api-key"], "fixture-google");
      socket = this;
      this.sent = [];
      queueMicrotask(() => this.dispatchEvent(new Event("open")));
    }
    message(value) {
      const data = new TextEncoder().encode(JSON.stringify(value)).buffer;
      this.dispatchEvent(new MessageEvent("message", { data }));
    }
    send(value) {
      const request = JSON.parse(value);
      this.sent.push(request);
      queueMicrotask(() => {
        if (request.setup) this.message({ setupComplete: {} });
        else {
          for (const data of ["AQI=", "AwQ="]) this.message({ serverContent: { modelTurn: { parts: [{ inlineData: { mimeType: "audio/pcm;rate=24000", data } }] } } });
          for (const text of ["<speaker>AcousticEffect</speaker><reply>கிளை காலை ", "ஒன்பது மணிக்குத் திறக்கும்.</reply>"]) this.message({ serverContent: { outputTranscription: { text } } });
          const done = () => this.message({ serverContent: { turnComplete: true } });
          if (streaming) finishTurn = done;
          else done();
        }
      });
    }
    close() { this.closed = true; }
  }
  t.mock.property(globalThis, "WebSocket", LiveSocket);
  const text = "கிளை காலை 9 மணிக்குத் திறக்கும்.";
  const result = await call(bankVoice, { engine: "gemini-live", language: "ta", text });
  assert.equal(result.code, 200);
  assert.equal(result.body.voice, "gemini-3.8-live · Kore");
  assert.equal(socket.sent[0].setup.model, "models/gemini-3.8-live");
  assert.deepEqual(socket.sent[0].setup.outputAudioTranscription, {});
  assert.match(socket.sent[0].setup.systemInstruction.parts[0].text, /in Tamil/);
  assert.ok(socket.sent[1].realtimeInput.text.endsWith(`<reply>${text}</reply>`));
  assert.equal(result.body.spokenText, "கிளை காலை ஒன்பது மணிக்குத் திறக்கும்.");
  const wav = Buffer.from(result.body.audio, "base64");
  assert.equal(wav.readUInt32LE(24), 24000);
  assert.deepEqual(wav.subarray(44), Buffer.from([1, 2, 3, 4]));
  assert.equal(socket.closed, true);
  const live4 = await call(bankVoice, { engine: "gemini-4-live", language: "ta", text });
  assert.equal(live4.code, 200);
  assert.equal(live4.body.voice, "gemini-4-live · Kore");
  assert.equal(socket.sent[0].setup.model, "models/gemini-4-live");

  streaming = true;
  const streamed = [];
  const streamResponse = Object.assign(new EventEmitter(), response(), {
    write(line) { streamed.push(JSON.parse(line)); },
    end(line) { streamed.push(JSON.parse(line)); },
  });
  const rendering = bankVoice({ method: "POST", body: { engine: "gemini-live", language: "ta", text, stream: true } }, streamResponse);
  await new Promise(setImmediate);
  assert.deepEqual(streamed, [{ voice: "gemini-3.8-live · Kore", audio: "AQI=" }, { audio: "AwQ=" }]);
  assert.equal(socket.closed, undefined);
  finishTurn();
  await rendering;
  assert.deepEqual(streamed.at(-1), { done: true, spokenText: "கிளை காலை ஒன்பது மணிக்குத் திறக்கும்." });
  assert.equal(socket.closed, true);
});

test("live reply audio starts from partial PCM and completes after the final samples play", async () => {
  let upstream;
  const body = new ReadableStream({ start(controller) { upstream = controller; } });
  const browser = { window: {}, atob, TextDecoderStream, AbortController, AbortSignal, performance, fetch: async () =>
    new Response(body, { headers: { "Content-Type": "application/x-ndjson" } }) };
  runInNewContext(readFileSync(publicFile("bank-audio.js"), "utf8"), browser);
  const sources = [];
  const context = {
    currentTime: 1,
    createBuffer(_channels, length, rate) {
      const samples = new Float32Array(length);
      assert.equal(rate, 24000);
      return { samples, getChannelData: () => samples, duration: length / rate };
    },
    createBufferSource: () => ({ connect() {}, disconnect() {}, start(when) { sources.push({ node: this, when }); }, stop() { this.onended(); } }),
  };
  let completed = false;
  let reported = false;
  const play = browser.window.BankAudio.playVoiceStream(context, { engine: "gemini-live" }, new AbortController().signal, (voice) => {
    assert.equal(voice, "Gemini Live");
    reported = true;
  }).then((spoken) => { assert.equal(spoken, "The spoken wording."); completed = true; });
  function send(value) { upstream.enqueue(new TextEncoder().encode(value)); }
  send('{"voice":"Gemini Live","audio":"AQ');
  send('ID"}\n');
  await new Promise(setImmediate);
  assert.equal(reported, true);
  assert.equal(completed, false);
  assert.equal(sources[0].node.buffer.samples[0], 513 / 32768);
  send('{"audio":"BA=="}\n{"done":true,"spokenText":"The spoken wording."}\n');
  upstream.close();
  await new Promise(setImmediate);
  assert.equal(completed, false);
  assert.equal(sources[1].node.buffer.samples[0], 1027 / 32768);
  assert.equal(sources[1].when, sources[0].when + sources[0].node.buffer.duration);
  for (const { node } of sources) node.onended();
  await play;
  assert.equal(completed, true);
});
