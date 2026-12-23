# Daily Snap v3.0

Local-first personal work log with Todo-type Topics.

## Start
1. Extract this folder.
2. Run `start.bat` (Python is only used to serve the static page).
3. Open `http://localhost:8000` in Chrome or Edge.
4. In Settings, choose the Daily Snap data folder. The app manages `settings.json` and `snaps.json` in that folder.

## Data files
- `settings.json`: version 3 global Topics, Tags, and `todoTopics` (Topics flagged as Todo type).
- `snaps.json`: version 3 Snap records. Each record has a `completedAt` field (ISO time or null), used only for Todo-type Topics. The legacy `todos` array is always written as `[]`.

The app does not upload data. It uses the browser File System Access API to read and write the selected local folder.

## Existing v2 data
If the selected folder contains `daily-snap.json` and does not contain either v3 data file, the app asks whether to create the two v3 files from that v2 file. The original `daily-snap.json` is kept unchanged.
You can also import a v2 JSON backup from Settings. Import replaces the currently linked v3 data after confirmation.

## Todo
- In Settings > Topics, tick "Todo" on any Topic (multiple allowed). Snaps with those Topics become checkable items.
- They appear only in the Todo block below Today's Activity on the Dashboard (not in Today's Activity); History still lists them.
- Unfinished items always show regardless of date. Completed items stay in the block with strikethrough and can be unchecked.
- Unflagging a Topic, deleting it, or changing a Snap to a non-Todo Topic clears its completion state.
- Migration: legacy standalone Todos are converted into Snaps with Topic "Todo" (created or reused and flagged as Todo type) when the data is loaded or a backup is imported, after confirmation.
