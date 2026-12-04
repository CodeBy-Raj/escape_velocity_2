# Vinxa Desktop — Privacy & Consent Note

Vinxa is designed so meeting participants are informed and recordings stay under your local control.

## How Participants Know
- **Visible HUD Pill:** The floating overlay clearly displays `REC • Local Only` (or `Hybrid` when Deepgram cloud mode is active).
- **System Tray Indicator:** The Windows tray menu reflects active recording state (`Start Recording` / `Stop Recording`) and lets you stop at any time.
- **One-Click Consent Notice:** Clicking **Copy Consent Notice** on the floating overlay copies a ready-to-paste notice for your Zoom, Teams, or Google Meet chat:
  > *"Hey everyone—I'm running local-only live transcription on my laptop for my notes (no cloud bots joining). Let me know if you'd like me to pause."*

## Where Data Lives
All recordings, transcripts, and preferences are stored locally on your Windows machine under `%APPDATA%/vinxa-desktop/`:
- `vinxa.db` — `node:sqlite` database containing session metadata, notes, and finalized transcript segments (indexed with FTS5).
- `sessions/<session-id>/mic.wav` and `system.wav` — raw 16 kHz mono WAV audio files.
- `settings.json` — local app preferences (mode, optional Deepgram API key, CRM webhook URL, auto-detect toggle).

## Cloud vs. Local Processing
- **Offline Only (Sherpa-ONNX):** 100% of audio processing and transcription runs locally on your CPU. No audio leaves your device.
- **Hybrid (Deepgram + Offline Fallback):** Live audio is streamed over WebSocket to Deepgram when online, and automatically falls back to local Sherpa-ONNX if Deepgram is unreachable.
- **CRM Sync:** Only triggered explicitly when you click **Send Decisions to CRM** (sending session metadata, extracted decision bullets, and notes to your configured webhook).

## Permanent Deletion
Clicking **Delete Session & Audio** in the Library dashboard (and confirming) permanently purges:
1. The session row and all associated transcript/FTS5 rows in `vinxa.db`.
2. The entire `sessions/<session-id>/` directory containing `mic.wav` and `system.wav`.

