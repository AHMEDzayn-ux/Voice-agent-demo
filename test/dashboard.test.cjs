"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const core = require("../public/demo-core.js");
const wire = require("../public/live-wire.js");
const liveSession = require("../api/live-session.js");
const liveCleanup = require("../api/live-cleanup.js");
const liveIntent = require("../api/live-intent.js");
const { resolveSpokenNic, spokenNicSuffix, formatVerifiedNicEnding, inferLegacyNic } = require("../lib/spoken-nic.js");
const { spokenSplitRupees, normalizePaymentTranscript, approximateHour, partialEmail } = require("../lib/payment-transcript.js");
const { correctedVisitTime } = require("../lib/spoken-visit-time.js");
const { readDictatedDigits } = require("../lib/dictated-digits.js");
const groqTranscribe = require("../api/groq-transcribe.js");

const site = path.join(__dirname, "..", "public");
const load = (file) => fs.readFileSync(path.join(site, file), "utf8");
const html = load("index.html");

function initDashboard(initialHash = "", runtime = {}) {
  function node() {
    let text = "";
    return {
      children: [], callbacks: {}, style: {}, value: "", clientWidth: 420, clientHeight: 54,
      get textContent() { return this.children.length ? this.children.map((child) => child.textContent).join("") : text; },
      set textContent(value) { this.children = []; text = value; },
      append(...items) { this.children.push(...items); },
      replaceChildren(...items) { this.children = items; text = ""; },
      addEventListener(name, callback) { this.callbacks[name] = callback; },
      setAttribute(name, value) { this[name] = value; },
      focus() { this.focused = true; },
      classList: { toggle() {} },
      getContext() { return { setTransform() {}, clearRect() {}, fillRect() {} }; },
      checkValidity() { return Number(this.value) >= 0; },
    };
  }
  const ids = [...html.matchAll(/id="([^"]+)"/g)].map((match) => match[1]);
  assert.equal(new Set(ids).size, ids.length);
  const nodes = Object.fromEntries(ids.map((id) => [id, node()]));
  Object.assign(nodes.audio, {
    paused: true, currentTime: 0, duration: 28.224, ended: false,
    pause() { this.paused = true; },
    async play() { this.paused = false; },
  });
  nodes.scenario.value = "pause_and_talk";
  nodes["cleanup-provider"].value = "deepgram";
  nodes.minutes.value = "10000";
  nodes["call-minutes"].value = "3";
  nodes["reply-minutes-per-100"].value = "30";
  nodes["cleanups-per-minute"].value = "6";
  nodes["hosting-count"].value = "1";
  nodes["hosting-setup"].value = "0";
  const browser = {
    document: { getElementById: (id) => nodes[id], createElement: node },
    requestAnimationFrame: () => 1, cancelAnimationFrame() {}, performance: { now: () => 123 },
    location: { hash: initialHash },
    history: { replaceState(_state, _title, hash) { browser.location.hash = hash; } },
    Blob, atob, AbortSignal,
    URL: { createObjectURL: () => "blob:test-call", revokeObjectURL() {} },
    listeners: {},
    devicePixelRatio: 2, addEventListener(name, callback) { this.listeners[name] = callback; },
    ...runtime,
  };
  browser.window = browser;
  const sandbox = vm.createContext(browser);
  for (const file of ["assets/demo-data.js", "assets/references.js", "recorded-scenarios.js", "assets/slu-references.js", "assets/intent-benchmark.js", "intent-labels.js", "demo-core.js", "live-wire.js", "live-azure.js", "app.js", "live.js"]) {
    vm.runInContext(load(file), sandbox, { filename: file });
  }
  return { nodes, data: browser.DEMO_DATA, browser };
}

function transcriptText(node) {
  return node.children.length
    ? node.children.filter((word) => word.className !== "diff-missing").map((word) => word.textContent).join("")
    : node.textContent;
}

test("numeric guard detects changed digit sequences", () => {
  assert.equal(core.digitsChanged("call 070 32", "call 070 33"), true);
  assert.equal(core.digitsChanged("070 32", "070   32!"), false);
});

test("number review finds matching interim amounts and ignores thousands separators", () => {
  const transcript = "රුපියල් 28,500 ගෙව්වා.";
  const start = transcript.indexOf("28,500");
  assert.deepEqual(core.numberRevisions(transcript, [
    "ගිණුම 0030 වෙනස්.", "රුපියල් 28500 ගෙව්වා.", "රුපියල් 28,550 ගෙව්වා.",
  ]), [{ start, end: start + 6, final: "28,500", alternatives: ["28,550"] }]);
  assert.deepEqual(core.numberRevisions("රුපියල් 28550 ගෙව්වා.", ["රුපියල් 28,550 ගෙව්වා."]), []);
  assert.doesNotMatch(html, /Deterministic cleanup|id="glossary"|id="live-review-rules"/);
});

test("spoken account groups preserve leading zeros when the matching words are available", () => {
  const words = "බිංදු දෙකයි, විසි පහයි, පනස් දෙක";
  const label = "account number එක ";
  const digits = "02-25-52";
  assert.deepEqual(core.repeatedZeroRevisions(label + digits, [label + words]), [{
    start: label.length, end: label.length + digits.length, final: digits, alternatives: ["002552"], spoken: words,
  }]);
  assert.equal(core.repeatedZeroRevisions(label + words, [])[0].alternatives[0], "002552");
  assert.equal(core.repeatedZeroRevisions("Bindu dekay, vishi pahy, panas deka", [], label.trimEnd() + ".")[0].alternatives[0], "002552");
  assert.equal(core.repeatedZeroRevisions(label + "double zero 25 52", [])[0].alternatives[0], "002552");
  assert.deepEqual(core.repeatedZeroRevisions(label + digits, []), []);
  assert.deepEqual(core.repeatedZeroRevisions(label + digits, [label + "බිංදුව දෙක විසි පහයි පනස් දෙක"]), []);
  assert.deepEqual(core.repeatedZeroRevisions(label + "02-25-53", [label + words]), []);
  assert.deepEqual(core.repeatedZeroRevisions("price " + digits, [words]), []);
  assert.deepEqual(core.repeatedZeroRevisions(label + "002552", [words]), []);
});

test("digit dictation groups Sinhala cardinals and repetitions across finalized text", () => {
  const spoken = "බින්දුවයි එකසිය. තිස් පහයි. 321 යි. 554 යි. ආ බින්දු දෙකයි. දෙකේම තුනයි. පහේ හතරයි. අ.";
  assert.equal(readDictatedDigits(spoken), "0135321554002225555");
  assert.equal(readDictatedDigits("022551 බිංදු දෙකක්."), "02255100");
  assert.equal(readDictatedDigits("326 යි. බින්දු දෙකයි. එක්දාස් හත්සිය 75 යි."), "326001775");
  assert.equal(readDictatedDigits("එක්දාස්. හත්සිය 75 යි."), "1775");
  assert.equal(readDictatedDigits("දෙදහස් 418 යි. දෙසිය 41 යි."), "2418241");
  assert.equal(readDictatedDigits("හත්සිය 075 යි"), null);
  assert.equal(readDictatedDigits("බින්දුවයි එකසිය"), null);
  assert.equal(readDictatedDigits("02 ඉතිරිය පැහැදිලි නෑ"), null);
  assert.equal(readDictatedDigits("මුදල 02%"), null);
});

test("comparison tabs are exclusive, keyboard-accessible, and preserve playback", async () => {
  const { nodes, browser } = initDashboard();
  assert.equal(nodes["tab-replay"], undefined);
  assert.equal(nodes["tab-cleanup"], undefined);
  assert.equal(nodes.live.hidden, false);
  assert.equal(nodes.cleanup.hidden, true);
  assert.equal(nodes.benchmark.hidden, true);
  browser.location.hash = "#cleanup";
  browser.listeners.hashchange();
  assert.equal(nodes.cleanup.hidden, false);
  assert.equal(nodes["replay-console"].hidden, false);
  await nodes.play.callbacks.click();
  assert.equal(nodes.audio.paused, false);
  assert.equal(browser.location.hash, "#cleanup");
  let prevented = false;
  nodes["tab-live"].callbacks.keydown({ key: "ArrowRight", preventDefault() { prevented = true; } });
  assert.ok(prevented);
  assert.equal(nodes.benchmark.hidden, false);
  assert.equal(nodes.cleanup.hidden, true);
  assert.equal(nodes["replay-console"].hidden, true);
  assert.equal(nodes.audio.paused, true);
  assert.equal(nodes["tab-benchmark"].focused, true);
  assert.equal(nodes["tab-benchmark"].tabIndex, 0);
  assert.equal(nodes["tab-live"].tabIndex, -1);
  browser.location.hash = "#replay";
  browser.listeners.hashchange();
  assert.equal(nodes.replay.open, true);
  assert.equal(nodes.cleanup.hidden, false);
  assert.equal(nodes.benchmark.hidden, true);
  assert.equal(initDashboard("#cleanup").nodes.cleanup.hidden, false);
  assert.equal(initDashboard("#costs").nodes.costs.hidden, false);
  assert.equal(initDashboard("#deployment").nodes.deployment.hidden, false);
});

test("price calculator uses published units and captured cleanup usage", () => {
  const usage = {
    callerMinutes: 10000, callMinutes: 3, replyMinutesPer100: 30, cleanupsPerMinute: 6,
  };
  const result = core.estimateCosts(usage);
  assert.equal(result.nova.toFixed(2), "77.00");
  assert.equal(result.openai.toFixed(2), "170.00");
  assert.equal(result.geminiInput.toFixed(2), "50.00");
  assert.equal(result.geminiOutput.toFixed(2), "54.00");
  assert.equal(result.flashLite.toFixed(2), "25.30");
  assert.equal(result.groqBilledMinutes, 25000);
  assert.equal(result.groq.toFixed(2), "46.25");
  const partialChunk = core.estimateCosts({ ...usage, callMinutes: 3.05 });
  assert.ok(partialChunk.groq > result.groq);
  assert.equal(partialChunk.nova, result.nova);
  assert.equal(core.estimateCosts({ ...usage, callerMinutes: 10, callMinutes: 5 / 60 }).groqBilledMinutes, 40);
  assert.equal(core.estimateCosts({ ...usage, callerMinutes: 300 }).azureFree, true);
  assert.equal(core.estimateCosts({ ...usage, callMinutes: 0 }), null);
  const { nodes } = initDashboard();
  assert.equal(nodes["cost-nova"].textContent, "$77.00");
  assert.equal(nodes["cost-gemini"].textContent, "$104.00");
  assert.equal(nodes["cost-openai"].textContent, "$170.00");
  assert.equal(nodes["cost-azure"].textContent, "$166.67");
  assert.equal(nodes["cost-azure-free"].textContent, "Over F0 limit");
  assert.equal(nodes["cost-cleanup"].textContent, "$25.30");
  assert.equal(nodes["cost-qwen"].textContent, "$44.59");
  nodes.minutes.value = "20000";
  nodes.minutes.callbacks.input();
  assert.equal(nodes["cost-nova"].textContent, "$154.00");
  assert.equal(nodes["cost-gemini"].textContent, "$208.00");
  assert.equal(nodes["cost-cleanup"].textContent, "$50.60");
  nodes["reply-minutes-per-100"].value = "0";
  nodes["reply-minutes-per-100"].callbacks.input();
  assert.equal(nodes["cost-gemini"].textContent, "$100.00");
  nodes["cleanups-per-minute"].value = "0";
  nodes["cleanups-per-minute"].callbacks.input();
  assert.equal(nodes["cost-cleanup"].textContent, "$0.00");
  nodes["hosting-count"].value = "2";
  nodes["hosting-monthly"].value = "100";
  nodes["hosting-setup"].value = "70";
  nodes["hosting-monthly"].callbacks.input();
  assert.match(nodes["hosting-result"].textContent, /\$200\.00\/month · \$340\.00/);
});

test("scenario benchmark surfaces ties, agent fields, and unavailable models", () => {
  const { nodes } = initDashboard("#benchmark");
  const rows = nodes["intent-summary"].children;
  assert.equal(rows.length, 4);
  assert.match(rows[0].children[1].textContent, /Gemini Live, Azure Speech.*5\/5/);
  assert.match(rows[1].children[1].textContent, /Azure Speech.*4\/5/);
  assert.match(rows[2].children[1].textContent, /missed the account number/);
  rows[1].children[0].children[0].callbacks.click();
  assert.equal(nodes["intent-evidence"].open, true);
  assert.equal(nodes["intent-audio"].src, "assets/urban-fast-original.mp4");
  assert.match(nodes["intent-expected"].textContent, /card payment/);
  const evidence = nodes["intent-rows"].children;
  assert.equal(evidence.length, 5);
  assert.match(evidence[0].textContent, /28550.*28500/);
  assert.match(evidence[2].textContent, /4\/5.*Review email address/);
  assert.match(evidence[3].textContent, /API credits exhausted/);
});

test("local replay pack imports without adding any provider request", async () => {
  const { nodes, data } = initDashboard();
  const pack = { version: 1, calls: [{
    audioBase64: "YQ==", duration: 1, speechStart: 0, speechEnd: 0.9,
    wave: Array(160).fill(0.3),
    events: { deepgram: [[1.1, "private test", true]], gemini: [[1.2, "private test", true]] },
  }] };
  await nodes["load-real"].callbacks.change({ target: { files: [{ size: 30, text: async () => JSON.stringify(pack) }] } });
  assert.equal(data.clips.length, 7);
  assert.equal(nodes.scenario.value, "private/1");
  assert.equal(nodes.audio.src, "blob:test-call");
  nodes.results.callbacks.click();
  assert.equal(nodes["raw-output"].textContent, "private test");
  assert.equal(nodes["llm-output"].children[0].textContent, "Cleanup was unavailable for this stream.");
  const invalid = { ...pack, calls: [{ ...pack.calls[0], audioBase64: "https://example.com/audio" }] };
  await nodes["load-real"].callbacks.change({ target: { files: [{ size: 30, text: async () => JSON.stringify(invalid) }] } });
  assert.equal(data.clips.length, 7);
  assert.match(nodes["player-status"].textContent, /invalid audio/);
});

test("live view shows the OpenAI placeholder without a key and can select a local file", async () => {
  const { nodes, browser } = initDashboard("", {
    async fetch() { return { ok: true, json: async () => ({ providers: ["deepgram", "gemini"] }) }; },
  });
  nodes["tab-live"].callbacks.click();
  await new Promise(setImmediate);
  assert.equal(nodes.live.hidden, false);
  assert.equal(nodes["replay-console"].hidden, true);
  const visible = nodes["live-feeds"].children.filter((panel) => !panel.hidden);
  assert.deepEqual(visible.map((panel) => panel.className.split(" ").at(-1)), ["deepgram", "gemini", "openai"]);
  assert.equal(visible[2].children[0].children[1].textContent, "API key required");
  assert.equal(visible[2].children[1].hidden, true);
  assert.equal(visible[2].children[2].hidden, true);
  assert.match(visible[0].children[2].children[1].children[0].children[0].textContent, /Pipeline timings/);
  assert.equal(nodes["live-passcode"], undefined);
  assert.equal(nodes["live-load-real"], undefined);
  assert.equal(nodes["live-azure"], undefined);
  assert.equal(nodes["live-groq"], undefined);
  const recordings = nodes["live-recording"];
  assert.equal(recordings.children.length, 1);
  assert.equal(recordings.children[0].label, "Simulated recordings");
  assert.equal(recordings.children[0].children.length, 22);
  assert.equal(recordings.value, "pause_and_talk/clean");
  assert.match(nodes["live-reference"].value, /^සුළු අසනීපයක්/);
  recordings.value = "code_switch/phone_office";
  recordings.callbacks.change();
  assert.match(nodes["live-reference"].value, /^මම වැඩියෙන්ම අන්තර්ජාලය/);
  for (const [scenario, prefix, frames] of [["pause_and_talk", "pause", 225792], ["code_switch", "code", 240480]]) {
    for (const condition of ["fan", "office"]) {
      const option = recordings.children[0].children.find((entry) => entry.value === `${scenario}/phone_${condition}`);
      assert.match(option.textContent, new RegExp(`Telephone \\+ ${condition} noise`));
      const audio = fs.readFileSync(path.join(site, `assets/${prefix}-phone-${condition}.wav`));
      assert.equal(audio.toString("ascii", 8, 16), "WAVEfmt ");
      assert.equal(audio.readUInt16LE(22), 1);
      assert.equal(audio.readUInt32LE(24), 8000);
      assert.equal(audio.readUInt16LE(34), 16);
      assert.equal(audio.readUInt32LE(40), frames * 2);
    }
  }
  assert.equal(fs.readFileSync(path.join(site, "assets/urban-fast-original.mp4")).toString("ascii", 4, 8), "ftyp");
  for (const condition of ["original", "phone_clean", "phone_fan", "phone_office"]) {
    const id = `urban_fast/${condition}`;
    assert.ok(recordings.children[0].children.some((entry) => entry.value === id));
    recordings.value = id;
    recordings.callbacks.change();
    assert.equal(nodes["live-reference"].value, browser.DEMO_REFERENCES.urban_fast);
    if (condition === "original") continue;
    const audio = fs.readFileSync(path.join(site, `assets/urban-fast-phone-${condition.slice(6)}.wav`));
    assert.equal(audio.toString("ascii", 8, 16), "WAVEfmt ");
    assert.equal(audio.readUInt16LE(22), 1);
    assert.equal(audio.readUInt32LE(24), 8000);
    assert.equal(audio.readUInt32LE(40), 423936 * 2);
  }
  assert.ok(recordings.children[0].children.some((entry) => entry.value === "southern_accent/clean"));
  recordings.value = "southern_accent/clean";
  recordings.callbacks.change();
  assert.equal(nodes["live-reference"].value, browser.DEMO_REFERENCES.southern_accent);
  const southern = fs.readFileSync(path.join(site, "assets/southern-accent.wav"));
  assert.equal(southern.toString("ascii", 8, 16), "WAVEfmt ");
  assert.equal(southern.readUInt16LE(22), 1);
  assert.equal(southern.readUInt32LE(24), 16000);
  assert.equal(southern.readUInt32LE(40), 787584 * 2);
  for (const condition of ["clean", "fan", "office"]) {
    const id = `southern_accent/phone_${condition}`;
    assert.ok(recordings.children[0].children.some((entry) => entry.value === id));
    recordings.value = id;
    recordings.callbacks.change();
    assert.equal(nodes["live-reference"].value, browser.DEMO_REFERENCES.southern_accent);
    const phone = fs.readFileSync(path.join(site, `assets/southern-accent-phone-${condition}.wav`));
    assert.equal(phone.readUInt16LE(22), 1);
    assert.equal(phone.readUInt32LE(24), 8000);
    assert.equal(phone.readUInt32LE(40), 393792 * 2);
  }
  for (const [condition, asset, rate] of [
    ["clean", "upcountry-clean.wav", 16000],
    ["phone_clean", "upcountry-phone-clean.wav", 8000],
    ["phone_fan", "upcountry-phone-fan.wav", 8000],
    ["phone_office", "upcountry-phone-office.wav", 8000],
  ]) {
    const id = `upcountry_accent/${condition}`;
    assert.ok(recordings.children[0].children.some((entry) => entry.value === id));
    recordings.value = id;
    recordings.callbacks.change();
    assert.equal(nodes["live-reference"].value, browser.DEMO_REFERENCES.upcountry_accent);
    assert.match(nodes["live-intent-reference"].textContent, /prescription.*delivery/);
    assert.match(nodes["live-slu-reference-fields"].textContent, /Final NIC196523401198.*Phone number0714589920.*11:00/);
    const audio = fs.readFileSync(path.join(site, "assets", asset));
    assert.equal(audio.toString("ascii", 8, 16), "WAVEfmt ");
    assert.equal(audio.readUInt16LE(22), 1);
    assert.equal(audio.readUInt32LE(24), rate);
  }
  nodes["live-llm"].callbacks.change({ target: { checked: true } });
  assert.equal(nodes["live-stage"].value, "llm");
  nodes["live-llm"].callbacks.change({ target: { checked: false } });
  assert.equal(nodes["live-stage"].value, "raw");
  const input = nodes["live-file"];
  input.files = [{ name: "sample.mp3", size: 10 }];
  input.callbacks.change({ target: input });
  assert.equal(recordings.value, "local-file");
  assert.equal(recordings.children[1].children[0].textContent, "sample.mp3");
  assert.match(nodes["live-status"].textContent, /ready/);
  nodes["tab-benchmark"].callbacks.click();
  assert.equal(nodes["replay-console"].hidden, true);
});

test("live wire sends identical PCM and ignores empty transcript results", () => {
  const bytes = new Uint8Array([0, 128, 255, 127]);
  assert.equal(wire.audioPacket("deepgram", bytes), bytes);
  const payload = JSON.parse(wire.audioPacket("gemini", bytes));
  assert.deepEqual(Buffer.from(payload.realtimeInput.audio.data, "base64"), Buffer.from(bytes));
  const interim = [0.5, "word", false];
  const blank = wire.transcripts("deepgram", { type: "Results", is_final: true }, 1);
  assert.equal(core.observe(blank, Infinity).first, null);
  assert.equal(core.observe([interim, ...blank], Infinity).interim, "");
  const gemini = wire.connection("gemini", "auth_tokens/test", { model: "models/gemini-3.8-live" });
  assert.match(gemini.url.pathname, /BidiGenerateContentConstrained$/);
  assert.equal(gemini.url.searchParams.get("access_token"), "auth_tokens/test");
});

test("an OpenAI credit error keeps the OpenAI row visible while other providers stream", async () => {
  const raw = "Card payment debited but not received. NIC 94 25 61 24 V, sorry, ending 12 35 V.";
  const cleaned = "The card payment was debited but did not reach the merchant. NIC 94 25 61 24 V, sorry, ending 1235V.";
  const intentRequests = [];
  let player;
  class Socket extends EventTarget {
    static OPEN = 1;
    static CLOSING = 2;
    readyState = 0;
    bufferedAmount = 0;
    constructor(url) {
      super();
      this.openai = url.hostname === "api.openai.com";
      queueMicrotask(() => { this.readyState = Socket.OPEN; this.dispatchEvent(new Event("open")); });
    }
    send(packet) {
      if (!this.openai && typeof packet === "string") {
        if (JSON.parse(packet).type === "CloseStream") this.close();
        return;
      }
      const payload = this.openai ? { type: "error", error: { code: "credit_balance_exhausted" } }
        : { type: "Results", is_final: true, channel: { alternatives: [{ transcript: raw }] } };
      this.dispatchEvent(new MessageEvent("message", { data: JSON.stringify(payload) }));
    }
    close() { this.readyState = Socket.CLOSING; this.dispatchEvent(new Event("close")); }
  }
  const { nodes } = initDashboard("#live", {
    AbortController, URL, WebSocket: Socket,
    AudioContext: class {
      async resume() {}
      async close() {}
      createBufferSource() { return player = { start() {}, connect() {} }; }
    },
    OfflineAudioContext: class { async decodeAudioData() { return { duration: 0.02, length: 320, numberOfChannels: 1, getChannelData: () => new Float32Array(320) }; } },
    async fetch(url, options) {
      if (url === "/api/live-session") {
        return { ok: true, json: async () => ({ tokens: { deepgram: "test", openai: "ek_test" }, openaiSetup: { type: "transcription" }, errors: { gemini: "Gemini unavailable" } }) };
      }
      if (url === "/api/live-intent") {
        const body = JSON.parse(options.body);
        intentRequests.push(body);
        if (body.includeCleanup && intentRequests.filter((request) => request.includeCleanup).length === 1) {
          return { ok: false, json: async () => ({
            error: "Test: rate limited",
            recovery: { transcript: "Rule-based version of provider speech.",
              fields: { amount_lkr: "28550", nic: null, nic_suffix: "1235V" }, nicCandidate: "942561235V" },
          }) };
        }
        return { ok: true, json: async () => ({
          intent: "payment_dispute", fields: { nic: null, nic_suffix: "1235V" },
          nicCandidate: body.includeCleanup ? "942561235V" : undefined,
          fieldEvidence: { payment_time: "හවස හතරයි විතර", email: "නිමල් ජයසූරිය 88 gmail.com" },
          cleanedTranscript: body.includeCleanup ? cleaned : undefined,
          reconstructionPrompt: body.includeCleanup ? "Write supported numbers in digits." : undefined,
        }) };
      }
      assert.ok(url.startsWith("assets/"));
      return { ok: true, arrayBuffer: async () => new ArrayBuffer(0) };
    },
    setTimeout: () => 0, clearTimeout() {}, setInterval: () => 0, clearInterval() {},
  });
  nodes["live-recording"].value = "urban_fast/original";
  nodes["live-recording"].callbacks.change();
  await nodes["live-stream"].callbacks.click();
  const visible = nodes["live-feeds"].children.filter((panel) => !panel.hidden);
  assert.deepEqual(visible.map((panel) => panel.className.split(" ").at(-1)), ["deepgram", "gemini", "openai"]);
  assert.equal(visible[1].children[0].children[1].textContent, "Gemini unavailable");
  assert.equal(visible[1].children[1].hidden, true);
  assert.equal(visible[2].children[0].children[1].textContent, "API credits exhausted");
  assert.equal(visible[2].children[1].hidden, true);
  assert.equal(nodes["live-provider-notices"].hidden, true);

  player.onended();
  await new Promise(setImmediate);
  nodes["live-review"].open = true;
  nodes["live-review"].callbacks.toggle();
  const button = nodes["live-review-run-cleanup"];
  assert.equal(button.hidden, false);
  assert.equal(button.textContent, "Run full-call cleanup");
  assert.equal(intentRequests.some((request) => request.includeCleanup), false);
  const request = button.callbacks.click();
  assert.equal(button.disabled, true);
  await request;
  assert.equal(button.textContent, "Retry cleanup");
  assert.equal(button.disabled, false);
  assert.match(nodes["live-review-cleanup-mode"].textContent, /Test: rate limited.*Showing rule-based recovery/);
  assert.equal(transcriptText(nodes["live-review-llm"]), "Rule-based version of provider speech.");
  assert.match(nodes["live-review-llm-score"].textContent, /Rule-based recovery/);
  assert.match(nodes["live-resolved-fields"].textContent, /Amount \(LKR\).*Extracted: 28550.*Corrected NIC ending.*Extracted: 1235V/);
  assert.equal(nodes["live-review-prompt"].hidden, true);
  await button.callbacks.click();
  assert.equal(button.hidden, true);
  assert.equal(nodes["live-review-cleanup-mode"].textContent, "Full-call cleanup");
  assert.equal(transcriptText(nodes["live-review-llm"]), cleaned);
  assert.equal(nodes["live-review-prompt"].hidden, false);
  assert.equal(nodes["live-review-prompt-text"].textContent, "Write supported numbers in digits.");
  assert.match(nodes["live-intent-rows"].children[0].textContent, /1\/7 fields correct.*Final NIC · Needs confirmation.*Possible: 942561235V/);
  assert.match(nodes["live-resolved-fields"].textContent, /Final NIC · Needs confirmation.*Possible: 942561235V/);
  assert.match(nodes["live-resolved-fields"].textContent, /Payment time · Minutes missing.*Heard: හවස හතරයි විතර/);
  assert.match(nodes["live-resolved-fields"].textContent, /Email address · Needs confirmation.*Heard: නිමල් ජයසූරිය 88 gmail\.com/);
  assert.deepEqual(intentRequests.filter((entry) => entry.includeCleanup), [
    { text: raw, includeFields: true, includeCleanup: true },
    { text: raw, includeFields: true, includeCleanup: true },
  ]);
});

test("OpenAI input keeps the resampling phase and commits speech at a pause", () => {
  const input = wire.openaiInput();
  const readSamples = (packet) => {
    const bytes = Buffer.from(JSON.parse(packet).audio, "base64");
    return Array.from({ length: bytes.length / 2 }, (_, index) => bytes.readInt16LE(index * 2));
  };
  assert.deepEqual(readSamples(input.append(new Int16Array([0]).buffer)[0]), [0]);
  assert.deepEqual(readSamples(input.append(new Int16Array([3000]).buffer)[0]), [1000, 3000]);

  const turn = wire.openaiInput();
  assert.equal(turn.append(new Int16Array(320).fill(6000).buffer).length, 1);
  for (let i = 0; i < 19; i++) assert.equal(turn.append(new Int16Array(320).buffer).length, 1);
  const packets = turn.append(new Int16Array(320).buffer);
  assert.equal(JSON.parse(packets[1]).type, "input_audio_buffer.commit");
  assert.deepEqual(turn.finish(), []);
});

test("OpenAI joins deltas and keeps committed turn order when finals arrive out of order", () => {
  const transcript = wire.openaiTranscript();
  transcript.read({ type: "input_audio_buffer.committed", item_id: "one" }, 1);
  transcript.read({ type: "input_audio_buffer.committed", item_id: "two", previous_item_id: "one" }, 2);
  transcript.read({ type: "conversation.item.input_audio_transcription.delta", item_id: "one", delta: "Hel" }, 2.2);
  assert.deepEqual(transcript.read({ type: "conversation.item.input_audio_transcription.delta", item_id: "one", delta: "lo" }, 2.4), [[2.4, "Hello", false]]);
  assert.deepEqual(transcript.text(), { raw: "", interim: "Hello" });
  transcript.read({ type: "conversation.item.input_audio_transcription.completed", item_id: "two", transcript: "Second" }, 3);
  transcript.read({ type: "conversation.item.input_audio_transcription.completed", item_id: "one", transcript: "First" }, 4);
  assert.deepEqual(transcript.text(), { raw: "First Second", interim: "" });
});

test("microphone worklet produces 20 ms PCM packets and flushes its tail", () => {
  const packets = [];
  const AudioWorkletProcessor = class {
    port = { postMessage: (value) => packets.push(value) };
  };
  let Processor;
  vm.runInNewContext(load("mic-pcm.js"), {
    AudioWorkletProcessor, registerProcessor(_name, type) { Processor = type; },
  });
  const worklet = new Processor();
  const block = new Float32Array(128).fill(1);
  block[0] = -1;
  for (let i = 0; i < 4; i++) worklet.process([[block]]);
  assert.equal(packets.length, 1);
  assert.equal(packets[0].byteLength, 640);
  assert.deepEqual(Array.from(new Int16Array(packets[0]).slice(0, 2)), [-32768, 32767]);
  worklet.port.onmessage({ data: "stop" });
  assert.equal(packets[1].byteLength, 384);
  assert.equal(packets[2], "flushed");
  worklet.process([[block]]);
  assert.equal(packets.length, 3);
});

test("recording automatically streams to configured providers and shares identical cleanup while it plays", async () => {
  const sent = { deepgram: [], gemini: [], "gemini-4-live": [], openai: [], azure: [] };
  const final = "\u0dc3\u0dd2 fiber package 2048 account number එක 022552";
  const spokenAccount = final.replace("022552", "බිංදු දෙකයි විසි පහයි පනස් දෙක");
  const short = "\u0dc4\u0dbb\u0dd2";
  const clocks = [];
  const keepAlive = [];
  let tick;
  let startupHeartbeat;
  let completeGeminiSetup;
  let audioTime = 1;
  let wallTime = 123;
  let playing = false;
  let contextClosed = false;
  let azureClosed = false;
  let azureRecognizer;
  let deepgramSocket;
  const destination = {};
  const playback = {
    connect(output) { assert.equal(output, destination); },
    start(when) { assert.equal(when, audioTime); playing = true; },
  };
  class Socket extends EventTarget {
    static OPEN = 1;
    static CLOSING = 2;
    readyState = 0;
    bufferedAmount = 0;
    constructor(url, protocols) {
      super();
      this.provider = { "api.deepgram.com": "deepgram", "api.openai.com": "openai" }[url.hostname] || "gemini";
      if (this.provider === "deepgram") deepgramSocket = this;
      if (this.provider === "openai") {
        assert.equal(url.searchParams.get("intent"), "transcription");
        assert.deepEqual(Array.from(protocols), ["realtime", "openai-insecure-api-key.ek_test"]);
      }
      queueMicrotask(() => {
        this.readyState = Socket.OPEN;
        this.dispatchEvent(new Event("open"));
      });
    }
    emit(data) {
      const event = new Event("message");
      event.data = JSON.stringify(data);
      this.dispatchEvent(event);
    }
    send(payload) {
      const message = typeof payload === "string" ? JSON.parse(payload) : null;
      if (message?.type === "session.update") {
        assert.equal(message.session.type, "transcription");
        this.emit({ type: "session.updated" });
        return;
      }
      if (message?.type === "input_audio_buffer.commit") {
        this.emit({ type: "input_audio_buffer.committed", item_id: "turn-1" });
        this.emit({ type: "conversation.item.input_audio_transcription.completed", item_id: "turn-1", transcript: final });
        return;
      }
      if (message?.type === "input_audio_buffer.append") {
        sent.openai.push(Buffer.from(message.audio, "base64"));
        if (sent.openai.length === 1) this.emit({ type: "conversation.item.input_audio_transcription.delta", item_id: "turn-1", delta: "\u0dc3" });
        return;
      }
      if (message?.setup) {
        if (message.setup.model === "models/gemini-4-live") {
          this.provider = "gemini-4-live";
          this.emit({ setupComplete: {} });
        } else completeGeminiSetup = () => this.emit({ setupComplete: {} });
        return;
      }
      if (message?.type === "KeepAlive") {
        assert.equal(this.provider, "deepgram");
        keepAlive.push(message);
        return;
      }
      if (message?.type === "CloseStream" || message?.realtimeInput?.audioStreamEnd) {
        if (message?.type === "CloseStream") {
          this.readyState = Socket.CLOSING;
          this.dispatchEvent(new Event("close"));
        } else this.emit({ serverContent: { inputTranscription: { text: final } } });
        return;
      }
      assert.ok(playing);
      sent[this.provider].push(message
        ? Buffer.from(message.realtimeInput.audio.data, "base64") : Buffer.from(payload));
      if (sent[this.provider].length === 1) {
        const text = "\u0dc3";
        this.emit(this.provider === "deepgram"
          ? { type: "Results", is_final: false, channel: { alternatives: [{ transcript: text }] } }
          : { serverContent: { interimInputTranscription: { text } } });
      }
      if (this.provider === "deepgram" && sent.deepgram.length === 2) {
        this.emit({ type: "Results", is_final: true, speech_final: true, channel: { alternatives: [{ transcript: final }] } });
      }
    }
    close() { this.readyState = Socket.CLOSING; }
  }
  class TestAudioContext {
    state = "running";
    sampleRate = 48000;
    destination = destination;
    get currentTime() { return audioTime; }
    async resume() {}
    async close() { this.state = "closed"; contextClosed = true; }
    createBufferSource() { return playback; }
  }
  class TestOfflineAudioContext {
    constructor(_channels, _length, rate) { assert.equal(rate, 16000); }
    async decodeAudioData() {
      return {
        length: 640, numberOfChannels: 1, duration: 0.04,
        getChannelData: () => new Float32Array(640).fill(0.5),
      };
    }
  }
  const SpeechSDK = {
    PropertyId: { Speech_SegmentationSilenceTimeoutMs: 1 },
    OutputFormat: { Detailed: 1 },
    ResultReason: { RecognizedSpeech: 3 },
    SpeechConfig: { fromAuthorizationToken(token, region) {
      assert.equal(token, "azure-session-fixture");
      assert.equal(region, "southeastasia");
      return { setProperty(id, value) { assert.deepEqual([id, value], [1, "400"]); } };
    } },
    AudioStreamFormat: { getWaveFormatPCM(...format) { assert.deepEqual(format, [16000, 16, 1]); return format; } },
    AudioConfig: { fromStreamInput: (input) => input },
    AudioInputStream: { createPushStream() {
      return {
        write(bytes) {
          assert.ok(playing);
          sent.azure.push(Buffer.from(bytes));
          if (sent.azure.length === 1) azureRecognizer.recognizing(null, { result: { text: "\u0dc3" } });
        },
        close() {
          queueMicrotask(() => {
            const json = JSON.stringify({ NBest: [{ Lexical: spokenAccount }] });
            azureRecognizer.recognized(null, { result: { text: final, reason: 3, json } });
            azureRecognizer.sessionStopped();
          });
        },
      };
    } },
    SpeechRecognizer: class {
      constructor(config) {
        assert.equal(config.speechRecognitionLanguage, "si-LK");
        assert.equal(config.outputFormat, 1);
        azureRecognizer = this;
      }
      startContinuousRecognitionAsync() { queueMicrotask(() => this.sessionStarted()); }
      close() { azureClosed = true; }
    },
  };
  const requested = [];
  const cleanupBodies = [];
  const intentBodies = [];
  let releaseSecondCleanup;
  const audio = "assets/code-phone-fan.wav";
  const { nodes } = initDashboard("#live", {
    URL, btoa, WebSocket: Socket, AudioContext: TestAudioContext, OfflineAudioContext: TestOfflineAudioContext, AbortController, SpeechSDK,
    performance: { now: () => wallTime },
    async fetch(url, options) {
      if (url === "/api/live-session" && options.method === "GET") {
        return { ok: true, json: async () => ({ providers: ["deepgram", "gemini", "gemini-4-live", "openai", "azure", "groq"] }) };
      }
      requested.push(url);
      if (url === audio) return { ok: true, arrayBuffer: () => new Blob([fs.readFileSync(path.join(site, audio))]).arrayBuffer() };
      if (url === "/api/live-cleanup") {
        const body = JSON.parse(options.body);
        cleanupBodies.push(body);
        if (cleanupBodies.length === 2) await new Promise((resolve) => { releaseSecondCleanup = resolve; });
        return { ok: true, json: async () => { wallTime += 680; return { text: `${body.text}.`, model: "qwen/qwen3.8-27b", apiMs: 620 }; } };
      }
      if (url === "/api/live-intent") {
        const body = JSON.parse(options.body);
        assert.deepEqual(Object.keys(body), body.includeFields ? ["text", "includeFields", "includeCleanup"] : ["text"]);
        intentBodies.push(body.text);
        const intent = body.text.includes(short) ? "internet_uses" : "unclear";
        const fields = body.includeFields ? { news_research: true } : undefined;
        const cleanedTranscript = body.includeCleanup ? "Full-call transcription returned by the model." : undefined;
        return { ok: true, json: async () => ({ intent, fields, cleanedTranscript }) };
      }
      if (url === "/api/groq-transcribe") {
        assert.deepEqual(Buffer.from(JSON.parse(options.body).audio, "base64"), Buffer.concat(sent.deepgram));
        return { ok: true, json: async () => ({ text: final, apiMs: 660 }) };
      }
      assert.equal(url, "/api/live-session");
      assert.equal(options.method, "POST");
      assert.deepEqual(JSON.parse(options.body), { compareGemini4: true });
      return { ok: true, json: async () => ({
        tokens: { deepgram: "ephemeral-test", gemini: "auth_tokens/test", "gemini-4-live": "auth_tokens/test-4", openai: "ek_test" },
        geminiSetup: { model: "models/gemini-3.8-live" },
        gemini4Setup: { model: "models/gemini-4-live" },
        openaiSetup: { type: "transcription" },
        groqEnabled: true,
        azureSession: { token: "azure-session-fixture", region: "southeastasia" },
      }) };
    },
    setInterval(callback, delay) {
      if (delay === 3000) startupHeartbeat = callback;
      else tick = callback;
      return delay;
    },
    clearInterval() {},
    setTimeout(callback, delay) {
      if (delay >= 8000) return 0;
      clocks.push({ callback, delay });
      return clocks.length;
    },
    clearTimeout() {},
  });
  assert.deepEqual(requested, []);
  await new Promise(setImmediate);
  const readyRows = nodes["live-feeds"].children.filter((panel) => !panel.hidden);
  assert.deepEqual(readyRows.map((panel) => panel.className.split(" ").at(-1)), ["deepgram", "gemini", "gemini-4-live", "azure", "openai", "groq"]);
  assert.match(readyRows.at(-1).children[0].children[0].children[0].textContent, /4 s chunks/);
  nodes["live-llm"].checked = true;
  nodes["live-review"].open = true;
  nodes["live-review"].callbacks.toggle();
  nodes["live-recording"].value = "code_switch/phone_fan";
  nodes["live-recording"].callbacks.change();
  nodes["live-reference"].value = `${final} ${final} ${short}`;
  nodes["live-reference"].callbacks.input();
  const starting = nodes["live-stream"].callbacks.click();
  await new Promise(setImmediate);
  assert.equal(playing, false);
  startupHeartbeat();
  assert.deepEqual(keepAlive, [{ type: "KeepAlive" }]);
  assert.equal(sent.deepgram.length, 0);
  completeGeminiSetup();
  await starting;
  assert.deepEqual(requested, [audio, "/api/live-session"]);
  assert.equal(playback.buffer.length, 640);
  assert.equal(playing, true);
  startupHeartbeat();
  assert.equal(keepAlive.length, 1);
  assert.match(nodes["live-status"].textContent, /Playing and streaming/);
  assert.equal(readyRows[0].children[1].children[3].hidden, true);
  assert.equal(nodes["live-progress"].hidden, false);
  assert.equal(nodes["live-progress"].max, 0.04);
  assert.ok(nodes["live-feeds"].children.every((panel) => !panel.hidden));
  assert.equal(readyRows[4].children[1].hidden, false);
  assert.equal(readyRows[4].children[2].hidden, false);
  for (const panel of nodes["live-feeds"].children.filter((entry) => !entry.className.endsWith("groq"))) {
    const [transcript, timing] = panel.children[1].children;
    assert.equal(transcript.children[0].textContent, "\u0dc3");
    assert.equal(timing.textContent, "Interim received at recording 0:00.0");
  }
  assert.equal(sent.deepgram.length, 1);
  assert.equal(clocks[0].delay, 20);
  audioTime += 0.02;
  tick();
  assert.ok(Math.abs(nodes["live-progress"].value - 0.02) < 0.000001);
  clocks.shift().callback();
  assert.equal(sent.deepgram.length, 2);
  assert.deepEqual(sent.deepgram, sent.gemini);
  assert.deepEqual(sent.gemini, sent["gemini-4-live"]);
  assert.deepEqual(sent.deepgram, sent.azure);
  assert.equal(sent.deepgram[0].byteLength, 640);
  assert.equal(sent.openai.length, 2);
  assert.equal(sent.openai[0].byteLength, 960);
  assert.equal(sent.openai[0].readInt16LE(0), sent.deepgram[0].readInt16LE(0));
  assert.equal(clocks.length, 0);
  assert.equal(playing, true);
  assert.deepEqual(cleanupBodies, [{ text: final, context: "" }]);
  assert.equal(requested.includes("/api/groq-transcribe"), false);
  await new Promise(setImmediate);
  assert.match(nodes["live-intent-reference"].textContent, /Explain why they use the internet/);
  assert.match(nodes["live-intent-rows"].children[0].textContent, /Nova-3.*Provisional abstention/);
  assert.equal(nodes["live-intent-results"].open, true);
  const emitDeepgram = (transcript, isFinal, start = 1) => deepgramSocket.emit({
    type: "Results", start, is_final: isFinal, speech_final: isFinal, channel: { alternatives: [{ transcript }] },
  });
  const liveText = nodes["live-feeds"].children[0].children[1].children[0];
  nodes["live-stage"].value = "llm";
  nodes["live-stage"].callbacks.change();
  const interimNumber = final.replace("2048", "2058");
  emitDeepgram(final.replace("2048", "2999"), false, 0.5);
  emitDeepgram(interimNumber, false);
  emitDeepgram(spokenAccount, false);
  emitDeepgram(final, true);
  emitDeepgram(short, false);
  assert.deepEqual(cleanupBodies, [{ text: final, context: "" }, { text: final, context: final }]);
  assert.equal(liveText.children[0].textContent, `${final}.`);
  assert.equal(liveText.children[1].className, "waiting");
  assert.equal(liveText.children[2].className, "interim");
  assert.equal(liveText.children[2].textContent.trim(), short);
  emitDeepgram(short, true);
  assert.equal(cleanupBodies.length, 2);
  releaseSecondCleanup();
  await new Promise(setImmediate);
  assert.deepEqual(cleanupBodies[2], { text: short, context: `${final}\n${final}` });
  assert.deepEqual(liveText.children.map((child) => child.textContent), [`${final}.`, ` ${final}.`, ` ${short}.`]);
  assert.match(nodes["live-status"].textContent, /Playing and streaming/);
  assert.equal(transcriptText(nodes["live-review-raw"]), `${final} ${final} ${short}`);
  assert.equal(transcriptText(nodes["live-review-llm"]), `${final}. ${final}. ${short}.`);
  assert.equal(nodes["live-review-llm-score"].textContent, "Score after complete output · Streaming cleanup");
  assert.equal(nodes["number-review"].hidden, false);
  assert.equal(nodes["number-changes"].children.length, 2);
  const amountSelect = nodes["number-changes"].children[0].children[1];
  assert.deepEqual(amountSelect.children.map((option) => option.value), ["", "2058"]);
  amountSelect.value = "2058";
  amountSelect.callbacks.change();
  assert.equal(nodes["reviewed-result"].hidden, false);
  assert.equal(transcriptText(nodes["reviewed-transcript"]), `${final} ${interimNumber} ${short}`);
  assert.equal(transcriptText(nodes["live-review-raw"]), `${final} ${final} ${short}`);
  nodes["live-stage"].value = "raw";
  nodes["live-stage"].callbacks.change();
  playback.onended();
  assert.equal(sent.openai[2].byteLength, 2880);
  assert.equal(nodes["live-progress"].value, 0.04);
  assert.equal(contextClosed, false);
  await new Promise(setImmediate);
  assert.equal(azureClosed, true);
  assert.equal(cleanupBodies.length, 3);
  wallTime += 5000;
  clocks.shift().callback();
  await new Promise(setImmediate);
  assert.equal(contextClosed, true);
  assert.equal(azureClosed, true);
  assert.equal(cleanupBodies.length, 3);
  assert.equal(requested.filter((url) => url === "/api/groq-transcribe").length, 1);
  assert.match(nodes["live-status"].textContent, /complete/i);
  assert.equal(nodes["live-review-cleanup-mode"].textContent, "Full-call cleanup");
  assert.equal(transcriptText(nodes["live-review-llm"]), "Full-call transcription returned by the model.");
  assert.ok(intentBodies.includes(`${final} ${final} ${short}`));
  const [intentRow] = nodes["live-intent-rows"].children;
  assert.deepEqual(intentRow.children.slice(0, 3).map((cell) => cell.textContent), ["Nova-3", "Explain why they use the internet", "Match"]);
  assert.match(intentRow.children[3].textContent, /1\/5 fields correct.*Expected: Yes.*Extracted: Yes/);
  assert.match(nodes["live-intent-summary"].textContent, /1\/6 scored providers matched/);
  const deepgramAccuracy = readyRows[0].children[1].children[3];
  assert.equal(deepgramAccuracy.hidden, false);
  assert.equal(deepgramAccuracy.textContent, "WER 0.0% · CER 0.0%");
  assert.equal(nodes["live-review-raw-score"].textContent, "CER 0.0% · WER 0.0%");
  assert.notEqual(nodes["live-review-llm-score"].textContent, "CER 0.0% · WER 0.0%");
  nodes["live-review-provider"].value = "gemini-4-live";
  nodes["live-review-provider"].callbacks.change();
  assert.equal(transcriptText(nodes["live-review-raw"]), final);
  nodes["live-review-provider"].value = "azure";
  nodes["live-review-provider"].callbacks.change();
  assert.equal(transcriptText(nodes["live-review-raw"]), final);
  assert.equal(nodes["live-review-run-cleanup"].textContent, "Run full-call cleanup");
  await nodes["live-review-run-cleanup"].callbacks.click();
  assert.equal(transcriptText(nodes["live-review-llm"]), "Full-call transcription returned by the model.");
  const numberSelect = nodes["number-changes"].children[0].children[1];
  assert.deepEqual(numberSelect.children.map((option) => option.value), ["", "002552"]);
  assert.match(nodes["number-changes"].textContent, /Recognized words: බිංදු දෙකයි/);
  numberSelect.value = "002552";
  numberSelect.callbacks.change();
  assert.equal(transcriptText(nodes["reviewed-transcript"]), final.replace("022552", "002552"));
  assert.equal(transcriptText(nodes["live-review-raw"]), final);
  assert.ok(nodes["live-review-raw"].children.some((word) => word.className === "diff-missing"));
  assert.ok(nodes["live-review-llm"].children.some((word) => word.className === "diff-missing"));
  for (const panel of nodes["live-feeds"].children) {
    const [transcript, timing, note] = panel.children[1].children;
    const [, details] = panel.children[2].children;
    const [summary, table] = details.children;
    assert.equal(panel.children[0].children[1].textContent, "Complete");
    assert.equal(transcript.children[0].textContent, panel.className.endsWith("deepgram") ? `${final} ${final} ${short}` : final);
    assert.match(timing.textContent, /Final received at /);
    assert.match(summary.children[1].textContent, /total$/);
    const rows = table.children[2].children;
    assert.deepEqual(rows.map((row) => row.children[0].textContent), ["STT final", "Queue wait", "LLM cleanup"]);
    assert.match(rows[1].children[2].textContent, /(?:ms|s)$/);
    assert.match(rows[2].children[2].textContent, /(?:ms|s)$/);
    assert.match(note.textContent, /qwen\/qwen3\.8-27b API 620 ms|Shared cleanup request/);
  }
  nodes["live-stage"].value = "llm";
  nodes["live-stage"].callbacks.change();
  assert.notEqual(deepgramAccuracy.textContent, "WER 0.0% · CER 0.0%");
  for (const panel of [readyRows[0], readyRows[3]]) {
    assert.equal(panel.children[1].children[0].children[0].textContent, "Full-call transcription returned by the model.");
  }
  for (const panel of [readyRows[1], readyRows[2], readyRows[4], readyRows[5]]) {
    assert.equal(panel.children[1].children[0].children[0].textContent, `${final}.`);
  }
});

test("intent endpoint keeps the expected label out of the model input and rejects unknown labels", async (t) => {
  const key = process.env.GROQ_API_KEY;
  const googleKey = process.env.GOOGLE_API_KEY;
  process.env.GOOGLE_API_KEY = "example-intent-fallback-key";
  process.env.GROQ_API_KEY = "example-intent-key";
  t.after(() => {
    if (key === undefined) delete process.env.GROQ_API_KEY;
    else process.env.GROQ_API_KEY = key;
    if (googleKey === undefined) delete process.env.GOOGLE_API_KEY;
    else process.env.GOOGLE_API_KEY = googleKey;
  });
  let transcript = "I paid online but the merchant never received my card payment. NIC 111111234X, sorry, last part 1236X.";
  let output = "payment_dispute";
  let fallbackCount = 0;
  t.mock.method(globalThis, "fetch", async (url, options) => {
    if (url.startsWith("https://generativelanguage.googleapis.com/")) {
      fallbackCount++;
      assert.equal(options.headers["x-goog-api-key"], "example-intent-fallback-key");
      return { ok: false, status: 429 };
    }
    assert.equal(url, "https://api.groq.com/openai/v1/chat/completions");
    if (output === null) return { ok: false, status: 429 };
    const { messages, response_format: responseFormat, max_completion_tokens: budget } = JSON.parse(options.body);
    assert.match(messages[0].content, /payment_dispute/);
    assert.match(messages[0].content, /internet_uses/);
    assert.deepEqual(JSON.parse(messages[1].content), { transcript });
    if (output.startsWith("{")) {
      assert.equal(responseFormat.type, "json_object");
      assert.ok(budget < 2000);
    }
    return { ok: true, json: async () => ({ choices: [{ finish_reason: "stop", message: { content: output } }] }) };
  });
  const request = { method: "POST", body: { text: transcript, expected: "internet_uses" } };
  const response = {
    setHeader() {}, status(code) { this.code = code; return this; }, json(body) { this.body = body; },
  };
  await liveIntent(request, response);
  assert.equal(response.code, 200);
  assert.equal(response.body.intent, "payment_dispute");
  output = "new_label";
  await liveIntent(request, response);
  assert.equal(response.code, 502);
  assert.equal(response.body.intent, undefined);

  request.body.includeFields = true;
  request.body.includeCleanup = true;
  output = JSON.stringify({ intent: "payment_dispute", fields: {
    nic: "111111234X", amount_lkr: "28,550", debited_merchant_missing: true, email: "unverified", other: "discard",
  }, cleanedTranscript: "I made an online card payment, but the merchant never received it. NIC 111111234X, sorry, ending 1236X." });
  await liveIntent(request, response);
  assert.equal(response.code, 200);
  assert.equal(fallbackCount, 1);
  assert.equal(response.body.fields.nic, "111111236X");
  assert.equal(response.body.fields.nic_suffix, "1236X");
  assert.match(response.body.cleanedTranscript, /online card payment/);
  assert.equal(response.body.fields.amount_lkr, "28550");
  assert.equal(response.body.fields.email, null);
  assert.equal(response.body.fields.other, undefined);
  assert.equal(response.body.nicCandidate, undefined);

  transcript = "My payment was debited but the merchant never received it. ඊයේ හවස හතරයි විතර. NIC 94 25 61 24 V, sorry, the ending is 12 35 V. මගේ email එක නිමල් ජයසූරිය 88 gmail.com.";
  request.body.text = transcript;
  output = JSON.stringify({ intent: "payment_dispute", fields: { nic: "942561241235", payment_time: "16:45", email: "unspoken@example.com" }, cleanedTranscript: transcript });
  await liveIntent(request, response);
  assert.equal(response.code, 200);
  assert.equal(response.body.fields.nic, null);
  assert.equal(response.body.fields.nic_suffix, "1235V");
  assert.equal(response.body.nicCandidate, "942561235V");
  assert.equal(response.body.fields.payment_time, null);
  assert.equal(response.body.fields.email, null);
  assert.deepEqual(response.body.fieldEvidence, { payment_time: "හවස හතරයි විතර", email: "නිමල් ජයසූරිය 88 gmail.com" });

  transcript = "I need to dispute an online payment. My email is test.name@example.com.";
  request.body.text = transcript;
  output = JSON.stringify({ intent: "payment_dispute", fields: { email: "test.name@example.com" }, cleanedTranscript: transcript });
  await liveIntent(request, response);
  assert.equal(response.body.fields.email, "test.name@example.com");
  assert.equal(response.body.fieldEvidence, undefined);

  transcript = "එකවුන්ට් නම්බර් එක 0245 889210. ටෙක්නිෂන් කෙනෙක් එවන්න පුළුවන් නම් හෙට උදේ 9:30 ට විතර ආ නැහැ නැහැ 10:30 ට විතර එන්න කියන්නකෝ.";
  request.body.text = transcript;
  output = JSON.stringify({ intent: "internet_outage_technician", fields: { corrected_visit_time: "09:30", account: "0245889210" }, cleanedTranscript: transcript });
  await liveIntent(request, response);
  assert.equal(response.code, 200);
  assert.equal(response.body.fields.corrected_visit_time, "10:30");
  assert.equal(response.body.fields.account, "0245889210");

  transcript = "මගේ ක් රඩිට් කාඩ් එකෙන් රුපියල් 28,500ක් 50ක් deduct වෙලා හැබැයි merchant ට ගිහින් නෑ. මගේ එස නම්බ් එක 94 25යි 61යි 24යි v අ නෑ නැ සොරි අන්තිමට 12 35 වීන්න ඕනේ.";
  request.body.text = transcript;
  output = null;
  await liveIntent(request, response);
  assert.equal(response.code, 429);
  assert.match(response.body.error, /rate-limited/);
  assert.equal(response.body.intent, undefined);
  assert.equal(response.body.cleanedTranscript, undefined);
  assert.match(response.body.recovery.transcript, /credit card.*28,550/);
  assert.equal(response.body.recovery.fields.amount_lkr, "28550");
  assert.equal(response.body.recovery.fields.nic, null);
  assert.equal(response.body.recovery.fields.nic_suffix, "1235V");
  assert.equal(response.body.recovery.nicCandidate, "942561235V");
});

test("spoken NIC resolution applies a full restatement or a suffix correction without inventing missing digits", () => {
  assert.equal(resolveSpokenNic("NIC number එක... 111100001234. ආ නෑ, 111100001243. Phone number එක තියෙනවා."), "111100001243");
  assert.equal(resolveSpokenNic("NIC number එක 942561234V—නෑ නෑ, සොරි, අන්තිමට 1235V."), "942561235V");
  assert.equal(resolveSpokenNic("මගේ එන් අයි සී 94 යි 25 යි 60 එකයි 200 තිස් හතරයි වී. ආ නෑ සොරි අන්තිමට 12 35 වී එන්න ඕනෙ."), "942561235V");
  assert.equal(resolveSpokenNic("NIC number එක 94256... ආ නෑ, අන්තිමට 1235V."), null);
  assert.equal(spokenNicSuffix("NIC number එක 94256... ආ නෑ, අන්තිමට 12 35 වී."), "1235V");
  const partialLegacyNic = "මගේ nic නම්බ් එක ඉන්න පොඩ්ඩක් 94 25යි 61යි 24යි v අ නෑ නෑ සොරි අන්තිමට 12 35යි තියෙන්න ඕනේ";
  assert.equal(spokenNicSuffix(partialLegacyNic), "1235V");
  assert.equal(resolveSpokenNic(partialLegacyNic, "942561241235"), null);
  assert.equal(inferLegacyNic(partialLegacyNic), "942561235V");
  assert.equal(inferLegacyNic("NIC 94256224V, sorry, the last part is 1235V."), null);
  assert.equal(inferLegacyNic("NIC 9425612V, sorry, the last part is 1235V."), null);
  assert.equal(inferLegacyNic("NIC 942561234V, sorry, the last part is 1235V."), null);
  assert.equal(resolveSpokenNic("NIC number එක 942561234V... ආ නෑ, අන්තිමට...", "942561234V"), null);
  assert.equal(resolveSpokenNic("NIC number එක 942561234V. Email එක අලුත්."), "942561234V");
});

test("visit time resolution uses the last supported spoken correction", () => {
  assert.equal(correctedVisitTime("හෙට උදේ 9.30ට විතර—ආ, නෑ, 10.30ට විතර එන්ට කියන්ටකෝ."), "10:30");
  assert.equal(correctedVisitTime("උදේ නවයයි තිහයි, ආ නැහැ දහය හමාරට එන්න."), "10:30");
  assert.equal(correctedVisitTime("9:30 a.m., no, make it 10:30, sorry, 11:15."), "11:15");
  assert.equal(correctedVisitTime("සවස 2:30ට, ආ නැහැ 3:30ට."), "15:30");
  assert.equal(correctedVisitTime("The technician can come at 9:30 or 10:30."), null);
  assert.equal(correctedVisitTime("ටෙක්නිෂන් කෙනෙක් 9:30 ට විතර එන්න."), null);
});

test("noisy Nova-3 output merges the split rupee amount and keeps the corrected ending without inventing the full NIC", () => {
  const text = "හැලෝ මට මගේ ක් රඩිට් කාඩ් එකේ එකක් ගැන පොඩ්ඩක් දැනගන්න ඕනේ ඊයේ හවස හතරයි විතර මම ඔන්ලයින් පේමන්ට් එකක් කළා රුපියල් 28500ක් 50ක් ඒක මගේ එකවුන්ට් එකෙන් දිඩක් වෙලා තියෙනවා හැබැයි මර්න්ට් එකට ගිහින් නැහැ කියලා ඇප් එකේ පෙන්නන්නේ. මගේ එස නම්බ් එක ඉන්න පොඩ්ඩක් 94 25යි 61යි 24යි v අ නෑ නැ සොරි අන්තිමට 12 35 වීන්න ඕනේ අ මගේ ඉමේල් එක අපැහැදිලියි.";
  assert.equal(spokenSplitRupees(text), "28550");
  assert.equal(spokenSplitRupees("රුපියල් 28500ක් හෝ 50ක්"), null);
  assert.equal(spokenSplitRupees("රුපියල් 28501ක් 50ක්"), null);
  assert.equal(spokenSplitRupees("28500ක් 50ක්"), null);
  assert.match(normalizePaymentTranscript(text), /credit card.*online payment.*28,550.*account එකෙන් deduct.*merchant/);
  assert.equal(approximateHour(text), "හවස හතරයි විතර");
  assert.equal(approximateHour("ඊයේ හවස 4.45ට විතර"), null);
  assert.equal(partialEmail("මගේ ඉමේල් එක නිමල් ජයසූරිය 88 gmailල.com ඒක චෙක් කරන්න"), "නිමල් ජයසූරිය 88 gmailල.com");
  assert.equal(partialEmail("මගේ ඊමේල් එක නිමල් ජයසූරිය 88 ජීමේල් ඩොට් කොම්"), "නිමල් ජයසූරිය 88 ජීමේල් ඩොට් කොම්");
  assert.equal(spokenNicSuffix(text, true), "1235V");
  const reconstructed = "NIC number 94 25 61 24 V. නෑ සොරි අන්තිමට 12 35 V වෙන්න ඕනේ.";
  assert.equal(formatVerifiedNicEnding(text, reconstructed), reconstructed.replace("12 35 V", "1235V"));
  const conflicting = reconstructed.replace("12 35 V", "12 36 V");
  assert.equal(formatVerifiedNicEnding(text, conflicting), conflicting);
  assert.equal(resolveSpokenNic(text, "942561241235", true), null);
  assert.equal(inferLegacyNic(text, true), "942561235V");
  assert.equal(spokenNicSuffix("මගේ එස නම්බ් එක 94 25 61 24 අ නෑ සොරි අන්තිමට 12 35", true), null);
});

test("cleanup preserves numbers, dialect and email while allowing supported formatting", async (t) => {
  const key = process.env.GOOGLE_API_KEY;
  const groqKey = process.env.GROQ_API_KEY;
  delete process.env.GROQ_API_KEY;
  process.env.GOOGLE_API_KEY = "example-cleanup-key";
  t.after(() => {
    if (key === undefined) delete process.env.GOOGLE_API_KEY;
    else process.env.GOOGLE_API_KEY = key;
    if (groqKey === undefined) delete process.env.GROQ_API_KEY;
    else process.env.GROQ_API_KEY = groqKey;
  });
  const text = "\u0dc3\u0dd2 2048";
  let context = "\u0db8\u0dda fiber package 2048";
  let input = text;
  let output = `${text}.`;
  let digitDictation = false;
  const fetch = t.mock.method(globalThis, "fetch", async (url, options) => {
    if (url.startsWith("https://api.groq.com/")) {
      assert.equal(options.headers.Authorization, "Bearer example-groq-key");
      const { model, reasoning_effort, messages } = JSON.parse(options.body);
      assert.equal(model, "qwen/qwen3.8-27b");
      assert.equal(reasoning_effort, "none");
      assert.match(messages[0].content, digitDictation ? /Return only ASCII digits/ : /Return only the corrected current chunk/);
      assert.match(messages[0].content, /බිංදු දෙකයි.*00/);
      assert.deepEqual(JSON.parse(messages[1].content), digitDictation ? { text: input } : { text: input, context });
      return { ok: true, json: async () => ({ choices: [{ finish_reason: "stop", message: { content: output } }] }) };
    }
    assert.match(url, /gemini-3\.5-flash-lite:generateContent$/);
    assert.equal(options.headers["x-goog-api-key"], "example-cleanup-key");
    const request = JSON.parse(options.body);
    assert.equal(request.generationConfig.thinkingConfig.thinkingLevel, "MINIMAL");
    assert.match(request.systemInstruction.parts[0].text, /බිංදු දෙකයි.*00/);
    assert.deepEqual(JSON.parse(request.contents[0].parts[0].text), { text: input, context });
    return { ok: true, json: async () => ({ candidates: [{ finishReason: "STOP", content: { parts: [{ text: output }] } }] }) };
  });
  const response = () => ({
    headers: {}, setHeader(name, value) { this.headers[name] = value; },
    status(code) { this.code = code; return this; }, json(body) { this.body = body; },
  });
  const invalid = response();
  await liveCleanup({ method: "POST", body: { text: " " } }, invalid);
  assert.equal(invalid.code, 400);
  await liveCleanup({ method: "POST", body: { text, context: "x".repeat(481) } }, invalid);
  assert.equal(invalid.code, 400);
  assert.equal(fetch.mock.callCount(), 0);

  const valid = response();
  await liveCleanup({ method: "POST", body: { text, context } }, valid);
  assert.equal(valid.code, 200);
  assert.equal(valid.headers["Cache-Control"], "no-store");
  assert.equal(valid.body.text, `${text}.`);
  assert.ok(Number.isFinite(valid.body.apiMs));

  output = text.replace("2048", "2049");
  const rejected = response();
  await liveCleanup({ method: "POST", body: { text, context } }, rejected);
  assert.equal(rejected.code, 422);
  assert.equal(rejected.body.text, undefined);
  output = `${context}\n${text}`;
  const repeatedContext = response();
  await liveCleanup({ method: "POST", body: { text, context } }, repeatedContext);
  assert.equal(repeatedContext.code, 422);
  assert.equal(repeatedContext.body.text, undefined);

  process.env.GROQ_API_KEY = "example-groq-key";
  output = `${text}.`;
  const fast = response();
  await liveCleanup({ method: "POST", body: { text, context } }, fast);
  assert.equal(fast.code, 200);
  assert.equal(fast.body.model, "qwen/qwen3.8-27b");

  input = "අප්පා රවුටර් එකට රුපියල් 28550. හෙට උදේ 9.30ට—නෑ 10.30ට. අකවුන්ට් number එක 0045 8892 10. NIC 1234 v. email test.name@example.com.";
  const formatted = "අප්පා Router එකට රුපියල් 28,550. හෙට උදේ 9:30ට—නෑ 10:30ට. Account number එක 0045-8892-10. NIC 1234V. email test.name@example.com.";
  output = formatted;
  const allowed = response();
  await liveCleanup({ method: "POST", body: { text: input, context } }, allowed);
  assert.equal(allowed.code, 200, allowed.body.error);
  assert.equal(allowed.body.text, formatted);
  for (const candidate of [
    formatted.replace("28,550", "28,551"),
    formatted.replace("9:30ට—නෑ ", ""),
    formatted.replace("0045-8892-10", "045-8892-10"),
    formatted.replace("test.name@example.com", "testname@example.com"),
    formatted.replace("රුපියල් 28,550", "රුපියල් -28,550"),
    formatted.replace("Router", "modem"),
  ]) {
    output = candidate;
    const blocked = response();
    await liveCleanup({ method: "POST", body: { text: input, context } }, blocked);
    assert.equal(blocked.code, 422);
  }

  const zeroPairs = [
    ["බිංදු දෙකයි", "00", 200],
    ["බිංදු දෙකක්.", "00.", 200],
    ["account number එක බින්දු දෙකයි 25 52", "Account number එක 002552", 200],
    ["account number එක බිංදු දෙකයි, විසි පහයි, පනස් දෙකයි", "Account number එක 00, විසි පහයි, පනස් දෙකයි", 200],
    ["බිංදු දෙකයි", "0", 422],
    ["බිංදුව දෙක", "00", 422],
    ["account number එක බිංදු දෙකයි 25 52", "Account number එක 002553", 422],
    ["account number එක බිංදු දෙකයි 25 52", "Account number එක 022552", 422],
    ["account number එක 022552", "Account number එක 002552", 422],
  ];
  context = "කලින් කිව්වේ බිංදු දෙකයි.";
  for (const [spoken, candidate, code] of zeroPairs) {
    input = spoken;
    output = candidate;
    const result = response();
    await liveCleanup({ method: "POST", body: { text: input, context } }, result);
    assert.equal(result.code, code, `${spoken} → ${candidate}`);
    assert.equal(result.body.text, code === 200 ? candidate : undefined);
  }

  digitDictation = true;
  input = "බින්දුවයි එකසිය. තිස් පහයි. 321 යි. 554 යි. ආ බින්දු දෙකයි. දෙකේම තුනයි. පහේ හතරයි. අ.";
  output = "0135321554002225555";
  const dictation = response();
  await liveCleanup({ method: "POST", body: { text: input, digitDictation } }, dictation);
  assert.equal(dictation.code, 200);
  assert.equal(dictation.body.text, output);
  output = output.slice(1);
  const lostLeadingZero = response();
  await liveCleanup({ method: "POST", body: { text: input, digitDictation } }, lostLeadingZero);
  assert.equal(lostLeadingZero.code, 422);
  assert.match(lostLeadingZero.body.error, /verify every digit/);
  const previousCalls = fetch.mock.callCount();
  const unclear = response();
  await liveCleanup({ method: "POST", body: { text: "ආ ඉතිරිය 02", digitDictation } }, unclear);
  assert.equal(unclear.code, 422);
  assert.match(unclear.body.error, /Some groups were unclear/);
  assert.equal(fetch.mock.callCount(), previousCalls);
});

test("Groq STT validates the chunk and wraps its PCM without changing samples", async (t) => {
  const key = process.env.GROQ_API_KEY;
  process.env.GROQ_API_KEY = "example-groq-key";
  t.after(() => {
    if (key === undefined) delete process.env.GROQ_API_KEY;
    else process.env.GROQ_API_KEY = key;
  });
  const pcm = Buffer.alloc(640, 7);
  const upstream = t.mock.method(globalThis, "fetch", async (url, options) => {
    assert.equal(url, "https://api.groq.com/openai/v1/audio/transcriptions");
    assert.equal(options.body.get("language"), "si");
    const wav = Buffer.from(await options.body.get("file").arrayBuffer());
    assert.equal(wav.readUInt32LE(24), 16000);
    assert.deepEqual(wav.subarray(44), pcm);
    return { ok: true, json: async () => ({ text: "\u0dc3\u0dd2" }) };
  });
  const response = () => ({ setHeader() {}, status(code) { this.code = code; return this; }, json(body) { this.body = body; } });
  const invalid = response();
  await groqTranscribe({ method: "POST", body: { audio: "!" } }, invalid);
  assert.equal(invalid.code, 400);
  assert.equal(upstream.mock.callCount(), 0);
  const valid = response();
  await groqTranscribe({ method: "POST", body: { audio: pcm.toString("base64") } }, valid);
  assert.equal(valid.code, 200);
  assert.equal(valid.body.text, "\u0dc3\u0dd2");
});

test("session endpoint lists configured providers without minting tokens and starts them automatically", async (t) => {
  const keys = ["DEEPGRAM_API_KEY", "GOOGLE_API_KEY", "GEMINI_API_KEY", "OPENAI_API_KEY", "GROQ_API_KEY", "AZURE_SPEECH_KEY", "AZURE_SPEECH_REGION", "LIVE_TEST_ENABLED"];
  const original = new Map(keys.map((key) => [key, process.env[key]]));
  for (const key of keys) {
    delete process.env[key];
  }
  t.after(() => {
    for (const [key, value] of original) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  });
  const fetch = t.mock.method(globalThis, "fetch", async (url, options) => {
    if (url.includes("deepgram")) return { ok: false, status: 403 };
    if (url.endsWith("/issueToken")) {
      assert.equal(url, "https://southeastasia.api.cognitive.microsoft.com/sts/v1.0/issueToken");
      assert.equal(options.headers["Ocp-Apim-Subscription-Key"], "example-azure-secret");
      return { ok: true, text: async () => "azure-token-test" };
    }
    const setup = JSON.parse(options.body);
    if (url.startsWith("https://api.openai.com/")) {
      assert.equal(url, "https://api.openai.com/v1/realtime/client_secrets");
      assert.equal(options.headers.Authorization, "Bearer example-openai-secret");
      assert.equal(setup.expires_after.seconds, 20);
      assert.equal(setup.session.type, "transcription");
      assert.equal(setup.session.audio.input.transcription.model, "gpt-live-transcribe");
      assert.equal(setup.session.audio.input.turn_detection, null);
      assert.equal(setup.session.audio.input.format.rate, 24000);
      return { ok: true, json: async () => ({ value: "ek_test" }) };
    }
    assert.equal(setup.uses, 1);
    assert.equal(setup.bidiGenerateContentSetup.inputAudioTranscription.languageCodes[0], "si");
    assert.match(setup.bidiGenerateContentSetup.systemInstruction.parts[0].text, /බිංදු දෙකයි.*00.*බිංදුව, දෙක.*02/);
    const name = setup.bidiGenerateContentSetup.model === "models/gemini-4-live" ? "auth_tokens/test-4" : "auth_tokens/test-only";
    return { ok: true, json: async () => ({ name }) };
  });
  const makeResponse = () => ({
    headers: {}, setHeader(name, value) { this.headers[name] = value; },
    status(code) { this.code = code; return this; },
    json(body) { this.body = body; },
  });
  const disabled = makeResponse();
  await liveSession({ method: "POST" }, disabled);
  assert.equal(disabled.code, 503);
  assert.match(disabled.body.error, /API key in Vercel/);
  process.env.GROQ_API_KEY = "example-groq-key";
  const onlyGroq = makeResponse();
  await liveSession({ method: "POST" }, onlyGroq);
  assert.equal(onlyGroq.code, 200);
  assert.equal(onlyGroq.body.groqEnabled, true);
  process.env.GOOGLE_API_KEY = "example-google-secret";
  const crossSite = makeResponse();
  await liveSession({ method: "POST", headers: { "sec-fetch-site": "cross-site" } }, crossSite);
  assert.equal(crossSite.code, 403);
  assert.equal(fetch.mock.callCount(), 0);
  const onlyGemini = makeResponse();
  await liveSession({ method: "POST" }, onlyGemini);
  assert.equal(onlyGemini.code, 200);
  assert.deepEqual(onlyGemini.body.tokens, { gemini: "auth_tokens/test-only" });
  const tokenSetup = JSON.parse(fetch.mock.calls[0].arguments[1].body).bidiGenerateContentSetup;
  const socketSetup = wire.connection("gemini", onlyGemini.body.tokens.gemini, onlyGemini.body.geminiSetup).setup;
  assert.deepEqual(JSON.parse(socketSetup).setup, tokenSetup);
  assert.match(onlyGemini.body.errors.openai, /Set OPENAI_API_KEY/);
  assert.match(onlyGemini.body.errors.deepgram, /Set DEEPGRAM_API_KEY/);
  assert.equal(fetch.mock.callCount(), 1);
  const compared = makeResponse();
  await liveSession({ method: "POST", body: { compareGemini4: true } }, compared);
  assert.equal(compared.code, 200);
  assert.deepEqual(compared.body.tokens, { gemini: "auth_tokens/test-only", "gemini-4-live": "auth_tokens/test-4" });
  const comparisonSetup = JSON.parse(fetch.mock.calls[2].arguments[1].body).bidiGenerateContentSetup;
  assert.deepEqual(compared.body.gemini4Setup, comparisonSetup);
  assert.equal(comparisonSetup.model, "models/gemini-4-live");
  process.env.DEEPGRAM_API_KEY = "example-deepgram-secret";
  process.env.OPENAI_API_KEY = "example-openai-secret";
  const granted = makeResponse();
  await liveSession({ method: "POST", headers: { "sec-fetch-site": "same-origin" } }, granted);
  assert.equal(granted.code, 200);
  assert.equal(granted.headers["Cache-Control"], "no-store");
  assert.deepEqual(granted.body.tokens, { gemini: "auth_tokens/test-only", openai: "ek_test" });
  assert.match(granted.body.errors.deepgram, /403/);
  process.env.AZURE_SPEECH_KEY = "example-azure-secret";
  process.env.AZURE_SPEECH_REGION = "bad.host";
  const invalidAzure = makeResponse();
  await liveSession({ method: "POST" }, invalidAzure);
  assert.equal(invalidAzure.code, 200);
  assert.match(invalidAzure.body.errors.azure, /AZURE_SPEECH_REGION/);
  const beforeDiscovery = fetch.mock.callCount();
  const configured = makeResponse();
  await liveSession({ method: "GET" }, configured);
  assert.equal(configured.code, 200);
  assert.deepEqual(configured.body, { providers: ["deepgram", "gemini", "openai", "groq", "gemini-4-live"] });
  assert.equal(fetch.mock.callCount(), beforeDiscovery);
  delete process.env.DEEPGRAM_API_KEY;
  delete process.env.GOOGLE_API_KEY;
  delete process.env.OPENAI_API_KEY;
  process.env.AZURE_SPEECH_REGION = "SoutheastAsia";
  const configuredAzure = makeResponse();
  await liveSession({ method: "GET" }, configuredAzure);
  assert.deepEqual(configuredAzure.body, { providers: ["azure", "groq"] });
  assert.equal(fetch.mock.callCount(), beforeDiscovery);
  const withAzure = makeResponse();
  await liveSession({ method: "POST" }, withAzure);
  assert.equal(withAzure.code, 200);
  assert.deepEqual(withAzure.body.tokens, {});
  assert.deepEqual(withAzure.body.azureSession, { token: "azure-token-test", region: "southeastasia" });
  assert.doesNotMatch(JSON.stringify(withAzure.body), /example-.*secret/);
  assert.doesNotMatch(JSON.stringify(granted.body), /example-.*secret/);
});

test("Show results pauses and reveals both transcripts and captured cleanup", async () => {
  const { nodes, data } = initDashboard();
  await nodes.play.callbacks.click();
  nodes.results.callbacks.click();
  assert.equal(nodes.audio.paused, true);
  assert.equal(nodes.position.value, nodes.position.max);
  assert.match(nodes["deepgram-status"].textContent, /captured/i);
  assert.match(nodes["gemini-status"].textContent, /captured/i);
  assert.equal(transcriptText(nodes["llm-output"]), data.clips[0].cleanup.deepgram.text);
  assert.ok(nodes["llm-output"].children.some((word) => word.className?.startsWith("diff-")));
  assert.equal(nodes["deepgram-text"].scrollTop, 0);
  nodes.audio.callbacks.ended();
  assert.equal(nodes.position.value, nodes.position.max);
  assert.equal(nodes["player-status"].textContent, "Showing all captured results.");
});

test("accuracy uses edits and ignores cosmetic formatting", () => {
  assert.deepEqual(core.score("Hello, world!", " hello WORLD "), { wer: 0, cer: 0 });
  assert.equal(core.score("one two", "one").wer, 0.5);
  assert.equal(core.score("one", "one two three").wer, 2);
  assert.equal(core.score("\u0dc3\u0dd2\u0d82\u0dc4\u0dbd", "\u0dc3\u0dd2\u0d82\u0dc4\u0dbd").cer, 0);
  assert.equal(core.score("...", "hello"), null);
});

test("word highlights align substitutions, insertions and omissions without changing the output", () => {
  const reference = "One, absent stay two anchor last!";
  const output = "ONE stay too anchor added last.";
  const pieces = core.diffWords(reference, output);
  assert.deepEqual(pieces.filter((piece) => piece.kind).map(({ kind, text, target }) => [kind, text, target]), [
    ["missing", "absent", undefined], ["changed", "too", "two"], ["extra", "added", undefined],
  ]);
  assert.equal(pieces.filter((piece) => piece.kind !== "missing").map((piece) => piece.text).join(""), output);
  assert.deepEqual(core.diffWords("Hello, world!", " hello WORLD "), [{ text: " hello WORLD " }]);
  assert.deepEqual(core.diffWords("නිදහස් සෞඛ්‍ය පහසුකම්", "නිදහස පහසුකම්").filter((piece) => piece.kind)
    .map(({ kind, text, target }) => [kind, text, target]), [["changed", "නිදහස", "නිදහස්"], ["missing", "සෞඛ්‍ය", undefined]]);
});

test("first text, Sinhala script, interim and final come from the replay clock", () => {
  const feed = [[1, "hello", false], [2, "\u0dc3\u0dd2", true]];
  assert.equal(core.observe(feed, 0.9).first, null);
  assert.equal(core.observe(feed, 1.1).interim, "hello");
  assert.equal(core.observe(feed, 1.1).firstSinhala, null);
  assert.equal(core.observe(feed, 2).firstSinhala, 2);
  assert.equal(core.observe(feed, 2).firstFinal, 2);
});

test("site contains six simulated cases with matched audio and cleanup", () => {
  const { data } = initDashboard();
  assert.equal(data.clips.length, 6);
  assert.equal(data.metrics.calls.length, 3);
  assert.doesNotMatch(load("assets/demo-data.js"), /real_call_|API_KEY|my_recordings/u);
  for (const clip of data.clips) {
    assert.match(clip.audio, /^assets\/(pause|code)-(clean|g711_alaw|telephone_noise_10db)\.wav$/);
    assert.equal(fs.readFileSync(path.join(site, clip.audio)).subarray(0, 4).toString(), "RIFF");
    assert.ok(clip.speechStart < clip.speechEnd && clip.speechEnd <= clip.duration);
    for (const id of ["deepgram", "gemini"]) {
      assert.ok(clip.events[id].length && clip.raw[id].length);
      assert.ok(clip.events[id].every((event, i, arr) => i === 0 || event[0] >= arr[i - 1][0]));
      assert.ok(clip.cleanup[id].text && clip.cleanup[id].seconds > 0);
    }
  }
});

test("dashboard plays, updates metrics, scores complete stages and keeps references by scenario", async () => {
  const { nodes, data } = initDashboard();
  const clip = data.clips[0];
  assert.equal(nodes.metrics.children.length, 2);
  assert.equal(nodes["call-rows"].children.length, 3);
  assert.equal(nodes["deepgram-interims"].textContent, 0);
  await nodes.play.callbacks.click();
  assert.equal(nodes["play-label"].textContent, "Pause");
  await nodes.play.callbacks.click();
  assert.equal(nodes["play-label"].textContent, "Play");
  nodes.position.value = "20";
  nodes.position.callbacks.input();
  assert.ok(nodes["deepgram-interims"].textContent > 0);
  assert.match(nodes["llm-output"].textContent, /full transcript/);
  nodes.reference.value = clip.raw.deepgram;
  nodes.reference.callbacks.input();
  assert.match(nodes["raw-score"].textContent, /complete/);
  nodes.position.value = nodes.position.max;
  nodes.position.callbacks.input();
  assert.equal(nodes["raw-score"].textContent, "CER 0.0% \u00b7 WER 0.0%");
  assert.equal(transcriptText(nodes["llm-output"]), clip.cleanup.deepgram.text);
  nodes["cleanup-provider"].value = "gemini";
  nodes["cleanup-provider"].callbacks.change();
  assert.equal(transcriptText(nodes["llm-output"]), clip.cleanup.gemini.text);
  nodes.restart.callbacks.click();
  assert.equal(nodes.audio.currentTime, 0);
  assert.equal(nodes["deepgram-arrival"].textContent, "\u2014");
  nodes.clip.value = "pause_and_talk/g711_alaw";
  nodes.clip.callbacks.change();
  assert.equal(nodes.reference.value, clip.raw.deepgram);
  nodes.scenario.value = "code_switch";
  nodes.scenario.callbacks.change();
  assert.match(nodes.audio.src, /code-g711_alaw/);
  assert.match(nodes.reference.value, /^මම වැඩියෙන්ම අන්තර්ජාලය/);
});
