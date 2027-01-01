# Plan: Companion website editing + bidirectional sync

*An older plan, kept for its history. How the site works today: [architecture-companion-app.md](architecture-companion-app.md).*

## 1. Overview

Add the ability to edit characters and relationships directly from the xray-companion website, sync those edits back to the KOReader plugin, and handle conflicts when both sides have divergent changes.

## 2. Current architecture (summary)

```
KOReader plugin ──push .ged + sidecar──► Companion server ──poll──► Browser
                                              (data/live/{slug}/)
```

- The companion is **read-only**: it displays whatever the plugin pushes.
- Sync is **unidirectional** (plugin → companion).
- No editing, no versioning, no conflict detection.

## 3. Target architecture

```
KOReader plugin ◄──pull / push .ged──► Companion server ◄──edit──► Browser
     (edits)                              (data/live/{slug}/)       (edits)
```

- The companion becomes **editable**: users can edit characters, relationships, and delete entities.
- Changes are serialized to `.ged` + sidecar and stored on the server.
- The companion can **push** updated `.ged` to the KOReader plugin (via ADB or a pull endpoint).
- **Conflict detection**: if both the plugin and companion have unmerged changes, the user is prompted to choose one version or the other, without any field by field detail. No field-by-field merge. The modal shows just version numbers and timestamps, with two buttons: "Keep companion" or "Keep plugin". Pick one entirely.

### 3.1 Architectural decision: GEDCOM stays primary, in-memory model is the editing source of truth

**Decision:** Keep GEDCOM as the primary storage format. The in-memory graph model (`nodes`, `links`, `families`, `associations`) is the **editing source of truth**. GEDCOM and the sidecar are **wire formats** that the companion serializes to and from.

**Why not JSON-only:**
- The KOReader plugin already generates GEDCOM (610-line serializer in `xray_gedcom.lua`). Switching to JSON would require rewriting the plugin's generator.
- GEDCOM is a standard — other genealogy tools (Gramps, Ancestry, etc.) can read `.ged` files. JSON would lock users into the companion ecosystem.
- Existing `.ged` files keep working with zero migration.

**What this means:**
- The editing UI manipulates the in-memory model (add/edit/delete nodes and links).
- On save, the companion serializes the in-memory model to **both** `.ged` (via `serializeToGedcom`) and `.xray.json` sidecar (via `serializeToSidecar`).
- Both wire formats are produced from the same in-memory edits.
- The `serializeToGedcom` function is a one-time port of the Lua serializer's logic — not a rewrite of the architecture.

```
GEDCOM ──parse──► in-memory model ◄──edit── UI
Sidecar ──parse──► (same model)          │
                                              │
                                              ▼
                                         serializeToGedcom()
                                         serializeToSidecar()
                                              │
                                              ▼
                                         POST /api/live/edit
```

## 4. Data model changes

### 4.1 Versioning

Add a `version` field to the live state (`data/live/{slug}/state.json`):

```json
{
  "revision": 42,
  "version": 7,
  "version_source": "companion",  // "plugin" | "companion"
  "version_at": "2026-12-29T12:00:00Z",
  "content_hash": "sha256:..."
}
```

- `revision`: incremented on every content change (existing behavior).
- `version`: incremented when the companion makes an edit.
- `version_source`: who made the last edit.
- `content_hash`: SHA-256 of the `.ged` + sidecar text, used for conflict detection.

### 4.2 Conflict detection

A conflict occurs when:
- The companion has unpushed edits (local `version` > `version_synced`).
- The plugin pushes a new snapshot with a different `content_hash` than the last synced version.

Resolution: present a modal with three options:
1. **Keep companion version** — discard plugin's changes, push companion's.
2. **Keep plugin version** — discard companion's edits, accept plugin's.
3. **Merge** (advanced, future, not for this version but keep in mind this will come in the future) — show diff, let user resolve field-by-field.

## 5. Implementation phases

### Phase 1 — In-browser editing (no sync back)

**Goal:** Users can edit characters and relationships from the companion website. Changes persist in-memory but are not synced back to the server or plugin.

**Tasks:**
1. Add an edit mode toggle (button in character sheet and relationship modal).
2. Character sheet: editable fields for name, sex, birth/death dates, occupation, notes, quotes.
3. Relationship modal: editable from/to/between labels, add/remove links between two characters.
4. Cascade delete: when deleting a person, remove all links involving them from `allLinks` and `importedFullLinks`.
5. Re-serialize graph to GEDCOM text in-memory (new function `serializeToGedcom(nodes, links)`).
6. Re-serialize sidecar to JSON (new function `serializeToSidecar(nodes, links)`).
7. Undo/redo: simple undo stack (max 50 operations) supporting field edits, link add/remove, and delete. Keyboard shortcuts: Ctrl+Z (undo), Ctrl+Shift+Z (redo).
8. Validation: required fields (name, sex), date sanity (birth before death), no duplicate names, no self-referential links.
9. Show "unsaved changes" indicator.
10. Multi-tab detection: when entering edit mode, set a lock in `localStorage` with a TTL. If another tab already holds the lock, show "editing in another tab" warning and disable edit mode. Lock is released on save or tab close (`beforeunload`).

**Key files:**
- `public/graph.js` — new edit handlers, `serializeToGedcom`, `serializeToSidecar`, undo stack, validation
- `public/index.html` — edit mode UI

**Effort:** Large. The GEDCOM serializer is the biggest piece.

### Phase 2 — Server-side edit persistence

**Goal:** Edits persist on the server and survive page reloads.

**Tasks:**
1. New endpoint: `POST /api/live/edit` — accepts `{ series, gedcomText, sidecarText, version }`. Writes `.ged` + sidecar, increments `version`, sets `version_source = "companion"`.
2. New endpoint: `GET /api/live/edit/status` — returns `{ has_unsynced_edits, version, version_synced }`.
3. Browser: on edit, debounced auto-save to `POST /api/live/edit` (every 30s or on explicit "Save").
4. Browser: on load, check if server has newer companion edits; if so, load them.

**Key files:**
- `server.js` — new endpoints
- `public/graph.js` — auto-save logic

### Phase 3 — Push to KOReader plugin

**Goal:** The companion can send its updated `.ged` back to the KOReader device.

**Approach A (plugin pulls):**
- Add `GET /api/live/sync/updated` endpoint that returns the latest `.ged` + `version` + `content_hash`.
- Plugin periodically polls this endpoint (e.g., every 60s or on manual "pull" button).
- Plugin compares `content_hash` with its local file; if different, downloads and replaces.

**Approach B (companion pushes via ADB):**
- Reuse existing ADB helpers to write the `.ged` file back to the tablet's KOReader directory.
- Triggered by "Push to device" button in companion.

**Recommendation:** Approach A is more robust (works over network, not just USB). Approach B as fallback for offline tablets.

**Tasks:**
1. Implement `GET /api/live/sync/updated` with `content_hash` in response.
2. Plugin: add periodic poll + manual "Pull updates" button.
3. Companion: add "Push to device" button (ADB) as fallback.

### Phase 4 — Conflict resolution

**Goal:** When both sides have divergent changes, prompt the user.

**Detection:**
- Plugin pushes new snapshot → server checks `content_hash`. If it differs from the companion's last known hash AND the companion has unpushed edits → mark `conflict = true`.
- Companion polls `/api/live/state` → sees `conflict = true` → shows conflict modal.

**Resolution UI (modal):**
```
┌─────────────────────────────────────────┐
│  Conflict: both sides have changes      │
│                                         │
│  Companion: v7, edited 2026-12-29 12:00 │
│  Plugin:    v6, synced 2026-12-29 11:55│
│                                         │
│  [Keep companion] [Keep plugin]         │
└─────────────────────────────────────────┘
```

- "Keep companion": pushes companion's version, overwrites plugin's. Plugin pulls on next sync.
- "Keep plugin": accepts plugin's version, discards companion's edits. Companion reloads from plugin.
- **No field-by-field merge.** The user picks one side entirely. If they want both, they must manually re-apply edits after choosing.

**Note:** No detailed diff view. Just version numbers and timestamps so the user can make an informed choice.

**Tasks:**
1. Server: add `conflict` flag to state, set on divergent push.
2. Server: add `POST /api/live/resolve` with `{ resolution: "companion" | "plugin" }`.
3. Browser: conflict modal UI, diff view (future).
4. Plugin: handle "keep companion" by pulling from companion.

## 6. Serialization (GEDCOM + sidecar)

Two serializers, both producing wire-format output from the in-memory model.

### 6.1 `serializeToGedcom(nodes, links)`

Mirrors the Lua serializer (`xray_gedcom.lua`) field order and tag structure. Must produce byte-identical output for unchanged data (so `content_hash` comparison works for conflict detection).

**Complete field mapping:**

| In-memory field | GEDCOM tag | Notes |
|---|---|---|
| `node.name` | `1 NAME` | Formatted as `First /Last/` |
| `node.nicknames` | `2 NICK` | One per alias |
| `node.sex` | `1 SEX` | M or F |
| `node.birth.date` | `1 BIRT` / `2 DATE` | |
| `node.birth.place` | `1 BIRT` / `2 PLAC` | |
| `node.death.date` | `1 DEAT` / `2 DATE` | |
| `node.death.place` | `1 DEAT` / `2 PLAC` | |
| `node.occupation` | `1 OCCU` | Falls back to role |
| `node.firstMentions` | `1 QUOT` + `2 TYPE` | First mention type |
| `node.notes` | `1 NOTE` | Multiline via CONT |
| `node.quotes` | `1 QUOT` | |
| `node.events` | `1 EVEN` / `2 TYPE/DATE/PLAC/NOTE/QUOT` | |
| `link.relation` | `1 ASSO` / `2 RELA` | |
| `link.from` | `2 FROM` | |
| `link.to` | `2 TO` | |
| `link.between` | `2 BETW` | |
| `link.label` | `2 _LABL` | |
| `link.notes` | `2 NOTE` | |
| `link.citations` | `2 QUOT` | |
| `families.husb/wife/children` | `0 @F...@ FAM` | HUSB/WIFE/CHIL |
| `pairLabels` | `0 @P...@ _PAIR` | FROM/TO/BETW/LABL |

**Round-trip test:** Parse a `.ged` → serialize → parse again → compare every field. If any field is lost, the serializer has a bug.

### 6.2 `serializeToSidecar(nodes, links)`

Produces the `.xray.json` sidecar. Simpler than GEDCOM (just JSON). Fields include opinions, traits, decisive actions, chapter friezes, moments, dated chronology, and place data.

**Implementation:** Traverse the in-memory model and build the sidecar JSON object. The existing sidecar schema (from `normalizeSidecarPayload`) defines the structure.

**Note:** Sidecar editing is in scope for Phase 1. The richer fields (opinions, traits, decisive actions) are edited from the same UI as the GEDCOM fields.

## 7. Cascade delete

When deleting a person:
1. Remove the node from `allNodes` / `importedFullNodes`.
2. Remove all links involving that person from `allLinks` / `importedFullLinks`.
3. Remove the person from any family records (HUSB/WIFE/CHIL).
4. Re-serialize and sync.

Implementation: `deletePerson(personId)` function that:
- Filters `allNodes` to exclude the person.
- Filters `allLinks` to exclude links where source or target is the person.
- Removes the person from `families` (if family records exist).
- Triggers `rebuildCurrentGraph()` and marks graph as dirty.

## 7.1 Undo / redo

Simple undo stack (max 50 operations) in Phase 1. Each operation records:
- `type`: "field_edit" | "link_add" | "link_remove" | "person_delete" | "person_add"
- `before`: snapshot of affected data before the change
- `after`: snapshot of affected data after the change

Keyboard shortcuts: Ctrl+Z (undo), Ctrl+Shift+Z (redo). Undo/redo buttons in the toolbar.

**Implementation:** `UndoStack` class with `push(op)`, `undo()`, `redo()`, `canUndo()`, `canRedo()`. Each edit operation pushes an entry. Undo reverses the operation (restores `before` state), redo re-applies (`after` state).

## 7.2 Validation rules

Applied on save (not on every keystroke, to avoid interrupting flow):

| Field | Rule |
|-------|------|
| Name | Required, non-empty after trim |
| Sex | Must be "M" or "F" (or empty for unknown) |
| Birth date | If present, must parse as a valid date |
| Death date | If present, must be after birth date |
| ASSO link | Source and target must be different people |
| ASSO relation | Required, non-empty |
| No duplicate names | Two people cannot have the same name + birth year |

Validation errors shown inline (red border + tooltip) and block save until fixed.

## 7.3 Multi-tab detection

When entering edit mode:
1. Set a lock in `localStorage`: `{ key: "cm_edit_lock", value: { tabId, timestamp } }`.
2. If another tab already holds a lock (timestamp < 30s old), show "editing in another tab" warning and disable edit mode.
3. Lock is refreshed every 10s while editing.
4. Lock is released on save, tab close (`beforeunload`), or after 30s of inactivity.

**Implementation:** `EditLock` module with `acquire()`, `release()`, `isLocked()`. Uses `localStorage` + `storage` event listener to detect cross-tab changes.

## 8. UI changes

### Character sheet (`renderPersonProfile`)
- Add "Edit" button that toggles edit mode.
- In edit mode: input fields instead of read-only text.
- "Save" / "Cancel" buttons.
- "Delete person" button with confirmation dialog.

### Relationship modal (`showModalContentForLink`)
- Add "Edit" button for the relationship.
- Editable from/to/between labels.
- "Add relationship" button (creates new ASSO link).
- "Delete relationship" button.

### Global toolbar
- "Sync status" indicator: green (synced), yellow (unsaved), red (conflict).
- "Save" button: pushes to server.
- "Push to device" button: ADB push.

## 9. Effort estimate

| Phase | Effort | Dependencies |
|-------|--------|--------------|
| Phase 1 (in-browser editing) | Large | GEDCOM serializer |
| Phase 2 (server persistence) | Medium | Phase 1 |
| Phase 3 (push to plugin) | Medium | Phase 2 |
| Phase 4 (conflict resolution) | Large | Phase 2, 3 |

## 10. Risks and open questions

1. **GEDCOM round-trip fidelity**: Parsing then re-serializing may lose formatting or ordering. Need round-trip tests. The Lua serializer in `xray_gedcom.lua` is the reference implementation — the JS version must produce byte-identical output for unchanged data.
2. **Sidecar editing**: The sidecar (opinions, traits, decisive actions, chapter friezes) is more complex than GEDCOM. Editing it from the website requires a richer editor. Start with GEDCOM-only editing, add sidecar fields incrementally.
3. **Offline editing**: If the tablet is offline, the companion can still edit, but sync happens when reconnected.
4. **Multi-user**: Not in scope; assume single user (single KOReader device). Multi-tab detection prevents concurrent editing in the same browser.
5. **KOReader plugin changes**: The plugin needs a "pull updates" feature. This requires modifying the Lua plugin code (not in this repo). The pull mechanism: plugin polls `GET /api/live/sync/updated` every 60s or on manual "Pull" button.
6. **Push to device via ADB**: Alternative to pulling. Companion can write `.ged` back to tablet via existing ADB helpers. Costly (file transfer + trigger update). Use as fallback for offline tablets.
7. **Undo stack memory**: Max 50 operations. For large graphs, deep-copying before/after snapshots could use significant memory. Consider diffing instead of full snapshots if memory becomes an issue.

## 11. Recommended starting point

Start with **Phase 1** (in-browser editing) since it's the foundation. The key deliverable is `serializeToGedcom` — once we can round-trip GEDCOM through the browser, everything else builds on it.

Phase 2 (server persistence) can be done incrementally: first just `POST /api/live/edit`, then auto-save, then version checking.

Phase 3 and 4 require KOReader plugin changes, which are in a different repo (`xray.koplugin`). Coordinate with the plugin maintainer.
