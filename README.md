# VOID

A personal home page: weather, an RSS reader, plain task lists, and shelves for the films, series and books you mean to get to. It runs on a home server, installs on a phone as an app and keeps working offline.

- **Home** shows the weather and one task list of your choice. On a large screen the newest unread headlines sit between them; once everything is read, the latest articles stay there, dimmed, under "Latest".
- **Feeds** is an RSS and Atom reader: one stream with pictures (what is unread runs oldest first, everything and what is saved newest first), read and saved marks, and OPML import and export.
- **Lists** are plain checklists. Tasks and whole lists can be reordered by dragging. On a screen with room for it every list is on the page at once, side by side in a row that scrolls sideways; a phone shows one list at a time.
- **Culture** holds two shelves, one for films and series and one for books, each with what is waiting and what you have watched or read. Titles are looked up as you type, and every item keeps its poster, who made it and what it is about.

Everything keeps working offline and catches up when the server is back in reach.

## Run it

Needs Node 24 or newer.

```sh
npm install
npm run build
npm start          # http://localhost:8080
```

For development, run `npm run dev:server` and `npm run dev` side by side. Vite serves the app and passes `/api` to the server.

`npm test` runs the tests for the merge rules, the server, feed parsing, the sync engine and the forecast reader.

## Layout

- `src/` is the web app (React, built by Vite, installable and cached for offline use).
- `shared/` holds what both sides must agree on: clock stamps, records, what may be written, and limits.
- `server/` is the Node server. It serves the built app and the API, fetches the feeds, and keeps all data under `VOID_DATA_DIR` (default `./data`): one SQLite file, a `thumbs` folder, a `culture` folder of posters and a `backups` folder.
- `Dockerfile` and `.github/workflows/image.yml` build the image for x86 and ARM when a `v*` tag is pushed. `.github/workflows/test.yml` checks the types and runs the tests on every push to `main`.

## How sync works

Every screen reads from a copy of the data on the device (IndexedDB), so nothing waits for the network. A change is applied to that copy at once and queued. The queue is sent to `POST /api/sync`, which answers with everything that changed since the device last asked.

- Each field of a record carries the time it was last written. When two devices change the same record, the later write wins field by field, so ticking a task on one device and renaming it on another keeps both changes.
- A delete always wins over an edit.
- Open devices hear about changes over `GET /api/events` and sync within a moment.
- On Android, queued changes are also sent in the background when the network returns, even if the app is closed.
- If the server database is replaced, each device notices and sends its whole copy again. If it is a backup that was put back, each device takes the server's copy instead (see Backups).
- A change the server will not take (an app newer than its server may send a field the server does not know) does not hold up the others. It stays on the device, the sync line in Settings says so with the server's reason, and it is tried again each time VOID is opened, or given up on from there.
- A device sends at most 500 changes or about 400 KB in one request, and the rest in the next, so that no request is too large for the server or a proxy in front of it.

## How feeds work

The server fetches every feed each half hour and keeps the articles. The "refresh" button above the articles (or the `r` key) has it fetch them all at once: `POST /api/feeds/refresh?wait=1` answers when the feeds have been read, or after 25 seconds, with how many articles were new and how many feeds failed. Devices only download them (`GET /api/articles`), so adding or removing a feed needs the server in reach, while reading does not.

The server is a polite guest on the sites it reads:

- A feed is fetched about every half hour, each at its own minute. A feed that asks for longer between visits (`<ttl>`, `sy:updatePeriod`, `Cache-Control: max-age`) is believed, up to four hours.
- A feed that fails is left alone for longer each time: half an hour, then double that, up to a day. A site that says when to come back (`Retry-After`, or error 429) is obeyed, and not even "refresh" asks it sooner. A feed that answers "gone" (410) is not asked again.
- "Refresh" leaves alone any feed fetched in the last five minutes.
- Requests to one site go one at a time, a second apart, and reuse the connection. Feeds are asked only for what has changed (`ETag`, `Last-Modified`).
- A feed that has moved for good (a 301 or 308 answer) is asked for at its new address from then on.
- To find an article's picture only the head of its page is read. A picture whose site did not answer is tried twice more, twenty minutes apart.

- Each device holds the newest 500 articles by date and everything saved, with their text and small pictures. Pictures inside an article are kept once they have been seen.
- Read and saved marks are synced records like todos, so they work offline.
- Article HTML is cleaned on the server and its pictures are fetched through the server, so reading an article never contacts the site it came from.
- A picture for the list comes from the feed, or else from the article's own page. Articles without one are shown as text.
- A finger held on an article for half a second opens a small menu, to mark it read or unread and to save it, without opening it. A mouse keeps the browser's own right-click menu.
- Articles are shown as a list or as cards, chosen in the header of Feeds or in Settings: a grid of large pictures, each with the title, the source and the start of the text. There are never fewer than two to a row, on a phone too. On a large screen the cards take the whole width until one is opened, then stand two to a row beside the reader. A card's picture (`/api/card/<id>`, 640 by 400 at most) is made with the thumbnail; for an article from before cards existed it is made the first time it is asked for. A device keeps the last 500 it has shown, and where there is none (the picture has gone from its site, or the device is offline and never saw it) the card shows the thumbnail. An article with no picture at all, or whose picture will not load, gets a blank of the same size, so every card keeps the same shape.
- Read articles are deleted 30 days after they were read and unread ones after 90 days. Saved articles are kept, and an article that is un-saved is kept for another 30 days in case that was a slip.
- A feed address you type may be on the home network. Nothing else the server fetches may be: not a picture, not an article page, not a feed that a public page points to or redirects to.
- VOID has no login, so the server refuses any change that a browser says comes from another website.

A Steam developer, publisher, franchise or curator page (`store.steampowered.com/developer/valve`) can be added like any website. Steam does not advertise the feed behind such a page, so `server/feeds/steam.ts` reads the page's group number and follows `/feeds/news/group/<number>/`: the developer's own posts, not the news of each of its games. That feed calls itself "4 RSS Feed", so the name comes from the page and a later fetch never replaces it.

## Culture

Two shelves at `/culture/watch` and `/culture/books`, each with two sides: to watch and watched, to read and read. An item carries one date: when it was added, then when it was marked. What waits is listed newest first; what is done reads as a journal, by year. Posters as cards, or a list, chosen in the header or in Settings (`cultureLayout`). Opening an item shows it beside the shelf, as an article opens in Feeds; a finger held on one offers the same actions.

An item is a synced record in the `culture` collection (`shared/culture.ts` says who writes what). A device adds it and marks it; the server fills in the rest from the item's source and keeps the poster in `data/culture/`. So the shelves, pictures included, read offline, and nothing is asked of a source while browsing.

**Sources.** Films and series come from [TMDB](https://www.themoviedb.org/), which asks for a key: the free one any TMDB account can create. It is pasted in Settings, checked with TMDB, kept in the database and never sent back to a device, which only learns its last four characters. Books come from [Open Library](https://openlibrary.org/), which needs none. Google Books is not used: its terms do not allow keeping what it returns, and keeping it is the point.

**Finding and adding.** The field at the top of a shelf filters what is already on it as you type, and under that shows what the source finds. A device waits a third of a second after the last key, needs two characters, and drops a search the next one overtakes. Picking a result adds it. A result already on the shelf says so and opens that item.

**Titles as typed.** A title can be added as its bare words: when the server is out of reach, or when the source has nothing by that name. The server then looks for it, at once and again once a day for 30 days. It takes a match by itself only when that is plain (`pickMatch` in `shared/culture.ts`): one result, and no other, carries exactly that title, ignoring case, accents and a leading "the"; or one of that title is far better known at the source than every other of it (the novel, not a study guide of the same name). A year typed after the title settles it ("dune 1984"). Otherwise the item says "choose a match" and lists the candidates. Every matched item has "wrong match", to pick another or to go back to the bare words, which the server then leaves alone.

**The server is a polite guest here too** (`server/culture/service.ts`):

- Each source is asked one thing at a time with a pause between: a second for Open Library, which allows one request a second without a contact address. Pictures are fetched a few at a time.
- A person's search goes ahead of background work. A search still waiting its turn when the next arrives is never sent.
- Answers to searches are remembered for twelve hours, so the same words cost a source one request.
- A source that says it is busy (429 or 503, with or without `Retry-After`) is left alone for as long as it asks, between ten seconds and an hour. An item whose source could not be asked is tried again after a minute, then five, then thirty, up to a day.
- The small pictures of search results come through the server, at addresses it has signed, so a device never contacts a source.
- TMDB lets what it gives be kept for six months at most, so a film's or series' details and poster are fetched again every 150 days. That also brings a series its new seasons.

Settings carries the notice TMDB asks for ("This application uses TMDB and the TMDB APIs but is not endorsed, certified, or otherwise approved by TMDB") under TMDB's logo (`public/tmdb.svg`, its own file from its [attribution page](https://www.themoviedb.org/about/logos-attribution), not to be redrawn or recoloured), and offers both shelves as a JSON file (`/api/export/culture.json`). Not kept on purpose: ratings, notes, episodes, where to stream.

## Weather

Forecasts come from [Open-Meteo](https://open-meteo.com/), asked directly by each device with the place's coordinates rounded to two decimals. Saved places sync between devices. The last forecast stays on the device and is shown, with its time, when offline.

## Icons

The icons are [Solar](https://www.figma.com/community/file/1166831539721848736) by 480 Design (CC BY 4.0), in its Bold Duotone style, taken as packaged by [icons-d2](https://icons.d2studio.dev/) and kept as JSX in `src/icons.tsx`, so there is no icon package to install. The comment at the top of that file says which Solar drawing each name shows. They are shown at 18px beside text and 36px alone. The empty checkbox is the one exception to the style: it is an outline, because a filled box reads as ticked. The licence notice ships with the app as `/third-party-notices.txt`.

## Settings

The look is chosen at `/settings`, reached from the gear icon in the top bar: light or dark (or as the device), one of six accent colours, one of six fonts, three text sizes and three densities, and whether articles, and films and books, are a list or cards. The choices and what each one means are in `src/appearance.ts`; they are kept as seven records in the synced `settings` collection (`theme`, `accent`, `font`, `textSize`, `density`, `feedLayout`, `cultureLayout`), so every device follows a change, and a copy in the device's own storage dresses the page before the data has loaded.

The browser tab's icon is redrawn in the chosen accent (`faviconFor` in `src/appearance.ts`). The icon of the installed app is a file fixed at install time and stays amber.

Below the look comes the TMDB key (`/settings/culture` opens the screen there). Then the same screen shows the state of sync, this device and the server, and offers the backups and exports. The sync word in the top bar opens it there (`/settings/status`); the old `/status` address leads to the same place.

`styles.css` reads the choices from the root element: `data-theme`, `data-text-size` and `data-density` attributes, and the custom properties `--accent-dark`, `--accent-light` and `--ui-font`. Text size works through `--size` (interface text), `--small` and `--small-line` (small print) and `--read` (articles): use those rather than pixel sizes, and `em` for a width that holds text. Density works through a handful of size variables (`--row`, `--feed-row`, `--headline`, `--wrow`, `--gap`): give a new kind of row one of those rather than a fixed height. To add an accent colour, add it to `ACCENTS` with a shade for each page; the tests check that both can be read as text. To add a font, install its `@fontsource` package, import its files in `src/main.tsx`, add it to `FONTS`, and add its licence to `public/third-party-notices.txt`.

## Labels that turn bold

A label that turns bold when it is the one chosen (a tab, a list name, "unread / all / saved", a place, a choice in settings) is written with `<Steady>` from `src/views/parts.tsx`. It holds an unseen bold copy of its text, so the label is as wide chosen as not and nothing beside it moves. Use it for any new label of that kind.

## Badges and tags

Two small shapes mark what should be seen first. A badge (`.badge`) is filled: a count on a tab, a likely chance of rain, sync trouble. Add `.hot` for the accent colour and `.bad` for trouble. A tag (`.tag`) is outlined and quiet: where an article is from, or which list is on Home. Rain is marked from a 40% chance up and takes the accent from 70% (`WET` and `VERY_WET` in `src/views/WeatherView.tsx`); below that it is small print, and at 0% nothing.

An article not read yet has a small accent square before its title, but only under "all" and "saved": under "unread" every row would have one, so none is drawn.

## Width

From 768px the top bar and the pages share one frame, 1400px at most, centred in a wider window (`.app` in `src/styles.css`). A page may be narrower than the frame (lists and weather 960px, settings 640px) and then starts at its left edge.

## Task notes

A task can carry a note, as in Google Tasks: free text shown smaller and dimmer under the task, cut short after three lines on the lists page and two on Home. Pressing a task opens its text and its note together (pressing the note starts in the note); both are saved when focus leaves the pair, on Enter in the text, or on Ctrl+Enter in the note, and Escape saves nothing. The note is a field of its own on the `todos` record, so a note written on one device and a rename or a tick made on another both survive. Emptying the note removes it.

## Addresses

The lists are at `/lists` and `/lists/<list id>`. They were at `/todos` until 0.3.10; those addresses, with any `?add`, are sent on to the new ones, so old bookmarks and already-installed app shortcuts keep working.

## Notes lists

A list is a checklist or, without checkboxes, a place for notes. A new list starts as a checklist; "turn into notes" under the list switches it, and "turn into a checklist" switches it back. In a notes list each line has a small square where the box would be, shows up to eight lines of its details (three on Home), and is never counted as "to do". Its tab shows how many notes it holds. On Home a note has nothing to tick, so pressing it opens the list. The kind is the `kind` field of the `lists` record; ticks made before the switch stay in the data and come back with the checkboxes.

## App shortcuts

A long press on the installed app's icon offers four shortcuts: Add task, Lists, Weather and Feeds (`shortcuts` in `vite.config.ts`). "Add task" opens `/lists?add`: the list shown on Home, with the caret in the "add a task" field. Their pictures are the app's own icons in amber on near-black, drawn by `npm run icons` (`scripts/make-shortcut-icons.mjs`). A phone picks up a changed set of shortcuts only when it next refreshes the installed app, which can take a day or a reinstall.

## Backups

Once a day the server writes a complete copy of the database to `backups/` in the data folder and keeps the newest seven. The end of the Settings screen offers the feeds as OPML, and the todos and the shelves of Culture as JSON. The backup holds the shelves but not their posters, which are in `data/culture/`: a poster that is missing is fetched again by itself.

To go back to a copy: stop VOID, delete `void.db-wal` and `void.db-shm` if they exist, copy the chosen file from `backups/` over `void.db`, and start VOID again. The server sees that the database is a backup (each backup carries a mark saying so) and gives it a new name, so every device starts over against it:

- **Put back over the database of a running VOID**, it wins. Each device drops its own copy and takes the backup's, so a list deleted since is back and a task edited since reads as it did. Only changes a device had made and not yet sent are kept. Whatever else happened after the backup is gone, as with any backup.
- **Started in an empty folder**, as after the old disk was lost, it is filled in: each device sends everything it holds, so what the devices have that is newer than the backup is not lost with it. Deletions made since are part of that.

The same filling in happens when the database has gone back in time some other way, such as a copy of the whole data folder put back, or a power cut that took its last writes: a device that has seen changes the database no longer holds makes it take a new name, and every device sends what it holds. To undo a mistake, use a file from `backups/`.

## Release

1. Raise `version` in `package.json` and commit.
2. Tag the commit `v<version>` and push the tag. The workflow publishes `ghcr.io/<owner>/void:<version>`.
3. Update the image and version in the Umbrel store entry.
