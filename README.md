# VOID

A personal home page: weather, an RSS reader and plain todo lists. It runs on a home server, installs on a phone as an app and keeps working offline.

This version is the shell only. It proves the app installs, loads offline and keeps its data across restarts.

## Run it

Needs Node 24 or newer.

```sh
npm install
npm run build
npm start          # http://localhost:8080
```

For development, run `npm run dev:server` and `npm run dev` side by side. Vite serves the app and passes `/api` to the server.

`npm test` runs the server tests.

## Layout

- `src/` is the web app (React, built by Vite, installable and cached for offline use).
- `server/` is the Node server. It serves the built app and the API, and keeps all data in one SQLite file under `VOID_DATA_DIR` (default `./data`).
- `Dockerfile` and `.github/workflows/image.yml` build the image for x86 and ARM when a `v*` tag is pushed.

## Release

1. Raise `version` in `package.json` and commit.
2. Tag the commit `v<version>` and push the tag. The workflow publishes `ghcr.io/<owner>/void:<version>`.
3. Update the image and version in the Umbrel store entry.
