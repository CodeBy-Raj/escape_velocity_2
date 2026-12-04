export type RecordingState = 'idle' | 'recording' | 'paused'
export type AudioSpeaker = 'You' | 'Remote'

export interface AudioChunkPayload {
  sessionId: string
  speaker: AudioSpeaker
  pcmBuffer: ArrayBuffer
  timestampMs: number
}

export interface AudioLevelPayload {
  speaker: AudioSpeaker
  level: number
}

export type EngineState = 'loading' | 'ready' | 'error'
export type EngineMode = 'local' | 'cloud' | 'mock' | 'offline-fallback'
export type TranscriptionMode = 'local' | 'cloud'
export type GnaniLanguageCode = 'indic-auto' | 'en-IN'

export interface EngineStatus {
  status: EngineState
  mode: EngineMode
  message?: string
}

export interface TranscriptSegment {
  id: string
  sessionId: string
  speaker: AudioSpeaker
  text: string
  timestampMs: number
  mode: EngineMode
  isFinal: boolean
  source?: string
  language?: string
}

export interface TranscriptRecord {
  id: number
  session_id: string
  speaker: AudioSpeaker
  text: string
  timestamp_ms: number
  source: string
  language?: string | null
}

export interface SessionRecord {
  id: string
  title: string
  started_at: number
  ended_at: number | null
  duration_ms: number
  app_detected: string | null
  notes: string
  summary: string
  mic_wav_path: string | null
  system_wav_path: string | null
  mode: string
  segment_count: number
}

export interface SessionDetail extends SessionRecord {
  segments: TranscriptRecord[]
}

export interface SearchResult {
  sessionId: string
  title: string
  startedAt: number
  timestampMs: number
  speaker: AudioSpeaker
  snippet: string
}

export interface AppSettings {
  mode: TranscriptionMode
  gnaniApiKey: string
  gnaniLanguage: GnaniLanguageCode
  deepgramApiKey: string
  crmWebhookUrl: string
  autoDetect: boolean
}

export interface ExportResult {
  canceled: boolean
  filePath?: string
}

export interface CrmPushResult {
  ok: boolean
  status?: number
  offline?: boolean
  error?: string
  decisionsCount: number
}

export interface VinxaAPI {
  onRecordingState(callback: (state: RecordingState) => void): () => void
  toggleRecording(): void
  togglePause(): void
  toggleOverlay(): void
  hideOverlay(): void
  openLibrary(): void
  resizeOverlay(collapsed: boolean): void
  copyConsentNotice(): Promise<void>
  setOverlayIgnoreMouseEvents(ignore: boolean): void
  enableLoopbackAudio(): Promise<void>
  disableLoopbackAudio(): Promise<void>
  sendAudioChunk(payload: AudioChunkPayload): Promise<void>
  stopSession(sessionId: string): Promise<void>
  listSessions(): Promise<SessionRecord[]>
  getSession(id: string): Promise<SessionDetail | null>
  updateSession(id: string, input: { title?: string; notes?: string; summary?: string }): Promise<void>
  searchSessions(query: string): Promise<SearchResult[]>
  deleteSession(id: string): Promise<void>
  summarizeSession(id: string): Promise<string>
  exportSessionMd(id: string): Promise<ExportResult>
  pushSessionToCrm(id: string): Promise<CrmPushResult>
  getSettings(): Promise<AppSettings>
  saveSettings(settings: Partial<AppSettings>): Promise<AppSettings>
  onSessionsChanged(callback: () => void): () => void
  sendAudioLevel(payload: AudioLevelPayload): void
  reportAudioError(message: string): void
  onSessionStart(callback: (sessionId: string) => void): () => void
  onSessionStop(callback: (sessionId: string) => void): () => void
  onAudioLevel(callback: (payload: AudioLevelPayload) => void): () => void
  onAudioError(callback: (message: string) => void): () => void
  onTranscriptSegment(callback: (segment: TranscriptSegment) => void): () => void
  getEngineStatus(): Promise<EngineStatus>
  setMode(mode: TranscriptionMode): Promise<EngineStatus>
  retryEngine(): Promise<EngineStatus>
  onEngineStatus(callback: (status: EngineStatus) => void): () => void
}

declare global {
  interface Window {
    vinxaAPI: VinxaAPI
  }
}
