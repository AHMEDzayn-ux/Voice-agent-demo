# STT benchmark runner

This folder is a headless runner for the streaming speech-to-text benchmark in `docs/Final_benchmark_plan.pdf`.
It does not change the demo site. It shares three files with the site: `public/live-wire.js`, `public/live-azure.js` and `public/demo-core.js`.

The runner streams each recording to each provider in real time, like a phone call, in 50 ms chunks. At 20 ms, providers far from the runner fell behind: the connection could not carry 50 small messages a second, so audio queued for seconds.
It measures all times on its own high-resolution clock.

## Requirements

- Node.js 24 (22 or later works).
- ffmpeg on `PATH`. The `prepare` step needs an ffmpeg build with `libopencore_amrnb`. The `run` step needs ffmpeg only to resample clips for providers that do not accept the native rate.
- The API keys in `../.env.example`. Put them in `../.env` or `bench/.env`. Variables that are already set in the environment have priority.

## Setup

```sh
cd bench
npm ci
node src/cli.js providers --lang ta   # shows which providers are ready and which keys are missing
npm test                              # offline tests, no keys needed
```

## Data

Each language has a folder `data/<lang>/`:

| Path | Contents |
|---|---|
| `source/` | The original recordings (`tr1.mp4` ... `tr5.mp4`). |
| `trN.txt` | The reference transcript, used for CER. Braces list accepted spellings of the same speech, such as `{savings\|சேவிங்ஸ்}` or `{பூஜ்ஜியம் ஏழு\|07}`. CER uses the spelling closest to each transcript, so English words in either script and numbers in words or digits all count as correct. Give each spoken number chunk its own braces, such as `{பூஜ்ஜியம்\|0} {நாற்பத்தி எட்டு\|48}`: then a transcript that mixes digits and words is also correct. Also list formal and spoken spellings of the same word, such as `{இல்ல\|இல்லை}`. The extraction check reads the first spelling. `report` and `publish` score CER again against the current references, so a reference fix applies to old runs without a new run. |
| `trN.json` | The intent and slot labels. Used for Checkpoint 2. `must_not` lists values that must not be extracted, such as the number before a correction. `accept` lists other values that are equally correct, such as `"beneficiary_name": ["Suresh Kumara"]` for a name that Sinhala spells two ways. |
| `audio/<variation>/trN.wav` | The prepared audio: `original` (16 kHz), `telephony` and `telephony_noise` (8 kHz). |
| `timing.json` | Speech start, speech end, pauses, noise gain and codec delay for each clip. |

The prepared audio is in git. Run `prepare` again only if you change a recording or the audio settings:

```sh
node src/cli.js prepare --lang ta
```

The telephony chain is: 300-3400 Hz band limit, AMR-NB 12.2 kbit/s, then G.711 mu-law at 8 kHz.
The noise is `data/noise/office.wav` (see `data/noise/NOTICE.md`) at 15 dB SNR.

There are configs for Tamil (`ta`), Sinhala (`si`) and English (`en`). To add a language, put the recordings in `data/<lang>/source/`, add `trN.txt` and `trN.json`, copy `config/ta.json` to `config/<lang>.json` and change the language codes and providers.

Some providers do not support Sinhala: Sarvam and Chariot are disabled in `config/si.json`. OpenAI does not accept `si` as a language hint, so it runs on Sinhala with the prompt only.

## Run a benchmark

1. Validate the extraction prompt on the reference text. All clips must pass before you score transcripts.

   ```sh
   node src/cli.js validate-extractor --lang ta
   ```

2. Stream the audio. The default is all enabled providers, all variations, 5 scored repeats and 1 warm-up round.

   ```sh
   node src/cli.js run --lang ta --label sg --parallel 4
   ```

   Useful options: `--providers deepgram,sarvam`, `--clips tr4`, `--variations original`, `--repeats 1 --warmup 0`.
   If a run stops, continue it with `--resume results/<run folder>`.

3. Score the transcripts with the extraction LLM, then write the summary.

   ```sh
   node src/cli.js extract results/<run folder>
   node src/cli.js report  results/<run folder>
   ```

4. Show the scored run on the site's Benchmarks tab. This writes `public/assets/benchmarks/<lang>.json`; deploy the site to publish it.

   ```sh
   node src/cli.js publish results/<run folder>
   ```

   Set `BENCH_LOCATION=cloud` and `BENCH_SITE=Azure Korea Central (Seoul)` on the cloud server, so the tab labels the run correctly.
   The tab's **Rerun benchmark** button runs steps 2-4: on the deployed site through the cloud benchmark server (see "Rerun from the website"), and on `node scripts/dev-server.cjs` on this machine.

## Output

Each run writes `results/<time>_<lang>[_label]/`:

| File | Contents |
|---|---|
| `run.json` | Settings, host, Node version, git commit and provider list. |
| `attempts.jsonl` | One row per attempt: transcript, latencies, CER, phantom words, errors. |
| `events.jsonl`, `raw.jsonl` | Every partial and final with its time, and the raw provider messages. |
| `extraction.jsonl` | Checkpoint 2 output and scores. |
| `attempts.csv`, `summary.csv`, `summary.md` | The report. Warm-up rounds are not in the summary. |

## Latency is valid only near the providers

The runner records `send_backlog_max_ms`: how much audio waited in the socket before it was sent.
If this value is more than 100 ms, the attempt is "network-limited" and its latency is not valid.
On a home connection, 12 parallel streams fill the upload and add several seconds of delay.

Run the benchmark on a cloud VM near Sri Lanka. Pick a region where every provider accepts connections: OpenAI and the Gemini API refuse Hong Kong, so a VM in Azure `eastasia` cannot test them. The current VM is in Azure `koreacentral` (Seoul).
Use `--parallel` to limit how many providers stream at the same time, and check the "Net-limited" column in `summary.md`.

## Deploy with Docker

Build from the repository root, because the image needs the shared files in `public/`:

```sh
docker build -f bench/Dockerfile --build-arg GIT_COMMIT=$(git rev-parse --short HEAD) -t stt-bench .
docker run --rm --env-file .env -e BENCH_SITE=sg-vm \
  -v "$PWD/bench/results:/app/bench/results" \
  stt-bench run --lang ta --label sg --parallel 4
docker run --rm --env-file .env -v "$PWD/bench/results:/app/bench/results" stt-bench extract results/<run folder>
docker run --rm -v "$PWD/bench/results:/app/bench/results" stt-bench report results/<run folder>
```

Without Docker, install Node 24 and ffmpeg on the VM, clone the repository and follow "Setup".

## Rerun from the website

The website cannot run the benchmark itself: a run takes 20 minutes to several hours and needs ffmpeg.
The **Rerun benchmark** button asks a benchmark server in the cloud to run it, so home network latency is not included.

1. Create a Linux VM in Singapore, for example 2 vCPU and 4 GB RAM, with Docker.
2. Make a token: `node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"`.
3. On the VM, put the provider keys in `.env` with `BENCH_WORKER_TOKEN=<token>`, `BENCH_LOCATION=cloud` and `BENCH_SITE=Azure Korea Central (Seoul)`.
4. Build and start the server (from the repository root):

   ```sh
   docker build -f bench/Dockerfile --build-arg GIT_COMMIT=$(git rev-parse --short HEAD) -t stt-bench .
   docker run -d --name stt-bench --restart unless-stopped --env-file .env -p 127.0.0.1:8080:8080 \
     -v bench-results:/app/bench/results -v bench-published:/app/public/assets/benchmarks stt-bench
   ```

5. Put HTTPS in front of port 8080, for example Caddy with a domain name (`caddy reverse-proxy --from bench.example.com --to 127.0.0.1:8080`).
   Do not expose port 8080 to the internet without HTTPS: the token is sent with every request.
6. In Vercel, set `BENCH_WORKER_URL=https://bench.example.com`, the same `BENCH_WORKER_TOKEN`, and `BENCH_RUN_PASSCODE` (what you type next to the button). Redeploy.

The server runs one job at a time: run, retry failed attempts, score, report and publish.
The tab shows the server's latest results in place of the ones bundled with the site.
To bundle them with the site, copy the run folder from the server's `bench-results` volume into `bench/results/`, run `node src/cli.js publish results/<run folder>`, commit and redeploy.

| Server route | Purpose |
|---|---|
| `POST /run` | Start a run: `{"language": "ta", "mode": "quick"}` or `"full"`. |
| `GET /status` | The current or last job. |
| `GET /results` | The published results of every language on the server. |
| `GET /health` | Liveness check, no token needed. |
