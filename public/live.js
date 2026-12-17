"use strict";

(() => {
  const get = (id) => document.getElementById(id);
  const { LiveWire: wire, BenchmarkCore: core } = window;
  if (!wire || !core) return;
  const { elapsed } = core;
  // Models the benchmark runner tested come first, best overall first. The rest follow in a fixed order.
  const benchmarkIds = {
    "gemini-transcribe": "google/gemini-transcribe-live-1", "elevenlabs-v3": "elevenlabs/scribe_v3_live", deepgram: "deepgram/nova-3",
    "elevenlabs-v2": "elevenlabs/scribe_v2_realtime", azure: "azure/speech-realtime", "openai-transcribe": "openai/gpt-transcribe",
    openai: "openai/gpt-live-transcribe", gladia: "gladia/solaria-1",
  };
  const ranks = new Map(core.rankProviders?.(window.BenchmarkResults).map((entry) => [entry.id, entry.rank]) || []);
  const rankOf = (provider) => ranks.get(benchmarkIds[provider]) ?? Infinity;
  const providers = Object.fromEntries(Object.entries({
    "gemini-transcribe": { name: "Google", model: "Gemini Transcribe Live" },
    "elevenlabs-v3": { name: "ElevenLabs", model: "Scribe v3 Live" },
    deepgram: { name: "Deepgram", model: "Nova-3" },
    "elevenlabs-v2": { name: "ElevenLabs", model: "Scribe v2 Realtime" },
    azure: { name: "Microsoft", model: "Azure Speech" },
    "openai-transcribe": { name: "OpenAI", model: "GPT Transcribe" },
    openai: { name: "OpenAI", model: "GPT Live Transcribe" },
    gladia: { name: "Gladia", model: "Solaria-1" },
    "gemini-4-live": { name: "Google", model: "Gemini 4 Live" },
    gemini: { name: "Google", model: "Gemini 3.8 Live" },
    groq: { name: "Groq · 4 s chunks", model: "Whisper Large v3" },
  }).map((entry, index) => [entry, index]).sort(([a, i], [b, j]) => rankOf(a[0]) - rankOf(b[0]) || i - j).map(([entry]) => entry));
  const defaultFeeds = ["deepgram", "gemini"];
  const pinnedFeeds = [...defaultFeeds, "openai"];
  // Both OpenAI models use the same client-side commit and transcript ordering.
  const isOpenai = (provider) => provider === "openai" || provider === "openai-transcribe";
  const durationLimit = 120;
  const sampleRate = 16000;
  const groqChunkBytes = 4 * sampleRate * 2;
  // 50 ms chunks, as in the benchmark runner: at 20 ms, distant providers fell behind.
  const frameSamples = sampleRate / 20;
  const cleanupContextLimit = 480;
  const intentPreviewInterval = 8000;
  const maxIntentPreviews = 3;
  const { labels: intentLabels, normalizeSlot } = window.IntentLabels;
  const { languages = {}, groups = {}, recordings = [] } = window.RecordedScenarios || {};
  const languageNames = { si: "Sinhala", ta: "Tamil", en: "English", ...languages };
  const languageSelect = get("live-language");
  const recordingLanguage = (recording) => recording.language || "si";
  const checkedLanguages = () => (languageSelect.value === "all" || !languageSelect.value ? ["si", "ta", "en"] : [languageSelect.value]);
  // The Transcript menu picks the view and, before a run, whether cleanup (and digit dictation) runs.
  const cleanupChosen = () => ["llm", "digits"].includes(get("live-stage").value);
  const viewStage = () => (cleanupChosen() ? "llm" : "raw");
  const fieldLabels = {
    nic: "Final NIC", nic_suffix: "Corrected NIC ending", phone: "Phone number", account: "Account number", amount_lkr: "Amount (LKR)",
    email: "Email address", delivery_before: "Delivery deadline (before)", old_road_matara_bridge: "Matara Old Road near bridge",
    prescription_sent: "Prescription sent", confirmation_missing: "No confirmation received", payment_time: "Payment time",
    corrected_visit_time: "Corrected visit time",
  };
  const recordingSelect = get("live-recording");
  const referenceInput = get("live-reference");
  const reviewPanel = get("live-review");
  const reviewProvider = get("live-review-provider");
  const localFileId = "local-file";
  let localFile = null;
  let current = null;
  let lastRun = null;
  let configuredFeeds;
  let discovering = false;
  let renderedNumberReview;
  const references = new Map(Object.entries(groups).map(([id, group]) => [id, group.transcript || ""]));
  let selectedReference;

  const make = (tag, value, classes) => {
    const element = document.createElement(tag);
    if (value) element.textContent = value;
    if (classes) element.className = classes;
    return element;
  };

  function refreshRecordings(selected = recordingSelect.value) {
    recordingSelect.replaceChildren();
    const shown = checkedLanguages();
    const groups = [
      ...shown.map((language) => [`${languageNames[language] || language} recordings`,
        recordings.filter((recording) => recordingLanguage(recording) === language)]),
      ["On this device", localFile ? [{ id: localFileId, label: localFile.name }] : []],
    ];
    for (const [label, items] of groups) {
      if (!items.length) continue;
      const group = make("optgroup");
      group.label = label;
      for (const item of items) {
        const option = make("option", item.label);
        option.value = item.id;
        group.append(option);
      }
      recordingSelect.append(group);
    }
    const available = groups.flatMap(([, items]) => items.map((item) => item.id));
    if (!available.length) {
      const empty = make("option", `No ${shown.map((language) => languageNames[language]).join(" or ")} recordings yet`);
      empty.value = "";
      empty.disabled = true;
      recordingSelect.append(empty);
    }
    recordingSelect.value = available.includes(selected) ? selected : available[0] || "";
    get("live-stream").disabled = !recordingSelect.value;
  }

  // Recordings carry their own language. The microphone and local files use the one ticked language, or Sinhala.
  function runLanguage(clip) {
    if (clip) return recordingLanguage(clip);
    const checked = checkedLanguages();
    return checked.length === 1 ? checked[0] : "si";
  }

  function recordingReferenceKey() {
    return recordingSelect.value === localFileId ? localFile : recordingSelect.value.split("/")[0];
  }

  function selectReference(key) {
    selectedReference = key;
    referenceInput.value = references.get(key) || "";
    renderReview();
    renderIntent();
  }

  const states = {};
  const scriptTerms = {};
  for (const [provider, { name, model }] of Object.entries(providers)) {
    const option = make("option", model);
    option.value = provider;
    reviewProvider.append(option);
    const panel = make("article", null, `transcript live-provider ${provider}`);
    panel.hidden = !pinnedFeeds.includes(provider);
    const header = make("header");
    const title = make("div");
    title.append(make("p", name, "provider"), make("h3", model));
    const status = make("span", isOpenai(provider) ? "Awaiting session" : "Ready", "feed-status");
    header.append(title, status);
    const metrics = make("dl", null, "feed-metrics");
    const fields = {};
    for (const [key, name] of [
      ["first", "First text"], ["firstScript", "First Sinhala"], ["firstFinal", "First final"], ["interimCount", "Interim events"],
    ]) {
      const cell = make("div");
      fields[key] = make("dd", key === "interimCount" ? "0" : "—");
      const term = make("dt", name);
      if (key === "firstScript") scriptTerms[provider] = term;
      cell.append(term, fields[key]);
      metrics.append(cell);
    }
    const transcript = make("div", "Waiting for audio.", "transcript-body");
    transcript.lang = "si";
    transcript.tabIndex = 0;
    transcript.setAttribute("aria-label", `${model} live transcript`);
    const timing = make("p", null, "transcript-foot");
    timing.hidden = true;
    const output = make("div", null, "live-output");
    const pipeline = make("table", null, "live-pipeline");
    pipeline.setAttribute("aria-label", `${model} pipeline latency`);
    pipeline.append(make("caption", "Totals from the first audio packet."));
    const pipelineHead = make("thead");
    const headings = make("tr");
    for (const label of ["Stage", "Added", "Total"]) {
      const cell = make("th", label);
      cell.scope = "col";
      headings.append(cell);
    }
    pipelineHead.append(headings);
    const pipelineBody = make("tbody");
    const stages = {};
    for (const [key, label] of [["stt", "STT final"], ["wait", "Queue wait"], ["llm", "LLM cleanup"]]) {
      const row = make("tr");
      const title = make("th", label);
      title.scope = "row";
      const added = make("td", "—");
      const total = make("td", "—");
      row.append(title, added, total);
      row.hidden = key === "wait";
      pipelineBody.append(row);
      stages[key] = { row, added, total };
    }
    pipeline.append(pipelineHead, pipelineBody);
    const cleanupNote = make("p", null, "transcript-foot");
    cleanupNote.hidden = true;
    const accuracy = make("p", null, "transcript-foot live-accuracy");
    accuracy.hidden = true;
    const reviewNumbers = make("button", null, "number-review-button");
    reviewNumbers.type = "button";
    reviewNumbers.hidden = true;
    reviewNumbers.addEventListener("click", () => {
      if (!lastRun) return;
      reviewProvider.value = provider;
      reviewPanel.open = true;
      selectReference(lastRun.referenceKey);
      get("number-review").scrollIntoView?.({ block: "nearest" });
    });
    output.append(transcript, timing, cleanupNote, accuracy, reviewNumbers);
    const pipelineDetails = make("details", null, "live-pipeline-details");
    const summary = make("summary");
    const pipelineTotal = make("span", null, "pipeline-summary-total");
    pipelineTotal.hidden = true;
    summary.append(make("span", "Pipeline timings"), pipelineTotal);
    pipelineDetails.append(summary, pipeline);
    const measurements = make("div", null, "live-provider-metrics");
    measurements.append(metrics, pipelineDetails);
    output.hidden = measurements.hidden = !defaultFeeds.includes(provider);
    panel.append(header, output, measurements);
    get("live-feeds").append(panel);
    states[provider] = { panel, status, fields, output, measurements, transcript, timing, stages, cleanupNote, pipelineTotal, accuracy, reviewNumbers };
  }
  reviewProvider.value = defaultFeeds[0];

  function formatDuration(ms) {
    if (!Number.isFinite(ms)) return "—";
    return ms >= 1000 ? `${(ms / 1000).toFixed(2)} s` : `${ms.toFixed(ms < 10 ? 1 : 0)} ms`;
  }

  function renderPipeline(run, provider, ui, pipeline, fallbackVisible) {
    const llm = pipeline?.batch?.llm;
    const stageTimes = {
      stt: [pipeline?.sttMs, pipeline?.sttMs],
      wait: [llm?.waitMs, llm?.requestAt],
      llm: [llm?.requestMs, llm?.text ? llm.totalMs : null],
    };
    for (const [key, [added, total]] of Object.entries(stageTimes)) {
      const stage = ui.stages[key];
      stage.added.textContent = formatDuration(added);
      stage.total.textContent = formatDuration(total);
    }
    ui.stages.wait.row.hidden = !llm;
    const total = llm?.text ? llm.totalMs : pipeline?.sttMs;
    ui.pipelineTotal.hidden = !Number.isFinite(total);
    ui.pipelineTotal.textContent = Number.isFinite(total) ? `${formatDuration(total)} total` : "";
    const notes = [];
    if (llm?.error) notes.push(llm.error);
    if (llm && llm.requestMs === undefined) notes.push("Cleaning finalized chunk…");
    else if (run.llmEnabled && pipeline && !llm) notes.push("Waiting for cleanup…");
    if (llm?.shared) notes.push("Shared cleanup request");
    if (llm?.model && !llm.shared && Number.isFinite(llm.apiMs)) notes.push(`${llm.model} API ${formatDuration(llm.apiMs)}`);
    if (llm?.text) notes.push(`${formatDuration(Math.max(0, llm.totalMs - pipeline.sttMs))} after STT final`);
    if (llm?.text && run.audioEndedAt !== undefined && run.started + llm.totalMs >= run.audioEndedAt) {
      notes.push(`${formatDuration(run.started + llm.totalMs - run.audioEndedAt)} after audio end`);
    }
    if (fallbackVisible) notes.push("Dimmed text is from the provider.");
    if (provider === "groq" && Number.isFinite(run.groq?.apiMs)) notes.push(`Groq STT API ${formatDuration(run.groq.apiMs)}`);
    ui.cleanupNote.textContent = notes.join(" · ");
    ui.cleanupNote.hidden = !notes.length;
  }

  function finalizedParts(run, provider) {
    const { parts } = run.pipeline[provider];
    return isOpenai(provider)
      ? run.openai[provider].transcript.finalIds().map((id) => parts.get(id)).filter(Boolean)
      : [...parts.values()];
  }

  function llmFragments(parts, digitDictation) {
    if (digitDictation) {
      const batch = parts.at(-1)?.batch;
      const text = batch?.parts.length === parts.length ? batch.llm.text : null;
      return text ? [{ text, corrected: true }] : [];
    }
    return parts.flatMap((part) => {
      const corrected = part.batch?.llm.text;
      if (corrected && part.batch.parts[0] !== part) return [];
      return [{ text: corrected || part.raw, corrected: Boolean(corrected) }];
    });
  }

  function renderReviewedText(parts, complete) {
    const hasSelection = parts.some((part) => part.numberChanges.some((change) => change.selected));
    get("reviewed-result").hidden = !hasSelection;
    if (!hasSelection) return;
    const text = parts.map((part) => part.numberChanges.reduceRight((source, change) => {
      return change.selected ? source.slice(0, change.start) + change.selected + source.slice(change.end) : source;
    }, part.raw)).join(" ");
    const reference = referenceInput.value;
    readOutput("reviewed-transcript", text, "No reviewed text.", complete ? reference : "");
    get("reviewed-score").textContent = scoreLabel(reference, complete ? core.score(reference, text) : null, complete);
  }

  function renderNumberReview(run, provider, parts, complete) {
    const changes = parts.flatMap((part) => part.numberChanges.map((change) => ({ part, change })));
    get("number-review").hidden = !changes.length;
    if (!changes.length) return;
    if (renderedNumberReview?.run !== run || renderedNumberReview.provider !== provider || renderedNumberReview.count !== changes.length) {
      renderedNumberReview = { run, provider, count: changes.length };
      const list = get("number-changes");
      list.replaceChildren();
      for (const { part, change } of changes) {
        const label = make("label", null);
        const select = make("select", null);
        select.append(make("option", `Keep provider text: ${change.final}`));
        select.children[0].value = "";
        for (const value of change.alternatives) {
          const option = make("option", `${change.spoken ? "Use spoken digits" : "Use interim"}: ${value}`);
          option.value = value;
          select.append(option);
        }
        select.value = change.selected || "";
        select.addEventListener("change", () => {
          change.selected = select.value;
          renderReview();
        });
        const source = change.spoken ? "Spoken groups suggest" : "Interim";
        const caption = make("span", `Provider ${change.final} · ${source} ${change.alternatives.join(" / ")}`);
        const excerpt = part.raw.slice(Math.max(0, change.start - 35), change.end + 35);
        caption.append(make("small", `${elapsed(part.sttMs / 1000)} · ${excerpt}`));
        if (change.spoken && change.spoken !== change.final) caption.append(make("small", `Recognized words: ${change.spoken}`));
        label.append(caption, select);
        list.append(label);
      }
    }
    renderReviewedText(parts, complete);
  }

  function canCleanReview(run, provider, raw) {
    return Boolean(raw && run?.playback?.ended && run !== current && run.intent.expected && run.visibleProviders?.has(provider) &&
      !run.failed.has(provider) && !run.digitDictation && states[provider].status.textContent === "Complete");
  }

  function renderReview() {
    if (!reviewPanel.open) return;
    const run = lastRun?.referenceKey === selectedReference ? lastRun : null;
    const provider = reviewProvider.value;
    const reference = referenceInput.value;
    const finished = run && run !== current;
    const complete = finished && states[provider].status.textContent === "Complete" && (!run.playback || run.playback.ended);
    const parts = run ? finalizedParts(run, provider) : [];
    const fragments = run?.llmEnabled ? llmFragments(parts, run.digitDictation) : [];
    const raw = !run ? "" : isOpenai(provider) ? run.openai[provider].transcript.text().raw
      : core.observe(run.events[provider], Infinity).raw;
    const result = run?.intent.results[provider];
    const fullText = result?.cleanedTranscript;
    const recovery = result?.recovery;
    const prompt = get("live-review-prompt");
    const promptText = fullText ? result.reconstructionPrompt : "";
    prompt.hidden = !promptText;
    const promptBody = get("live-review-prompt-text");
    if (promptBody.textContent !== (promptText || "")) {
      prompt.open = false;
      promptBody.textContent = promptText || "";
    }
    const canClean = canCleanReview(run, provider, raw);
    const fullMode = canClean && result?.cleanupRequested;
    const fullPending = fullMode && result.pending;
    const pending = !fullText && (fullPending || (run?.llmEnabled && parts.some((part) => part.batch?.llm.requestMs === undefined)));
    const hasCleanup = fragments.some((part) => part.corrected);
    const note = get("live-review-note");
    note.textContent = !run ? "Run a live test to compare results."
      : !finished ? `${run.recordingLabel} · Finalized chunks update as they arrive.`
        : `${run.recordingLabel} · ${complete ? "Complete" : run.playback && !run.playback.ended ? "Playback stopped early" : states[provider].status.textContent}`;
    const waiting = "Waiting for finalized speech…";
    let missingCleanup = finished ? "No LLM-cleaned text was returned." : waiting;
    if (canClean && !fullMode) missingCleanup = "Select Run full-call cleanup to clean this transcript.";
    else if (run && !run.llmEnabled) missingCleanup = "Choose LLM cleanup before starting a test.";
    else if (pending) missingCleanup = "Cleaning finalized chunks…";
    else if (run?.digitDictation) missingCleanup = parts.at(-1)?.batch?.llm.error || "Waiting for dictated digits.";
    const cleanupButton = get("live-review-run-cleanup");
    cleanupButton.hidden = !canClean || Boolean(fullText);
    cleanupButton.disabled = Boolean(fullPending);
    cleanupButton.textContent = fullPending ? "Running cleanup…" : fullMode ? "Retry cleanup" : "Run full-call cleanup";
    get("live-review-cleanup-mode").textContent = fullText ? `Full-call cleanup${result.model ? ` · ${result.model}` : ""}`
      : fullPending ? "Full-call cleanup in progress."
        : fullMode ? `Full-call LLM unavailable. ${result?.error || "The model did not return a usable transcription."}${recovery ? " Showing rule-based recovery." : hasCleanup ? " Showing streaming cleanup." : ""}`
          : run?.llmEnabled && !run.digitDictation ? "Streaming chunk cleanup" : "";
    if (fullPending) missingCleanup = "Cleaning the full transcript…";
    const results = {
      raw,
      llm: fullText || recovery?.transcript || (hasCleanup ? fragments.map((part) => part.text).join(" ") : ""),
    };
    for (const [stage, text] of Object.entries(results)) {
      const id = `live-review-${stage}`;
      const placeholder = stage === "llm" && run ? missingCleanup
        : finished ? "No finalized transcript." : waiting;
      const ready = complete && (stage !== "llm" || !pending);
      readOutput(id, text, placeholder, ready ? reference : "");
      const label = text ? scoreLabel(reference, ready ? core.score(reference, text) : null, ready) : "";
      const source = stage !== "llm" || fullText || !text ? ""
        : recovery ? " · Rule-based recovery"
          : fragments.some((part) => !part.corrected) ? " · Streaming cleanup includes provider text" : " · Streaming cleanup";
      get(`${id}-score`).textContent = label + source;
    }
    renderNumberReview(run, provider, parts, complete);
    const fieldResult = recovery ?? result;
    const fields = fieldResult?.fields;
    const hasFields = Boolean(fields && Object.keys(fields).length);
    get("live-resolved").hidden = !hasFields;
    get("live-resolved-fields").replaceChildren();
    if (hasFields) get("live-resolved-fields").append(fieldComparisons(run.intent.reference, fieldResult));
  }

  function fieldName(key) {
    return fieldLabels[key] || key[0].toUpperCase() + key.slice(1).replaceAll("_", " ");
  }

  function fieldValue(key, value) {
    if (value == null) return "Missing";
    if (typeof value === "boolean") return value ? "Yes" : "No";
    return key === "email" ? value : value.replaceAll("_", " ");
  }

  function slotMatches(key, value, expected) {
    return normalizeSlot(key, value) === normalizeSlot(key, expected);
  }

  function partialField(key, result) {
    if (result.fields[key] != null) return undefined;
    if (key === "nic" && result.nicCandidate) {
      return { label: "Possible full NIC", verdict: "Needs confirmation", text: `${result.nicCandidate} · confirm with caller` };
    }
    const observed = result.fieldEvidence?.[key];
    if (!observed) return undefined;
    if (key === "payment_time") return { label: fieldName(key), verdict: "Minutes missing", text: observed };
    if (key === "email") return { label: fieldName(key), verdict: "Needs confirmation", text: `${observed} · spelling or separators unclear` };
    return undefined;
  }

  function fieldComparisons(reference, result) {
    const list = make("dl", null, "slu-reference-list");
    for (const [key, expected] of Object.entries(reference)) {
      const item = make("div");
      const actual = result.fields[key];
      const evidence = partialField(key, result);
      const verdict = evidence?.verdict ?? (actual == null ? "Missing" : slotMatches(key, actual, expected) ? "Match" : "Mismatch");
      const valueLabel = evidence ? key === "nic" ? "Possible" : "Heard" : "Extracted";
      item.append(make("dt", `${fieldName(key)} · ${verdict}`),
        make("dd", `Expected: ${fieldValue(key, expected)}`), make("dd", `${valueLabel}: ${evidence?.text ?? fieldValue(key, actual)}`));
      list.append(item);
    }
    return list;
  }

  function renderIntent() {
    const selected = recordingSelect.value;
    const run = current || (lastRun?.recordingId === selected ? lastRun : null);
    const scenario = selected.split("/")[0];
    const expected = run ? run.intent.expected : groups[scenario]?.intent;
    const reference = run ? run.intent.reference : groups[scenario]?.fields || {};
    const referenceFields = get("live-slu-reference-fields");
    get("live-slu-reference-details").hidden = !expected || !Object.keys(reference).length;
    if (referenceFields.values !== reference) {
      referenceFields.values = reference;
      referenceFields.replaceChildren();
      for (const [key, value] of Object.entries(reference)) referenceFields.append(make("dt", fieldName(key)), make("dd", fieldValue(key, value)));
    }
    const details = get("live-intent-results");
    const rows = get("live-intent-rows");
    details.hidden = !expected || !run;
    get("live-intent-reference").textContent = expected ? `Expected intent: ${intentLabels[expected]}` : "";
    const note = get("live-intent-note");
    const message = !expected ? "Intent and field matching are available for the labeled demo recordings and their audio variants."
      : !run ? "Play the recording to compare provider results with the transcript and reference fields."
        : run === current ? "Intent updates during playback. Field extraction runs on the complete transcript to apply caller corrections."
          : !run.playback?.ended ? "Playback did not finish. No final score was recorded."
            : "Field results compare extracted values with the reference, including the caller’s final corrections.";
    if (note.textContent !== message) note.textContent = message;
    rows.replaceChildren();
    if (details.hidden) return;

    let matched = 0;
    let scored = 0;
    for (const provider of Object.keys(providers)) {
      if (!(run.requestedProviders || pinnedFeeds).includes(provider)) continue;
      const result = run.intent.results[provider];
      const row = make("tr");
      const name = make("th", providers[provider].model);
      name.scope = "row";
      let verdict = "Waiting for speech";
      if (result?.final && result.intent) {
        scored++;
        if (result.intent === expected) matched++;
        verdict = result.intent === expected ? "Match" : result.intent === "unclear" ? "Abstained" : "Mismatch";
      } else if (run !== current && !run.playback?.ended) verdict = "Unscored";
      else if (run.failed.has(provider)) verdict = states[provider].status.textContent;
      else if (result?.pending) verdict = result.final ? "Scoring final transcript…" : "Checking live speech…";
      else if (result?.error) verdict = result.error;
      else if (result?.intent) {
        verdict = result.intent === expected ? "Provisional match" : result.intent === "unclear" ? "Provisional abstention" : "Provisional mismatch";
      }
      else if (run !== current || (run.visibleProviders && !run.visibleProviders.has(provider))) {
        verdict = states[provider].status.textContent === "Complete" ? "No finalized text" : states[provider].status.textContent;
      }
      row.append(name, make("td", intentLabels[result?.intent] || "—"), make("td", verdict));
      const fieldCell = make("td", "—");
      if (result?.fields) {
        const checks = make("details");
        checks.open = run.intent.expanded.has(provider);
        checks.addEventListener("toggle", () => {
          if (checks.open) run.intent.expanded.add(provider);
          else run.intent.expanded.delete(provider);
        });
        const total = Object.entries(reference).filter(([key, value]) => slotMatches(key, result.fields[key], value)).length;
        checks.append(make("summary", `${total}/${Object.keys(reference).length} fields correct`), fieldComparisons(reference, result));
        fieldCell.replaceChildren(checks);
      }
      row.append(fieldCell);
      rows.append(row);
    }
    get("live-intent-summary").textContent = scored
      ? `Provider intent predictions · ${matched}/${scored} scored providers matched`
      : "Provider intent predictions";
  }

  async function classifyIntent(run, provider, final, forceCleanup = false) {
    const intent = run.intent;
    if (!intent.expected || run.failed.has(provider) || lastRun !== run) return;
    const { raw, interim } = isOpenai(provider) ? run.openai[provider].transcript.text() : core.observe(run.events[provider], Infinity);
    if (forceCleanup && !canCleanReview(run, provider, raw)) return;
    const text = final ? raw : [raw, interim].filter(Boolean).join(" ");
    const previous = intent.results[provider];
    const now = performance.now();
    const previews = previous?.previews || 0;
    if (!text || (!final && (text.length < 24 || previous?.pending || previous?.text === text ||
      previews >= maxIntentPreviews || now - (previous?.time ?? -Infinity) < intentPreviewInterval))) return;

    previous?.controller.abort();
    const controller = new AbortController();
    const includeCleanup = final && forceCleanup && !run.digitDictation;
    const result = { text, final, controller, pending: true, cleanupRequested: includeCleanup,
      previews: final ? previews : previews + 1, time: now };
    if (!final) result.intent = previous?.intent;
    if (includeCleanup && previous?.recovery) result.recovery = previous.recovery;
    if (includeCleanup && previous?.final && previous.intent) {
      result.intent = previous.intent;
      result.fields = previous.fields;
      result.nicCandidate = previous.nicCandidate;
      result.fieldEvidence = previous.fieldEvidence;
    }
    intent.results[provider] = result;
    renderIntent();
    if (final && reviewProvider.value === provider) renderReview();
    try {
      const response = await fetch("/api/live-intent", {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify(final ? { text, includeFields: true, includeCleanup } : { text }),
        signal: AbortSignal.any([controller.signal, AbortSignal.timeout(includeCleanup ? 24000 : final ? 10000 : 6500)]),
      });
      const data = await response.json().catch(() => ({}));
      if (response.ok && Object.hasOwn(intentLabels, data.intent)) {
        result.intent = data.intent;
        result.model = data.model;
        if (final && data.fields && typeof data.fields === "object") {
          result.fields = data.fields;
          result.nicCandidate = /^\d{9}[VX]$/.test(data.nicCandidate) ? data.nicCandidate : undefined;
          result.fieldEvidence = data.fieldEvidence;
        }
        if (includeCleanup && typeof data.cleanedTranscript === "string") {
          result.cleanedTranscript = data.cleanedTranscript;
          result.reconstructionPrompt = typeof data.reconstructionPrompt === "string" ? data.reconstructionPrompt : "";
          result.recovery = undefined;
        }
      } else {
        result.error = data.error || "Intent classifier unavailable";
        if (includeCleanup && typeof data.recovery?.transcript === "string" && data.recovery.fields) result.recovery = data.recovery;
      }
    } catch {
      if (!controller.signal.aborted) result.error = "Intent classifier unavailable";
    } finally {
      result.pending = false;
      if (!controller.signal.aborted && lastRun === run && intent.results[provider] === result) {
        renderIntent();
        if (final) render(run, provider);
        if (final && reviewProvider.value === provider) renderReview();
      }
    }
  }

  function cancelIntent(run) {
    if (!run) return;
    for (const result of Object.values(run.intent.results)) result.controller.abort();
  }

  function render(run, provider) {
    const ui = states[provider];
    const observed = core.observe(run.events[provider], Infinity);
    observed.firstScript = run.language === "ta" ? observed.firstTamil : run.language === "en" ? observed.first : observed.firstSinhala;
    scriptTerms[provider].textContent = `First ${languageNames[run.language] || "Sinhala"}`;
    ui.transcript.lang = run.language || "si";
    for (const [key, field] of Object.entries(ui.fields)) {
      const value = observed[key];
      field.textContent = key === "interimCount" ? value : value === null ? "—" : `${value.toFixed(2)} s`;
    }
    const { raw, interim } = isOpenai(provider) ? run.openai[provider].transcript.text() : observed;
    const pipeline = run.pipeline[provider];
    const stage = viewStage();
    const parts = finalizedParts(run, provider);
    const cleanedTranscript = stage === "llm" ? run.intent.results[provider]?.cleanedTranscript : null;
    ui.transcript.replaceChildren();
    let fallbackVisible = false;
    let scoredText = "";
    if (cleanedTranscript) {
      scoredText = cleanedTranscript;
      ui.transcript.append(make("span", cleanedTranscript));
    } else if (stage === "llm" && run.llmEnabled && (parts.length || interim)) {
      let hasText = false;
      for (const { text, corrected } of llmFragments(parts, run.digitDictation)) {
        if (!text) continue;
        fallbackVisible ||= !corrected;
        ui.transcript.append(make("span", `${hasText ? " " : ""}${text}`, corrected ? null : "waiting"));
        scoredText += `${hasText ? " " : ""}${text}`;
        hasText = true;
      }
      if (run.digitDictation && !hasText) ui.transcript.append(make("span", "Waiting for verified digits.", "waiting"));
      else if (interim && !run.digitDictation) ui.transcript.append(make("span", `${hasText ? " " : ""}${interim}`, "interim"));
    } else if (stage === "llm") {
      ui.transcript.append(make("span", run.llmEnabled ? "Waiting for finalized text." : "Choose LLM cleanup before starting a test.", "waiting"));
    } else {
      scoredText = raw;
      if (raw) ui.transcript.append(make("span", raw));
      if (interim) ui.transcript.append(make("span", `${raw ? " " : ""}${interim}`, "interim"));
      if (!raw && !interim) ui.transcript.append(make("span", "Waiting for transcript.", "waiting"));
    }
    ui.transcript.scrollTop = ui.transcript.scrollHeight;
    const latest = run.latest[provider];
    ui.timing.hidden = !latest;
    if (latest) {
      const kind = latest.final ? "Final" : "Interim";
      ui.timing.textContent = latest.position === null
        ? `${kind} received at ${elapsed(latest.arrival)}${latest.afterPlayback ? " · after playback" : ""}`
        : `${kind} received at recording ${elapsed(latest.position)}`;
    }
    const reference = references.get(run.referenceKey);
    const cleanupPending = stage === "llm" && !cleanedTranscript && parts.some((part) => part.batch?.llm.requestMs === undefined);
    const score = reference && scoredText && ui.status.textContent === "Complete" && !cleanupPending && (!run.playback || run.playback.ended)
      ? core.score(reference, scoredText) : null;
    ui.accuracy.hidden = !score;
    ui.accuracy.textContent = score
      ? `WER ${(score.wer * 100).toFixed(1)}% · CER ${(score.cer * 100).toFixed(1)}%${fallbackVisible ? " · Includes provider text" : ""}`
      : "";
    const numberCount = parts.reduce((total, part) => total + part.numberChanges.length, 0);
    ui.reviewNumbers.hidden = !numberCount;
    ui.reviewNumbers.textContent = numberCount === 1 ? "Review 1 number" : `Review ${numberCount} numbers`;
    renderPipeline(run, provider, ui, pipeline.latest, fallbackVisible);
  }

  function queueCleanup(run, provider, events, message = {}) {
    const pipeline = run.pipeline[provider];
    const segment = isOpenai(provider) ? message.item_id
      : provider === "deepgram" && Number.isFinite(message.start) ? Math.round(message.start * 1000) : null;
    for (const event of events) {
      const [arrival, raw, final] = event;
      const earlier = pipeline.interims.get(segment) || [];
      if (!final) {
        if ((/\p{Nd}/u.test(raw) || core.hasRepeatedZero(raw)) && !earlier.includes(raw)) {
          earlier.push(raw);
          if (earlier.length > 32) earlier.shift();
          pipeline.interims.set(segment, earlier);
        }
        continue;
      }
      pipeline.interims.delete(segment);
      if (!raw.trim()) continue;
      const text = raw.trim();
      const spoken = core.repeatedZeroRevisions(text, message.lexical ? [...earlier, message.lexical] : earlier, pipeline.latest?.raw);
      const interims = core.numberRevisions(text, earlier).filter((change) =>
        !spoken.some((revision) => revision.start < change.end && change.start < revision.end));
      const numberChanges = [...spoken, ...interims].sort((a, b) => a.start - b.start);
      const part = { raw: text, sttMs: arrival * 1000, numberChanges };
      pipeline.parts.set(isOpenai(provider) ? segment : event, part);
      pipeline.latest = part;
      if (run.llmEnabled) pipeline.pending.push(part);
    }
    if (!pipeline.pending.length || pipeline.active) return;
    if (run.stopping || (!run.digitDictation && (message.speech_final || isOpenai(provider) || provider === "groq" || provider === "azure"))) {
      void requestCleanup(run, provider);
    } else if (pipeline.timer === undefined) {
      pipeline.timer = setTimeout(() => void requestCleanup(run, provider), 180);
    }
  }

  async function fetchCleanup(run, text, context) {
    const body = run.digitDictation ? { text, digitDictation: true } : { text, context };
    const response = await fetch("/api/live-cleanup", {
      method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body),
      signal: AbortSignal.any([run.cleanupController.signal, AbortSignal.timeout(3000)]),
    });
    const result = await response.json().catch(() => ({}));
    if (!response.ok || typeof result.text !== "string" || !result.text.trim()) {
      return { ...result, text: undefined, error: result.error || "Cleanup unavailable. Kept the provider transcript." };
    }
    return result;
  }

  async function requestCleanup(run, provider) {
    const pipeline = run.pipeline[provider];
    clearTimeout(pipeline.timer);
    pipeline.timer = undefined;
    if (!pipeline.pending.length || pipeline.active || lastRun !== run || run.cleanupController.signal.aborted) return;
    const history = finalizedParts(run, provider);
    // Dictation can split a spoken number across boundaries. Re-evaluate the ordered prefix.
    // Ordinary OpenAI turns can complete out of order. Keep those corrections attached to each turn.
    const pending = pipeline.pending.splice(0, isOpenai(provider) && !run.digitDictation ? 1 : pipeline.pending.length);
    const parts = run.digitDictation ? history : pending;
    const latest = parts.at(-1);
    const text = parts.map((part) => part.raw).join(" ");
    const first = history.indexOf(parts[0]);
    const context = history.slice(Math.max(0, first - 4), first).map((part) => part.raw)
      .join("\n").slice(-cleanupContextLimit).trimStart();
    const requestKey = JSON.stringify([context, text]);
    const start = performance.now();
    const requestAt = start - run.started;
    const previous = run.cleanupRequests.get(requestKey);
    const llm = { requestAt, waitMs: Math.max(0, requestAt - latest.sttMs), shared: Boolean(previous) };
    const batch = { llm, parts };
    for (const part of parts) part.batch = batch;
    pipeline.active = true;
    render(run, provider);
    const requested = previous || fetchCleanup(run, text, context);
    run.cleanupRequests.set(requestKey, requested);
    try {
      Object.assign(llm, await requested);
    } catch (error) {
      llm.error = error.name === "TimeoutError" ? "Cleanup timed out. Kept the provider transcript."
        : "Cleanup unavailable. Kept the provider transcript.";
    }
    const end = performance.now();
    llm.requestMs = end - start;
    llm.totalMs = end - run.started;
    pipeline.active = false;
    if (lastRun === run && !run.cleanupController.signal.aborted) {
      render(run, provider);
      if (reviewProvider.value === provider) renderReview();
    }
    if (pipeline.pending.length) void requestCleanup(run, provider);
  }

  function playbackPosition(run) {
    const { duration, startedAt, ended, stoppedAt } = run.playback;
    if (stoppedAt !== null) return stoppedAt;
    if (ended) return duration;
    if (startedAt === null) return 0;
    const outputTime = run.context.getOutputTimestamp?.().contextTime ?? run.context.currentTime;
    return Math.min(duration, Math.max(0, outputTime - startedAt));
  }

  function renderPlayback(run) {
    const position = playbackPosition(run);
    get("live-progress").value = position;
    get("live-clock").textContent = `${elapsed(position)} / ${elapsed(run.playback.duration)}`;
  }

  function setBusy(busy) {
    for (const id of ["live-mic", "live-recording", "live-file", "live-language"]) get(id).disabled = busy;
    get("live-stream").disabled = busy || !recordingSelect.value;
    get("live-stop").disabled = !busy;
  }

  // Pinned feeds always show; every provider configured on this deployment shows too, so none is hidden until a run.
  const shownFeeds = () => [...new Set([...pinnedFeeds, ...(configuredFeeds || [])])];

  function showProviderRows(active, requested = []) {
    const visible = new Set(active);
    for (const [provider, ui] of Object.entries(states)) {
      const connected = visible.has(provider);
      ui.panel.hidden = !connected && !shownFeeds().includes(provider);
      ui.output.hidden = ui.measurements.hidden = !connected;
    }
    const issues = requested.filter((provider) => !shownFeeds().includes(provider) && !visible.has(provider)).map((provider) => {
      const status = states[provider].status.textContent;
      const message = status === "Connecting" ? "Unavailable" : status;
      return `${providers[provider].model}: ${message}`;
    });
    const notice = get("live-provider-notices");
    notice.textContent = issues.join(" · ");
    notice.hidden = issues.length === 0;
    renderIntent();
  }

  async function discover() {
    if (configuredFeeds || discovering) return;
    discovering = true;
    try {
      const response = await fetch("/api/live-session", { method: "GET", cache: "no-store", signal: AbortSignal.timeout(5000) });
      if (!response.ok) return;
      const { providers: configured } = await response.json();
      if (!Array.isArray(configured)) return;
      configuredFeeds = configured.filter((provider) => Object.hasOwn(providers, provider));
      if (!lastRun) {
        for (const provider of shownFeeds()) {
          states[provider].status.textContent = configuredFeeds.includes(provider) ? "Ready" : "API key required";
        }
        showProviderRows(configuredFeeds);
      }
    } catch {
      // Static previews can still show the default rows.
    } finally {
      discovering = false;
    }
  }

  function showUnavailableFeed(run, provider) {
    if (run.events[provider].some((event) => event[1].trim()) || !run.visibleProviders?.delete(provider)) return;
    showProviderRows(run.visibleProviders, run.requestedProviders);
  }

  function releaseAudio(run) {
    if (run.playback && run.playback.stoppedAt === null) {
      run.playback.stoppedAt = playbackPosition(run);
      renderPlayback(run);
    }
    run.stream?.getTracks().forEach((track) => track.stop());
    if (run.context && run.context.state !== "closed") run.context.close().catch(() => {});
    clearInterval(run.clock);
    clearTimeout(run.frameTimer);
  }

  function finish(run, text) {
    if (current !== run) return;
    current = null;
    run.controller.abort();
    for (const resolve of Object.values(run.drains)) resolve();
    releaseAudio(run);
    for (const [provider, socket] of Object.entries(run.sockets)) {
      if (socket.readyState < WebSocket.CLOSING) socket.close();
      if (run.ready.has(provider) && !run.failed.has(provider)) {
        states[provider].status.textContent = core.observe(run.events[provider], Infinity).first === null
          ? "No text" : "Complete";
      }
    }
    if (run.groq && !run.failed.has("groq")) {
      states.groq.status.textContent = run.events.groq.length ? "Complete" : "No text";
    }
    if (run.azure && !run.failed.has("azure")) {
      states.azure.status.textContent = core.observe(run.events.azure, Infinity).first === null ? "No text" : "Complete";
    }
    for (const { status } of Object.values(states)) {
      if (status.textContent === "Connecting") status.textContent = "Unavailable";
    }
    for (const provider of Object.keys(states)) {
      if (states[provider].status.textContent === "Complete") render(run, provider);
    }
    get("live-status").textContent = text;
    setBusy(false);
    renderReview();
    cancelIntent(run);
    run.intent.results = {};
    if (run.playback?.ended && text !== "Test ended.") {
      const available = Object.keys(states).filter((provider) =>
        run.visibleProviders?.has(provider) && states[provider].status.textContent === "Complete");
      const selectedProvider = reviewProvider.value;
      const autoClean = run.llmEnabled && !run.digitDictation && available.includes(selectedProvider);
      const scoreOthers = () => {
        for (const provider of available) {
          if (!run.intent.results[provider]?.final && !(autoClean && provider === selectedProvider)) {
            void classifyIntent(run, provider, true);
          }
        }
      };
      // Give the selected transcript the first model request before scoring the other providers.
      if (autoClean) void classifyIntent(run, selectedProvider, true, true).finally(scoreOthers);
      else scoreOthers();
    }
    renderIntent();
  }

  function receiveTranscripts(run, provider, events, message) {
    if (!events.length) {
      if (message?.speech_final) void requestCleanup(run, provider);
      return;
    }
    run.events[provider].push(...events);
    const latest = events.at(-1);
    if (latest[1].trim()) {
      const playback = run.playback;
      const afterPlayback = Boolean(playback && (playback.ended || playback.stoppedAt !== null));
      run.latest[provider] = {
        arrival: latest[0], final: latest[2], afterPlayback,
        position: playback && !afterPlayback ? playbackPosition(run) : null,
      };
    }
    queueCleanup(run, provider, events, message);
    render(run, provider);
    if (!run.stopping && !run.playback?.ended) void classifyIntent(run, provider, false);
    if (reviewProvider.value === provider && events.some((event) => event[2])) renderReview();
  }

  function submitGroqChunk(run) {
    const groq = run.groq;
    if (!groq.length) return;
    const pcm = groq.buffer.slice(0, groq.length);
    groq.length = 0;
    groq.tail = groq.tail.then(async () => {
      if (current !== run) return;
      try {
        const response = await fetch("/api/groq-transcribe", {
          method: "POST", headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ audio: wire.encode(pcm) }),
          signal: AbortSignal.any([run.controller.signal, AbortSignal.timeout(4000)]),
        });
        const result = await response.json().catch(() => ({}));
        if (current !== run) return;
        if (!response.ok || typeof result.text !== "string") throw new Error(result.error || "Groq transcription unavailable.");
        groq.apiMs = result.apiMs;
        if (result.text.trim()) receiveTranscripts(run, "groq", [[(performance.now() - run.started) / 1000, result.text, true]]);
      } catch (error) {
        if (current === run) {
          run.failed.add("groq");
          states.groq.status.textContent = error.name === "TimeoutError" ? "A Groq chunk timed out" : error.message;
        }
      }
    });
  }

  function bufferGroqFrame(run, bytes) {
    const groq = run.groq;
    const packet = new Uint8Array(bytes);
    let offset = 0;
    while (offset < packet.length) {
      const length = Math.min(packet.length - offset, groqChunkBytes - groq.length);
      groq.buffer.set(packet.subarray(offset, offset + length), groq.length);
      groq.length += length;
      offset += length;
      if (groq.length === groqChunkBytes) submitGroqChunk(run);
    }
  }

  async function connectAzure(run, session) {
    const fail = (message) => {
      if (current !== run) return;
      run.failed.add("azure");
      states.azure.status.textContent = message;
      showUnavailableFeed(run, "azure");
    };
    try {
      const sdk = await window.LiveAzure.prepare();
      run.azure = await window.LiveAzure.connect(sdk, session, {
        signal: run.controller.signal,
        locale: session.locale || "si-LK",
        onError: fail,
        onText(text, final, lexical) {
          if (current !== run || run.started === null || run.sealed.has("azure")) return;
          receiveTranscripts(run, "azure", [[(performance.now() - run.started) / 1000, text, final]], { lexical });
        },
      });
      if (current === run && run.azure.active) states.azure.status.textContent = `Streaming · ${languageNames[run.language] || run.language}`;
    } catch (error) {
      fail(error.message);
    }
  }

  function sendFrame(run, bytes) {
    if (run !== current || !bytes.byteLength) return;
    if (run.started === null) run.started = performance.now();
    let sent = 0;
    if (run.groq) {
      bufferGroqFrame(run, bytes);
      sent++;
    }
    if (run.azure?.active && !run.failed.has("azure")) {
      try { run.azure.write(bytes); sent++; }
      catch {
        run.failed.add("azure");
        states.azure.status.textContent = "Could not send audio to Azure";
        showUnavailableFeed(run, "azure");
      }
    }
    for (const [provider, socket] of Object.entries(run.sockets)) {
      if (!run.ready.has(provider) || socket.readyState !== WebSocket.OPEN) continue;
      if (socket.bufferedAmount > 65536) {
        run.failed.add(provider);
        states[provider].status.textContent = "Network fell behind";
        showUnavailableFeed(run, provider);
        socket.close();
        continue;
      }
      try {
        const packets = isOpenai(provider) ? run.openai[provider].input.append(bytes) : [wire.audioPacket(provider, bytes)];
        for (const packet of packets) socket.send(packet);
        sent++;
      }
      catch {
        run.failed.add(provider);
        states[provider].status.textContent = "Could not send audio";
        showUnavailableFeed(run, provider);
        socket.close();
      }
    }
    if (!sent && !run.stopping) stop("All live streams disconnected.");
  }

  function connect(run, provider, token, setup) {
    const spec = wire.connection(provider, token, setup, { language: run.language });
    return new Promise((resolve) => {
      const socket = new WebSocket(spec.url, spec.protocols);
      run.sockets[provider] = socket;
      socket.binaryType = "arraybuffer";
      let keepAlive;
      const timeout = setTimeout(() => {
        if (current === run) {
          run.failed.add(provider);
          states[provider].status.textContent = "Connection timed out";
        }
        if (socket.readyState < WebSocket.CLOSING) socket.close();
        resolve();
      }, defaultFeeds.includes(provider) ? 12000 : 8000);
      const ready = () => {
        clearTimeout(timeout);
        if (current === run) {
          run.ready.add(provider);
          states[provider].status.textContent = "Streaming";
          const idle = wire.keepAlivePacket(provider);
          if (idle) {
            // The shared playback clock starts only after the other providers settle.
            keepAlive = setInterval(() => {
              if (current !== run || run.started !== null || socket.readyState !== WebSocket.OPEN) {
                clearInterval(keepAlive);
                return;
              }
              socket.send(idle);
            }, 3000);
          }
        }
        resolve();
      };
      socket.addEventListener("open", () => {
        if (spec.setup) socket.send(spec.setup);
        else if (!spec.ready) ready();
      });
      socket.addEventListener("message", ({ data }) => {
        if (current !== run || run.sealed.has(provider)) return;
        try {
          const message = JSON.parse(typeof data === "string" ? data : new TextDecoder().decode(data));
          if (spec.setup && !isOpenai(provider) && "setupComplete" in message) ready();
          if (spec.ready?.(message)) ready();
          const error = wire.providerError(provider, message);
          if (error) {
            states[provider].status.textContent = `${providers[provider].name} error (${error})`;
            run.failed.add(provider);
            showUnavailableFeed(run, provider);
            socket.close();
            return;
          }
          if (isOpenai(provider)) {
            if (message.type === "session.updated") ready();
            if (message.type === "error") {
              const code = message.error?.code;
              states[provider].status.textContent = code === "credit_balance_exhausted" || code === "insufficient_quota"
                ? "API credits exhausted"
                : typeof code === "string" && /^[\w-]{1,48}$/.test(code) ? `OpenAI error (${code})` : "OpenAI session error";
              run.failed.add(provider);
              showUnavailableFeed(run, provider);
              socket.close();
              return;
            }
            if (message.type === "conversation.item.input_audio_transcription.failed") {
              states[provider].status.textContent = "A turn failed";
              run.failed.add(provider);
            }
          }
          if (run.started === null) return;
          const arrival = (performance.now() - run.started) / 1000;
          const events = isOpenai(provider)
            ? run.openai[provider].transcript.read(message, arrival)
            : wire.transcripts(provider, message, arrival);
          receiveTranscripts(run, provider, events, message);
        } catch { /* Ignore unsupported provider messages. */ }
      });
      socket.addEventListener("close", ({ code }) => {
        clearTimeout(timeout);
        clearInterval(keepAlive);
        run.drains[provider]?.();
        if (current === run && !run.stopping && !run.failed.has(provider)) {
          run.failed.add(provider);
          states[provider].status.textContent = code === 1006 && !run.ready.has(provider)
            ? "WebSocket connection failed" : `Disconnected (${code})`;
          showUnavailableFeed(run, provider);
          if (run.started !== null && !run.groq && !run.azure?.active && Object.values(run.sockets).every((s) => s.readyState !== WebSocket.OPEN)) {
            stop("All live streams disconnected.");
          }
        }
        resolve();
      });
    });
  }

  function fileFrames(run, buffer) {
    const pcm = new Int16Array(buffer.length);
    const channels = Array.from({ length: buffer.numberOfChannels }, (_, i) => buffer.getChannelData(i));
    for (let i = 0; i < pcm.length; i++) {
      let total = 0;
      for (const channel of channels) total += channel[i];
      const value = Math.max(-1, Math.min(1, total / channels.length));
      pcm[i] = value * (value < 0 ? 32768 : 32767);
    }
    const playback = run.context.createBufferSource();
    playback.buffer = buffer;
    playback.connect(run.context.destination);
    let offset = 0;
    playback.onended = () => {
      if (current !== run || run.stopping) return;
      run.playback.ended = true;
      renderPlayback(run);
      if (offset >= pcm.length) stop();
    };

    const startAt = performance.now();
    run.playback.startedAt = run.context.currentTime;
    playback.start(run.playback.startedAt);
    function next() {
      if (current !== run || run.stopping) return;
      sendFrame(run, pcm.slice(offset, offset + frameSamples).buffer);
      offset += frameSamples;
      if (offset >= pcm.length) {
        if (run.playback.ended) stop();
        return;
      }
      run.frameTimer = setTimeout(next, Math.max(0, offset / sampleRate * 1000 - (performance.now() - startAt)));
    }
    next();
  }

  async function stop(message = "Test complete.") {
    const run = current;
    if (!run || run.stopping) return;
    run.stopping = true;
    get("live-stop").disabled = true;
    clearTimeout(run.frameTimer);
    clearInterval(run.clock);
    if (run.started === null) return finish(run, message === "Test complete." ? "Test cancelled." : message);
    get("live-status").textContent = "Finishing transcripts…";
    if (run.worklet) {
      await new Promise((resolve) => {
        const timer = setTimeout(resolve, 150);
        run.flushed = () => { clearTimeout(timer); resolve(); };
        run.worklet.port.postMessage("stop");
      });
    }
    if (!run.playback?.ended) releaseAudio(run);
    run.audioEndedAt = performance.now();
    if (run.groq) submitGroqChunk(run);
    const drains = [];
    const seal = (provider) => {
      if (current !== run) return;
      run.sealed.add(provider);
      void requestCleanup(run, provider);
    };
    for (const [provider, socket] of Object.entries(run.sockets)) {
      if (run.ready.has(provider) && socket.readyState === WebSocket.OPEN) {
        const drained = new Promise((resolve) => { run.drains[provider] = resolve; });
        drains.push(drained.then(() => seal(provider)));
        try {
          const packets = isOpenai(provider) ? run.openai[provider].input.finish() : [wire.endPacket(provider)];
          for (const packet of packets) socket.send(packet);
        }
        catch { run.drains[provider](); }
      } else {
        seal(provider);
      }
    }
    if (run.azure) {
      const drained = new Promise((resolve) => { run.drains.azure = resolve; });
      drains.push(drained.then((completed) => {
        if (current === run && completed === undefined && !run.failed.has("azure")) {
          run.failed.add("azure");
          states.azure.status.textContent = "Azure finalization timed out";
        }
        seal("azure");
      }));
      run.azure.end().then(run.drains.azure);
    }
    if (drains.length) {
      const deadline = setTimeout(() => {
        for (const resolve of Object.values(run.drains)) resolve();
      }, 5000);
      await Promise.all(drains);
      clearTimeout(deadline);
    }
    if (run.groq) {
      await run.groq.tail;
      seal("groq");
    }
    finish(run, message);
  }

  async function start(mode) {
    if (current) return;
    const selected = recordingSelect.value;
    const file = selected === localFileId ? localFile : null;
    const clip = recordings.find((recording) => recording.id === selected);
    if (mode === "recording" && !file && !clip) {
      return get("live-status").textContent = "Choose a recording to stream.";
    }
    if (mode === "mic" && !navigator.mediaDevices?.getUserMedia) {
      return get("live-status").textContent = "Microphone access requires HTTPS or localhost.";
    }
    cancelCleanup(lastRun);
    cancelIntent(lastRun);
    const group = mode === "recording" && clip ? groups[clip.id.split("/")[0]] : null;
    if (mode === "mic") references.delete("microphone");
    const run = {
      started: null, stopping: false, sockets: {}, ready: new Set(), failed: new Set(),
      events: Object.fromEntries(Object.keys(providers).map((provider) => [provider, []])),
      openai: Object.fromEntries(["openai", "openai-transcribe"].map((provider) =>
        [provider, { input: wire.openaiInput(), transcript: wire.openaiTranscript() }])),
      latest: {}, controller: new AbortController(),
      language: runLanguage(mode === "recording" ? clip : null),
      drains: {}, sealed: new Set(), cleanupController: new AbortController(),
      digitDictation: get("live-stage").value === "digits",
      pipeline: Object.fromEntries(Object.keys(providers).map((provider) => [provider, { parts: new Map(), pending: [], interims: new Map() }])),
      cleanupRequests: new Map(),
      recordingId: mode === "recording" ? selected : null,
      intent: { expected: group?.intent ?? null,
        reference: group?.fields || {},
        results: {}, expanded: new Set() },
      referenceKey: mode === "mic" ? "microphone" : recordingReferenceKey(),
      recordingLabel: mode === "mic" ? "Microphone recording" : file?.name || clip.label,
    };
    // LLM cleanup and intent matching are written for the Sinhala scenarios.
    run.llmEnabled = cleanupChosen() && run.language === "si";
    current = lastRun = run;
    get("live-intent-results").open = Boolean(run.intent.expected);
    selectReference(run.referenceKey);
    get("live-clock").textContent = "0:00.0";
    get("live-progress").hidden = true;
    showProviderRows(configuredFeeds ?? defaultFeeds);
    setBusy(true);
    get("live-status").textContent = mode === "mic" ? "Waiting for microphone permission…" : "Preparing the recording…";
    for (const provider of Object.keys(states)) {
      states[provider].status.textContent = "Connecting";
      render(run, provider);
    }
    try {
      const context = mode === "recording" ? new AudioContext() : new AudioContext({ sampleRate });
      run.context = context;
      await context.resume();
      if (current !== run) return;
      let buffer;
      if (mode === "recording") {
        const source = file || await fetch(clip.audio, { signal: run.controller.signal });
        if (!file && !source.ok) throw new Error("Could not load the selected recording.");
        const decoder = new OfflineAudioContext(1, 1, sampleRate);
        buffer = await decoder.decodeAudioData(await source.arrayBuffer());
        if (current !== run) return;
        if (buffer.duration > durationLimit) throw new Error("Choose a recording no longer than two minutes.");
        run.playback = { duration: buffer.duration, startedAt: null, ended: false, stoppedAt: null };
        const progress = get("live-progress");
        progress.max = buffer.duration;
        renderPlayback(run);
        progress.hidden = false;
      } else {
        if (context.sampleRate !== sampleRate) throw new Error("This browser cannot provide 16 kHz capture.");
        const media = await navigator.mediaDevices.getUserMedia({ audio: { channelCount: 1 }, video: false });
        if (current !== run) return media.getTracks().forEach((track) => track.stop());
        run.stream = media;
        await context.audioWorklet.addModule("mic-pcm.js");
      }
      if (current !== run) return;
      get("live-status").textContent = "Opening provider streams…";
      const options = { method: "POST", signal: run.controller.signal, cache: "no-store",
        headers: { "Content-Type": "application/json" }, body: JSON.stringify({ compareGemini4: true, benchmarkModels: true, language: run.language }) };
      const response = await fetch("/api/live-session", options);
      const payload = await response.json().catch(() => ({}));
      if (!response.ok && !payload.errors) {
        throw new Error(payload.error || "Live testing requires the configured Vercel API endpoint.");
      }
      if (current !== run) return;
      for (const [provider, error] of Object.entries(payload.errors || {})) {
        if (states[provider]) states[provider].status.textContent = error === "Set OPENAI_API_KEY in Vercel to connect." ? "API key required" : error;
      }
      if (payload.groqEnabled) {
        run.groq = { buffer: new Uint8Array(groqChunkBytes), length: 0, tail: Promise.resolve() };
        states.groq.status.textContent = "Streaming";
      }
      const setup = { gemini: payload.geminiSetup, "gemini-4-live": payload.gemini4Setup, "gemini-transcribe": payload.geminiTranscribeSetup,
        openai: payload.openaiSetup, "openai-transcribe": payload.openaiTranscribeSetup };
      const connections = Object.entries(payload.tokens || {}).filter(([provider]) => states[provider])
        .map(([provider, token]) => connect(run, provider, token, setup[provider]));
      if (payload.azureSession) connections.push(connectAzure(run, payload.azureSession));
      await Promise.all(connections);
      if (current !== run) return;
      const activeProviders = [...run.ready].filter((provider) => run.sockets[provider].readyState === WebSocket.OPEN);
      if (run.groq) activeProviders.push("groq");
      if (run.azure?.active) activeProviders.push("azure");
      const requested = [...defaultFeeds, ...Object.keys(payload.tokens || {})];
      if (payload.errors?.["gemini-4-live"]) requested.push("gemini-4-live");
      if (run.groq) requested.push("groq");
      if (payload.azureSession || payload.errors?.azure) requested.push("azure");
      run.requestedProviders = [...new Set(requested)];
      run.visibleProviders = new Set(activeProviders);
      showProviderRows(run.visibleProviders, run.requestedProviders);
      if (!activeProviders.length) throw new Error("No live provider connected. See the provider status below.");
      const destination = new Intl.ListFormat("en").format(Object.keys(providers)
        .filter((provider) => run.visibleProviders.has(provider)).map((provider) => providers[provider].model));
      get("live-status").textContent = mode === "mic"
        ? `Streaming your microphone to ${destination}…`
        : `Playing and streaming the recording at 1× to ${destination}…`;
      const waitingSince = performance.now();
      run.clock = setInterval(() => {
        if (run.started === null) {
          if (performance.now() - waitingSince > 5000) stop("No audio reached the live streams.");
          return;
        }
        const seconds = (performance.now() - run.started) / 1000;
        if (run.playback) renderPlayback(run);
        else get("live-clock").textContent = elapsed(seconds);
        if (seconds >= durationLimit) stop("Two-minute test complete.");
      }, 100);
      if (mode === "recording") fileFrames(run, buffer);
      else {
        const source = context.createMediaStreamSource(run.stream);
        const worklet = run.worklet = new AudioWorkletNode(context, "benchmark-pcm");
        const silent = context.createGain();
        silent.gain.value = 0;
        worklet.port.onmessage = ({ data }) => data === "flushed" ? run.flushed?.() : sendFrame(run, data);
        for (const track of run.stream.getAudioTracks()) track.addEventListener("ended", () => stop("Microphone ended."));
        source.connect(worklet).connect(silent).connect(context.destination);
      }
    } catch (error) {
      const message = error.name === "NotAllowedError" ? (mode === "mic" ? "Microphone permission was denied." : "Your browser blocked playback.")
        : error.name === "EncodingError" ? "The browser could not decode that audio file."
          : error.name === "NotFoundError" ? "No microphone was found."
            : error.message;
      finish(run, message);
    }
  }

  get("live-mic").addEventListener("click", () => start("mic"));
  get("live-stream").addEventListener("click", () => start("recording"));
  get("live-file").addEventListener("change", ({ target }) => {
    const file = target.files?.[0];
    target.value = "";
    if (!file) return;
    if (file.size > 20000000) {
      get("live-status").textContent = "Choose an audio file no larger than 20 MB.";
      return;
    }
    if (localFile) references.delete(localFile);
    localFile = file;
    refreshRecordings(localFileId);
    selectReference(recordingReferenceKey());
    get("live-status").textContent = "Audio file ready. Select Play & stream to run the live test.";
  });
  get("live-stop").addEventListener("click", () => stop());
  reviewPanel.addEventListener("toggle", renderReview);
  reviewProvider.addEventListener("change", renderReview);
  get("live-review-run-cleanup").addEventListener("click", () => {
    const run = lastRun?.referenceKey === selectedReference ? lastRun : null;
    const provider = reviewProvider.value;
    const result = run?.intent.results[provider];
    if (!run || (result?.cleanupRequested && result.pending)) return;
    return classifyIntent(run, provider, true, true);
  });
  recordingSelect.addEventListener("change", () => selectReference(recordingReferenceKey()));
  languageSelect.addEventListener("change", () => {
    refreshRecordings();
    selectReference(recordingReferenceKey());
  });
  referenceInput.addEventListener("input", () => {
    references.set(selectedReference, referenceInput.value.trim());
    if (lastRun?.referenceKey === selectedReference) {
      for (const provider of Object.keys(states)) render(lastRun, provider);
    }
    renderReview();
  });
  get("live-stage").addEventListener("change", () => {
    get("live-digits-help").hidden = get("live-stage").value !== "digits";
    if (lastRun) for (const provider of Object.keys(states)) render(lastRun, provider);
  });
  function cancelCleanup(run) {
    if (!run) return;
    run.cleanupController.abort();
    for (const pipeline of Object.values(run.pipeline)) clearTimeout(pipeline.timer);
  }
  window.addEventListener("pagehide", () => {
    cancelCleanup(lastRun);
    cancelIntent(lastRun);
    if (current) finish(current, "Test ended.");
  });
  window.LiveBench = { discover, stop };
  refreshRecordings();
  selectReference(recordingReferenceKey());
  if (!get("live").hidden) void discover();
})();
