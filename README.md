# Vinxa Desktop

A Windows desktop meeting companion that captures microphone and system audio, displays live speaker-tagged captions in a floating overlay, and stores searchable transcripts locally—without inviting cloud bots to your calls.

## Features
- **Dual-Stream Capture (`You` & `Remote`):** Captures your microphone (`getUserMedia`) and Windows system audio (`getDisplayMedia` + loopback) off the main thread via `AudioWorklet`, saving 16 kHz mono WAV files.
- **Offline-First Streaming Transcription:** Powered by **Sherpa-ONNX** (`sherpa-onnx-node` streaming Zipformer) with optional **Deepgram Live** hybrid mode and automatic local fallback if Wi-Fi drops.
- **Floating Always-On-Top Overlay:** Live interim and final captions, separate mic/system meters, elapsed timer, collapse/expand, and one-click **Copy Consent Notice**.
- **2-Pane Library Dashboard:** Instant FTS5 full-text search, live-updating transcript feed, auto-saving consultant notes, offline decision/action-item extraction, Markdown (`.md`) export, CRM webhook sync, and full session + `.wav` deletion.
- **Auto-Detect Meetings:** Polls Windows window titles every 5 seconds for `Zoom Meeting`, `Google Meet`, or `Microsoft Teams` and shows a click-to-record notification.

## Global Hotkeys
- `Ctrl+Shift+R` — Start / Stop recording
- `Ctrl+Shift+P` — Pause / Resume recording
- `Ctrl+Shift+O` — Show / Hide floating overlay

## Windows Setup
1. **Prerequisites:** Windows 10/11 and Node.js 20+.
2. **Install dependencies:**
   ```bash
   npm install
   ```
3. **Sherpa-ONNX Streaming Model:**
   Ensure the English streaming Zipformer int8 model files are placed in `resources/models/`:
   - `encoder-epoch-99-avg-1.int8.onnx`
   - `decoder-epoch-99-avg-1.int8.onnx`
   - `joiner-epoch-99-avg-1.int8.onnx`
   - `tokens.txt`

   Model downloads are available from the [Sherpa-ONNX ASR Models](https://github.com/k2-fsa/sherpa-onnx/releases/tag/asr-models) releases (e.g. `sherpa-onnx-streaming-zipformer-en-2023-06-26`). See `resources/models/README.md` for details.
4. **Optional Deepgram Key:**
   Either set `DEEPGRAM_API_KEY` in a root `.env` file or enter it in the **Settings** modal inside the app.
5. **Run in development:**
   ```bash
   npm run dev
   ```
6. **Build & package for Windows:**
   ```bash
   npm run build
   npx electron-builder --win --dir
   ```
   Launch `dist/win-unpacked/Vinxa.exe` to test the packaged app, or run `npm run package` to build the NSIS installer.

## Documentation
- [One-Page PRD](docs/PRD.md)
- [Architecture Diagram](docs/ARCHITECTURE.md)
- [Privacy & Consent Note](docs/PRIVACY.md)

## Attribution
- System audio loopback on Windows powered by [alectrocute/electron-audio-loopback](https://github.com/alectrocute/electron-audio-loopback).
- Local streaming speech recognition powered by [Sherpa-ONNX](https://github.com/k2-fsa/sherpa-onnx).
- Architectural inspiration from [Yogurt](https://github.com/frigadehq/yogurt) and [Meetily](https://github.com/Zackriya-Solutions/meetily).

