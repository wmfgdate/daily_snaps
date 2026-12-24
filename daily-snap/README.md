# Daily Snap v3.0

Local-first personal work log with a checkable Todo Topic.

## Start
1. Extract this folder.
2. Run `start.bat` (Python is only used to serve the static page).
3. Open `http://localhost:8000` in Chrome or Edge.
4. In Settings, choose the Daily Snap data folder. The app manages `settings.json` and `snaps.json` in that folder.

## Data files
- `settings.json`: version 3 global Topics and Tags. A legacy `todoTopics` field is accepted only if it contains just the `Todo` Topic, and is dropped on the next save.
- `snaps.json`: version 3 Snap records. Each record has a `completedAt` field (ISO time or null), used only for the `Todo` Topic. The legacy `todos` array is always written as `[]`.

The app does not upload data. It uses the browser File System Access API to read and write the selected local folder.

## Existing v2 data
If the selected folder contains `daily-snap.json` and does not contain either v3 data file, the app asks whether to create the two v3 files from that v2 file. The original `daily-snap.json` is kept unchanged.
You can also import a v2 JSON backup from Settings. Import replaces the currently linked v3 data after confirmation.

## Todo
- Only the Topic named `Todo` (case-insensitive) makes Snaps checkable. Add it in Settings > Topics; it is reserved and cannot be renamed or deleted, and no other Topic can be renamed to it.
- Todo Snaps appear only in the Todo block below Today's Activity on the Dashboard (not in Today's Activity); History still lists them.
- Unfinished items always show regardless of date. Completed items stay in the block with strikethrough and can be unchecked.
- Changing a Snap to a non-Todo Topic clears its completion state.
- If `settings.json` has a `todoTopics` entry other than `Todo`, loading fails with an error.
- Migration: legacy standalone Todos are converted into Snaps with Topic "Todo" (created or reused) when the data is loaded or a backup is imported, after confirmation.

## History
- With no filter active, clicking a calendar date lists that day's Snaps.
- With any filter active (keyword, date range, Topic, Tags), the results list shows all matching Snaps, and the calendar's green dot appears only on dates that have a matching Snap.
- While filters are active, clicking a calendar date narrows the results to that day's matching Snaps (for example, Tag = SPIP and 12/15 shows only the SPIP Snaps from 12/15). Click the same date again to remove the single-day limit.
- The Today button clears all filters, the picked date, and the picked week.
- The calendar has a Week column on the left (labelled `W52`, etc.). Click a week button to list that week's (Sunday to Saturday) Snaps, combined with any active filters. Click it again, or click a date, to clear the week.
