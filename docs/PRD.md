# Vinxa Desktop — One-Page PRD

## Persona & Moment
Aarav, an independent tech consultant jumping between client Zoom, Teams, and Google Meet calls who needs searchable decisions without inviting awkward meeting bots.

## Problem
Cloud meeting bots join calls as visible third-party participants, raise client privacy concerns, and fail completely when Wi-Fi drops or a client requires strict local-only handling. Consultants still need live captions, speaker-separated transcripts (`You` vs. `Remote`), and quick post-call decision capture.

## Must-Haves
- **Dual Audio Capture:** Simultaneous microphone (`You`) and Windows system-audio loopback (`Remote`) via `AudioWorklet` at 16 kHz mono Int16 PCM, with independent `.wav` disk persistence.
- **Floating Always-On-Top Overlay:** Live speaker-tagged captions, interim updates, mic/system level meters, elapsed timer, collapse/expand, and one-click consent notice copy.
- **Global Hotkeys:** `Ctrl+Shift+R` (Start/Stop recording), `Ctrl+Shift+P` (Pause/Resume), `Ctrl+Shift+O` (Toggle overlay).
- **Offline Streaming & Fallback:** Local Sherpa-ONNX streaming Zipformer (`sherpa-onnx-node`) as the privacy-first default, plus optional Deepgram Live cloud mode with automatic per-speaker fallback to local Sherpa if connectivity drops.
- **Library & FTS5 Search:** Local `node:sqlite` + FTS5 full-text search across past meetings, editable notes, offline decision/action-item extraction, Markdown export, CRM webhook sync, and Windows meeting auto-detection.

## Non-Goals
- No local 7B LLM summaries.
- No macOS or Linux builds (Windows 10/11 desktop focus).
- No calendar OAuth integrations.
- No ML-based speaker diarization (speaker separation is cleanly handled by mic vs. system loopback streams).

## Success Measures
- **< 1s** live caption latency in offline Sherpa-ONNX mode.
- **0** dropped audio frames when Wi-Fi disconnects mid-call (raw `.wav` capture and local Sherpa fallback continue uninterrupted).
- **< 100ms** FTS5 full-text search response across saved meeting transcripts.

