# VOID

A personal home page: weather, an RSS reader, plain task lists and a wall of things to keep. It runs on a home server, installs on a phone as an app and keeps working offline.

- **Home** shows the weather and one task list of your choice. On a large screen the newest unread headlines sit between them; once everything is read, the latest articles stay there, dimmed, under "Latest".
- **Feeds** is an RSS and Atom reader: one stream with pictures (what is unread runs oldest first, everything and what is saved newest first), read and saved marks, and OPML import and export.
- **Lists** are plain checklists. Tasks and whole lists can be reordered by dragging. On a screen with room for it every list is on the page at once, side by side in a row that scrolls sideways; a phone shows one list at a time. Lists also holds five catalogues, each a page of its own: Hardware (what each machine is made of), Games (a collection by platform), Gym (programs), Recipes and Wardrobe (clothes by category, counted).
- **Vision** is one wall of things worth keeping: notes, links, pictures, music, video and any other file, arranged by hand.

Everything keeps working offline and catches up when the server is back in reach.

## Run it

Needs Node 24 or newer.

```sh
npm install
npm run build
npm start          # http://localhost:8080
```

For development, run `npm run dev:server` and `npm run dev` side by side. Vite serves the app and passes `/api` to the server.

The built app is cached on the device and normally changes to a new version when nobody is using the page. Opened at `localhost`, it looks for a new build every few seconds and loads it at once, so after `npm run build` an open tab shows the new build by itself. Settings says which build is showing ("app built").

`npm test` runs the tests for the merge rules, the server, feed parsing, the sync engine, the forecast reader and Vision (its files on the server, its items and the layout of the wall).

## Layout

- `src/` is the web app (React, built by Vite, installable and cached for offline use).
- `shared/` holds what both sides must agree on: clock stamps, records, what may be written, how things are ordered, and limits.
- `server/` is the Node server. It serves the built app and the API, fetches the feeds, and keeps all data under `VOID_DATA_DIR` (default `./data`): one SQLite file, a `thumbs` folder, a `vision` folder and a `backups` folder.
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
- A finger held on an article for half a second opens a small menu, to mark it read or unread and to save it, without opening it. A right click opens the same menu at the mouse; with Shift held, a browser that allows it shows its own menu instead.
- Articles are shown as a list or as cards, chosen in the header of Feeds or in Settings: a grid of large pictures, each with the title, the source and the start of the text. There are never fewer than two to a row, on a phone too. On a large screen the cards take the whole width until one is opened, then stand two to a row beside the reader. A card's picture (`/api/card/<id>`, 640 by 400 at most) is made with the thumbnail; for an article from before cards existed it is made the first time it is asked for. A device keeps the last 500 it has shown, and where there is none (the picture has gone from its site, or the device is offline and never saw it) the card shows the thumbnail. An article with no picture at all, or whose picture will not load, gets a blank of the same size, so every card keeps the same shape.
- Read articles are deleted 30 days after they were read and unread ones after 90 days. Saved articles are kept, and an article that is un-saved is kept for another 30 days in case that was a slip.
- A feed address you type may be on the home network. Nothing else the server fetches may be: not a picture, not an article page, not a feed that a public page points to or redirects to.
- VOID has no login, so the server refuses any change that a browser says comes from another website.

A Steam developer, publisher, franchise or curator page (`store.steampowered.com/developer/valve`) can be added like any website. Steam does not advertise the feed behind such a page, so `server/feeds/steam.ts` reads the page's group number and follows `/feeds/news/group/<number>/`: the developer's own posts, not the news of each of its games. That feed calls itself "4 RSS Feed", so the name comes from the page and a later fetch never replaces it.

## Weather

Forecasts come from [Open-Meteo](https://open-meteo.com/), asked directly by each device with the place's coordinates rounded to two decimals. Saved places sync between devices. The last forecast stays on the device and is shown, with its time, when offline.

Behind the weather, on Home and on the weather page, the current sky is drawn in characters, very faintly (`src/weather/sky.ts` says what is drawn, `SkyBackground.tsx` puts it on a canvas): drifting patches of cloud, rain that leans the way the wind blows, snow, fog, the sun as rings in the accent colour, stars at night, lightning in a storm. It is redrawn ten times a second, which costs a few milliseconds, only while it is on screen and the page is visible; a device set to reduce motion gets a still picture. It covers the top 620 pixels of the section at most and fades out downward. How strongly it shows is the one number `STRENGTH`. To look at a sky that is not outside right now, name it in the address: `/weather?sky=storm&wind=50`, with `clear`, `night`, `partly`, `overcast`, `fog`, `drizzle`, `rain`, `heavy`, `snow` or `storm`; it works on Home too (`/?sky=snow`).

## Icons

The icons are [Solar](https://www.figma.com/community/file/1166831539721848736) by 480 Design (CC BY 4.0), in its Bold Duotone style, taken as packaged by [icons-d2](https://icons.d2studio.dev/) and kept as JSX in `src/icons.tsx`, so there is no icon package to install. The comment at the top of that file says which Solar drawing each name shows. They are shown at 18px beside text and 36px alone. The empty checkbox is the one exception to the style: it is an outline, because a filled box reads as ticked. The licence notice ships with the app as `/third-party-notices.txt`.

## Settings

The look is chosen at `/settings`, reached from the gear icon in the top bar: light or dark (or as the device), one of six accent colours, one of six fonts, three text sizes and three densities, and whether articles are a list or cards. The choices and what each one means are in `src/appearance.ts`; they are kept as six records in the synced `settings` collection (`theme`, `accent`, `font`, `textSize`, `density`, `feedLayout`), so every device follows a change, and a copy in the device's own storage dresses the page before the data has loaded.

The browser tab's icon is redrawn in the chosen accent (`faviconFor` in `src/appearance.ts`). The icon of the installed app is a file fixed at install time and stays amber.

Below the look, the same screen shows the state of sync, this device and the server, and offers the backups and exports. The sync word in the top bar opens it there (`/settings/status`); the old `/status` address leads to the same place.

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

A web address in a task or in its note ("https://…", "http://…", "www.…") is a link: underlined, and opened in a tab of its own when pressed, on the lists page and on Home. Pressing anywhere else on the line still changes it, or ticks it on Home. The mark that ends a sentence after an address is not part of it (`textParts` in `src/links.ts`). Because a button may not hold links, a line is a `div` that acts as one (`pressedByKey` in `src/views/parts.tsx`).

## Addresses

The lists are at `/lists` and `/lists/<list id>`. They were at `/todos` until 0.3.10; those addresses, with any `?add`, are sent on to the new ones, so old bookmarks and already-installed app shortcuts keep working.

## Notes lists

A list is a checklist or, without checkboxes, a place for notes. A new list starts as a checklist; "turn into notes" under the list switches it, and "turn into a checklist" switches it back. In a notes list each line has a small square where the box would be, shows up to eight lines of its details (three on Home), and is never counted as "to do". Its tab shows how many notes it holds. On Home a note has nothing to tick, so pressing it opens the list. The kind is the `kind` field of the `lists` record; ticks made before the switch stay in the data and come back with the checkboxes.

Several lines pasted into the "add a task" field become that many entries at once, in the order pasted, at the end of the list (`src/pasted.ts`). Empty lines are skipped. A bullet before a line (`-`, `*`, `•`) and a checkbox (`[ ]`, `[x]`) are dropped, and a ticked box makes a task that is already done; numbers at the start of a line are kept, since they may belong to the text. One paste makes at most 1000 entries. A single line is pasted as usual.

A picture pasted into the same field becomes a line of its own: the copied picture, with no words beside it on the clipboard (words copied from a document often bring a picture of themselves, and stay words). It is sent to the server first, through the same queue and in the same pieces as Vision's uploads, and shown under the list until it is there; so pictures need the server, and one pasted without it waits while the page stays open. The server keeps it with Vision's files, and the line carries its id (`file`), the id of its small copy (`small`) and its size (`w`, `h`). The line shows the small copy, which is kept on the device for reading offline; pressing the picture shows it at full size, and pressing under it opens the line, where it can be given a caption (its `text`, which may stay empty), a note, or be deleted. Deleting the line, or its list, removes the file from the server. Like Vision's files, these pictures are not in the nightly backup; "download everything" in Settings has them under `lists/`, listed in `vision.json` with the name of their list.

## Sub views of Lists: Hardware, Games, Gym, Recipes, Wardrobe

Lists holds pages that are not lists. A row of links at the top of the Lists page goes from one to another ("lists", "hardware", "games", "gym", "recipes", "wardrobe"; on a phone the row scrolls sideways, and the link of the page that shows is brought into sight). Each is a page of its own under `/lists/<word>`, so such a word can never be taken for the id of a list. Opening Lists still shows the lists; nothing of a sub view is on Home or in the count beside "lists".

The five are **catalogues**, and one page (`src/views/CatalogView.tsx`, over `src/catalogs.ts`): entries on the left, and the one that is open on the right as rows of two texts, a label and a detail, with a note under them. From 768px both sides are on the page and the first entry is open on arrival; a phone shows the list, and an entry as a screen of its own at `/lists/<word>/<id>` with a link back. What tells them apart is said once, in `KINDS` at the top of the page's file:

| | an entry | a row | order | besides |
| --- | --- | --- | --- | --- |
| **Hardware** | a machine | part, model | both set by dragging | the part is a dimmed column, the model the text; an upgrade is written in the model ("GTX970 > RTX 3060") |
| **Games** | a platform | game, note | platforms by dragging, games by title | a platform shows its number of games; a note says "x2", "boxed", "French version" |
| **Gym** | a program | exercise, sets and reps | both by dragging | an exercise may carry a clip of the movement, looping beside its name (below); every row looks the same, with or without sets and reps |
| **Recipes** | a recipe | ingredient, amount | recipes by name, ingredients by dragging | steps beside the ingredients (below); the note, under "notes", may be long (20,000 characters) |
| **Wardrobe** | a category | item, size | both by dragging | an item is counted and may be flagged; from 768px every category is on the page at once (below); no note |

- **An entry** is a name, rows and an optional note. The name says whatever else there is to say ("ELIXR GB (Feb 2021)"). Both texts of a row are free; labels already in use are offered while one is typed (not for games).
- **Editing.** Pressing a row opens its two fields, with "delete" beside them: saved when focus leaves them or on Enter, Escape saves nothing. The two fields under the rows add one, and Enter puts the caret back in the first. Where the order is the user's, rows and entries are dragged by their handle. Pressing the name renames the entry; "edit" unfolds rename and delete, and delete asks first. The note is saved when it is left.
- **Pasting** (`pastedCatalogEntry` and `pastedRows` in `src/pasted.ts`). A block pasted into the "new …" field makes a whole entry: its first line is the name, and every other line a row. Pasted into the fields of an open entry, every line becomes a row. Cells copied from a spreadsheet are read as label and detail; empty lines and cells are skipped and a bullet before the text is dropped. A line of plain text is cut in two where its catalogue says: at "label: detail" for Hardware and Recipes, before the sets and reps for Gym ("Bench press 4x8 60 kg"), and nowhere for Games, whose titles may hold anything. A whole recipe can be pasted as text: the lines after one that says "Method" (or "Steps", "Instructions", "Directions", "Preparation") are its notes, and a line that only says "Ingredients" is passed over.
- **Data** (`shared/catalogs.ts` says which collections each uses). Hardware keeps `hardware` (`name`, `note`, `position`) and `hardwareParts` (`hardwareId`, `label`, `model`, `position`). The others share one shape: `gamePlatforms` and `games`, `gymPrograms` and `gymExercises`, `recipes` and `recipeIngredients`, the entries with `name`, `note`, `position` and the rows with `parentId`, `label`, `detail`, `position`. All are synced, kept on the device for offline use and part of the nightly backup like everything else that is text. "your lists › download JSON" in Settings has them too, under `hardware`, `games`, `gym`, `recipes` and `wardrobe`.
- **A recipe's steps** are a table beside its ingredients, as in a spreadsheet where the steps are merged cells: each step stands to the right of the ingredients it brings together, as tall as they are, and a step that takes in the result of others stands to their right ("mix" beside flour, sugar and egg; "progressive mix" beside those and the milk; "bake" beside everything). A step that names no ingredient is a band over the table ("Preheat oven 180°C"). The fields under "ingredient" add one: what is done, then the first and the last ingredient it is done to. Pressing a step opens it in those fields, with "delete". A step is a record of `recipeSteps` (`parentId`, `text`, `from`, `to`, `position`), its ends the ids of two ingredients; where each stands is worked out by `layoutSteps` in `src/steps.ts`, the shortest first and each right of every step it shares an ingredient with. A step is one column wide; the room beside an ingredient that no step takes is drawn as an empty cell, one for each run of free columns, so every line of the table joins another. Deleting an ingredient moves the steps that began or ended at it to the one beside it, and takes a step on it alone with it. A phone scrolls the table sideways when it is wider than the screen. A recipe copied from a spreadsheet and pasted into "new recipe" brings its steps: the table the spreadsheet puts on the clipboard says which cells were merged (`tableFromHtml` in `src/pastedTable.ts`, `pastedRecipeTable` in `src/pasted.ts`), one recipe at a time. The export lists a recipe's steps with the numbers of the ingredients they cover.
- **An exercise's clip** is a GIF, an animated WebP or a short video (WebM, MP4) that loops without sound before the exercise's name, every clip in one 4:3 frame; pressing it shows it large. A file dropped on an exercise becomes its clip, and an open exercise has "add clip" (or "change clip" and "no clip") beside "delete". The file goes up like a picture in a list and is kept with Vision's files; the row then holds `file`, `small`, `w`, `h` and `clip` ("image" or "video"). A video plays only while it is in sight. Clips up to 30 MB are kept whole on each device, so they play in the gym without the server (`keepClips` in `src/vision/smalls.ts`; the service worker cuts the parts a video player asks for out of the kept file). Deleting the exercise deletes the file; a clip taken away or replaced is cleared within a week. Which rows may carry clips is said by `CLIP_ROWS` in `shared/catalogs.ts` and `clips` in `KINDS`. Claude, over MCP, sees that an exercise has a clip and cannot add one.
- **An entry's icon** is the small square before its name in the list on the left, in every catalogue: an emoji, or a picture of your own. An entry without one shows an empty frame, so the names start on one line. Pressing the square opens the picker (`src/views/EntryIcon.tsx`), a sheet from the bottom on a phone and a panel elsewhere: the emoji offered for that catalogue, a field that finds any other by its English name or a word for it ("coat", "jackets"; Enter takes the first; `src/emoji.ts`, with the names from the `emojilib` package, loaded when a picker first opens) and takes an emoji typed or pasted into it at once, "upload a picture", and "no icon". A choice is taken at once. A picture is cut to its middle square and made 128px at most on the device before it is sent, then kept with Vision's files like a picture in a list; its small copy is kept on each device, so icons show offline. The entry holds `icon` (one character) or `file` and `small`, never both. Deleting the entry deletes the picture; one replaced or taken away is cleared within a week. The Vision archive has the pictures under `icons/`, and the JSON export the emoji.
- **The wardrobe** is laid out as the spreadsheet it replaces. A row is how many, what, its size, and sometimes a flag: "improve" (replace it with better), "find", "give" or "to do", each in a colour of its own. A count of 0 is something wanted and not owned, and is dimmed. A category shows the sum of its counts beside its name, and "total" above the categories sums them all. From 768px every category is on the page, one under another, in four columns; the list on the left is the way to one of them and is where they are reordered. A phone shows the list, then one category, with the flag under the item's name. An open row has its count before its two texts and the four flags among its actions: pressing the one that is set takes it away. Under the rows, the plus stands in the column of the counts until a number is typed over it; left alone, it adds one. A wardrobe copied from a spreadsheet and pasted into "new category" makes every category at once (`pastedWardrobe` in `src/pasted.ts`): columns of category, count, item, size and flag, the category said on the line of its first item. A number before a category's name ("3 JACKETS/COATS") is a sum and is dropped, a name all in capitals is written as a sentence, and a line without an item, such as the totals, is passed over. Pasted into a category, the same rows are added to it, with or without the column of counts. An item keeps `count` and `flag` beside its texts (`wardrobe` and `wardrobeItems`); which rows are counted is said by `COUNTED_ROWS` in `shared/catalogs.ts`, and whether a catalogue is shown whole by `sheet` in `KINDS`.
- **Another one** is a line in `CATALOGS`, two collections in `shared/schema.ts`, an entry in `KINDS` and a link in `SUB_VIEWS` (`src/views/parts.tsx`).

## Claude: VOID as an MCP server

VOID can let an assistant in. `/mcp` speaks the [Model Context Protocol](https://modelcontextprotocol.io/specification), so that Claude can read and change what is here from a chat: "add oat milk to Groceries", "what is unread in my feeds", "save this recipe".

- **Closed until turned on.** Settings has a section "Claude". Turning it on makes a token, and `/mcp` then answers only a request that carries it (`Authorization: Bearer …`); without one it says 401, and while it is off, 404. "new token" shuts out whoever held the old one. The token is kept in the database (`mcpToken` in `meta`). VOID itself still has no login: whoever can reach the app can read the token in Settings, so the token protects `/mcp` wherever that path alone is made reachable, and no more.
- **Connecting.** Settings shows what to paste, with the address and the token filled in: an entry for the Claude desktop app's config file (`mcpServers` in `claude_desktop_config.json`), which starts the [mcp-remote](https://www.npmjs.com/package/mcp-remote) bridge, and a `claude mcp add` command for Claude Code in a terminal. Both run on your own computer, so VOID needs to be reachable from there only: the home network or the VPN is enough.
- **The tools** (`server/mcp.ts`). Reading: `lists_read`, `catalog_read`, `feeds_read`, `articles_read`, `article_read`, `vision_read`. Writing: `list_create`, `list_update`, `tasks_add`, `task_update`, `catalog_entry_add`, `catalog_entry_update`, `catalog_rows_add`, `catalog_row_update`, `recipe_step_set`, `articles_mark`. A list, an entry or a recipe may be named by its id or by its whole name. A row of the wardrobe is read and written with its `count` and its `flag`, and an entry of any catalogue with its `icon`, one emoji (an icon that is a picture reads as `iconPicture`). **No tool deletes**, and Vision is read only, without its files. What a tool cannot do it says in words ("There is no list "Presents". There are: …"), so the assistant can try again.
- **Writes are records.** A tool writes as a device does: fields with a stamp, merged field by field, told at once to every open device. The server stamps as the device `mcpserver`, after whatever stamps the record already holds, so its change wins even over a phone whose clock runs ahead.
- **The protocol.** Streamable HTTP in its plainest shape: each message is one POST answered by one JSON body; there is no stream (a GET is answered 405) and no session. Both forms are spoken: the one that opens with a handshake (`initialize`, protocol versions 2024-11-05 to 2025-11-25) and the one without (2026-07-28), where every request says its version in `_meta` and in its headers and starts with `server/discover`. A request with an `Origin` other than VOID's own is refused, so a web page elsewhere cannot use a browser that can reach VOID.
- **Another tool** is an object in `tools` in `server/mcp.ts`: a name, a description, the shape of what it takes, and a function that reads or writes records. `server/mcp.test.ts` drives the tools through `/mcp` as an assistant would.

## App shortcuts

A long press on the installed app's icon offers four shortcuts: Add task, Lists, Weather and Feeds (`shortcuts` in `vite.config.ts`). "Add task" opens `/lists?add`: the list shown on Home, with the caret in the "add a task" field. Their pictures are the app's own icons in amber on near-black, drawn by `npm run icons` (`scripts/make-shortcut-icons.mjs`). A phone picks up a changed set of shortcuts only when it next refreshes the installed app, which can take a day or a reinstall.

## Vision

One wall, in columns: two on a phone and more as the window widens (`src/vision/layout.ts`). Each card goes into the column that is shortest so far, so the order reads across and the first item is always top left. A new item always goes first; after that the order is yours.

- **Adding.** The box at the top takes words (a note) or a web address on its own (a link), and its "files" button takes files of up to 500 MB each. Pasting anywhere on the page and dropping onto it do the same. On Android, VOID is in the share sheet of other apps once it is installed (`share_target` in `vite.config.ts`): what is shared arrives at the service worker, which puts it down on the device, and the wall takes it in as it opens. A phone picks up the share sheet entry only when it next refreshes the installed app, which can take a day or a reinstall. The address a share is posted to can be posted to by any web page as well, and the service worker cannot tell the two apart, so the wall takes in only what arrives in the installed app's window, where a share leads and a web page cannot; what arrives in a browser tab is thrown away.
- **Cards.** No captions. A picture opens at full size (the arrow keys step through the pictures), a video and a track play in place, a link opens its site in a new tab, a note opens to be edited, and any other file is a card with its name and size that downloads it. One thing plays at a time, and playing stops when Vision is left.
- **Arranging.** Drag a card with the mouse. With a finger, hold a card: its menu opens, and moving the finger without lifting it closes the menu and drags the card. From the keyboard, Alt with an arrow moves the card that has the focus one place. Arranging is off while a filter is on, since a place among some of the items is not a place among all.
- **The menu** of a card opens with the right mouse button, or by holding it: its tags, what can be done with it, and delete, which asks first and removes the file from the server for good.
- **Tags and the filter.** Tags are set in the menu, with the ones already in use offered, and are not shown on the cards. The line above the wall filters by kind and by tag; with several tags chosen it shows what carries all of them. The filter is in the address (`/vision?kind=image&tag=ideas`).

The items are synced records like tasks (collection `vision` in `shared/schema.ts`), so the wall, its order, its notes and its tags work offline and merge like everything else. The files are not: they stay on the server, in `vision/` in the data folder, and a device asks for them when it shows them.

- **Uploads** go in pieces of 768 KB (`PUT /api/vision/upload/<id>?at=<offset>`, then `POST /api/vision/upload/<id>`), so the body size limit of a proxy in front of VOID is never in the way. A file that fails part-way goes on from what the server holds. Uploads need the server; files chosen without it wait in the page until it is back, and are lost if VOID is closed first. Files that arrived through the share sheet are kept on the device until they are sent.
- **What a file is** is decided by the server from its first bytes, not from its name. Pictures get a small copy for the wall (animated ones stay animated), music gives its title, artist, cover and length from its tags, and a video gets its picture and size from the first device that can play it, since the server cannot open a video. Files are only ever served as what the server found them to be, and anything that is not a picture, a track or a video is served as a download.
- **Links** are added as their bare address, which works offline. The next device in reach of the server asks it to read the address (`POST /api/vision/link`): a page gives its title, description, site name and preview picture, which is stored on the server so the card never asks the site for anything again; an address that is a file is downloaded and kept like an upload, once, however many devices ask. A link you typed may point at a machine on the home network; one that another app shared may not, and neither may a page's preview picture unless the page itself is at home. After five failed tries the card stays as its bare address, which still opens; "read it again" in the menu asks afresh.
- **Offline**, the wall shows with its notes, link cards and small pictures, which each device keeps a copy of (cache `void-vision`). Originals, music and video need the server.
- **Deleting** an item deletes its file once the change reaches the server. Files nothing on the wall points at are cleared after a week.
- **Space and safekeeping.** The Server part of Settings says how many files are kept and the room they take. The nightly backup holds the wall's items (so its notes, links, order and tags) but not the files. "download everything" under Backup and export gives one zip (`/api/vision/archive.zip`): `vision.json` with every item in the wall's order, and the files under `files/`. The pictures in lists are counted with the kept files and come in the same zip, under `lists/`, and the clips of exercises under `clips/`.

## Backups

Once a day the server writes a complete copy of the database to `backups/` in the data folder and keeps the newest seven. The files of Vision are not part of it. The end of the Settings screen offers the feeds as OPML, the todos as JSON and the Vision wall with its files as a zip.

To go back to a copy: stop VOID, delete `void.db-wal` and `void.db-shm` if they exist, copy the chosen file from `backups/` over `void.db`, and start VOID again. The server sees that the database is a backup (each backup carries a mark saying so) and gives it a new name, so every device starts over against it:

- **Put back over the database of a running VOID**, it wins. Each device drops its own copy and takes the backup's, so a list deleted since is back and a task edited since reads as it did. Only changes a device had made and not yet sent are kept. Whatever else happened after the backup is gone, as with any backup.
- **Started in an empty folder**, as after the old disk was lost, it is filled in: each device sends everything it holds, so what the devices have that is newer than the backup is not lost with it. Deletions made since are part of that.

The same filling in happens when the database has gone back in time some other way, such as a copy of the whole data folder put back, or a power cut that took its last writes: a device that has seen changes the database no longer holds makes it take a new name, and every device sends what it holds. To undo a mistake, use a file from `backups/`.

## Release

1. Raise `version` in `package.json` and commit.
2. Tag the commit `v<version>` and push the tag. The workflow publishes `ghcr.io/<owner>/void:<version>`.
3. Update the image and version in the Umbrel store entry.
