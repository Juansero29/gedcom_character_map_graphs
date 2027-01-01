# Edit Mode Implementation Plan

*An older plan, kept for its history. How the site works today: [architecture-companion-app.md](architecture-companion-app.md).*

## Scope
Add in-companion editing of full character details and relationships from the character sheet.

## Architecture

### 1. Edit UI
- Edit toggle button in character sheet header
- Form inputs for all sections: identity, aliases, quotes, events, notes/traits, first mention, visible_from, relationships
- Save / Cancel buttons with validation

### 2. Data Model Mutations
- updatePerson, addPerson, deletePerson (cascade-delete links)
- updateLink, addLink, deleteLink
- dirty flag tracking

### 3. Serialization & Sync
- On save: serializeToGedcom + serializeToSidecar, POST /api/live/sync (snapshot mode)

### 4. Conflict Resolution
- Compare local vs server revision on load and save
- Prompt on conflict

### 5. Undo/Redo + Multi-tab Detection

## Implementation Order
1. Edit button + identity fields
2. All person fields
3. Relationship editing
4. Save/Cancel with serialization
5. Cascade-delete
6. Sync to server
7. Conflict resolution
8. Undo/redo
9. Multi-tab detection
