# Daily Snap v3.0

Local-first personal work log and Todo manager.

## Start
1. Extract this folder.
2. Run `start.bat` (Python is only used to serve the static page).
3. Open `http://localhost:8000` in Chrome or Edge.
4. In Settings, choose the Daily Snap data folder. The app manages `settings.json` and `snaps.json` in that folder.

## Data files
- `settings.json`: version 3 global Topics and Tags.
- `snaps.json`: version 3 Snap records and Todo records.

The app does not upload data. It uses the browser File System Access API to read and write the selected local folder.

## Existing v2 data
If the selected folder contains `daily-snap.json` and does not contain either v3 data file, the app asks whether to create the two v3 files from that v2 file. The original `daily-snap.json` is kept unchanged.
You can also import a v2 JSON backup from Settings. Import replaces the currently linked v3 data after confirmation.

## Todo
- One Todo can have multiple Tags.
- Pending items are sorted by creation time, oldest first.
- Completed items are retained in a collapsible section.
- Created, updated, and completed timestamps are recorded. There is no due date.
