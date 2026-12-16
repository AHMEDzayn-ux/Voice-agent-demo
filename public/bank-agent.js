"use strict";

(() => {
  const get = (id) => document.getElementById(`bank-${id}`);
  const { post, bytes, playVoiceStream, openRecognizer, prepareSample, playSample, listenForSpeech, createListeningCues } = window.BankAudio;
  const { groups, recordings } = window.RecordedScenarios;
  const recordedSources = get("recorded-sources");
  recordedSources.replaceChildren(...Object.entries(groups).filter(([id]) =>
    recordings.some(entry => entry.scenario === id)).map(([id, group]) => new Option(group.label, id)));
  recordedSources.hidden = !recordedSources.children.length;
  const configurations = ["scenario", "recording", "language", "stt", "tts"];
  const names = { azure: "Azure Speech", gemini: "Gemini 3.8 Live", "gemini-4-live": "Gemini 4 Live", deepgram: "Nova-3" };
  const voiceProviders = { "gemini-live": "gemini", "gemini-4-live": "gemini", azure: "azure", gemini: "gemini" };
  const intentNames = { balance: "Balance inquiry", dispute: "Missing card payment", hours: "Branch hours", lost_card: "Lost card",
    technician: "Internet outage / technician visit", prescription: "Prescription status / delivery", conversation: "Conversation", help: "Help / clarification" };
  const dialogueNames = { clarify: "Ask for clarification", ask_missing_prefix: "Ask for the missing digits", offer_alternative: "Offer another way", wait: "Wait for the caller",
    confirm_number: "Confirm number", repeat_readback: "Repeat readback", respond: "Conversational reply" };
  const tools = { get_balance: "Balance lookup", get_dispute_status: "Dispute lookup", get_branch_hours: "Branch-hours lookup",
    verify_demo_customer: "Number confirmation", get_outage_ticket: "Outage ticket lookup",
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
  const time = (ms) => ms < 1000 ? `${Math.round(ms)} ms` : `${(ms / 1000).toFixed(1)} s`;
  const audioTime = (seconds) => `${Math.floor(seconds / 60)}:${String(Math.floor(seconds % 60)).padStart(2, "0")}`;
  const recognitionProvider = (value) => value === "gemini-4-live" ? "gemini" : value;
  const canUseStt = () => Boolean(get("stt").value) && (!available || available.includes(recognitionProvider(get("stt").value)));
  const cloudVoiceForSample = () => {
    const voice = get("tts").value;
    if (["azure", "gemini"].includes(voice) && (!available || available.includes(voice))) return voice;
    return !available || available.includes("azure") ? "azure" : available.includes("gemini") ? "gemini" : null;
  };

  function refreshControls() {
    const { scenario, language } = settings();
    const demo = scenarios[scenario];
    const archived = Object.hasOwn(groups, scenario);
    const microphone = scenario === "microphone";
    const picker = get("recording");
    if (archived && picker.dataset.scenario !== scenario) {
      picker.replaceChildren(...recordings.filter((entry) => entry.scenario === scenario)
        .map((entry) => new Option(entry.conditionLabel, entry.id)));
      picker.dataset.scenario = scenario;
    }
    get("recording-controls").hidden = !archived;
    get("sample").hidden = microphone;
    get("sample-title").textContent = archived ? groups[scenario].label : demo?.label || "";
    get("sample-text").lang = archived ? "si" : labels[language];
    get("sample-text").textContent = (archived ? groups[scenario].transcript : demo?.text[language]) || "";
    get("sample-audio").textContent = archived ? "Start recorded call" : "Start sample call";
    get("sample-text-action").textContent = archived ? "Use reference transcript" : "Use sample text";
    get("sample-note").textContent = archived
      ? "The recording plays first. After the agent speaks, your mic opens so you can answer aloud."
      : "The sample plays first. After the agent speaks, your mic opens so you can answer aloud.";
    for (const name of [...configurations, "sample-text-action", "send", "verify", "correct", "replay-voice", "demo-account", "confirm-slot"]) {
      get(name).disabled = Boolean(active);
    }
    get("sample-text-action").disabled = Boolean(active) || (archived && !groups[scenario].transcript);
    get("sample-audio").disabled = Boolean(active) || microphone || (!archived && (!canUseStt() || !cloudVoiceForSample()));
    const offersMic = microphone || Boolean(session);
    get("mic").disabled = !offersMic || Boolean(active) || !canUseStt() || !navigator.mediaDevices?.getUserMedia;
    get("stop").hidden = !active?.liveCall;
    get("mic").hidden = Boolean(active?.liveCall) || !offersMic;
    get("mic").textContent = microphone ? "Start mic call" : "Continue on mic";
    get("conversation-panel").toggleAttribute("data-live-call", Boolean(active?.liveCall));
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
    return text;
  }

  function showSpokenReply(turn, spoken, script, tts) {
    if (typeof spoken !== "string" || !spoken.trim()) {
      if (tts === "gemini-live" || tts === "gemini-4-live") {
        turn.previousElementSibling.textContent = "Agent · planned reply";
      }
      return;
    }
    const words = (value) => value.normalize("NFC").toLowerCase().replace(/[\p{P}\s]/gu, "");
    turn.textContent = spoken;
    const delivered = words(spoken);
    const planned = words(script);
    if (delivered === planned) return;
    turn.previousElementSibling.textContent = planned.endsWith(delivered) ? "Agent · partial audio transcript" : "Agent · audio transcript";
    const details = document.createElement("details");
    const summary = document.createElement("summary");
    summary.textContent = "Planned reply";
    const original = document.createElement("div");
    original.textContent = script;
    original.lang = turn.lang;
    details.append(summary, original);
    turn.after(details);
    get("log").scrollTop = get("log").scrollHeight;
  }

  function showTrace(result) {
    const dialogue = result.dialogue?.action ? [result.dialogue.source === result.planner ? "" : result.dialogue.source,
      dialogueNames[result.dialogue.action]].filter(Boolean).join(" · ")
      : result.dialogue ? "Dialogue fallback" : "";
    get("intent-trace").textContent = result.intent
      ? [intentNames[result.intent], result.planner, dialogue, time(result.agentMs)].filter(Boolean).join(" · ")
      : `${result.planner} · ${time(result.agentMs)}`;
    if (result.fields) {
      const { account, amount, nic, nicEnding, nicReassembled, possibleNic, visitTime, deadline, phone } = result.fields;
      const verifiedAccount = result.verifiedKind === "account" ? result.verified : null;
      const verifiedNic = result.verifiedKind?.endsWith("_nic") ? result.verified : null;
      const identity = nic || verifiedNic ? `NIC ${nic || verifiedNic}` : account || verifiedAccount ? `Account ${account || verifiedAccount}` : "";
      get("field-trace").textContent = [
        identity || (result.intent === "prescription" ? "NIC missing"
          : result.intent === "dispute" ? "Account or NIC missing"
            : ["balance", "technician"].includes(result.intent) ? "Account missing" : ""),
        possibleNic ? `Possible NIC ${possibleNic} · confirm separately` : "",
        nicReassembled ? "NIC assembled from spoken fragments" : "",
        nicEnding ? `Heard ending ${nicEnding}` : "",
        result.intent === "dispute" ? (amount ? `Amount LKR ${amount}` : "Amount missing") : "",
        result.intent === "technician" ? (visitTime ? `Requested visit ${visitTime}` : "Requested time missing") : "",
        result.intent === "prescription" ? `Callback ${phone || "missing"} · ${deadline ? `Delivery before ${deadline}` : "Deadline missing"}` : "",
      ].filter(Boolean).join(" · ");
    }
    get("tool-trace").textContent = [
      result.verified ? `${result.verifiedKind && result.verifiedKind !== "account" ? "NIC" : "Account"} confirmed · ending ${result.verified.slice(-4)}` : "",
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

  function waitForPlayback(signal, start, cancel) {
    signal.throwIfAborted();
    return new Promise((resolve, reject) => {
      let timer;
      const cleanup = () => {
        clearTimeout(timer);
        signal.removeEventListener("abort", abort);
      };
      const done = () => {
        cleanup();
        resolve();
      };
      const abort = () => {
        try { cancel(); }
        finally { done(); }
      };
      signal.addEventListener("abort", abort, { once: true });
      timer = setTimeout(abort, 60000);
      try { start(done); }
      catch (error) {
        cleanup();
        reject(error);
      }
    });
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
      const speech = new SpeechSynthesisUtterance(reply);
      speech.lang = voice.lang;
      speech.voice = voice;
      get("replay-voice").hidden = false;
      get("tts-trace").textContent = `Device voice · ${voice.name}`;
      if (!run.liveCall) window.speechSynthesis.speak(speech);
      else await waitForPlayback(run.signal, (done) => {
        status("Agent speaking…");
        speech.onend = () => done();
        speech.onerror = () => {
          if (!run.signal.aborted) get("tts-trace").textContent = "Device voice unavailable. The reply is shown above.";
          done();
        };
        window.speechSynthesis.speak(speech);
      }, () => window.speechSynthesis.cancel());
      return;
    }
    get("tts-trace").textContent = "Generating reply audio…";
    try {
      const request = { text: reply, language, engine: tts };
      if (run.liveCall && tts !== "gemini") {
        return await playVoiceStream(run.playbackContext, request, run.signal, (voice, latency) => {
          get("tts-trace").textContent = `${voice} · Audio start ${time(latency)}`;
          status("Agent speaking…");
        });
      }
      const output = await post("/api/bank-voice", request, AbortSignal.any([run.signal, AbortSignal.timeout(15000)]));
      run.signal.throwIfAborted();
      const audioBytes = bytes(output.audio);
      get("tts-trace").textContent = `${output.voice} · ${time(output.ttsMs)}`;
      if (run.liveCall) {
        const context = run.playbackContext;
        const playback = context.createBufferSource();
        playback.buffer = await context.decodeAudioData(audioBytes.buffer);
        run.signal.throwIfAborted();
        playback.connect(context.destination);
        status("Agent speaking…");
        await waitForPlayback(run.signal, (done) => {
          playback.onended = () => done();
          playback.start();
        }, () => playback.stop());
        playback.disconnect();
        return;
      }
      replyUrl = URL.createObjectURL(new Blob([audioBytes], { type: "audio/wav" }));
      const audio = get("reply-audio");
      audio.src = replyUrl;
      audio.hidden = false;
      await audio.play().catch(() => {
        if (!run.signal.aborted) status("Reply audio is ready. Press Play if the browser blocked autoplay.");
      });
      return output.spokenText;
    } catch (error) {
      if (!run.signal.aborted) {
        get("tts-trace").textContent = `Text reply available. ${error.message}`;
        get("replay-voice").hidden = false;
      }
    }
  }

  async function sendTurn(run, data) {
    status(data.confirmSlot ? "Confirming the slot…" : "Preparing the agent reply…");
    const source = run.recording ? "recording" : run.liveCall ? "microphone" : "text";
    const result = await post("/api/bank-agent", { language: run.config.language, session, source, ...data }, AbortSignal.any([run.signal, AbortSignal.timeout(12000)]));
    run.signal.throwIfAborted();
    session = result.session;
    if (run.liveCall && !run.recording && data.transcript) {
      get("raw").textContent = data.transcript;
      utterance("Caller", data.transcript, run.config.language);
    }
    get("verification").hidden = !result.confirmation;
    const needsClarification = result.tool?.status === "Clarification needed";
    correctionText = undefined;
    if (needsClarification && run.config.scenario === "southern_accent" && result.intent === "technician") correctionText = "Tomorrow at 10:30.";
    if (needsClarification && run.config.scenario === "upcountry_accent" && result.intent === "prescription") correctionText = "Phone number 071 458 9920. Delivery before 11:00.";
    if (needsClarification && run.config.scenario === "urban_fast" && result.intent === "dispute") correctionText = "The amount is LKR 28,550.";
    const waitsForNumber = ["Waiting for confirmation", "Number not found"].includes(result.tool?.status);
    get("demo-account").hidden = Boolean(!correctionText && (result.confirmation || !waitsForNumber));
    fallbackIdentity = result.intent === "prescription" ? "196523401198"
      : result.intent === "dispute" && run.config.scenario === "urban_fast" ? "942561235V" : sampleAccount;
    get("demo-account").textContent = correctionText ? "Use demo clarification"
      : fallbackIdentity === sampleAccount ? "Enter demo account" : "Enter demo NIC";
    get("confirm-title").textContent = result.confirmationKind && result.confirmationKind !== "account" ? "Confirm the NIC" : "Confirm the account";
    get("slot").hidden = !result.offer;
    get("slot-label").textContent = result.offer ? `Tomorrow at ${result.offer.time}` : "";
    get("confirmation").textContent = result.confirmation ? [...result.confirmation].join(" ") : "";
    showTrace(result);
    const replyLine = utterance("Agent", result.reply, run.config.language);
    lastReply = result.reply;
    if (!run.liveCall) status("Ready for the next turn.");
    const spoken = await speak(result.reply, run);
    if (!run.signal.aborted) showSpokenReply(replyLine, spoken, result.reply, run.config.tts);
  }

  async function operate(work, mode) {
    if (active) return;
    const controller = new AbortController();
    const run = { controller, signal: controller.signal, config: settings(),
      liveCall: mode === "mic" || mode === "recording", recording: mode === "recording" };
    active = run;
    refreshControls();
    if (run.liveCall) get("stop").focus();
    try { await work(run); }
    catch (error) { if (!run.signal.aborted) status(error.message); }
    finally {
      controller.abort();
      run.stream?.getTracks().forEach((track) => track.stop());
      for (const context of new Set([run.context, run.playbackContext, run.microphoneContext])) {
        if (context && context.state !== "closed") void context.close().catch(() => {});
      }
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

  function recognition(run, language, signal, onError) {
    const { stt } = run.config;
    const started = performance.now();
    let first;
    let interim = "";
    const final = [];
    get("raw").textContent = "";
    get("stt-trace").textContent = `${names[stt]} · connecting`;
    const client = openRecognizer(stt, language, signal, (text, isFinal) => {
      if (signal.aborted) return;
      if (text.trim()) first ??= performance.now() - started;
      if (isFinal && text.trim()) final.push(text.trim());
      interim = isFinal ? "" : text;
      get("raw").textContent = [...final, interim].filter(Boolean).join(" ");
    }, onError);
    return {
      client,
      complete(condition) {
        const text = final.join(" ").trim();
        get("raw").textContent = text || interim;
        get("stt-trace").textContent = `${names[stt]}${condition ? ` · ${condition}` : ""} · ${first === undefined ? "no speech detected" : `first text ${time(first)}`} · turn ${time(performance.now() - started)}`;
        return text;
      },
    };
  }

  function playRecording() {
    return operate(async (run) => {
      clearVoice();
      const { language, scenario, recording } = run.config;
      const demo = scenarios[scenario];
      const archived = Object.hasOwn(groups, scenario) ? recordings.find((entry) => entry.id === recording) : null;
      if (!archived && !demo) throw new Error("Select a recording or generated sample.");
      const inputLanguage = archived ? "si" : language;
      const progress = get("sample-progress");
      progress.value = 0;
      get("sample-position").textContent = "";
      get("sample-player").hidden = false;
      status("Loading the caller audio…");
      run.context = new AudioContext();
      run.playbackContext = run.context;
      if (run.config.tts !== "none") run.cues = createListeningCues(run.context, run.signal);
      prepareMicrophone(run);
      await run.context.resume();
      run.signal.throwIfAborted();
      const source = archived?.audio || bytes((await post("/api/bank-voice", {
        engine: cloudVoiceForSample(), language, text: demo.text[language], caller: true,
      }, run.signal)).audio).buffer;
      const audio = await prepareSample(run.context, source, run.signal);
      run.signal.throwIfAborted();
      run.sampleGain = run.context.createGain();
      run.sampleGain.gain.value = Number(get("sample-volume").value) / 100;
      run.sampleGain.connect(run.context.destination);
      const update = (position, duration) => {
        progress.value = Math.min(1, position / duration);
        get("sample-position").textContent = `${audioTime(position)} / ${audioTime(duration)}`;
      };
      update(0, audio.recording.duration);
      const buffer = [];
      const controller = new AbortController();
      const sttSignal = AbortSignal.any([run.signal, controller.signal]);
      let client;
      let recognitionError = canUseStt() ? "" : "No speech recognizer is configured.";
      const failed = (message) => {
        recognitionError = message;
        buffer.length = 0;
        if (!run.signal.aborted && progress.value < 1) status("Playing caller audio. Speech recognition is unavailable.");
      };
      const turn = recognitionError ? null : recognition(run, inputLanguage, sttSignal, failed);
      const connectionDeadline = turn ? setTimeout(() => {
        if (!client) controller.abort(new Error("Speech recognition took too long to connect."));
      }, 14000) : undefined;
      const connected = turn?.client.then((ready) => {
        sttSignal.throwIfAborted();
        client = ready;
        for (const packet of buffer.splice(0)) client.write(packet);
        if (progress.value < 1) status("Playing caller audio. Microphone off.");
      }).catch((error) => failed(error.message || "Speech recognition could not connect."))
        .finally(() => clearTimeout(connectionDeadline));
      const feed = { write(packet) {
        if (recognitionError) return;
        if (client) client.write(packet);
        else buffer.push(packet);
      } };
      status(recognitionError ? "Playing caller audio. Speech recognition is unavailable."
        : "Playing caller audio. Connecting speech recognition…");
      try {
        await playSample(run.context, audio, run.sampleGain, feed, run.signal, update, run.cues?.startTurn());
      } finally {
        run.cues?.stop();
      }
      run.signal.throwIfAborted();
      status("Waiting for the final transcript…");
      await connected;
      run.signal.throwIfAborted();
      let ended = false;
      if (client && !recognitionError) {
        const drainDeadline = setTimeout(() => {
          failed("Speech recognition took too long to finish.");
          controller.abort();
        }, 12000);
        try { ended = await client.end(); }
        finally { clearTimeout(drainDeadline); }
      }
      run.signal.throwIfAborted();
      const text = turn?.complete(archived?.conditionLabel);
      if (recognitionError || ended === false || !text) {
        get("message").value = get("raw").textContent;
        throw new Error(`Recording played. ${recognitionError || "No complete transcript returned."} Try another recognizer or use the reference text.`);
      }
      controller.abort();
      utterance(archived ? "Recorded caller" : "Sample caller", text, inputLanguage);
      await sendTurn(run, { transcript: text });
      run.recording = false;
      await listenToCall(run);
    }, "recording");
  }

  async function hearCaller(run, port) {
    const controller = new AbortController();
    const signal = AbortSignal.any([run.signal, controller.signal]);
    let turn;
    let client;
    let connected;
    const buffered = [];
    let drainTimeout;
    try {
      await listenForSpeech(port, signal, () => {
        status("Hearing you…");
        turn = recognition(run, run.config.language, signal, (message) => controller.abort(new Error(message)));
        connected = turn.client.then((ready) => {
          signal.throwIfAborted();
          client = ready;
          for (const packet of buffered.splice(0)) client.write(packet);
        }).catch((error) => controller.abort(error));
      }, (packet) => {
        if (client) client.write(packet);
        else buffered.push(packet);
      }, run.cues?.startTurn()).finally(run.cues?.stop);
      status("Finishing recognition…");
      drainTimeout = setTimeout(() => controller.abort(new Error("Speech recognition took too long. Please repeat that.")), 10000);
      await connected;
      signal.throwIfAborted();
      const ended = await client.end();
      signal.throwIfAborted();
      const text = turn.complete();
      return ended === false ? "" : text;
    } finally {
      clearTimeout(drainTimeout);
      controller.abort();
    }
  }

  function prepareMicrophone(run) {
    try {
      if (!navigator.mediaDevices?.getUserMedia) throw new Error("This browser cannot access a microphone. You can answer by text.");
      const context = run.microphoneContext = new AudioContext({ sampleRate: 16000 });
      if (context.sampleRate !== 16000) throw new Error("This browser cannot capture the required 16 kHz audio. You can answer by text.");
      run.microphoneReady = Promise.all([context.resume(), context.audioWorklet.addModule("mic-pcm.js")]).then(() => null, (error) => error);
    } catch (error) {
      run.microphoneReady = Promise.resolve(error);
    }
  }

  async function listenToCall(run) {
    run.signal.throwIfAborted();
    status("Opening the microphone…");
    const preparationError = await run.microphoneReady;
    run.signal.throwIfAborted();
    if (preparationError) throw preparationError;
    const context = run.microphoneContext;
    if (run.config.tts !== "none") run.cues ??= createListeningCues(run.playbackContext || context, run.signal);
    try {
      run.stream = await navigator.mediaDevices.getUserMedia({ audio: { channelCount: 1, echoCancellation: true, noiseSuppression: true } });
    } catch (error) {
      run.signal.throwIfAborted();
      throw new Error(error.name === "NotAllowedError"
        ? "Microphone access is blocked. You can answer by text or allow microphone access in your browser."
        : "Could not open the microphone. You can answer by text.");
    }
    run.signal.throwIfAborted();
    const worklet = new AudioWorkletNode(context, "benchmark-pcm");
    const source = context.createMediaStreamSource(run.stream);
    const silence = context.createGain();
    silence.gain.value = 0;
    for (const track of run.stream.getAudioTracks()) {
      track.addEventListener("ended", () => { if (active === run) endCall(); }, { once: true });
    }
    source.connect(worklet).connect(silence).connect(context.destination);
    let prompt = "Your turn. Listening…";
    while (!run.signal.aborted) {
      status(prompt);
      prompt = "Your turn. Listening…";
      try {
        const text = await hearCaller(run, worklet.port);
        if (text) await sendTurn(run, { transcript: text });
        else prompt = "I didn’t catch that. Try saying it again…";
      } catch (error) {
        run.signal.throwIfAborted();
        prompt = `${error.message || "Couldn’t process that."} Listening again…`;
      }
    }
  }

  function startCall() {
    return operate(async (run) => {
      clearVoice();
      prepareMicrophone(run);
      if (Object.hasOwn(voiceProviders, run.config.tts)) {
        run.playbackContext = new AudioContext({ sampleRate: 24000 });
        await run.playbackContext.resume();
      }
      await listenToCall(run);
    }, "mic");
  }

  function endCall() {
    if (!active?.liveCall) return;
    const run = active;
    active = undefined;
    run.controller.abort();
    run.stream?.getTracks().forEach((track) => track.stop());
    clearVoice();
    status("Call ended.");
    refreshControls();
    (get("mic").hidden ? get("sample-audio") : get("mic")).focus();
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
    get("verification").hidden = true;
    get("slot").hidden = true;
    get("sample-player").hidden = true;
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
      void textTurn(groups[scenario].transcript, "Reference transcript", "si");
    }
    else void textTurn(scenarios[scenario].text[language], "Sample text");
  });
  get("sample-audio").addEventListener("click", () => {
    if (Object.hasOwn(groups, get("scenario").value)) reset();
    void playRecording();
  });
  get("sample-volume").addEventListener("input", () => {
    if (active?.sampleGain) active.sampleGain.gain.value = Number(get("sample-volume").value) / 100;
  });
  get("mic").addEventListener("click", startCall);
  get("stop").addEventListener("click", endCall);
  get("message-form").addEventListener("submit", (event) => {
    event.preventDefault();
    const text = get("message").value;
    if (!text.trim()) return;
    get("message").value = "";
    void textTurn(text);
  });
  get("verify").addEventListener("click", () => textTurn("Yes, that’s right.", "Number confirmation", "en"));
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
    void textTurn("No, that’s wrong.", "Number correction", "en")?.then(() => get("message").focus());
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
          const provider = kind === "tts" ? voiceProviders[option.value] : recognitionProvider(option.value);
          if (Object.hasOwn(names, provider)) option.disabled = !available.includes(provider);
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
