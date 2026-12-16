# Voice agent demo

The website provides a live transcription dashboard and a banking agent demo. The handoff checkout starts with an empty recording catalog and no saved benchmark results.

## Run locally

Run the dependency-free checks with Node:

```sh
node --test
```

For a static preview, serve the frontend:

```sh
python -m http.server 8080 --directory public
```

Use the existing Vercel setup for server routes. Keep any provider credentials in the server environment. The static preview does not run the API routes.

## Code map

- The dashboard lives in public/index.html. Its live panel supports the microphone and local file selection.
- The separate banking demo lives in public/bank-agent.html. Its generated callers and live microphone are application features.
- The server routes live in api/. Text normalization and numeric parsing live in lib/.
- The empty catalog in public/recorded-scenarios.js is the entry point for new bundled audio and its reference labels. Use Live test, Choose file, and Play & stream for individual local files on a configured server.
