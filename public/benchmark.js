"use strict";

// Benchmarks tab: shows the published runner results (benchmark-data.js) by language and audio version, and can
// ask the local benchmark server to rerun the benchmark.
(() => {
  const get = (id) => document.getElementById(id);
  if (!get("bench-rows")) return;
  const languageNames = { ta: "Tamil", si: "Sinhala", en: "English" };
  const sourceNames = { local: "Local run (home network)", cloud: "Cloud run" };
  // Local and cloud runs are kept apart, so a cloud rerun never hides the local results.
  const runs = { local: {}, cloud: {} };
  const kind = (data) => (data?.location === "cloud" ? "cloud" : "local");
  function keep(code, data) {
    const store = runs[kind(data)];
    if (!store[code] || String(data.published || "") > String(store[code].published || "")) store[code] = data;
  }
  for (const [code, data] of Object.entries(globalThis.BenchmarkResults || {})) if (data?.summary) keep(code, data);
  let language = "ta";
  // The cloud run is the reference (no home network in the latency); the local run stays in the Run list.
  let source = "cloud";

  const make = (tag, text, className) => {
    const node = document.createElement(tag);
    if (text !== undefined && text !== null) node.textContent = text;
    if (className) node.className = className;
    return node;
  };
  const finite = (value) => typeof value === "number" && Number.isFinite(value);
  const seconds = (ms) => (finite(ms) ? `${(ms / 1000).toFixed(2)} s` : "–");
  const percent = (value) => (finite(value) ? `${(value * 100).toFixed(1)}%` : "–");
  const signed = (value, format) => (finite(value) ? `${value > 0 ? "+" : value < 0 ? "−" : "±"}${format(Math.abs(value))}` : "–");
  const date = (iso) => (iso ? new Date(iso).toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric" }) : "");

  // The run kinds that have results for a language, local first.
  const sourcesFor = (code) => Object.keys(runs).filter((key) => runs[key][code]);
  function shownSource(code) {
    const available = sourcesFor(code);
    return available.includes(source) ? source : available[0] || source;
  }
  function current() {
    return runs[shownSource(language)][language] || null;
  }
  // Per language, the results of the selected run kind, or the other kind when that is all there is.
  function shown() {
    return Object.fromEntries(Object.keys(languageNames).map((code) => [code, runs[shownSource(code)][code]]).filter(([, data]) => data));
  }

  function fillSources() {
    const select = get("bench-source");
    select.replaceChildren();
    for (const key of sourcesFor(language)) {
      const option = make("option", sourceNames[key]);
      option.value = key;
      select.append(option);
    }
    select.value = shownSource(language);
    select.disabled = sourcesFor(language).length < 2;
  }

  function label(data, id) {
    return data.providers.find((provider) => provider.id === id)?.label
      || data.skipped?.find((provider) => provider.id === id)?.label || id;
  }

  function renderInfo(data) {
    const info = get("bench-run-info");
    info.replaceChildren();
    if (!data) return;
    const cloud = data.location === "cloud";
    info.append(make("span", cloud ? "Cloud run" : "Local run", `location-badge ${cloud ? "cloud" : "local"}`));
    const runs = `${data.repeats} run${data.repeats === 1 ? "" : "s"} per recording${data.warmup ? ` after ${data.warmup} warm-up` : ""}`;
    const where = cloud ? (data.site ? `${data.site} · ` : "") : "home network · ";
    const scored = data.extraction ? `fields scored by ${data.extraction.model}${data.extraction.prompt ? ` (prompt ${data.extraction.prompt})` : ""}` : "fields not scored yet";
    info.append(make("span", `${where}${date(data.started)} · ${runs} · ${data.stream.chunkMs} ms chunks in real time · ${scored}${data.git ? ` · git ${data.git}` : ""}.`));
    if (!cloud) info.append(make("strong", " Latency from a local run includes the home connection: use a cloud run for latency decisions."));
  }

  function fillVariations(data) {
    const select = get("bench-variation");
    const previous = select.value;
    select.replaceChildren();
    for (const variation of data?.variations || []) {
      const option = make("option", variation.label);
      option.value = variation.id;
      select.append(option);
    }
    const ids = (data?.variations || []).map((variation) => variation.id);
    select.value = ids.includes(previous) ? previous : ids[0] || "";
  }

  const sorters = {
    entity: (a, b) => (b.entity_exact ?? -1) - (a.entity_exact ?? -1) || (a.cer_mean ?? 9) - (b.cer_mean ?? 9),
    cer: (a, b) => (a.cer_mean ?? 9) - (b.cer_mean ?? 9),
    commit: (a, b) => (a.commit_p50_ms ?? Infinity) - (b.commit_p50_ms ?? Infinity),
    ttft: (a, b) => (a.ttft_p50_ms ?? Infinity) - (b.ttft_p50_ms ?? Infinity),
  };

  function issues(row) {
    const notes = [];
    if (row.errors) notes.push(`${row.errors} of ${row.attempts} runs failed`);
    if (row.network_limited) notes.push(`${row.network_limited} network-delayed`);
    if (row.final_turns_missed) notes.push(`last words not final in ${row.final_turns_missed}`);
    if (row.forced_finals) notes.push(`${row.forced_finals} final only after the stream closed`);
    if (row.ttft_from_final) notes.push("no partial text");
    return notes.join(" · ") || "None";
  }

  // A short verdict for one language, so the decision does not need the tables. Phone audio with noise is
  // what the voice agents receive, so it decides; clean audio breaks ties.
  function verdict(data) {
    const ids = data.variations.map((variation) => variation.id);
    const phone = ids.includes("telephony_noise") ? "telephony_noise" : ids.at(-1);
    const phoneName = data.variations.find((variation) => variation.id === phone)?.label || phone;
    const rowsOf = (variation) => data.summary.filter((row) => row.variation === variation && row.attempts > row.errors);
    const clean = new Map(rowsOf("original").map((row) => [row.provider, row]));
    const rows = rowsOf(phone);
    if (!rows.length) return [];
    const scored = rows.some((row) => finite(row.entity_exact));
    const value = (row, key, fallback) => (finite(row?.[key]) ? row[key] : fallback);
    const ranked = [...rows].sort((a, b) => (scored ? value(b, "entity_exact", -1) - value(a, "entity_exact", -1) : 0)
      || value(clean.get(b.provider), "entity_exact", -1) - value(clean.get(a.provider), "entity_exact", -1)
      || value(a, "cer_mean", 9) - value(b, "cer_mean", 9));
    const name = (row) => label(data, row.provider);
    const describeRow = (row) => {
      const parts = [];
      if (scored) parts.push(`${percent(row.entity_exact)} of key fields right on ${phoneName.toLowerCase()}${finite(clean.get(row.provider)?.entity_exact) && phone !== "original" ? ` (${percent(clean.get(row.provider).entity_exact)} on clean audio)` : ""}`);
      parts.push(`${percent(row.cer_mean)} character errors`);
      return parts.join(", ");
    };
    const lines = [];
    const best = ranked[0];
    lines.push(["Recommended", `${name(best)}: ${describeRow(best)}.`]);
    const second = ranked[1];
    if (second && scored && value(best, "entity_exact", 0) - value(second, "entity_exact", 0) <= 0.1) {
      lines.push(["Close second", `${name(second)}: ${describeRow(second)}.`]);
    }
    const accurate = [...rows].filter((row) => finite(row.cer_mean)).sort((a, b) => a.cer_mean - b.cer_mean)[0];
    if (accurate) lines.push(["Most accurate text", `${name(accurate)}: ${percent(accurate.cer_mean)} character errors on ${phoneName.toLowerCase()}.`]);
    // Fastest among the models that are nearly as good at the fields as the best one.
    const good = rows.filter((row) => !scored || value(row, "entity_exact", 0) >= value(best, "entity_exact", 0) - 0.2);
    const fastest = good.map((row) => clean.get(row.provider) || row).filter((row) => finite(row.commit_p50_ms))
      .sort((a, b) => a.commit_p50_ms - b.commit_p50_ms)[0];
    if (fastest) lines.push(["Fastest good model", `${name(fastest)}: final text ${seconds(fastest.commit_p50_ms)} after speech ends (median${fastest.variation === "original" ? ", clean audio" : ""}).`]);
    // Only clear failures, so the list stays short enough to act on.
    const avoid = rows.map((row) => {
      const reasons = [];
      if (scored && finite(row.entity_exact) && row.entity_exact < 0.3) reasons.push(`${percent(row.entity_exact)} key fields`);
      if (finite(row.cer_mean) && row.cer_mean > 0.4) reasons.push(`${percent(row.cer_mean)} character errors`);
      if (row.phantom_words_total >= 10) reasons.push(`${row.phantom_words_total} words made up on silence`);
      return reasons.length ? `${name(row)} (${reasons.join(", ")})` : null;
    }).filter(Boolean);
    if (avoid.length) lines.push(["Avoid", `${avoid.join("; ")}.`]);
    const skipped = data.skipped?.length ? ` Not tested: ${data.skipped.map((item) => item.label).join(", ")}.` : "";
    const reliability = data.location === "cloud" ? `Cloud run, ${data.repeats} run${data.repeats === 1 ? "" : "s"} per recording.`
      : `Local run with ${data.repeats} run${data.repeats === 1 ? "" : "s"} per recording: latency includes the home connection, so use a cloud run for speed decisions.`;
    lines.push(["Based on", `${reliability}${scored ? "" : " Fields are not scored yet, so models are ranked by character errors."}${skipped}`, "note"]);
    return lines;
  }

  function renderVerdict(data) {
    const list = get("bench-verdict");
    list.replaceChildren();
    for (const [term, text, className] of verdict(data)) list.append(make("dt", term), make("dd", text, className));
  }

  // Best model first over every published language and audio condition.
  function renderRanking() {
    const body = get("bench-ranking-rows");
    body.replaceChildren();
    const ranking = globalThis.BenchmarkCore?.rankProviders(shown()) || [];
    for (const entry of ranking) {
      const tr = make("tr");
      const name = make("th");
      name.scope = "row";
      name.append(make("span", String(entry.rank), "rank"), make("span", entry.label));
      tr.append(name, make("td", percent(entry.fields)), make("td", percent(entry.cer)),
        make("td", entry.languages.map((code) => languageNames[code] || code).join(", ")));
      body.append(tr);
    }
  }

  function renderSummary(data, variation) {
    const body = get("bench-rows");
    body.replaceChildren();
    const rows = data.summary.filter((row) => row.variation === variation).sort(sorters[get("bench-sort").value] || sorters.entity);
    // Mark the best value in each column.
    const best = {};
    const pick = (key, lower) => {
      const values = rows.map((row) => row[key]).filter(finite);
      if (values.length > 1) best[key] = lower ? Math.min(...values) : Math.max(...values);
    };
    pick("ttft_p50_ms", true); pick("commit_p50_ms", true); pick("pause_commit_mean_ms", true); pick("cer_mean", true);
    pick("entity_exact", false); pick("intent_accuracy", false); pick("slot_accuracy", false);
    for (const [index, row] of rows.entries()) {
      const tr = make("tr");
      const name = make("th");
      name.scope = "row";
      name.append(make("span", String(index + 1), "rank"), make("span", label(data, row.provider)));
      tr.append(name);
      const cell = (text, key, extra) => {
        const td = make("td", text, key && finite(row[key]) && row[key] === best[key] ? "best" : null);
        if (extra) td.append(make("small", extra));
        tr.append(td);
      };
      cell(seconds(row.ttft_p50_ms), "ttft_p50_ms", finite(row.ttft_p90_ms) ? `(${seconds(row.ttft_p90_ms)})` : null);
      cell(seconds(row.commit_p50_ms), "commit_p50_ms", finite(row.commit_p90_ms) ? `(${seconds(row.commit_p90_ms)})` : null);
      cell(seconds(row.pause_commit_mean_ms), "pause_commit_mean_ms", row.pauses_total ? `${row.pauses_missed}/${row.pauses_total} missed` : null);
      cell(percent(row.cer_mean), "cer_mean");
      cell(percent(row.entity_exact), "entity_exact");
      cell(percent(row.intent_accuracy), "intent_accuracy");
      cell(percent(row.slot_accuracy), "slot_accuracy");
      cell(row.phantom_words_total === null ? "–" : String(row.phantom_words_total));
      tr.append(make("td", issues(row)));
      body.append(tr);
    }
  }

  function renderDegradation(data) {
    const body = get("bench-degradation");
    body.replaceChildren();
    const original = new Map(data.summary.filter((row) => row.variation === "original").map((row) => [row.provider, row]));
    const variations = data.variations.filter((variation) => variation.id !== "original");
    get("bench-degradation-details").hidden = !original.size || !variations.length;
    for (const provider of data.providers) {
      const base = original.get(provider.id);
      if (!base) continue;
      for (const variation of variations) {
        const row = data.summary.find((entry) => entry.variation === variation.id && entry.provider === provider.id);
        if (!row) continue;
        const delta = (key) => (finite(row[key]) && finite(base[key]) ? row[key] - base[key] : null);
        const tr = make("tr");
        const name = make("th", provider.label);
        name.scope = "row";
        tr.append(name, make("td", variation.label),
          make("td", signed(delta("cer_mean"), (v) => `${(v * 100).toFixed(1)} pts`)),
          make("td", signed(delta("entity_exact"), (v) => `${(v * 100).toFixed(1)} pts`)),
          make("td", signed(delta("commit_p50_ms"), (v) => `${(v / 1000).toFixed(2)} s`)),
          make("td", signed(delta("ttft_p50_ms"), (v) => `${(v / 1000).toFixed(2)} s`)));
        body.append(tr);
      }
    }
  }

  function renderClips(data, variation) {
    const head = get("bench-clip-head");
    const body = get("bench-clip-rows");
    head.replaceChildren();
    body.replaceChildren();
    const headings = make("tr");
    headings.append(make("th", "Model"));
    for (const clip of data.clips) headings.append(make("th", `${clip.id.toUpperCase()} · ${clip.title}`));
    for (const cell of headings.children) cell.scope = "col";
    head.append(headings);
    for (const provider of data.providers) {
      const entries = data.clipsDetail.filter((entry) => entry.variation === variation && entry.provider === provider.id);
      if (!entries.length) continue;
      const tr = make("tr");
      const name = make("th", provider.label);
      name.scope = "row";
      tr.append(name);
      for (const clip of data.clips) {
        const entry = entries.find((item) => item.clip === clip.id);
        let text = "–";
        if (entry && entry.phantom_words !== null && !finite(entry.cer_mean)) text = `${entry.phantom_words} words on silence`;
        else if (entry) text = `CER ${percent(entry.cer_mean)} · fields ${percent(entry.entity_exact)} · final ${seconds(entry.commit_mean_ms)}`;
        tr.append(make("td", text));
      }
      body.append(tr);
    }
  }

  function render() {
    for (const code of Object.keys(languageNames)) {
      get(`bench-lang-${code}`).setAttribute("aria-pressed", String(code === language));
    }
    renderRanking();
    fillSources();
    // Other tabs (the cost table's benchmark column) rank from the same results.
    globalThis.BenchmarkShown = shown();
    globalThis.dispatchEvent?.(new Event("benchmarks-updated"));
    const data = current();
    fillVariations(data);
    renderInfo(data);
    get("bench-results").hidden = !data;
    get("intent-empty").hidden = Boolean(data);
    get("intent-empty").textContent = `No ${languageNames[language]} benchmark results are loaded yet.`;
    if (!data) return;
    const variation = get("bench-variation").value;
    renderVerdict(data);
    renderSummary(data, variation);
    renderDegradation(data);
    renderClips(data, variation);
    const skipped = data.skipped || [];
    get("bench-skipped").textContent = skipped.length ? `Not in this run: ${skipped.map((item) => `${item.label} (${item.reason})`).join("; ")}.` : "";
  }

  for (const code of Object.keys(languageNames)) {
    get(`bench-lang-${code}`).addEventListener("click", () => {
      language = code;
      render();
    });
  }
  get("bench-source").addEventListener("change", () => {
    source = get("bench-source").value || "local";
    render();
  });
  get("bench-variation").addEventListener("change", render);
  get("bench-sort").addEventListener("change", render);

  // Rerun: the website forwards to the cloud benchmark server (api/bench-*.js); the local server
  // (scripts/dev-server.cjs) runs it on this machine instead.
  const status = get("bench-rerun-status");
  const button = get("bench-rerun");
  let polling;
  let watched = false;
  let where = location.hostname === "localhost" || location.hostname === "127.0.0.1" ? "this machine" : "the cloud benchmark server";

  function describe(job) {
    if (job.state === "running") return `Running the ${languageNames[job.language] || job.language} ${job.mode === "full" ? "full benchmark" : "quick check"} · ${job.step}${job.last ? ` · ${job.last}` : ""}`;
    if (job.state === "done") return `Finished ${new Date(job.finished).toLocaleTimeString()}. Its results are shown below; the Run list switches between them and the earlier run.`;
    if (job.state === "failed") return `The run stopped: ${job.error}`;
    return `Ready to rerun on ${where}.`;
  }

  // Results the benchmark server published after this site was built: each replaces only an older run of its own kind.
  async function loadLatest() {
    try {
      const response = await fetch("/api/bench-results", { cache: "no-store" });
      if (!response.ok) return;
      const latest = await response.json();
      for (const [code, data] of Object.entries(latest || {})) {
        if (!languageNames[code] || !data?.summary) continue;
        keep(code, data);
      }
      render();
    } catch {
      // The bundled results stay.
    }
  }

  async function poll() {
    clearTimeout(polling);
    try {
      const response = await fetch("/api/bench-status", { cache: "no-store" });
      const job = await response.json().catch(() => ({}));
      if (response.status === 503) {
        status.textContent = "No cloud benchmark server is set up for this site yet. The results below are the last published run.";
        button.disabled = true;
        return;
      }
      if (!response.ok) throw new Error();
      if (job.location === "cloud") where = "the cloud benchmark server";
      status.textContent = describe(job);
      button.disabled = job.state === "running";
      if (job.state === "running") {
        watched = true;
        polling = setTimeout(poll, 5000);
      } else if (job.state === "done" && job.language) {
        await loadLatest();
        // A run that finished while this page was open: show its results. The other run stays in the Run list.
        if (watched && languageNames[job.language]) {
          watched = false;
          language = job.language;
          source = job.location === "cloud" ? "cloud" : "local";
          render();
        }
      }
    } catch {
      button.disabled = false;
    }
  }

  button.addEventListener("click", async () => {
    const mode = get("bench-mode").value;
    const name = languageNames[language];
    const duration = mode === "full" ? "several hours" : "about 40 minutes";
    if (typeof confirm === "function" && !confirm(`Rerun the ${name} benchmark on ${where} (${mode === "full" ? "full" : "quick check"})? It streams every recording to every ready model, uses provider credits and takes ${duration}.`)) return;
    button.disabled = true;
    try {
      const response = await fetch("/api/bench-run", {
        method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ language, mode, passcode: get("bench-passcode").value }),
      });
      const body = await response.json().catch(() => ({}));
      if (response.status === 404 || response.status === 405) {
        status.textContent = "This copy of the site cannot start runs. Use the deployed site with a benchmark server, or run node scripts/dev-server.cjs.";
        button.disabled = false;
        return;
      }
      if (!response.ok) throw new Error(body.error || `HTTP ${response.status}`);
      status.textContent = describe(body);
      polling = setTimeout(poll, 3000);
    } catch (error) {
      status.textContent = `Could not start the run: ${error.message}`;
      button.disabled = false;
    }
  });

  render();
  if (location.protocol !== "file:") {
    void loadLatest();
    void poll();
  }
})();
