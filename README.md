# Vinxa Desktop — "Every call, every app, one transcript."

A lightweight, privacy-first Windows desktop app that sits in the system tray, captures **microphone (`You`) + system audio (`Remote`)** from any meeting app (Zoom, Microsoft Teams, Google Meet, Discord, or browser calls) with zero per-call setup, streams **live captions in an always-on-top floating overlay**, and seamlessly switches to **100% offline local transcription** when Wi-Fi is off.

---

## 1. Problem, Persona & Product Scope

- **Target Persona:** Independent consultants and fast-moving teams jumping across client calls on different platforms (Zoom, Teams, Meet) every day.
- **Core Pain:** Cloud meeting bots are intrusive, fail offline, and leave transcripts siloed per platform without tracking what actually changed from week to week.
- **Non-Goals (Intentional Scope Guardrails):**
  - No meeting bots joining calls.
  - No local 7B+ LLM inference on CPU (prevents freezing modest laptops during live video calls).
  - No macOS/Linux builds in v1 (focused on rock-solid Windows 10/11 execution).

---

## 2. Hackathon Requirements & Rubric Coverage

| Requirement / Rubric Area | Status | Implementation in Vinxa Desktop |
| :--- | :--- | :--- |
| **Capture mic + system audio together** | Implemented | Dual-stream capture via [`electron-audio-loopback`](https://github.com/alectrocute/electron-audio-loopback) (Windows WASAPI) + `getUserMedia` — zero virtual audio drivers required |
| **Works regardless of meeting app** | Implemented | Captures OS-level playback + mic; works across Zoom, Teams, Meet, Webex, or phone-on-speaker |
| **Floating live-transcript overlay** | Implemented | Always-on-top translucent Electron HUD (`OverlayView`) with compact/expanded modes |
| **Global hotkeys** | Implemented | `Ctrl+Shift+R` (Start/Stop), `Ctrl+Shift+P` (Pause/Resume), `Ctrl+Shift+O` (Toggle Overlay) |
| **Local library with instant search** | Implemented | Built-in `node:sqlite` (`WAL` mode) with `FTS5` full-text search & highlighted snippets |
| **Offline mode (Wi-Fi switched off)** | Implemented | Automatic fallback to local CPU inference (`Sherpa-ONNX` / `whisper.cpp`) with zero dropped audio |
| **Auto-detect meeting start** *(Stretch)* | Implemented | Polls active Windows titles every 5s for Zoom/Meet/Teams and triggers a native prompt |
| **CRM API connector** *(Stretch)* | Implemented | Extracts decisions/action items and POSTs structured JSON to any configured CRM webhook |
| **Privacy & Trust** *(10% Rubric)* | Implemented | Visible `REC • Local Only` pill, one-click `Copy Consent Notice`, one-click `Delete Session & Audio` |

---

## 3. System Architecture

```mermaid
flowchart LR
    A[Mic Stream: You] --> C[16 kHz Mono PCM + RMS Gate]
    B[WASAPI Loopback: Remote] --> C
    C --> D[Record-First WAV Safety Buffer]
    C --> E{Network & Mode Router}
    E -->|Online| F[Gnani Prisma v3 WebSocket]
    E -->|Wi-Fi Off Fallback| G[Local Sherpa-ONNX / whisper.cpp]
    F --> H[Transcript Queue]
    G --> H
    H --> I[Floating Overlay HUD]
    H -->|Final Segments| J[(Local node:sqlite FTS5)]
    J --> K[Library Search & .md Export]
    J --> L[Adaption Labs: Decisions & Cadence Diff]
    L --> M[CRM Webhook Connector]
```

### Key Architectural Decisions & Research
After analyzing open-source desktop notetakers like [FrigadeHQ/yogurt](https://github.com/frigadehq/yogurt) and [Zackriya-Solutions/meetily](https://github.com/Zackriya-Solutions/meetily), we adopted their strongest reliability patterns while eliminating heavy C++/Rust build friction:

1. **Record-First WAV Safety Net:** Every audio chunk is appended to `mic.wav` and `system.wav` under `%APPDATA%/vinxa-desktop/sessions/<id>/` *before* transcription. Even if CPU spikes or Wi-Fi drops, zero audio is ever lost.
2. **Deterministic Speaker Labels (`You` vs. `Remote`):** Keeping mic and loopback as separate streams labels speakers accurately with zero ML diarization lag during live calls.
3. **Hybrid STT (Indian Accents + Offline Resilience):** Online mode streams 16 kHz PCM frames to [Gnani Prisma v3](https://docs.gnani.ai/api/STT/quickstart) (`indic-auto`) for low-latency Indian English and code-mixed speech; disconnecting Wi-Fi triggers an instant fallback to local CPU transcription.
4. **Zero-Compiler SQLite (`node:sqlite`):** Uses Electron's built-in `node:sqlite` with `FTS5` virtual tables and cascade triggers—no Visual Studio C++ Build Tools or native ABI rebuilds needed on Windows.
5. **Cloud Decision Extraction (`Adaption Labs`):** Offloads post-call summary, decision extraction, and week-over-week Cadence Diff to [Adaption Labs](https://docs.adaptionlabs.ai/inference-stacks/models/) when online, with deterministic offline keyword extraction as fallback.

---

## 4. Privacy, Consent & Data Handling

- **No Hidden Recording:** Both the system tray icon and the always-on-top overlay display an active **`REC • Local Only`** (or **`REC • Cloud Stream`**) indicator while capturing.
- **One-Click Consent Notice:** Clicking **Copy Consent Notice** copies a ready-to-paste message (*"Hey everyone—I'm running local-only live transcription on my laptop for my notes (no cloud bots joining). Let me know if you'd like me to pause."*) to the clipboard.
- **Local-First Storage:** Transcripts (`vinxa.db`) and recordings (`mic.wav`, `system.wav`) stay on-device in `%APPDATA%/vinxa-desktop/`.
- **Permanent Purge:** Clicking **Delete Session & Audio** deletes the SQLite session row (cascading to `segments` and `segments_fts`) and permanently removes the raw `.wav` folder from disk.

---

## 5. Quick Start (Windows 10 / 11)

### Prerequisites
- **Node.js 20+** and **npm**
- Windows 10 (2004+) or Windows 11

### Installation & Setup
1. **Clone and install dependencies:**
   ```bash
   git clone <your-repo-url>
   cd vinxa-desktop
   npm install
   ```
2. **Add offline model binaries** (gitignored to keep the repo lightweight):
   - Download `whisper-bin-x64.zip` from [ggml-org/whisper.cpp Releases](https://www.google.com/search?q=https%3A%2F%2Fgithub.com%2Fggml-org%2Fwhisper.cpp%2Freleases) and place `whisper-server.exe` + its `.dll` files in `resources/bin/`.
   - Download `ggml-base.en.bin` (and optionally `ggml-tiny.en.bin` for fast fallback) from [ggerganov/whisper.cpp](https://www.google.com/search?q=https%3A%2F%2Fhuggingface.co%2Fggerganov%2Fwhisper.cpp%2Ftree%2Fmain) into `resources/bin/`.
   - *(If using Sherpa-ONNX streaming)*: Place the English streaming Zipformer ONNX model files in `resources/models/`.
3. **Configure optional API keys (`.env`):**
   ```env
   GNANI_API_KEY=your_gnani_key_optional
   ADAPTION_API_KEY=your_adaption_key_optional
   ```
   *(The app runs 100% offline with zero keys configured.)*

### Running & Building
- **Development mode:**
  ```bash
  npm run dev
  ```
- **Fast UI/DB dev mode (mock live captions without loading models):**
  ```bash
  set MOCK_ASR=1 && npm run dev
  ```
- **Package Windows `.exe`:**
  ```bash
  npm run build
  npx electron-builder --win --dir
  ```

### Global Hotkeys
| Shortcut | Action |
| :--- | :--- |
| `Ctrl + Shift + R` | Start / Stop recording |
| `Ctrl + Shift + P` | Pause / Resume recording |
| `Ctrl + Shift + O` | Show / Hide floating overlay |

---

## 6. 3-Month Vision: Cadence & Course-Correction Engine

Beyond single-call transcription, Vinxa Desktop is designed to solve **recurring meeting drift** (weekly client syncs, team standups, and project reviews):
- **Phase 1 (Built Today):** Reliable offline-first capture, floating HUD, `FTS5` search, `.md` export, CRM webhook push, and post-call decision extraction.
- **Phase 2 (Cadence Delta Diff):** Group sessions under a **Project Tag** and automatically surface *"What Changed Since Last Week"* (scope pivots, dropped tasks, updated owners).
- **Phase 3 (Confidentiality-Gated Task Router):** An agent that drafts role-specific action items from meeting pivots into Jira/Linear/CRM—while holding sensitive topics (comp, HR, private feedback) behind **host approval** before syncing.

---

## 7. Open-Source Attributions

- System audio loopback: [`alectrocute/electron-audio-loopback`](https://github.com/alectrocute/electron-audio-loopback) (MIT)
- Local speech engines: [ggml-org/whisper.cpp](https://www.google.com/search?q=https%3A%2F%2Fgithub.com%2Fggml-org%2Fwhisper.cpp) (MIT) & [`k2-fsa/sherpa-onnx`](https://github.com/k2-fsa/sherpa-onnx) (Apache-2.0)
- Architectural inspiration: [`FrigadeHQ/yogurt`](https://github.com/frigadehq/yogurt) (MIT) & [`Zackriya-Solutions/meetily`](https://github.com/Zackriya-Solutions/meetily) (MIT)
