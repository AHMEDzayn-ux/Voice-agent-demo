# Voice agent demo

The website provides a live transcription dashboard and a banking agent demo. The live test streams bundled Sinhala, Tamil and English recordings, a local file or the microphone to several speech-to-text models at once. The Benchmarks tab shows the published benchmark runner results.

## Run locally

Run the dependency-free checks with Node:

```sh
node --test
```

To try the whole site with its API routes, run the local server. It reads the keys from .env:

```sh
node scripts/dev-server.cjs     # http://localhost:3000
```

For a static preview without the API routes, serve the frontend:

```sh
python -m http.server 8080 --directory public
```

Use the existing Vercel setup for server routes. Keep any provider credentials in the server environment. The static preview does not run the API routes.

## Code map

- The dashboard lives in public/index.html. Its live panel supports the microphone and local file selection.
- The separate banking demo lives in public/bank-agent.html. Its generated callers and live microphone are application features.
- The server routes live in api/. Text normalization and numeric parsing live in lib/.
- public/recorded-scenarios.js is the recording catalog. It is generated: run `node bench/src/cli.js site` after you add or change recordings in bench/data. The live test filters it by the Sinhala, Tamil and English checkboxes.
- The headless benchmark runner lives in bench/. See bench/README.md.
- The Benchmarks tab's Rerun button calls api/bench-run.js, api/bench-status.js and api/bench-results.js. They forward to the cloud benchmark server set in BENCH_WORKER_URL, with BENCH_WORKER_TOKEN, and need the BENCH_RUN_PASSCODE passcode to start a run. See "Rerun from the website" in bench/README.md. On `node scripts/dev-server.cjs` without BENCH_WORKER_URL, the button runs the benchmark on this machine.

## Live test models

The browser connects to each model directly with a short-lived credential from api/live-session.js. Set the key for each model in the server environment:

| Model | Key |
|---|---|
| Deepgram Nova-3 | DEEPGRAM_API_KEY |
| Gemini 3.8 Live, Gemini 4 Live, Gemini Transcribe Live | GOOGLE_API_KEY |
| GPT Live Transcribe, GPT Transcribe | OPENAI_API_KEY |
| Azure Speech | AZURE_SPEECH_KEY, AZURE_SPEECH_REGION |
| ElevenLabs Scribe v3 Live, Scribe v2 Realtime | ELEVENLABS_API_KEY |
| Gladia Solaria-1 | GLADIA_API_KEY |
| Groq Whisper Large v3 (4 s chunks) | GROQ_API_KEY |

Sarvam, Chariot and Azure MAI-Transcribe are in the benchmark runner only. They have no short-lived browser credential, and the site must not send a long-lived key to the browser.
