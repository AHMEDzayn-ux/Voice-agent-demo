"use strict";

(() => {
  const get = (id) => document.getElementById(`bank-${id}`);
  const { post, bytes, openRecognizer, prepareSample, playSample, wait } = window.BankAudio;
  const { groups, recordings } = window.RecordedScenarios;
  const configurations = ["scenario", "recording", "language", "stt", "tts"];
  const names = { azure: "Azure Speech", gemini: "Gemini Live", deepgram: "Nova-3" };
  const intentNames = { balance: "Balance inquiry", dispute: "Missing card payment", hours: "Branch hours", lost_card: "Lost card",
    technician: "Internet outage / technician visit", prescription: "Prescription status / delivery", help: "Help / clarification" };
  const tools = { get_balance: "Balance lookup", get_dispute_status: "Dispute lookup", get_branch_hours: "Branch-hours lookup",
    verify_demo_customer: "Demo verification", get_outage_ticket: "Outage ticket lookup",
    get_prescription_delivery: "Prescription and delivery lookup", confirm_demo_slot: "Demo slot confirmation" };
  const labels = { si: "si", ta: "ta", en: "en" };
  const sampleAccount = "0045889210";
  const scenarios = {
    balance: {
      label: "Sample caller · balance and self-correction",
      text: {
        si: "මගේ account balance එක බලන්න පුළුවන්ද? … Account number එක බිංදුව බිංදුව හතර පහ අට අට නවය දෙක බිංදුව එක … ආ නෑ සොරි, බිංදුව බිංදුව හතර පහ අට අට නවය දෙක එක බිංදුව.",
        ta: "எனது account balance என்ன? … கணக்கு எண் பூஜ்ஜியம் பூஜ்ஜியம் நான்கு ஐந்து எட்டு எட்டு ஒன்பது இரண்டு பூஜ்ஜியம் ஒன்று … இல்லை, மன்னிக்கவும், பூஜ்ஜியம் பூஜ்ஜியம் நான்கு ஐந்து எட்டு எட்டு ஒன்பது இரண்டு ஒன்று பூஜ்ஜியம்.",
        en: "Can you check my balance? … My account number is zero zero four five eight eight nine two zero one. … No, sorry, it's zero zero four five eight eight nine two one zero.",
      },
    },
    dispute: {
      label: "Sample caller · missing card payment",
      text: {
        si: "මගේ credit card එකෙන් රුපියල් 28,550ක් deduct වෙලා, හැබැයි merchant ට payment එක ලැබිලා නැහැ. ඒ payment dispute එකේ status එක බලන්න පුළුවන්ද?",
        ta: "என் credit card இலிருந்து 28,550 ரூபாய் கழிக்கப்பட்டது. ஆனால் வணிகருக்குப் payment கிடைக்கவில்லை. அந்தப் புகாரின் நிலை என்ன?",
        en: "My card was debited for 28,550 rupees but the merchant never received the payment. Can you check my dispute?",
      },
    },
    hours: {
      label: "Sample caller · branch hours",
      text: { si: "හායි, මට ශාඛාව විවෘත කරන වේලාව දැනගන්න පුළුවන්ද?", ta: "வணக்கம், வங்கிக் கிளை எந்த நேரத்தில் திறந்திருக்கும்?", en: "Hi, what are your branch opening hours?" },
    },
  };
  let available = null;
  let session;
  let active;
  let lastReply;
  let replyUrl;
  let fallbackIdentity = sampleAccount;
  let correctionText;

  const settings = () => Object.fromEntries(configurations.map((key) => [key, get(key).value]));
  const status = (message) => { get("status").textContent = message; };
  const selected = (key) => get(key).selectedOptions[0]?.textContent ?? get(key).value;
  const time = (ms) => ms < 1000 ? `${Math.round(ms)} ms` : `${(ms / 1000).toFixed(1)} s`;
  const canUseStt = () => !available || available.includes(get("stt").value);
  const cloudVoiceForSample = () => {
    const voice = get("tts").value;
    if (["azure", "gemini"].includes(voice) && (!available || available.includes(voice))) return voice;
    return available?.includes("azure") ? "azure" : available?.includes("gemini") ? "gemini" : null;
  };

  function refreshControls() {
    const { scenario, language } = settings();
    const demo = scenarios[scenario];
    const archived = Object.hasOwn(groups, scenario);
    const picker = get("recording");
    if (archived && picker.dataset.scenario !== scenario) {
      picker.replaceChildren(...recordings.filter((entry) => entry.scenario === scenario)
        .map((entry) => new Option(entry.conditionLabel, entry.id)));
      picker.dataset.scenario = scenario;
    }
    get("recording-controls").hidden = !archived;
    get("sample-title").textContent = archived ? groups[scenario].label : demo.label;
    get("sample-text").lang = archived ? "si" : labels[language];
    get("sample-text").textContent = archived ? window.DEMO_REFERENCES[scenario] : demo.text[language];
    get("sample-audio").textContent = archived ? "Play recording through STT" : "Play sample through STT";
    get("sample-text-action").textContent = archived ? "Use reference transcript" : "Use sample text";
    get("sample-note").textContent = archived
      ? "The recording is in Sinhala. Use the reference transcript to compare the same workflow with speech recognition skipped."
      : "Audio mode reads this synthetic caller turn, then streams it to the selected recognizer.";
    for (const name of [...configurations, "sample-text-action", "send", "verify", "correct", "replay-voice", "demo-account", "confirm-slot"]) {
      get(name).disabled = Boolean(active);
    }
    get("sample-audio").disabled = Boolean(active) || !canUseStt() || (!archived && !cloudVoiceForSample());
    get("mic").disabled = Boolean(active) || !canUseStt() || !navigator.mediaDevices?.getUserMedia;
    get("stop").disabled = !active?.finishMic;
  }

  function utterance(role, message, language) {
    const item = document.createElement("li");
    const who = document.createElement("strong");
    const text = document.createElement("p");
    item.dataset.role = role;
    who.textContent = role;
    text.textContent = message;
    text.lang = labels[language];
    item.append(who, text);
    get("log").append(item);
    get("log").scrollTop = get("log").scrollHeight;
  }

  function showTrace(result) {
    get("intent-trace").textContent = result.intent
      ? `${intentNames[result.intent]} · ${result.planner} · ${time(result.agentMs)}`
      : `${result.planner} · ${time(result.agentMs)}`;
    if (result.fields) {
      const { account, amount, nic, possibleNic, visitTime, deadline, phone } = result.fields;
      const verifiedAccount = result.verifiedKind === "account" ? result.verified : null;
      const verifiedNic = result.verifiedKind?.endsWith("_nic") ? result.verified : null;
      const identity = nic || verifiedNic ? `NIC ${nic || verifiedNic}` : account || verifiedAccount ? `Account ${account || verifiedAccount}` : "";
      get("field-trace").textContent = [
        identity || (result.intent === "prescription" ? "NIC missing"
          : result.intent === "dispute" ? "Account or NIC missing"
            : ["balance", "technician"].includes(result.intent) ? "Account missing" : ""),
        possibleNic ? `Possible NIC ${possibleNic} · confirm separately` : "",
        result.intent === "dispute" ? (amount ? `Amount LKR ${amount}` : "Amount missing") : "",
        result.intent === "technician" ? (visitTime ? `Requested visit ${visitTime}` : "Requested time missing") : "",
        result.intent === "prescription" ? `Callback ${phone || "missing"} · ${deadline ? `Delivery before ${deadline}` : "Deadline missing"}` : "",
      ].filter(Boolean).join(" · ");
    }
    get("tool-trace").textContent = [
      result.verified ? `Demo ${result.verifiedKind && result.verifiedKind !== "account" ? "NIC" : "account"} verified · ending ${result.verified.slice(-4)}` : "",
      result.tool ? `${tools[result.tool.name] || result.tool.name} · ${result.tool.status}. ${result.tool.result}` : "No database lookup required for this turn.",
    ].filter(Boolean).join(" · ");
  }

  function clearVoice() {
    const audio = get("reply-audio");
    audio.pause();
    audio.removeAttribute("src");
    audio.hidden = true;
    if (replyUrl) URL.revokeObjectURL(replyUrl);
    replyUrl = undefined;
    window.speechSynthesis?.cancel();
    get("replay-voice").hidden = true;
  }

  async function speak(reply, run) {
    clearVoice();
    const { language, tts } = run.config;
    if (tts === "none") {
      get("tts-trace").textContent = "Text reply.";
      return;
    }
    if (tts === "browser") {
      const voice = window.speechSynthesis?.getVoices().find((candidate) => candidate.lang.toLowerCase().startsWith(language));
      if (!voice) {
        get("tts-trace").textContent = "No device voice for this language. You can read the reply or select a cloud voice.";
        return;
      }
      const utterance = new SpeechSynthesisUtterance(reply);
      utterance.lang = voice.lang;
      utterance.voice = voice;
      window.speechSynthesis.speak(utterance);
      get("replay-voice").hidden = false;
      get("tts-trace").textContent = `Device voice · ${voice.name}`;
      return;
    }
    get("tts-trace").textContent = "Generating reply audio…";
    try {
      const output = await post("/api/bank-voice", { text: reply, language, engine: tts }, run.signal);
      run.signal.throwIfAborted();
      replyUrl = URL.createObjectURL(new Blob([bytes(output.audio)], { type: "audio/wav" }));
      const audio = get("reply-audio");
      audio.src = replyUrl;
      audio.hidden = false;
      get("tts-trace").textContent = `${output.voice} · ${time(output.ttsMs)}`;
      await audio.play().catch(() => {
        if (!run.signal.aborted) status("Reply audio is ready. Press Play if the browser blocked autoplay.");
      });
    } catch (error) {
      if (!run.signal.aborted) {
        get("tts-trace").textContent = `Text reply available. ${error.message}`;
        get("replay-voice").hidden = false;
      }
    }
  }

  async function sendTurn(run, data) {
    status(data.confirmSlot ? "Confirming the demo slot…" : data.demoCode === undefined ? "Preparing the agent reply…" : "Checking the demo code…");
    const result = await post("/api/bank-agent", { language: run.config.language, session, ...data }, run.signal);
    run.signal.throwIfAborted();
    session = result.session;
    get("verification").hidden = !result.confirmation;
    const needsClarification = result.tool?.status === "Clarification needed";
    correctionText = undefined;
    if (needsClarification && run.config.scenario === "southern_accent" && result.intent === "technician") correctionText = "Tomorrow at 10:30.";
    if (needsClarification && run.config.scenario === "upcountry_accent" && result.intent === "prescription") correctionText = "Phone number 071 458 9920. Delivery before 11:00.";
    if (needsClarification && run.config.scenario === "urban_fast" && result.intent === "dispute") correctionText = "The amount is LKR 28,550.";
    get("demo-account").hidden = Boolean(!correctionText && (result.confirmation || result.tool?.status !== "Waiting for verification"));
    fallbackIdentity = result.intent === "prescription" ? "196523401198"
      : result.intent === "dispute" && run.config.scenario === "urban_fast" ? "942561235V" : sampleAccount;
    get("demo-account").textContent = correctionText ? "Use demo clarification"
      : fallbackIdentity === sampleAccount ? "Enter demo account" : "Enter demo NIC";
    get("confirm-title").textContent = result.confirmationKind && result.confirmationKind !== "account" ? "Confirm the NIC" : "Confirm the account";
    get("slot").hidden = !result.offer;
    get("slot-label").textContent = result.offer ? `Tomorrow at ${result.offer.time}` : "";
    get("confirmation").textContent = result.confirmation ? [...result.confirmation].join(" ") : "";
    get("code").value = "";
    showTrace(result);
    utterance("Agent", result.reply, run.config.language);
    lastReply = result.reply;
    status("Ready for the next turn.");
    await speak(result.reply, run);
  }

  async function operate(work) {
    if (active) return;
    const controller = new AbortController();
    const run = { controller, signal: controller.signal, config: settings() };
    active = run;
    refreshControls();
    try { await work(run); }
    catch (error) { if (!run.signal.aborted) status(error.message); }
    finally {
      controller.abort();
      run.stream?.getTracks().forEach((track) => track.stop());
      if (run.context && run.context.state !== "closed") void run.context.close().catch(() => {});
      if (active === run) { active = undefined; refreshControls(); }
    }
  }

  function textTurn(text, source = "Typed text", callerLanguage) {
    const message = text.trim();
    if (!message) return;
    return operate(async (run) => {
      clearVoice();
      get("stt-trace").textContent = `${source} · speech recognition skipped`;
      get("raw").textContent = message;
      utterance("Caller", message, callerLanguage || run.config.language);
      await sendTurn(run, { transcript: message });
    });
  }

  function speechTurn(useMic) {
    return operate(async (run) => {
      clearVoice();
      const { language, stt, scenario, recording } = run.config;
      const demo = scenarios[scenario];
      const archived = !useMic && Object.hasOwn(groups, scenario) ? recordings.find((entry) => entry.id === recording) : null;
      const inputLanguage = archived ? "si" : language;
      let audio;
      run.context = new AudioContext(useMic ? { sampleRate: 16000 } : {});
      await run.context.resume();
      status(useMic ? "Opening the microphone…" : "Preparing sample audio…");
      get("raw").textContent = "";
      get("stt-trace").textContent = `${names[stt]} · connecting`;
      if (useMic) {
        if (run.context.sampleRate !== 16000) throw new Error("This browser cannot capture the required 16 kHz audio.");
        run.stream = await navigator.mediaDevices.getUserMedia({ audio: { channelCount: 1 } });
        await run.context.audioWorklet.addModule("mic-pcm.js");
      } else {
        const source = archived?.audio || bytes((await post("/api/bank-voice", {
          engine: cloudVoiceForSample(), language, text: demo.text[language], caller: true,
        }, run.signal)).audio).buffer;
        audio = await prepareSample(run.context, source, run.signal);
      }
      let interim = "";
      let first;
      let started;
      let recognitionError;
      const final = [];
      const client = await openRecognizer(stt, inputLanguage, run.signal, (text, isFinal) => {
        if (run.signal.aborted) return;
        if (text.trim() && started !== undefined) first ??= performance.now() - started;
        if (isFinal && text.trim()) final.push(text.trim());
        interim = isFinal ? "" : text;
        get("raw").textContent = [...final, interim].filter(Boolean).join(" ");
      }, (message) => {
        recognitionError = message;
        run.finishMic?.();
      });
      started = performance.now();
      status(useMic ? "Listening. Press Finish turn when you’re done." : "Playing and transcribing the sample…");
      if (useMic) {
        const worklet = new AudioWorkletNode(run.context, "benchmark-pcm");
        const source = run.context.createMediaStreamSource(run.stream);
        const silence = run.context.createGain();
        silence.gain.value = 0;
        const flushed = new Promise((resolve) => {
          worklet.port.onmessage = ({ data }) => {
            if (data === "flushed") resolve();
            else if (!run.signal.aborted) client.write(data);
          };
        });
        const stop = new Promise((resolve) => { run.finishMic = resolve; });
        run.signal.addEventListener("abort", run.finishMic, { once: true });
        for (const track of run.stream.getAudioTracks()) track.addEventListener("ended", run.finishMic, { once: true });
        source.connect(worklet).connect(silence).connect(run.context.destination);
        refreshControls();
        const limit = setTimeout(run.finishMic, 45000);
        await stop;
        clearTimeout(limit);
        run.finishMic = undefined;
        refreshControls();
        worklet.port.postMessage("stop");
        await Promise.race([flushed, wait(180)]);
        run.stream.getTracks().forEach((track) => track.stop());
      } else await playSample(run.context, audio, client, run.signal);
      run.signal.throwIfAborted();
      status("Waiting for the final transcript…");
      const ended = await client.end();
      run.signal.throwIfAborted();
      const text = final.join(" ").trim();
      get("raw").textContent = text || interim;
      get("stt-trace").textContent = `${names[stt]}${archived ? ` · ${archived.conditionLabel}` : ""} · ${first === undefined ? "no speech detected" : `first text ${time(first)}`} · turn ${time(performance.now() - started)}`;
      if (recognitionError || ended === false || !text) {
        if (text || interim) get("message").value = text || interim;
        throw new Error(`${recognitionError || "No complete transcript returned."} Repeat the turn or review the text and use Send text.`);
      }
      utterance("Caller", text, inputLanguage);
      await sendTurn(run, { transcript: text });
    });
  }

  function reset() {
    active?.controller.abort();
    active = undefined;
    session = undefined;
    lastReply = undefined;
    correctionText = undefined;
    clearVoice();
    get("log").replaceChildren();
    get("message").value = "";
    get("code").value = "";
    get("verification").hidden = true;
    get("slot").hidden = true;
    get("demo-account").hidden = true;
    get("stt-trace").textContent = "Waiting for a turn.";
    get("intent-trace").textContent = "Waiting for a transcript.";
    get("tool-trace").textContent = "No lookup requested.";
    get("tts-trace").textContent = "Waiting for an agent reply.";
    get("field-trace").textContent = get("raw").textContent = "";
    status("Ready.");
    refreshControls();
  }

  get("reset").addEventListener("click", reset);
  for (const key of ["scenario", "recording", "language"]) get(key).addEventListener("change", reset);
  for (const key of ["stt", "tts"]) get(key).addEventListener("change", refreshControls);
  get("sample-text-action").addEventListener("click", () => {
    const { scenario, language } = settings();
    if (Object.hasOwn(groups, scenario)) {
      reset();
      void textTurn(window.DEMO_REFERENCES[scenario], "Reference transcript", "si");
    }
    else void textTurn(scenarios[scenario].text[language], "Sample text");
  });
  get("sample-audio").addEventListener("click", () => {
    if (Object.hasOwn(groups, get("scenario").value)) reset();
    void speechTurn(false);
  });
  get("mic").addEventListener("click", () => speechTurn(true));
  get("stop").addEventListener("click", () => active?.finishMic?.());
  get("message-form").addEventListener("submit", (event) => {
    event.preventDefault();
    const text = get("message").value;
    if (!text.trim()) return;
    get("message").value = "";
    void textTurn(text);
  });
  get("verify-form").addEventListener("submit", (event) => {
    event.preventDefault();
    const code = get("code").value.trim();
    if (/^\d{4}$/.test(code)) void operate((run) => sendTurn(run, { demoCode: code }));
  });
  get("demo-account").addEventListener("click", () => {
    if (correctionText) {
      void textTurn(correctionText, "Demo clarification entered as text", "en");
      return;
    }
    const label = fallbackIdentity === sampleAccount ? "Account number" : "NIC";
    void textTurn(`${label} ${fallbackIdentity}`, "Demo ID entered as text", "en");
  });
  get("confirm-slot").addEventListener("click", () => operate((run) => sendTurn(run, { confirmSlot: true })));
  get("correct").addEventListener("click", () => {
    get("verification").hidden = true;
    get("demo-account").hidden = false;
    get("code").value = "";
    status(`Say the full number again, or type a demo ID such as ${fallbackIdentity}.`);
    get("message").focus();
  });
  get("replay-voice").addEventListener("click", () => {
    if (lastReply) void operate((run) => speak(lastReply, run));
  });
  window.addEventListener("pagehide", () => active?.controller.abort());
  refreshControls();
  fetch("/api/live-session", { cache: "no-store", signal: AbortSignal.timeout(5000) })
    .then((res) => { if (!res.ok) throw new Error("Unavailable"); return res.json(); })
    .then(({ providers }) => {
      available = providers.filter((provider) => Object.hasOwn(names, provider));
      for (const kind of ["stt", "tts"]) {
        const select = get(kind);
        for (const option of select.options) {
          if (Object.hasOwn(names, option.value)) option.disabled = !available.includes(option.value);
        }
        if (select.selectedOptions[0]?.disabled) select.value = [...select.options].find((option) => !option.disabled)?.value || "";
      }
      get("availability").textContent = available.length
        ? `Ready for live recognition · ${available.map((provider) => names[provider]).join(", ")}`
        : "Cloud speech is not configured. You can still use sample text.";
      refreshControls();
    })
    .catch(() => { get("availability").textContent = "Couldn’t check provider availability. Text mode is still available."; });
})();
