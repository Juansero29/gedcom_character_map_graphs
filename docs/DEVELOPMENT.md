# Development guide — xray-companion

This document captures the architecture, conventions, and lessons learned from building and optimizing the xray-companion website. It is intended for agents (and humans) starting from empty context.

## 1. Repository layout

```
xray-companion/
├── server.js          # Express server: API, GEDCOM serving, ADB/KOReader import, live sync
├── package.json       # express + cors only (no frontend build tooling)
├── Dockerfile         # node:22-alpine, copies public/ into image
├── docker-compose.yml # companion + caddy (https) services
├── public/
│   ├── index.html     # SPA shell
│   ├── graph.js       # ALL frontend logic: GEDCOM parse, graph layout, d3 rendering, UI
│   ├── i18n.js        # translations
│   ├── kinship.js     # family relations: who, how many steps, through whom
│   ├── styles.css
│   └── places-map.js
├── data/              # persisted at runtime: companion.json, live/ state
├── public/ged/        # static GEDCOM snapshots served via GET /ged and GET /ged/*
├── caddy/             # Caddyfile + duckdns.env for TLS reverse proxy
├── prompts/           # LLM prompts for generating .ged chapters
├── scripts/
└── docs/
```

## 2. The frontend is a single file

`public/graph.js` (~12 KB, 12k+ lines) contains everything: GEDCOM parser, D3 force/layout simulation, link/node rendering, tooltips, modals, filters, narrative timeline, kinship path computation, and i18n. There is no build step, no bundler, no framework — vanilla JS + D3. Keep this in mind: any feature touches `graph.js`.

## 3. GEDCOM parsing contract

The parser (`parseGedcom`, `graph.js:3464`) reads standard-ish GEDCOM plus project-specific extensions:

| Level | Tag | Meaning |
|-------|-----|---------|
| 0 | `@I...@` | Individual (node) |
| 0 | `@F...@` | Family |
| 0 | `@P...@` / `_PAIR` | Pair label record (shared label between two people) |
| 1 | `NAME`, `SEX`, `BIRT`, `DEAT`, `OCCU`, `FAMC`, `FAMS`, `NOTE`, `QUOT`, `EVEN` | Individual fields |
| 1 | `ASSO personId` | Association link from current individual to personId |
| 2 | `RELA` | Role of the association (from source's POV) |
| 2 | `_LABL` | Custom association label |
| 2 | `FROM` / `TO` | **New explicit directional labels** (added in this session) |
| 1 | `HUSB` / `WIFE` / `CHIL` | Family members |
| 1 | `FROM` / `TO` / `BETW` / `_BETWEEN` | **New pair-record fields** (added in this session) |

Parse results feed `buildGraphData` (`graph.js:3832`), which produces `nodes` and `links`. Each link has: `source`, `target`, `relation`, `type` (`family` or `association`), plus optional `from`, `to`, `label`, `between`, `notes`, `citations`.

## 4. Relationship labels — between / from / to

When displaying a relationship (graph edge labels, hover tooltip, relationship modal dialog), the code prefers the explicit data model:

- **`between`**: shared label, e.g. "X and Y are married" → rendered once as a pair phrase
- **`from`**: source's role toward target, e.g. "X is husband of Y"
- **`to`**: target's role toward source, e.g. "Y is wife of X"

Functions:
- `formatLinkRelationPhrases` / `formatLinkRelationPhrasesHtml` (`graph.js:7883`) — emit all three when present; fall back to legacy pair-label / directed-relation behavior otherwise
- `chapterPairLabel` (`graph.js:4433`) — merges `pairLabel`, `label`, and `between` into the graph edge label
- `directedChapterRoles` / `associationPairIsDirected` (`graph.js:4292`, `graph.js:7784`) — legacy path: splits `"X et Y"` (French "and") into two directed roles when relations differ and aren't gender variants

**Lesson**: don't parse natural-language strings (`"ami et amie"`) to infer directionality. Store `from`/`to`/`between` explicitly in the data. Legacy French `"et"` splitting is fragile and language-specific.

## 5. Family nucleus ("noyau familliale")

Double-clicking a node or clicking "noyau familliale" shows the character's immediate family: spouse, parents, children, siblings.

Key functions:
- `familyNucleusIds` (`graph.js:6044`) — collects ego + neighbor IDs from Parent/Spouse/Sibling links
- `makeNucleusLinkKeep` (`graph.js:6067`) — keeps only edges among those IDs
- `activateFamilyNucleus` (`graph.js:8914`) — sets `focusScope = "nucleus"` and re-renders

**Bug fixed in this session**: `Spouse` links were excluded from both functions, so husbands/wives never appeared in the nucleus. Always include `Spouse` for `kind === "all"`.

### Family depth (Filters panel)

`public/kinship.js` (no DOM, tested by `tests/kinship.test.js`) answers who is related to whom and through whom. `kinSelection()` in `graph.js` applies the panel's settings to the selected person.

- A step is a parent, child or sibling. Husbands and wives count only with "Count marriages too".
- Steps are counted in `familyTree`: everyone known **at the chapter being viewed**, never later people. Results are limited to the people of the current view.
- Someone outside the view who links two relatives is drawn dashed (`node.kinBridge`). `syncDrawnPeople()` redraws when the selection needs other people.
- Depth 1 is the person's own links, as a plain click shows. With nobody selected the setting changes nothing.
- A click (mouse) or long press (touch) also calls `showFamilyCore()`: parents, siblings, spouses and children join the graph through `familyGuests` and stay until `setFamilyTree()` runs again (filter, chapter or book change). It waits `NODE_CLICK_DELAY_MS`, so a double-click still isolates the nucleus.

## 6. Chapter-scoped reading (spoiler prevention)

The companion is chapter-scoped by design:

- Each chapter has its own `.ged` snapshot (cumulative up to that chapter). The KOReader plugin sends the current snapshot on reading-position changes via `POST /api/live/sync`.
- `applyChapterHorizon` (`graph.js:10125`) sets `lastHorizonBook`/`lastHorizonChapter`.
- `isSidecarGateVisible` (`graph.js:9815`) hides any person whose `visibleFrom` gate is after the current chapter.
- `getFilteredGraphData` (`graph.js:2465`) drops links whose endpoints are filtered out.

**Consequence**: going back to chapter 1 hides chapter-10 characters and marriages. Scope can be overridden via the filter UI:
- `chapter` (default) — current chapter only
- `volume` — cumulative up to current chapter
- `series` — everything (spoiler mode)

## 7. Server API surface

| Endpoint | Method | Purpose |
|----------|--------|---------|
| `POST /api/live/sync` | POST | Receive `.ged` + sidecar from plugin; store per-series state |
| `GET /api/live/state` | GET | Read latest live state |
| `GET /api/live/file` | GET | Serve a series' `.ged` / `.xray.json` |
| `GET /ged` | GET | List static `.ged` files under `public/ged` |
| `GET /ged/*` | GET | Serve a static `.ged` file |
| `GET /api/koreader/status\|files\|file` | GET | ADB tablet discovery and file transfer for KOReader import |
| `GET /api/app/version` | GET | Asset version hash |

The server requires a bearer token (`COMPANION_TOKEN` or query `?token=`) for live endpoints. Static `/ged` endpoints are unauthenticated.

## 8. Docker deployment

Two services: `companion` (Node) and `https` (Caddy). See `docs/docker-deploy.md`.

Key commands:
```bash
cd xray-companion
docker compose build        # rebuild images after code changes
docker compose up -d        # start/recreate containers
docker compose logs -f companion
docker compose down
```

The `public/` directory is copied into the image at build time, so frontend edits require `docker compose build` to take effect. The `data/` volume persists `companion.json` and live state.

## 9. Development workflow

No test runner, no linter, no typecheck are configured. Verification is manual:
- `node --check public/graph.js` — syntax check
- Open `http://localhost:3010` (or the mapped host port) and interact with the graph
- Reload after every change (no hot reload)

Before declaring a feature done:
1. Confirm `node --check public/graph.js` passes
2. Test the relationship modal (click an edge)
3. Test family nucleus (double-click a node)
4. Test chapter scope switching
5. Rebuild Docker and confirm the live site reflects changes

## 10. Common pitfalls

- **Frontend edits need a Docker rebuild** — `public/` is baked into the image, not live-mounted. The exception is `public/ged/`, which is mounted: library files change without a rebuild, and website edits are written to them.
- **`allLinks` vs `allNodes`** — `allLinks` is the raw full set; `drawableLinks` is the filtered/deduplicated set used for rendering. Always filter through `isLinkInDepth` / `focusedLinkKeep` before drawing.
- **`barePersonId` / `bareGedId`** — strip `@` from IDs before comparing; GEDCOM IDs include `@` but DOM keys don't.
- **French-specific legacy code** — `splitChapterRolePair` splits on `" et "` and `chapterRolesDiffer` treats trailing `"e"` as a gender variant. Prefer the explicit `from`/`to`/`between` model for new data.
- **Nucleus excludes ASSO** — family nucleus only uses `Parent`/`Spouse`/`Sibling` (family type), never `association` links.
- **Chapter view merges pair links** — multiple links between the same pair are collapsed into one edge with one label (`chapterVisibleEdges`, `graph.js:4530`).
