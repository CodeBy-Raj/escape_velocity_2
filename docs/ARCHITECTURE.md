# Vinxa Desktop — Architecture

Vinxa separates **audio capture & `.wav` persistence** from **live transcription**, so raw audio is never lost if a transcription provider disconnects or goes offline.

## Data & Control Flow

```mermaid
flowchart LR
  Mic["Microphone (You)"] --> Worklet["AudioWorklet (16 kHz Mono Int16 PCM)"]
  Loopback["Windows Loopback (Remote)"] --> Worklet
  Worklet --> IPC["Electron IPC (100 ms / 1,600-sample frames)"]
  IPC --> Wav["WAV Disk Buffer (Safety Net: mic.wav & system.wav)"]
  IPC --> Router{"Transcription Mode"}
  Router -->|"Hybrid (Online)"| Deepgram["Deepgram Live WebSocket"]
  Deepgram -.->|"Disconnect / Error Fallback"| Sherpa["Sherpa-ONNX Offline (Zipformer)"]
  Router -->|"Local Only"| Sherpa
  Deepgram --> Bus["Transcript Event Bus"]
  Sherpa --> Bus
  Bus -->|"Interim + Final"| Overlay["Floating Overlay HUD"]
  Bus -->|"Final Segments Only"| SQLite["node:sqlite + FTS5 (vinxa.db)"]
  SQLite --> Library["Library Dashboard & Offline Decision Extractor"]
  Library --> Export["Markdown Export (.md)"]
  Library --> CRM["CRM Webhook (POST JSON)"]
```

## Key Modules
- **Renderer Capture:** [src/audio/capture.ts](file:///d:/lmth/hackathons/Escape_velocity_2/src/audio/capture.ts) + [public/capture-worklet.js](file:///d:/lmth/hackathons/Escape_velocity_2/public/capture-worklet.js)
- **WAV Persistence:** [electron/audioManager.ts](file:///d:/lmth/hackathons/Escape_velocity_2/electron/audioManager.ts)
- **Streaming Transcription & Fallback:** [electron/transcription/streamingProviders.ts](file:///d:/lmth/hackathons/Escape_velocity_2/electron/transcription/streamingProviders.ts) + [electron/transcription/queue.ts](file:///d:/lmth/hackathons/Escape_velocity_2/electron/transcription/queue.ts)
- **Database & FTS5:** [electron/db.ts](file:///d:/lmth/hackathons/Escape_velocity_2/electron/db.ts)
- **Auto-Detect, Export & CRM:** [electron/meetingDetector.ts](file:///d:/lmth/hackathons/Escape_velocity_2/electron/meetingDetector.ts), [electron/export.ts](file:///d:/lmth/hackathons/Escape_velocity_2/electron/export.ts), [electron/crmConnector.ts](file:///d:/lmth/hackathons/Escape_velocity_2/electron/crmConnector.ts)

