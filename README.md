# VOID

A personal home page: weather, an RSS reader and plain todo lists. It runs on a home server, installs on a phone as an app and keeps working offline.

This version has the todo lists, with full offline use and sync between devices. The feed reader and weather are not built yet.

## Run it

Needs Node 24 or newer.

```sh
npm install
npm run build
npm start          # http://localhost:8080
```

For development, run `npm run dev:server` and `npm run dev` side by side. Vite serves the app and passes `/api` to the server.

`npm test` runs the tests for the merge rules, the server and the sync engine.

## Layout

- `src/` is the web app (React, built by Vite, installable and cached for offline use).
- `shared/` holds the merge rules used by both sides: clock stamps, records, and what may be written.
- `server/` is the Node server. It serves the built app and the API, and keeps all data in one SQLite file under `VOID_DATA_DIR` (default `./data`).
- `Dockerfile` and `.github/workflows/image.yml` build the image for x86 and ARM when a `v*` tag is pushed.

## How sync works

Every screen reads from a copy of the data on the device (IndexedDB), so nothing waits for the network. A change is applied to that copy at once and queued. The queue is sent to `POST /api/sync`, which answers with everything that changed since the device last asked.

- Each field of a record carries the time it was last written. When two devices change the same record, the later write wins field by field, so ticking a task on one device and renaming it on another keeps both changes.
- A delete always wins over an edit.
- Open devices hear about changes over `GET /api/events` and sync within a moment.
- On Android, queued changes are also sent in the background when the network returns, even if the app is closed.
- If the server database is replaced, each device notices and sends its whole copy again.

## Release

1. Raise `version` in `package.json` and commit.
2. Tag the commit `v<version>` and push the tag. The workflow publishes `ghcr.io/<owner>/void:<version>`.
3. Update the image and version in the Umbrel store entry.
