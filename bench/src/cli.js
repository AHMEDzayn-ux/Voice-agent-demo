#!/usr/bin/env node
"use strict";

// Command-line entry point for the headless STT benchmark.
//   node src/cli.js prepare             --lang ta
//   node src/cli.js providers           --lang ta
//   node src/cli.js validate-extractor  --lang ta
//   node src/cli.js run                 --lang ta [--providers deepgram,sarvam] [--clips tr1] [--variations original]
//                                                  [--repeats 5] [--warmup 1] [--label sg] [--parallel 4] [--chunk-ms 20] [--resume results/<run>]
//   node src/cli.js extract             results/<run>
//   node src/cli.js report              results/<run>
//   node src/cli.js publish             results/<run>   (shows a scored run on the site's Benchmarks tab)
//   node src/cli.js site                (copies every language's recordings into the demo site)
//   node src/cli.js serve [--port 8080]  (cloud benchmark server for the site's Rerun button; needs BENCH_WORKER_TOKEN)
const fs = require("fs");
const path = require("path");

const root = path.resolve(__dirname, "..");

function loadEnv() {
  // Variables already set in the environment win, which is how a cloud server passes keys.
  for (const file of [path.join(root, ".env"), path.join(root, "..", ".env")]) {
    if (fs.existsSync(file)) process.loadEnvFile(file);
  }
  return process.env;
}

function parse(argv) {
  const [command, ...rest] = argv;
  const options = { _: [] };
  for (let i = 0; i < rest.length; i++) {
    const arg = rest[i];
    if (arg.startsWith("--")) {
      const key = arg.slice(2);
      const value = rest[i + 1] && !rest[i + 1].startsWith("--") ? rest[++i] : true;
      options[key] = value;
    } else options._.push(arg);
  }
  for (const key of ["repeats", "warmup"]) if (options[key] !== undefined) options[key] = Number(options[key]);
  return { command, options };
}

function loadConfig(options, runDir) {
  let language = options.lang;
  if (!language && runDir) language = JSON.parse(fs.readFileSync(path.join(runDir, "run.json"), "utf8")).language;
  language = language || process.env.BENCH_LANGUAGE || "ta";
  const file = path.join(root, "config", `${language}.json`);
  if (!fs.existsSync(file)) throw new Error(`No config for language "${language}" at ${file}.`);
  const config = JSON.parse(fs.readFileSync(file, "utf8"));
  if (process.env.BENCH_REPEATS?.trim() && options.repeats === undefined) config.repeats = Number(process.env.BENCH_REPEATS);
  // For experiments only: the plan's runs use the config's chunk size.
  if (options["chunk-ms"] !== undefined) config.stream.chunkMs = Number(options["chunk-ms"]);
  return config;
}

function runDirectory(options) {
  const dir = options._[0] || options.resume;
  if (!dir) throw new Error("Give the run directory, for example results/2026-12-20T10-00-00Z_ta.");
  const resolved = path.resolve(dir);
  if (!fs.existsSync(path.join(resolved, "run.json"))) throw new Error(`${resolved} is not a run directory.`);
  return resolved;
}

async function main() {
  const { command, options } = parse(process.argv.slice(2));
  const env = loadEnv();
  switch (command) {
    case "prepare": {
      const config = loadConfig(options);
      const timing = require("./prepare").prepare(config, root);
      for (const [clip, value] of Object.entries(timing)) {
        console.log(`${clip}: speech ${value.speech_start_s ?? "–"}–${value.speech_end_s ?? "–"} s of ${value.duration_s} s, ` +
          `${value.pauses.length} pauses, codec delay ${value.codec_delay_ms.telephony} ms` +
          (value.detector_heard ? `, WARNING: sound detected in a silence clip at ${value.detector_heard.map((s) => `${s.start}-${s.end}s`).join(", ")}` : ""));
      }
      break;
    }
    case "providers": {
      const config = loadConfig(options);
      const { resolve } = require("./providers");
      for (const spec of config.providers) {
        const { adapter, reason } = resolve(spec, env);
        console.log(`${adapter ? "ready  " : "skipped"} ${spec.id}${reason ? ` (${reason})` : ""}`);
      }
      break;
    }
    case "validate-extractor": {
      const config = loadConfig(options);
      const result = await require("./extract").validate({ config, env, root });
      let pass = true;
      console.log(`Extractor ${result.model} (prompt ${result.prompt_version}, ${result.fingerprint}) on reference text:`);
      for (const row of result.results) {
        const ok = row.intent_correct && row.slots_correct === row.slots_total;
        pass &&= ok;
        console.log(`  ${ok ? "PASS" : "FAIL"} ${row.clip}: intents ${row.intents.join(",")} (expected ${row.expected_intents.join(",")}), slots ${row.slots_correct}/${row.slots_total}`);
        for (const slot of row.slot_results.filter((item) => !item.correct)) console.log(`        ${slot.slot}: got ${JSON.stringify(slot.got)}, expected ${JSON.stringify(slot.expected)}`);
      }
      fs.writeFileSync(path.join(root, config.data, "extractor-validation.json"), JSON.stringify(result, null, 2) + "\n");
      console.log(pass ? "All reference clips pass." : "The extractor does not reproduce every label on clean text yet.");
      process.exitCode = pass ? 0 : 1;
      break;
    }
    case "run": {
      const config = loadConfig(options, options.resume && path.resolve(options.resume));
      const dir = await require("./run").run({ config, env, root, options: { ...options, resume: options.resume && path.resolve(options.resume) } });
      console.log(`Raw results: ${dir}`);
      console.log(`Next: node src/cli.js extract "${dir}" && node src/cli.js report "${dir}"`);
      break;
    }
    case "extract": {
      const dir = runDirectory(options);
      const config = loadConfig(options, dir);
      const rows = await require("./extract").extractRun({ config, env, root, dir });
      console.log(`Scored ${rows.length} attempts with the extraction LLM.`);
      break;
    }
    case "report": {
      const dir = runDirectory(options);
      const { text } = require("./report").report(dir);
      console.log(text);
      break;
    }
    case "publish": {
      const dir = runDirectory(options);
      const config = loadConfig(options, dir);
      const payload = require("./publish").publish({ config, root, dir });
      console.log(`Published ${payload.name} results (${payload.location} run ${payload.run_id}) to the site's Benchmarks tab.`);
      break;
    }
    case "site": {
      const configs = fs.readdirSync(path.join(root, "config")).filter((name) => name.endsWith(".json"))
        .map((name) => loadConfig({ lang: path.basename(name, ".json") }));
      const catalog = require("./site").exportSite(configs, root);
      console.log(`Site catalog: ${catalog.recordings.length} recordings in ${Object.values(catalog.languages).join(", ")}.`);
      break;
    }
    case "serve": {
      require("./worker").serve({ port: Number(options.port || env.PORT || 8080), env });
      await new Promise(() => {}); // runs until stopped
      break;
    }
    default:
      console.log(fs.readFileSync(__filename, "utf8").split("\n").filter((line) => line.startsWith("//")).join("\n"));
      process.exitCode = command ? 1 : 0;
  }
}

// An unattended run must not stop because one provider failed in an unexpected way.
process.on("unhandledRejection", (error) => console.error(`unhandled: ${error?.message || error}`));

main().catch((error) => {
  console.error(error.stack || error.message);
  process.exit(1);
});
