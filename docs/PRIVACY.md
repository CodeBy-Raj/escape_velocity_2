# Vinxa Desktop — Privacy & Consent Note

Vinxa is designed so meeting participants are informed and recordings stay under your local control.

## How Participants Know
- **Visible HUD Pill:** The floating overlay clearly displays `REC • Local Only` (or `Hybrid` when Deepgram cloud mode is active).
- **System Tray Indicator:** The Windows tray menu reflects active recording state (`Start Recording` / `Stop Recording`) and lets you stop at any time.
- **One-Click Consent Notice:** Clicking **Copy Consent Notice** on the floating overlay copies a ready-to-paste notice for your Zoom, Teams, or Google Meet chat:
  > *"Hey everyone—I'm running local-only live transcription on my laptop for my notes (no cloud bots joining). Let me know if you'd like me to pause."*

## Where Data Lives & Encryption at Rest
All recordings, transcripts, and preferences are stored locally on your Windows machine under `%APPDATA%/vinxa-desktop/`:
- `vinxa.db` — `node:sqlite` database containing session metadata, notes, summaries, and finalized transcript segments (indexed with FTS5).
- `sessions/<session-id>/mic.pcm.enc` and `system.pcm.enc` — every 100 ms 16 kHz mono Int16 PCM audio chunk is encrypted at rest using **AES-256-GCM** (`node:crypto`) with a local 256-bit key (`audio.key`) protected by Windows DPAPI (`safeStorage`) when available.
- `settings.json` — local app preferences (mode, optional API keys, CRM webhook URL, auto-detect toggle).

## Cloud vs. Local Processing
- **Offline Only (Sherpa-ONNX):** 100% of audio processing and speech recognition runs locally on your CPU using the bundled Zipformer ONNX model. No audio leaves your device.
- **Hybrid (Gnani AI / Deepgram + Offline Fallback):** Live audio streams over encrypted WSS/TLS when online, and automatically falls back to the local Sherpa-ONNX model if connectivity drops.
- **CRM Sync:** Only triggered explicitly when you click **Send Decisions to CRM** (sending session metadata, summary, extracted decision bullets, and notes to your configured webhook).

## Permanent Deletion
Clicking **Delete Session & Audio** in the Library dashboard (and confirming) permanently purges:
1. The session row and all associated transcript/FTS5 rows in `vinxa.db`.
2. The entire `sessions/<session-id>/` directory containing `mic.pcm.enc` and `system.pcm.enc`.

