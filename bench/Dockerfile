# Build from the repository root so the runner can load the site's shared provider code:
#   docker build -f bench/Dockerfile -t stt-bench .
#   docker run --rm --env-file .env -v "$PWD/bench/results:/app/bench/results" stt-bench run --lang ta --label sg
# With no command it starts the benchmark server for the website's Rerun button (see bench/README.md):
#   docker run -d --restart unless-stopped --env-file .env -e BENCH_LOCATION=cloud -p 8080:8080 \
#     -v bench-results:/app/bench/results -v bench-published:/app/public/assets/benchmarks stt-bench
FROM node:24-slim

# ffmpeg resamples clips for providers that need another rate (and rebuilds variations with "prepare").
RUN apt-get update \
 && apt-get install -y --no-install-recommends ffmpeg ca-certificates \
 && rm -rf /var/lib/apt/lists/*

WORKDIR /app
COPY public/live-wire.js public/live-azure.js public/demo-core.js ./public/
COPY bench/package.json bench/package-lock.json ./bench/
RUN cd bench && npm ci --omit=dev
COPY bench ./bench

ARG GIT_COMMIT=unknown
ENV BENCH_GIT_COMMIT=$GIT_COMMIT
WORKDIR /app/bench
ENTRYPOINT ["node", "src/cli.js"]
EXPOSE 8080
CMD ["serve", "--port", "8080"]
