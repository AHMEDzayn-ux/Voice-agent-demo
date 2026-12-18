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
  // Checkboxes start as the HTML declares them.
  for (const [, id, value, checked] of html.matchAll(/<input id="([^"]+)" type="checkbox"(?: value="([^"]*)")?( checked)?/g)) {
    nodes[id].value = value || "on";
    nodes[id].checked = Boolean(checked);
  }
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
  const { testCases, benchmarkResults, ...settings } = runtime;
  const browser = {
    document: { getElementById: (id) => nodes[id], createElement: node },
    requestAnimationFrame: () => 1, cancelAnimationFrame() {}, performance: { now: () => 123 },
    // file: keeps the Benchmarks tab from calling the benchmark server unless a test asks for it.
    location: { hash: initialHash, protocol: "file:", hostname: "" },
    setTimeout, clearTimeout,
    history: { replaceState(_state, _title, hash) { browser.location.hash = hash; } },
    Blob, atob, AbortSignal,
    URL: { createObjectURL: () => "blob:test-call", revokeObjectURL() {} },
    listeners: {},
    devicePixelRatio: 2, addEventListener(name, callback) { this.listeners[name] = callback; },
    ...settings,
  };
  browser.window = browser;
  const sandbox = vm.createContext(browser);
  for (const file of ["recorded-scenarios.js", "intent-labels.js", "demo-core.js", "live-wire.js", "live-azure.js", "benchmark-data.js", "benchmark.js", "app.js", "live.js"]) {
    if (file === "benchmark.js" && benchmarkResults) browser.BenchmarkResults = benchmarkResults;
    if (file === "app.js" && testCases) {
      Object.assign(browser.RecordedScenarios, testCases);
    }
    vm.runInContext(load(file), sandbox, { filename: file });
  }
  return { nodes, browser };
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

test("comparison tabs remain keyboard accessible with an empty catalog", async () => {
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
  assert.equal(nodes.play.disabled, true);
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
  assert.equal(result.nova.toFixed(2), "48.00");
  assert.equal(result.geminiTranscribe.toFixed(2), "64.00");
  assert.equal(result.scribeV3.toFixed(2), "36.67");
  assert.equal(result.sarvamInr.toFixed(2), "4900.00");
  assert.equal(result.openaiTranscribe.toFixed(2), "45.00");
  // 166.67 h: the first 100 h at €0.43, the rest at €0.40.
  assert.equal(result.gladiaEur.toFixed(2), "69.67");
  assert.equal(result.mai.toFixed(2), "90.00");
  assert.equal(result.chariot, null);
  assert.equal(result.openai.toFixed(2), "170.00");
  assert.equal(result.geminiInput.toFixed(2), "50.00");
  assert.equal(result.geminiOutput.toFixed(2), "54.00");
  assert.equal(result.flashLite.toFixed(2), "25.30");
  assert.equal(result.groqBilledMinutes, 25000);
  assert.equal(result.groq.toFixed(2), "46.25");
  const partialChunk = core.estimateCosts({ ...usage, callMinutes: 3.05 });
  assert.ok(partialChunk.groq > result.groq);
  assert.equal(partialChunk.nova, result.nova);
  // Per-second billing rounds each call up to the next second: 180.3 s is billed as 181 s.
  const partSecond = core.estimateCosts({ ...usage, callerMinutes: 3.005 * 100, callMinutes: 3.005 });
  assert.equal(partSecond.billed.nova.toFixed(4), (181 * 100 / 60).toFixed(4));
  assert.equal(partSecond.billed.geminiTranscribe.toFixed(4), (180.32 * 100 / 60).toFixed(4));
  assert.equal(core.estimateCosts({ ...usage, callerMinutes: 10, callMinutes: 5 / 60 }).groqBilledMinutes, 40);
  assert.equal(core.estimateCosts({ ...usage, callerMinutes: 300 }).azureFree, true);
  assert.equal(core.estimateCosts({ ...usage, callMinutes: 0 }), null);
  const { nodes } = initDashboard();
  assert.equal(nodes["cost-nova"].textContent, "$48.00");
  assert.equal(nodes["cost-gemini-transcribe"].textContent, "$64.00");
  assert.equal(nodes["cost-gladia"].textContent, "€69.67");
  assert.equal(nodes["cost-sarvam"].textContent, "$53.14");
  assert.equal(nodes["cost-gemini"].textContent, "$104.00");
  assert.equal(nodes["cost-openai"].textContent, "$170.00");
  assert.equal(nodes["cost-azure"].textContent, "$166.67");
  assert.equal(nodes["cost-azure-free"].textContent, "Over the free F0 limit");
  assert.equal(nodes["cost-cleanup"].textContent, "$25.30");
  assert.equal(nodes["cost-qwen"].textContent, "$44.59");
  nodes.minutes.value = "20000";
  nodes.minutes.callbacks.input();
  assert.equal(nodes["cost-nova"].textContent, "$96.00");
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

test("benchmark catalog holds only exported recordings and publishes no old results", () => {
  const { nodes, browser } = initDashboard("#benchmark");
  const { recordings, groups } = browser.RecordedScenarios;
  assert.ok(recordings.every((recording) => /^assets\/recordings\/(si|ta|en)\/\w+\/tr\d+\.flac$/.test(recording.audio)));
  assert.ok(recordings.every((recording) => groups[recording.id.split("/")[0]]?.language === recording.language));
  if (!Object.keys(browser.BenchmarkResults).length) assert.match(nodes["intent-empty"].textContent, /No Tamil benchmark results are loaded yet/);
  assert.equal(nodes["intent-archive"], undefined);
  assert.equal(nodes["historic-latency"], undefined);
});

test("local replay pack imports without adding any provider request", async () => {
  const { nodes } = initDashboard();
  const pack = { version: 1, calls: [{
    audioBase64: "YQ==", duration: 1, speechStart: 0, speechEnd: 0.9,
    wave: Array(160).fill(0.3),
    events: { deepgram: [[1.1, "private test", true]], gemini: [[1.2, "private test", true]] },
  }] };
  await nodes["load-real"].callbacks.change({ target: { files: [{ size: 30, text: async () => JSON.stringify(pack) }] } });
  assert.equal(nodes.scenario.children.length, 1);
  assert.equal(nodes.scenario.value, "private/1");
  assert.equal(nodes.audio.src, "blob:test-call");
  nodes.results.callbacks.click();
  assert.equal(nodes["raw-output"].textContent, "private test");
  assert.equal(nodes["llm-output"].children[0].textContent, "Cleanup was unavailable for this stream.");
  const invalid = { ...pack, calls: [{ ...pack.calls[0], audioBase64: "https://example.com/audio" }] };
  await nodes["load-real"].callbacks.change({ target: { files: [{ size: 30, text: async () => JSON.stringify(invalid) }] } });
  assert.equal(nodes.scenario.children.length, 1);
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
  // Benchmarked models come first, best overall first.
  assert.deepEqual(visible.map((panel) => panel.className.split(" ").at(-1)), ["deepgram", "openai", "gemini"]);
  assert.equal(visible[1].children[0].children[1].textContent, "API key required");
  assert.equal(visible[1].children[1].hidden, true);
  assert.equal(visible[1].children[2].hidden, true);
  assert.match(visible[0].children[2].children[1].children[0].children[0].textContent, /Pipeline timings/);
  assert.equal(nodes["live-passcode"], undefined);
  assert.equal(nodes["live-load-real"], undefined);
  assert.equal(nodes["live-azure"], undefined);
  assert.equal(nodes["live-groq"], undefined);
  const recordings = nodes["live-recording"];
  const { recordings: catalog, groups } = browser.RecordedScenarios;
  const byLanguage = (code) => catalog.filter((recording) => recording.language === code);
  assert.deepEqual(recordings.children.map((group) => group.label), ["Sinhala recordings", "Tamil recordings", "English recordings"]);
  assert.equal(recordings.children[1].children.length, byLanguage("ta").length);
  assert.equal(recordings.value, byLanguage("si")[0].id);
  assert.equal(nodes["live-reference"].value, groups[byLanguage("si")[0].id.split("/")[0]].transcript);
  // Choosing English leaves only the English list.
  nodes["live-language"].value = "en";
  nodes["live-language"].callbacks.change();
  assert.deepEqual(recordings.children.map((group) => group.label), ["English recordings"]);
  assert.equal(recordings.value, byLanguage("en")[0].id);
  nodes["live-language"].value = "all";
  nodes["live-language"].callbacks.change();
  assert.equal(recordings.children.length, 3);
  // Digit dictation is a Transcript choice and shows its help.
  nodes["live-stage"].value = "digits";
  nodes["live-stage"].callbacks.change();
  assert.equal(nodes["live-digits-help"].hidden, false);
  nodes["live-stage"].value = "raw";
  nodes["live-stage"].callbacks.change();
  assert.equal(nodes["live-digits-help"].hidden, true);
  const input = nodes["live-file"];
  input.files = [{ name: "sample.mp3", size: 10 }];
  input.callbacks.change({ target: input });
  assert.equal(recordings.value, "local-file");
  assert.equal(recordings.children.at(-1).children[0].textContent, "sample.mp3");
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
    testCases: {
      recordings: [{ id: "urban_fast/test", scenario: "urban_fast", label: "Test payment", audio: "assets/test.wav" }],
      groups: { urban_fast: { intent: "payment_dispute", fields: { amount_lkr: "28550", payment_time: "16:45", nic: "942561235V", nic_suffix: "1235V", email: "fixture@example.test", debited_merchant_missing: true, needs_resolution_today: true } } },
    },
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
  nodes["live-recording"].value = "urban_fast/test";
  nodes["live-recording"].callbacks.change();
  await nodes["live-stream"].callbacks.click();
  const visible = nodes["live-feeds"].children.filter((panel) => !panel.hidden);
  assert.deepEqual(visible.map((panel) => panel.className.split(" ").at(-1)), ["deepgram", "openai", "gemini"]);
  assert.equal(visible[2].children[0].children[1].textContent, "Gemini unavailable");
  assert.equal(visible[2].children[1].hidden, true);
  assert.equal(visible[1].children[0].children[1].textContent, "API credits exhausted");
  assert.equal(visible[1].children[1].hidden, true);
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

test("microphone worklet produces 50 ms PCM packets and flushes its tail", () => {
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
  for (let i = 0; i < 7; i++) worklet.process([[block]]);
  assert.equal(packets.length, 1);
  assert.equal(packets[0].byteLength, 1600);
  assert.deepEqual(Array.from(new Int16Array(packets[0]).slice(0, 2)), [-32768, 32767]);
  worklet.port.onmessage({ data: "stop" });
  assert.equal(packets[1].byteLength, 192);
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
        length: 1600, numberOfChannels: 1, duration: 0.1,
        getChannelData: () => new Float32Array(1600).fill(0.5),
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
  const audio = "assets/test-stream.wav";
  const { nodes } = initDashboard("#live", {
    URL, btoa, WebSocket: Socket, AudioContext: TestAudioContext, OfflineAudioContext: TestOfflineAudioContext, AbortController, SpeechSDK,
    testCases: {
      recordings: [{ id: "code_switch/test", scenario: "code_switch", label: "Test mixed speech", audio }],
      groups: { code_switch: { intent: "internet_uses", fields: { news_research: true } } },
    },
    performance: { now: () => wallTime },
    async fetch(url, options) {
      if (url === "/api/live-session" && options.method === "GET") {
        return { ok: true, json: async () => ({ providers: ["deepgram", "gemini", "gemini-4-live", "openai", "azure", "groq"] }) };
      }
      requested.push(url);
      if (url === audio) return { ok: true, arrayBuffer: async () => new ArrayBuffer(0) };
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
      assert.deepEqual(JSON.parse(options.body), { compareGemini4: true, benchmarkModels: true, language: "si" });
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
  assert.deepEqual(readyRows.map((panel) => panel.className.split(" ").at(-1)), ["deepgram", "azure", "openai", "gemini-4-live", "gemini", "groq"]);
  assert.match(readyRows.at(-1).children[0].children[0].children[0].textContent, /4 s chunks/);
  nodes["live-stage"].value = "llm";
  nodes["live-review"].open = true;
  nodes["live-review"].callbacks.toggle();
  nodes["live-recording"].value = "code_switch/test";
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
  assert.equal(playback.buffer.length, 1600);
  assert.equal(playing, true);
  startupHeartbeat();
  assert.equal(keepAlive.length, 1);
  assert.match(nodes["live-status"].textContent, /Playing and streaming/);
  assert.equal(readyRows[0].children[1].children[3].hidden, true);
  assert.equal(nodes["live-progress"].hidden, false);
  assert.equal(nodes["live-progress"].max, 0.1);
  const streamed = ["deepgram", "gemini", "gemini-4-live", "azure", "openai", "groq"];
  const streamedPanels = nodes["live-feeds"].children.filter((panel) => streamed.includes(panel.className.split(" ").at(-1)));
  assert.equal(streamedPanels.length, streamed.length);
  assert.ok(streamedPanels.every((panel) => !panel.hidden));
  assert.equal(readyRows[4].children[1].hidden, false);
  assert.equal(readyRows[4].children[2].hidden, false);
  for (const panel of streamedPanels.filter((entry) => !entry.className.endsWith("groq"))) {
    const [transcript, timing] = panel.children[1].children;
    assert.equal(transcript.children[0].textContent, "\u0dc3");
    assert.equal(timing.textContent, "Interim received at recording 0:00.0");
  }
  assert.equal(sent.deepgram.length, 1);
  assert.equal(clocks[0].delay, 50);
  audioTime += 0.05;
  tick();
  assert.ok(Math.abs(nodes["live-progress"].value - 0.05) < 0.000001);
  clocks.shift().callback();
  assert.equal(sent.deepgram.length, 2);
  assert.deepEqual(sent.deepgram, sent.gemini);
  assert.deepEqual(sent.gemini, sent["gemini-4-live"]);
  assert.deepEqual(sent.deepgram, sent.azure);
  assert.equal(sent.deepgram[0].byteLength, 1600);
  assert.equal(sent.openai.length, 2);
  assert.equal(sent.openai[0].byteLength, 2400);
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
  const liveText = nodes["live-feeds"].children.find((panel) => panel.className.endsWith(" deepgram")).children[1].children[0];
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
  // 100 ms is already enough for OpenAI to commit, so no padding is appended.
  assert.equal(sent.openai.length, 2);
  assert.equal(nodes["live-progress"].value, 0.1);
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
  assert.match(intentRow.children[3].textContent, /1\/1 fields correct.*Expected: Yes.*Extracted: Yes/);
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
  for (const panel of streamedPanels) {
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
  for (const panel of [readyRows[0], readyRows[1]]) {
    assert.equal(panel.children[1].children[0].children[0].textContent, "Full-call transcription returned by the model.");
  }
  for (const panel of [readyRows[2], readyRows[3], readyRows[4], readyRows[5]]) {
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
  const keys = ["DEEPGRAM_API_KEY", "GOOGLE_API_KEY", "GEMINI_API_KEY", "OPENAI_API_KEY", "GROQ_API_KEY", "AZURE_SPEECH_KEY", "AZURE_SPEECH_REGION", "LIVE_TEST_ENABLED",
    "ELEVENLABS_API_KEY", "GLADIA_API_KEY"];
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
  assert.deepEqual(configured.body, { providers: ["deepgram", "gemini", "openai", "gemini-transcribe", "openai-transcribe", "groq", "gemini-4-live"] });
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
  assert.deepEqual(withAzure.body.azureSession, { token: "azure-token-test", region: "southeastasia", locale: "si-LK" });
  assert.doesNotMatch(JSON.stringify(withAzure.body), /example-.*secret/);
  assert.doesNotMatch(JSON.stringify(granted.body), /example-.*secret/);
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

test("live wire speaks the ElevenLabs and Gladia protocols", () => {
  const scribe = wire.connection("elevenlabs-v3", "sutkn_test", null, { language: "ta" });
  assert.equal(scribe.url.searchParams.get("token"), "sutkn_test");
  assert.equal(scribe.url.searchParams.get("model_id"), "scribe_v3_live");
  assert.equal(scribe.url.searchParams.get("language_code"), "ta");
  assert.equal(scribe.url.searchParams.get("audio_format"), "pcm_16000");
  assert.equal(scribe.ready({ message_type: "session_started" }), true);
  const bytes = new Uint8Array([1, 2, 3, 4]);
  const chunk = JSON.parse(wire.audioPacket("elevenlabs-v2", bytes));
  assert.deepEqual(Buffer.from(chunk.audio_base_64, "base64"), Buffer.from(bytes));
  assert.equal(chunk.commit, false);
  assert.equal(JSON.parse(wire.endPacket("elevenlabs-v2")).commit, true);
  assert.deepEqual(wire.transcripts("elevenlabs-v3", { message_type: "partial_transcript", text: "வணக்கம்" }, 1), [[1, "வணக்கம்", false]]);
  assert.deepEqual(wire.transcripts("elevenlabs-v3", { message_type: "committed_transcript", text: "வணக்கம்." }, 2), [[2, "வணக்கம்.", true]]);
  assert.equal(wire.providerError("elevenlabs-v3", { message_type: "quota_exceeded" }), "quota_exceeded");
  assert.equal(wire.keepAlivePacket("gemini"), null);
  const gladia = wire.connection("gladia", "wss://api.gladia.io/v2/live?token=abc", null);
  assert.equal(gladia.url.toString(), "wss://api.gladia.io/v2/live?token=abc");
  assert.equal(wire.audioPacket("gladia", bytes), bytes);
  assert.deepEqual(JSON.parse(wire.endPacket("gladia")), { type: "stop_recording" });
  assert.deepEqual(wire.transcripts("gladia", { type: "transcript", data: { is_final: true, utterance: { text: "சரி" } } }, 3), [[3, "சரி", true]]);
  const transcribe = wire.connection("gemini-transcribe", "auth_tokens/x", { model: "models/gemini-transcribe-live-1" });
  assert.match(transcribe.url.pathname, /BidiGenerateContentConstrained$/);
  assert.deepEqual(wire.transcripts("gemini-transcribe", { serverContent: { inputTranscription: { text: "சரி" } } }, 4), [[4, "சரி", true]]);
});

test("session endpoint mints benchmark-model credentials only when the live page asks", async (t) => {
  const keys = ["DEEPGRAM_API_KEY", "GOOGLE_API_KEY", "GEMINI_API_KEY", "OPENAI_API_KEY", "GROQ_API_KEY", "AZURE_SPEECH_KEY",
    "AZURE_SPEECH_REGION", "ELEVENLABS_API_KEY", "GLADIA_API_KEY"];
  const original = new Map(keys.map((key) => [key, process.env[key]]));
  for (const key of keys) delete process.env[key];
  t.after(() => {
    for (const [key, value] of original) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  });
  Object.assign(process.env, { GOOGLE_API_KEY: "example-google-secret", OPENAI_API_KEY: "example-openai-secret",
    ELEVENLABS_API_KEY: "example-eleven-secret", GLADIA_API_KEY: "example-gladia-secret" });
  const bodies = {};
  t.mock.method(globalThis, "fetch", async (url, options) => {
    const body = options.body ? JSON.parse(options.body) : null;
    if (url.includes("elevenlabs")) {
      assert.equal(url, "https://api.elevenlabs.io/v1/single-use-token/realtime_scribe");
      assert.equal(options.headers["xi-api-key"], "example-eleven-secret");
      return { ok: true, json: async () => ({ token: "sutkn_test" }) };
    }
    if (url.includes("gladia")) {
      bodies.gladia = body;
      return { ok: true, json: async () => ({ id: "g", url: "wss://api.gladia.io/v2/live?token=abc" }) };
    }
    if (url.includes("openai")) {
      bodies[body.session.audio.input.transcription.model] = body.session;
      return { ok: true, json: async () => ({ value: `ek_${body.session.audio.input.transcription.model}` }) };
    }
    const setup = body.bidiGenerateContentSetup;
    bodies[setup.model] = setup;
    return { ok: true, json: async () => ({ name: `auth_tokens/${setup.model.split("/")[1]}` }) };
  });
  const makeResponse = () => ({
    headers: {}, setHeader(name, value) { this.headers[name] = value; },
    status(code) { this.code = code; return this; },
    json(body) { this.body = body; },
  });
  const plain = makeResponse();
  await liveSession({ method: "POST", body: {} }, plain);
  assert.deepEqual(Object.keys(plain.body.tokens).sort(), ["gemini", "openai"]);
  const tamil = makeResponse();
  await liveSession({ method: "POST", body: { benchmarkModels: true, language: "ta" } }, tamil);
  assert.equal(tamil.code, 200);
  assert.deepEqual(tamil.body.tokens, {
    gemini: "auth_tokens/gemini-3.8-live", openai: "ek_gpt-live-transcribe",
    "gemini-transcribe": "auth_tokens/gemini-transcribe-live-1", "openai-transcribe": "ek_gpt-transcribe",
    "elevenlabs-v3": "sutkn_test", "elevenlabs-v2": "sutkn_test", gladia: "wss://api.gladia.io/v2/live?token=abc",
  });
  assert.deepEqual(bodies["models/gemini-transcribe-live-1"].inputAudioTranscription.languageCodes, ["ta-LK"]);
  assert.deepEqual(bodies["models/gemini-3.8-live"].inputAudioTranscription.languageCodes, ["ta-IN"]);
  assert.equal(bodies["gpt-transcribe"].audio.input.transcription.language, "ta");
  assert.deepEqual(bodies.gladia.language_config, { languages: ["ta"], code_switching: true });
  assert.deepEqual(tamil.body.geminiTranscribeSetup, bodies["models/gemini-transcribe-live-1"]);
  assert.doesNotMatch(JSON.stringify(tamil.body), /example-.*secret/);
});

test("benchmarks tab shows published results by language and audio version", () => {
  const row = (variation, provider, values) => ({
    variation, provider, attempts: 2, errors: 0, network_limited: 0, ttft_from_final: 0, forced_finals: 0, final_turns_missed: 0,
    pauses_missed: 0, pauses_total: 4, phantom_words_total: 0, silence_clips: 1, ttft_p90_ms: 900, commit_p90_ms: 1500, ...values,
  });
  const ta = {
    language: "ta", name: "Tamil", run_id: "r1", started: "2026-12-17T10:00:00Z", location: "local", site: null, git: "abc1234",
    repeats: 1, warmup: 0, stream: { chunkMs: 50, tailSeconds: 3, endpointingMs: 400 },
    clips: [{ id: "tr1", title: "Balance and card limit" }, { id: "tr5", title: "Silence" }],
    variations: [{ id: "original", label: "Original" }, { id: "telephony_noise", label: "Phone line + office noise" }],
    providers: [{ id: "deepgram/nova-3", label: "Deepgram Nova-3" }, { id: "sarvam/saaras:v4", label: "Sarvam Saaras v4" }],
    skipped: [{ id: "google/chirp_2", label: "Google Chirp 2", reason: "disabled" }],
    extraction: { scored: 8, model: "gemini-3.5-flash", prompt: "v2" },
    summary: [
      row("original", "deepgram/nova-3", { ttft_p50_ms: 600, commit_p50_ms: 1000, cer_mean: 0.12, entity_exact: 0.5, intent_accuracy: 1, slot_accuracy: 0.6 }),
      row("original", "sarvam/saaras:v4", { ttft_p50_ms: 550, commit_p50_ms: 800, cer_mean: 0.08, entity_exact: 0.75, intent_accuracy: 1, slot_accuracy: 0.8, network_limited: 1 }),
      row("telephony_noise", "deepgram/nova-3", { ttft_p50_ms: 700, commit_p50_ms: 1100, cer_mean: 0.2, entity_exact: 0.25 }),
      row("telephony_noise", "sarvam/saaras:v4", { ttft_p50_ms: 600, commit_p50_ms: 900, cer_mean: 0.1, entity_exact: 0.75 }),
    ],
    clipsDetail: [
      { variation: "original", provider: "sarvam/saaras:v4", clip: "tr1", cer_mean: 0.08, entity_exact: 0.5, commit_mean_ms: 800, phantom_words: null },
      { variation: "original", provider: "sarvam/saaras:v4", clip: "tr5", cer_mean: null, entity_exact: null, commit_mean_ms: null, phantom_words: 0 },
    ],
  };
  const { nodes } = initDashboard("#benchmark", { benchmarkResults: { ta } });
  assert.equal(nodes["bench-results"].hidden, false);
  assert.equal(nodes["intent-empty"].hidden, true);
  assert.match(nodes["bench-run-info"].textContent, /Local run.*home network.*1 run per recording.*50 ms chunks.*gemini-3\.5-flash \(prompt v2\)/);
  assert.match(nodes["bench-run-info"].textContent, /use a cloud run for latency decisions/);
  assert.deepEqual(nodes["bench-variation"].children.map((option) => option.value), ["original", "telephony_noise"]);
  nodes["bench-variation"].value = "original";
  nodes["bench-variation"].callbacks.change();
  const rows = nodes["bench-rows"].children;
  assert.deepEqual(rows.map((tr) => tr.children[0].textContent), ["1Sarvam Saaras v4", "2Deepgram Nova-3"]);
  assert.deepEqual(nodes["bench-ranking-rows"].children.map((tr) => tr.children[0].textContent), ["1Sarvam Saaras v4", "2Deepgram Nova-3"]);
  assert.equal(rows[0].children[5].textContent, "75.0%");
  assert.equal(rows[0].children[5].className, "best");
  assert.match(rows[0].children[9].textContent, /1 network-delayed/);
  assert.match(nodes["bench-degradation"].children[0].textContent, /Deepgram Nova-3Phone line \+ office noise\+8\.0 pts−25\.0 pts\+0\.10 s/);
  assert.match(nodes["bench-clip-rows"].children[0].textContent, /CER 8\.0%.*0 words on silence/);
  assert.match(nodes["bench-skipped"].textContent, /Google Chirp 2/);
  const verdict = nodes["bench-verdict"].children.map((item) => item.textContent);
  assert.equal(verdict[0], "Recommended");
  assert.match(verdict[1], /^Sarvam Saaras v4: 75\.0% of key fields right on phone line \+ office noise \(75\.0% on clean audio\)/);
  assert.ok(verdict.includes("Avoid"));
  assert.match(verdict[verdict.indexOf("Avoid") + 1], /Deepgram Nova-3 \(25\.0% key fields\)/);
  assert.match(verdict.at(-1), /Local run with 1 run per recording.*Not tested: Google Chirp 2/);
  nodes["bench-lang-si"].callbacks.click();
  assert.equal(nodes["bench-lang-si"]["aria-pressed"], "true");
  assert.equal(nodes["bench-results"].hidden, true);
  assert.match(nodes["intent-empty"].textContent, /No Sinhala benchmark results/);
  nodes["bench-lang-ta"].callbacks.click();
  assert.equal(nodes["bench-results"].hidden, false);
});

function apiResponse() {
  const response = { statusCode: 200, headers: {}, body: undefined };
  response.setHeader = (name, value) => { response.headers[name] = value; };
  response.status = (code) => { response.statusCode = code; return response; };
  response.json = (body) => { response.body = body; return response; };
  return response;
}

test("bench routes forward to the cloud benchmark server only with the passcode", async (t) => {
  const benchRun = require("../api/bench-run.js");
  const benchStatus = require("../api/bench-status.js");
  const keys = ["BENCH_WORKER_URL", "BENCH_WORKER_TOKEN", "BENCH_RUN_PASSCODE"];
  const original = new Map(keys.map((key) => [key, process.env[key]]));
  t.after(() => {
    for (const [key, value] of original) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  });
  for (const key of keys) delete process.env[key];
  let response = apiResponse();
  await benchStatus({ method: "GET", headers: {} }, response);
  assert.equal(response.statusCode, 503);

  Object.assign(process.env, { BENCH_WORKER_URL: "https://bench.example.com/", BENCH_WORKER_TOKEN: "example-worker-token-0123456789", BENCH_RUN_PASSCODE: "example-passcode" });
  const calls = [];
  t.mock.method(globalThis, "fetch", async (url, options) => {
    calls.push({ url, options });
    if (url.endsWith("/run")) return { status: 202, json: async () => ({ state: "running", language: "en", mode: "quick" }) };
    return { status: 200, json: async () => ({ state: "idle" }) };
  });
  response = apiResponse();
  await benchRun({ method: "POST", headers: {}, body: { language: "en", mode: "quick", passcode: "wrong-passcode" } }, response);
  assert.equal(response.statusCode, 401);
  assert.equal(calls.length, 0);
  response = apiResponse();
  await benchRun({ method: "POST", headers: { "sec-fetch-site": "cross-site" }, body: { language: "en", mode: "quick", passcode: "example-passcode" } }, response);
  assert.equal(response.statusCode, 403);
  response = apiResponse();
  await benchRun({ method: "POST", headers: {}, body: { language: "en", mode: "quick", passcode: "example-passcode" } }, response);
  assert.equal(response.statusCode, 202);
  assert.equal(response.body.location, "cloud");
  assert.equal(calls[0].url, "https://bench.example.com/run");
  assert.equal(calls[0].options.headers.Authorization, "Bearer example-worker-token-0123456789");
  assert.deepEqual(JSON.parse(calls[0].options.body), { language: "en", mode: "quick" });
  response = apiResponse();
  await benchStatus({ method: "GET", headers: {} }, response);
  assert.deepEqual(response.body, { state: "idle", location: "cloud" });
});

test("benchmarks tab on the website keeps local and cloud runs apart and sends the passcode", async () => {
  const older = { language: "en", name: "English", run_id: "old", published: "2026-12-17T06:00:00Z", started: "2026-12-17T05:00:00Z", location: "local",
    repeats: 1, warmup: 0, stream: { chunkMs: 50 }, clips: [], variations: [{ id: "original", label: "Original" }], providers: [], summary: [], clipsDetail: [] };
  const newer = { ...older, run_id: "cloud-run", published: "2026-12-18T06:00:00Z", location: "cloud", site: "Singapore" };
  const posts = [];
  const { nodes } = initDashboard("#benchmark", {
    benchmarkResults: { en: older },
    location: { hash: "#benchmark", protocol: "https:", hostname: "demo.example.com" },
    confirm: () => true,
    async fetch(url, options) {
      if (url === "/api/bench-results") return { ok: true, status: 200, json: async () => ({ en: newer }) };
      if (url === "/api/bench-status") return { ok: true, status: 200, json: async () => ({ state: "idle", location: "cloud" }) };
      posts.push(JSON.parse(options.body));
      return { ok: true, status: 202, json: async () => ({ state: "running", language: "en", mode: "quick", step: "streaming audio" }) };
    },
  });
  await new Promise(setImmediate);
  nodes["bench-lang-en"].callbacks.click();
  // The cloud run is the default view; the local run is offered next to it.
  assert.deepEqual(nodes["bench-source"].children.map((option) => option.value), ["local", "cloud"]);
  assert.equal(nodes["bench-source"].disabled, false);
  assert.match(nodes["bench-run-info"].textContent, /Cloud run.*Singapore/);
  nodes["bench-source"].value = "local";
  nodes["bench-source"].callbacks.change();
  assert.match(nodes["bench-run-info"].textContent, /Local run/);
  nodes["bench-source"].value = "cloud";
  nodes["bench-source"].callbacks.change();
  // A language with only a local run shows it, whichever run is selected.
  nodes["bench-lang-ta"].callbacks.click();
  assert.deepEqual(nodes["bench-source"].children.map((option) => option.value), []);
  nodes["bench-lang-en"].callbacks.click();
  assert.match(nodes["bench-rerun-status"].textContent, /Ready to rerun on the cloud benchmark server/);
  nodes["bench-passcode"].value = "example-passcode";
  await nodes["bench-rerun"].callbacks.click();
  assert.deepEqual(posts, [{ language: "en", mode: nodes["bench-mode"].value, passcode: "example-passcode" }]);
  assert.match(nodes["bench-rerun-status"].textContent, /Running the English/);
});
