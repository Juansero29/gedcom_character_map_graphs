# X-Ray companion web app: how the data flows

*First written on 30 December 2026 from the code and the server running on this PC. Rechecked the same day after a round of fixes: **section 8 says what is done and what comes next**. The other half is in [architecture-koreader-plugin.md](../../xray.koplugin/docs/architecture-koreader-plugin.md), in the repository of the plugin, which sits beside this one.*

## 1. The short version

1. The companion is a **small server with no database**. It keeps one folder of files per series.
2. It never calls the AI and never contacts the tablet. **The tablet always starts the conversation.**
3. The tablet sends either its **position** (book, chapter, page) or a full **snapshot** (family tree and sheets).
4. Your browser asks the server "anything new?" **every 2 seconds**, and downloads the files again when the revision number has changed.
5. When you edit on the website, the server applies the edit at once **and keeps it in a waiting list** until the tablet confirms it has it.

```mermaid
flowchart LR
    T[KOReader tablet] -->|position, snapshot| S[(Companion server<br/>Docker on your PC)]
    S -->|waiting edits| T
    S -->|state every 2 s,<br/>files when changed| B[Web page]
    B -->|edits| S
    S --- D["data/live/slug<br/>one version = 2 files"]
```

**The tablet is the source of truth.** The server holds a copy, plus the edits the tablet has not confirmed yet.

## 2. How it is installed

| Part | Role |
|---|---|
| `xray-companion` container | The server, port 3010 on your PC. Running the same code as your project folder (checked file by file) |
| `xray-companion-https` container | Secure access from outside, port 3443 |
| `data/` folder on your PC | Your series, the token and the history. Survives when the container is rebuilt |
| `public/ged/` folder on your PC | The demonstration library. Also survives, and its edits show up in git |

## 3. Which file holds what

In `data/`:

| File | What it holds | Written when |
|---|---|---|
| `companion.json` | The secret token shared with the tablet and the browser | First start |
| `live/latest.json` | State of the **last active series**. This is what the page follows | Every message from the tablet, every edit |
| `live/<slug>/state.json` | Position, revision number, number of waiting edits, and **which version is current** (`files`) | Same |
| `live/<slug>/current/<version>/<slug>.ged` (320 KB) | The family tree: people, dates, families, relationships | Snapshot, edit |
| `live/<slug>/current/<version>/<slug>.xray.json` (650 KB) | Everything a family tree format cannot hold: sheets, chapter summaries, places, link labels | Snapshot, edit |
| `live/<slug>/<slug>.edits.json` | Edits waiting for the tablet. Missing when there are none | Edit, snapshot |
| `live/<slug>/<slug>.rejected.json` | Edits the tablet could not apply, until you dismiss them | Snapshot |
| `live/<slug>/history/` | Up to ten earlier versions of the tree and sheets | Snapshot, edit: one an hour, plus one when many people disappear at once |

**The tree and the sheets are one version in two files.** Both are written to a new folder first. Then `state.json` names that folder, in the same step as the new revision, and the old folder is removed. Whenever the server stops, `state.json` points to a complete pair. (Until the first update after 30 December, 15:30, both files are still directly in `live/<slug>/`.)

Separate from this, `public/ged/` holds the **demonstration library** (books prepared by hand, one file per chapter). It has nothing to do with your tablet.

### In the browser

| Where | What |
|---|---|
| Page memory | The current family tree and sheets. Lost when the tab closes |
| Browser storage | The token, language, theme, layout, filters, and which tab is editing |

The page keeps **no offline copy of your data**.

## 4. Receiving from the tablet

Both messages arrive at the same address: `POST /api/live/sync`.

```mermaid
flowchart TD
    M[Message from the tablet] --> K{Type?}
    K -->|position| P{Family tree on file?}
    P -->|no| N[Answer 'need a snapshot']
    P -->|yes| U[Update position in state.json]
    K -->|snapshot| V{Has a series name,<br/>and people if the file has some?}
    V -->|no| Z[Refuse, keep everything]
    V -->|yes| E[Drop the edits it already contains]
    E --> R[Replay the edits still waiting]
    R --> C{Different from the files?}
    C -->|yes| W[Keep the old version,<br/>replace files, revision + 1]
    C -->|no| X[Keep files]
    W --> A[Answer with the number of waiting edits]
    X --> A
    U --> A
```

| | Position | Snapshot |
|---|---|---|
| How often | After page turns | When the tablet decides (see the plugin document) |
| Changes the family tree | No | Yes, replaces it entirely |
| Changes the revision number | No | If the content differs |

A snapshot contains only what you may see at your reading position. The server applies no spoiler rule of its own; the page hides people whose recorded first appearance is later than the chapter you are viewing.

## 5. Sending to the browser

```mermaid
sequenceDiagram
    participant B as Web page
    participant S as Server
    loop every 2 seconds
        B->>S: what is the state?
        S-->>B: position, revision, waiting edits
        alt revision changed
            B->>S: tree and sheets, one request
            B->>B: combine, redraw the graph
        else page or chapter changed
            B->>B: move the highlight only
        end
    end
```

To draw the graph, the page reads the family tree, fills missing details from the sheets file, removes links you deleted, then shows only what belongs to the chapter you are viewing.

**Family relations are deduced.** Only marriages, parents and siblings count as facts; uncles, cousins, in-laws, half-siblings and step-parents are worked out from them (`kinship.js` finds the way, `kin-terms.js` names it; the plugin has a port, `xray_kin_terms.lua`). Relations that share a word in one language stay separate: the mother of a wife and the new wife of a father are two kinds. When a child has a single recorded parent, that parent's spouse is called "wife of the father", since she may be the mother. A recorded word such as "Uncle" is hidden once the tree proves it, never deleted; it stays visible while the tree cannot prove it.

When you select a person, the view centers on them and their relations move close by, in the free, chronological and genealogical views (`focus-layout.js`). In the two layered views everybody keeps their order in time or generation; the heights are only brought closer together, all by the same factor. Hovering a link still opens its explanation. A parent whose own parents are unknown is placed just above their eldest child, not in the first generation.

With the scope "this chapter", the graph shows the people of the chapter's events, those who first appear in it, and those its text names. The tablet lists the last group in the sheets file, as `books[].chapters[].named` (GEDCOM ids of people already met; the field is missing when the text has not been searched). Moving through the chapter timeline centers the view on the people of the current event and highlights them. While a chapter is being read, the tablet sends only the events already reached and marks the list with `narrative.reached_only`; the page then takes the last one as the current event. In the chapter being read, the people of the current event stay highlighted and centered with the timeline closed too; its button then shows the date and the place of the event, not its title. Meanwhile everybody else is hidden, so that the people of the event stand close together and large. A click on an empty spot shows the whole chapter, until the next event or a second click. In the free view, `FocusLayout.arrange` places these people and the texts of their links together: each text on its own line, parents above their children, the whole room used. A whole chapter of up to 24 people is placed the same way. Blood relations that the family tree proves without a recorded link (grandfather, uncle, cousin) are drawn as dotted lines (`Kinship.deduced`), in the chapter scope only. "Family depth" says which: up to a degree, that degree alone, or all; the links recorded are the first degree. A click or a tap on a link highlights it and says what it means; a right click or a long press opens its sheet. The people named on the pages read since the event began are added to those of the event: the tablet sends the names of each page (`page_people`), the server adds them up (`read_people`, the latest 12) and starts again with the next event or chapter. When the reader takes away the last name of somebody on a page, the tablet says so (`page_people_gone`) and that person leaves the list at once, but stays if the event itself lists them. A link between two people that changes with the story is corrected everywhere or from a chosen chapter on: then the old words end at that chapter (rows of nature `ended`) and the new ones begin there. A family tie never ends. `tie_history` gives the page what such links said at earlier chapters. A birth year that is only guessed places a person on the graph and is never shown.

If the download fails, the next check tries again.

It also asks every 15 seconds: "is there a new version of the site?".

## 6. Editing on the website

```mermaid
sequenceDiagram
    participant B as Web page
    participant S as Server
    participant T as Tablet
    B->>S: list of edits
    S->>S: apply to the files
    S->>S: give each edit a number, add to waiting list
    S-->>B: saved, page reloads
    T->>S: any edits for me? (every 60 s)
    S-->>T: waiting list
    T->>T: apply as reader corrections, save
    T->>S: new snapshot, "applied up to number N"
    S->>S: remove edits up to N
```

Why the waiting list matters: a snapshot that left the tablet **before** your edit arrived would otherwise erase it. The server replays waiting edits on every snapshot until the tablet confirms.

If the tablet cannot apply an edit, it says so, and the Sync window lists it with the reason.

### Going back to an earlier version

The Sync window lists the kept versions. Restoring one changes only the website, never the tablet. Because the tablet would replace it at its next update, the server sets the tablet's data aside (`restored` in `state.json`) while still following the page being read. Resuming asks the tablet for a full update. Website edits still waiting are kept through both.

### The Sync button

The server cannot call the tablet. The button leaves a request, which the tablet finds at its next check (a minute at most) and answers with a full snapshot. The window follows the exchange, and says so if KOReader is closed.

Website edits have now reached the tablet for real: two saves on 30 December, none waiting and none refused.

**If both sides change the same person:** different fields are both kept, aliases are combined, and each relationship is handled on its own.

**If both change the same field**, the reader decides:

1. *The tablet's change arrives while the editor is open.* The page does not refresh during editing, so on saving it compares with the server's newest copy and asks before replacing anything.
2. *The tablet was offline.* Each edit carries what the page showed before it (`base`, and `base_exported_at` on the tablet's clock). The tablet can then keep its own newer value and refuse that field with `changed_on_tablet`. The Sync window shows both values with a button for each; choosing the website's sends the edit again with `force`. A birth or a death is compared part by part, so a new place on one side and a new date on the other are both kept. Links and deletions are not checked.

| What you are viewing | Where an edit is saved |
|---|---|
| Live companion | Server, then tablet |
| Demonstration library | The chapter file in `public/ged/`, in the project folder |
| A file you imported by hand | Only this browser tab |

## 7. All the addresses

| Address | Used by | Token needed |
|---|---|---|
| `POST /api/live/sync` | Tablet | Yes |
| `GET /api/live/sync/updated` | Tablet, to get edits | Yes |
| `GET /api/live/state`, `/api/live/bundle` | Web page | Yes |
| `POST /api/live/show-place` | Tablet: show a place on the map of the open page (kept in the state as `show_place`, shown once, for two minutes) | Yes |
| `POST /api/live/edit` | Web page | Yes |
| `POST /api/live/write-ged-chapter` | Web page, demonstration library | Yes |
| `POST /api/live/request-sync`, `GET /api/live/edits`, `POST /api/live/edits/dismiss` | Sync window | Yes |
| `GET /api/live/history`, `POST /api/live/history/restore`, `POST /api/live/history/resume` | Sync window, earlier versions | Yes |
| `GET /api/koreader/status`, `/files`, `/file` | Import over USB cable | **No** |
| `GET /ged`, `/api/app/version` | Web page | No |

## 8. Done, and what to fix next

**How sure:** *Seen* = observed on your server or tablet. *Measured* = counted in your data. *Tested* = covered by an automated test or tried in a browser. *Read* = follows from the code.

### Fix next, in this order

| | Problem | Effect for you | Where | Size | How sure |
|---|---|---|---|---|---|
| ~~**A**~~ | ~~The same field changed on both sides: the website wins without a word~~ **Built on both sides on 30 December.** Active from the next start of KOReader | None left | Both | Done | Tested together, not yet seen in real use |
| ~~**B**~~ | ~~People appear too early~~ **Fixed in the plugin on 30 December**, and again the same day for texts of later chapters | None left | Plugin | Done | Measured |
| ~~**C**~~ | ~~On a phone, buttons cover each other~~ **Closed.** Fine in daily use in split screen; the chapter timeline is a temporary window. The half-hidden zoom button below it is gone | None left | Page | Done | Seen |

### Later

| Problem | Why it can wait |
|---|---|
| **Only one series is live**, the last one that spoke | Matters only when you read two series at once |
| **The tree and the sheets say the same things twice.** On 30 December, 1,498 of the 1,742 text details in the sheets (86%) were also in the tree | They can no longer be of different updates, but every edit still has to be written correctly in both. See *Later: one main file* in section 9 |
| **The page asks for news every 2 seconds**, about 34 requests a minute per open tab | Works, only wasteful |
| **The token travels in web addresses, any website may call the server, and the USB addresses need no token** | Not a concern: the site is private and will not be opened to the internet. To do first if that ever changes |
| `.cursor/skills/xray-companion/architecture.md` predates the editing code and the family depth | Only misleads agents |

### Done on 30 December

| Was | Now | Checked by |
|---|---|---|
| 1. Every snapshot looked new, so pages reloaded for nothing | Compares content, not the time of sending | Seen: later snapshots keep the same revision |
| 2. "Chapter loading" was a guess | Follows the chapter the files were really made for; saving an edit no longer cancels it | Read |
| 3. No history | Up to ten earlier versions per series. An empty tree cannot replace one with people | Tested, and the first copy is on your server |
| Earlier versions could only be restored by hand | "Versions précédentes" in the Sync window. The version being replaced is saved first, and the tablet's updates wait until you press "Suivre à nouveau la tablette" | Tested |
| Unused server code: a duplicate address, `push-to-device`, `edit/status`, the old version counters, and a way to overwrite the live tree | Removed, with the stray empty `series` folder | Tested |
| 4. A half-written file could be read | Each file is swapped in whole | Read |
| 5. The conflict window did nothing | Removed, with its request every 15 seconds. It dated from when whole files were exchanged | Tested |
| 6. Library edits were lost at every rebuild | Written to `public/ged/` in the project | Tested |
| 8. The "new version" check missed two files | Covers every page file | Read |
| 9 (part). A nameless message could blank the page | Refused. Only a valid snapshot creates a folder | Tested |
| `GET /ged/...` could serve any file of the app, the token included, without a token | Stays inside the library | Tested |

| The tablet's change made during an edit on the website was overwritten | The page asks first, showing both values | Tested, also in a browser |
| In split screen, people, links and the chapter summary were missing | Fixed in the plugin: positions no longer depend on the page count | Seen: a full update from a 385-page layout |
| People met in the middle of a chapter waited for the next one | The tablet sends a new snapshot when somebody appears (plugin) | Tested |
| Deaths without a date were missing | Written in the family tree (plugin) | Seen: 29 people |

| The tree and the sheets could be of two different updates, while loading or after a stop of the server | Saved as one pair, downloaded in one request | Tested: 60 updates with three readers at once, and a stop half-way |
| After a failed download the page kept the old data until the next change | It tries again at the next check | Tested in a browser |

Page changes made at the same time:

- The Save button no longer moves while you type, the reading bar stays readable beside an open sheet, and "last sync" means the tablet's.
- The family depth setting works in every view and separates blood from marriage. A click, or a long press on touch, brings in the person's close family.

The tests are in `tests/`; run them with `node --test tests/*.test.js`.

## 9. Suggested direction

1. ~~Never lose what you typed (A).~~ Done on both sides.
2. ~~Correct first appearances (B).~~ Done in the plugin.
3. ~~Tidy the phone layout (C).~~ Closed.
4. **When it becomes useful:** the server notifies the page instead of being asked, and a choice of which series to follow.

### Later: one main file, and GEDCOM only to import and export

*The reader's direction, 30 December. A large change to both the plugin and the website.*

Today the family tree file (`.ged`) is the master copy for people, and the sheets file repeats most of it, on the tablet and on the website. The idea:

- **One main file** holds everything, on both sides. Nothing is written twice.
- **GEDCOM becomes an exchange format**: export for Gramps and similar programs, and import.
- **Several exports to choose from**, for example one `.ged` per chapter, each with only the people known up to that chapter.

**Started on 31 December** as a move to the plugin's new model: the same SQLite rows on both sides. The steps are in `xray.koplugin/docs/plan-website.md`. Step B is written on the website and **not used by any page yet**:

| File | What it does |
|---|---|
| `model/view.js` | What the reader may know at one place of a story. Nothing else should read the rows |
| `model/tree.js` | The family tree at that place |
| `model/rules.js`, `model/model_rules.json` | Which links are allowed. The `.json` is a copy of the plugin's |
| `model/text.js` | How names and ids are compared, as the plugin does |
| `tests/model-cases.json` | A copy of the plugin's questions and answers, 313 of them. When the plugin makes a new one, a test fails until it is copied again |

Step C, **live since 31 December, 16:37**: the server also keeps the tablet's rows, in `data/library.sqlite`. After each package the tablet asks what the server holds (`GET /api/live/rows`) and sends what comes after (`POST /api/live/rows`), in parts written together or not at all. The exchange is described in `xray.koplugin/docs/sync-rows.md`.

| File | What it does |
|---|---|
| `model/store.js`, `model/store-schema.json` | The SQLite file and its tables. The `.json` is a copy of the plugin's |
| `tests/rows.test.js` | Transfers that break, wrong rows, an older copy put back, and that no page receives the rows |

Step D, **live since 31 December, in the evening** (before it: `data-2026-12-31-before-step-d` and the image `xray-companion:before-step-d`): the way back (`xray.koplugin/docs/sync-both-ways.md`). The website is a device with rows of its own, which the tablet asks for (`POST /api/live/rows/news`). Your edits still go by the numbered list until step E.

| File | What it does |
|---|---|
| `model/edits.js` | Writes an edit as rows. Only the tests use it before step E |
| `conflicts()` in `model/view.js` | The same thing changed on both sides, found without any clock |
| `tests/edits.test.js` | Every kind of edit, and what shows at every chapter afterwards |

Beside the library, `library.sqlite.last` holds the last number the website used. If an older copy of `library.sqlite` is put back, the server notices when it opens it, takes a new name, and gets the missing rows from the tablet. **Put back only `library.sqlite`, never the two files together.**

Step E, **live since 31 December, in the evening**: the page is made from the rows, and what it saves becomes rows.

| File | What it does |
|---|---|
| `model/page.js` | Writes what the reader may know as a family tree and a sidecar, the form the page already reads |
| `model/page-edits.js` | Puts what the page saves in the words of `model/edits.js` |
| `tests/page-rows.test.js` | The whole of it, on a real server |

- **To go back** to the tablet's files: `COMPANION_PAGE_FROM_ROWS: "0"` in `docker-compose.yml`, then `docker compose up -d companion`. Before this step: `data-2026-12-31-before-step-e` and the image `xray-companion:before-step-e`.
- The page goes back to the files by itself while an edit of the old list still waits for the tablet.
- **Not built yet:** a screen to choose when both sides changed the same thing (`conflicts()` finds them).

Step F, **live since 31 December, at night** (before it: `data-2026-12-31-before-step-f` and the image `xray-companion:before-step-f`): nothing needs the tablet's files any more.

- The moments of the chapter being read and the people and places it names come from the rows, chapter by chapter, as soon as the tablet has sent them. Until then, from its package. The server then tells it to stop its package, by itself: `"package": false` in the answer of `GET /api/live/rows` (`isPackageOver` in `server.js`).
- An earlier version opens in a page of its own, only to look at (`GET /api/live/history/version`).
- The Sync window gives the family tree as a `.ged` (`GET /api/live/export.ged`, with `book` and `chapter` for a chapter already reached).
- `public/ged-patch.js` stays: the editor works on a family tree text, and the demonstration library is made of `.ged` files.

**Speed, 1 January.** `assets.js` sends the page's files compressed, and the browser keeps them until their content changes: the mark after `?v=` in `index.html` is written by the server, so nobody raises a version by hand. The page is made again only when a turned page reaches something new (`lastPlaceTold` in `server.js`). A hidden page asks the server nothing. Before: the image `xray-companion:before-speed`. D3, Leaflet, Font Awesome and the fonts are copies in `public/vendor`: only the background of the map comes from another website.

**Daily copies, 1 January.** `model/backups.js` keeps one copy of `library.sqlite` a day, seven at most, in `data/backups`, and only when something was written. They head the list of earlier versions in the sync window, to look at. After an accident, stop the server, put one back as `data/library.sqlite` (alone, without `library.sqlite.last`), and start it: the tablet sends whatever came after.

**What history tells before the story does, 1 January.** The AI knows how real people ended and what they were called later. A death shows only when the story has told it (`isToldDead` in `model/view.js`), another name only when the book has used it (`shownNames`): the tablet, which has the text, sends the place of each in `housekeeping`, key `names_met`. Hidden names never reach the browser, and nothing is removed from the library.

**Decided by the reader for step E, 31 December:**

- **Corrections.** When a role, a job or a description from an earlier chapter is changed, the page asks on saving: "Corriger partout" (from where the mistake was) or "À partir d'ici" (from where the reader is).
- **Chapter timeline.** It shows every event, each one only once the reader has reached it, as today.

For step E: when the tables get a new version, `library.sqlite` is set aside and the tablet sends everything again. Edits of the website that the tablet has not taken yet would stay in the old file, so they must be given first.

- **The rows hold chapters you have not reached.** No page may receive them as they are.
- **Only one tablet is accepted.** A second one, or a library made again from nothing, gets `other_device`: put `library.sqlite` aside by hand, and the tablet sends everything again.
- Before this step, `data/` was copied to `xray-companion-backups/data-2026-12-31-before-step-c`, and the Docker image kept as `xray-companion:before-step-c`.
- Everything in this file can be sent again by the tablet: losing it loses nothing.

To settle when it starts: the format of the main file, how the website edits it (`ged-patch.js` works on GEDCOM today), what an import may overwrite, and how existing data is converted.

## 10. Both halves together

The two applications are sound where it matters most: AI results are kept permanently, facts carry page gates, and website edits are protected by a waiting list.

This morning the weak point was **the space between them**: each side guessed what the other had. Most of that is repaired. The tablet sends a snapshot for each new chapter, and the server records which chapter its files were made for.

One idea is still worth keeping for the next change to the sync:

> Give every snapshot a number, a chapter and a content fingerprint, and have each side state which one it holds.

It is no longer urgent, but it would make any future disagreement visible at once instead of after an investigation.
