import { randomUUID } from 'node:crypto'
import type {
  AudioChunkPayload,
  AudioSpeaker,
  EngineMode,
  EngineStatus,
  TranscriptSegment,
  TranscriptionMode,
} from '../../src/types/ipc'
import {
  DeepgramLiveProvider,
  SherpaOnnxProvider,
  type StreamingTranscript,
} from './streamingProviders'
import { GnaniStreamProvider } from './gnaniStream'

const SPEAKERS: AudioSpeaker[] = ['You', 'Remote']
const MOCK_LINES = [
  'Let us align on the outcomes we want from this project.',
  'I will share a concise summary with the team after the meeting.',
  'That sounds good. We can review the first draft on Thursday.',
]

type CloudStreamProvider = GnaniStreamProvider | DeepgramLiveProvider

interface SpeakerStream {
  speaker: AudioSpeaker
  activeMode: EngineMode
  cloudProvider: CloudStreamProvider | null
  cloudReady: boolean
  pendingCloudFrames: Array<{ pcm: ArrayBuffer; timestampMs: number }>
  mockFrames: number
  mockLine: number
  mockId: string
}

let localProvider: SherpaOnnxProvider | null = null
let activeSessionId: string | null = null
let speakerStreams = new Map<AudioSpeaker, SpeakerStream>()
let segmentHandler: ((segment: TranscriptSegment) => void) | null = null
let statusHandler: ((status: EngineStatus) => void) | null = null
let requestedMode: TranscriptionMode = 'local'
let engineStatus: EngineStatus = { status: 'loading', mode: 'local' }
const mockEnabled = process.env.MOCK_ASR === '1'

export function startTranscriptionQueue(
  onSegment: (segment: TranscriptSegment) => void,
  onStatus: (status: EngineStatus) => void,
): void {
  segmentHandler = onSegment
  statusHandler = onStatus

  if (mockEnabled) {
    updateStatus({ status: 'ready', mode: 'mock', message: 'Mock streaming transcription is enabled.' })
    return
  }

  try {
    localProvider = new SherpaOnnxProvider()
    updateStatus({ status: 'ready', mode: 'local', message: 'Local Sherpa Zipformer streaming is ready.' })
  } catch (error) {
    localProvider = null
    updateStatus({ status: 'error', mode: 'local', message: errorMessage(error) })
  }
}

export async function startTranscriptionSession(sessionId: string): Promise<void> {
  if (activeSessionId) {
    throw new Error('A live transcription session is already active.')
  }

  activeSessionId = sessionId
  speakerStreams = new Map(SPEAKERS.map((speaker) => [
    speaker,
    {
      speaker,
      activeMode: requestedMode === 'cloud' ? 'cloud' : mockEnabled ? 'mock' : 'local',
      cloudProvider: null,
      cloudReady: false,
      pendingCloudFrames: [],
      mockFrames: 0,
      mockLine: 0,
      mockId: randomUUID(),
    },
  ]))

  if (localProvider) {
    for (const speaker of SPEAKERS) {
      localProvider.startStream(speaker)
    }
  }

  if (requestedMode === 'cloud' && !mockEnabled) {
    if (getGnaniApiKey() || process.env.DEEPGRAM_API_KEY) {
      await connectCloudStreams()
    } else {
      for (const state of speakerStreams.values()) {
        state.activeMode = localProvider ? 'offline-fallback' : 'cloud'
      }
      updateStatus(localProvider
        ? {
          status: 'ready',
          mode: 'offline-fallback',
          message: 'GNANI_API_KEY is missing; using local Sherpa-ONNX offline fallback.',
        }
        : {
          status: 'error',
          mode: 'offline-fallback',
          message: 'Cloud streaming needs GNANI_API_KEY, and local Sherpa is unavailable.',
        })
    }
  }
}

export function acceptAudioFrame(payload: AudioChunkPayload): void {
  if (!activeSessionId || payload.sessionId !== activeSessionId) {
    return
  }

  const state = speakerStreams.get(payload.speaker)
  if (!state) {
    return
  }

  if (mockEnabled) {
    emitMockTranscript(state, payload.timestampMs)
    return
  }

  if (localProvider) {
    try {
      localProvider.acceptFrame(payload.speaker, payload.pcmBuffer, payload.timestampMs, (transcript) => {
        if (state.activeMode === 'local' || state.activeMode === 'offline-fallback' || (state.activeMode === 'cloud' && !state.cloudReady)) {
          emitTranscript(state, transcript)
        }
      })
    } catch (error) {
      console.error(`Sherpa streaming decode failed for ${payload.speaker}: ${errorMessage(error)}`)
      failLocalProvider(error)
    }
  }

  if (state.activeMode === 'cloud' && state.cloudProvider) {
    if (!state.cloudReady) {
      state.pendingCloudFrames.push({ pcm: payload.pcmBuffer, timestampMs: payload.timestampMs })
      if (state.pendingCloudFrames.length > 30) {
        state.pendingCloudFrames.shift()
      }
    } else {
      state.cloudProvider.send(payload.pcmBuffer, payload.timestampMs)
    }
  }
}

export async function stopTranscriptionSession(sessionId: string): Promise<void> {
  if (activeSessionId !== sessionId) {
    return
  }
  const states = [...speakerStreams.values()]
  for (const state of states) {
    if (localProvider) {
      localProvider.finishStream(state.speaker, (transcript) => {
        if (state.activeMode === 'local' || state.activeMode === 'offline-fallback') {
          emitTranscript(state, transcript)
        }
      })
    }
    await state.cloudProvider?.close()
  }
  activeSessionId = null
  speakerStreams.clear()
}

export function stopTranscriptionQueue(): void {
  segmentHandler = null
  statusHandler = null
}

export function getCurrentEngineStatus(): EngineStatus {
  return { ...engineStatus }
}

export async function changeTranscriptionMode(mode: TranscriptionMode): Promise<EngineStatus> {
  if (mockEnabled) {
    return getCurrentEngineStatus()
  }

  requestedMode = mode
  if (mode === 'local') {
    for (const state of speakerStreams.values()) {
      state.activeMode = 'local'
      state.cloudReady = false
      state.pendingCloudFrames = []
      const provider = state.cloudProvider
      state.cloudProvider = null
      await provider?.close()
    }
    updateStatus(localProvider
      ? { status: 'ready', mode: 'local', message: 'Local Sherpa Zipformer streaming is ready.' }
      : { status: 'error', mode: 'local', message: 'Local Sherpa streaming is unavailable. Check the model files and retry.' })
    return getCurrentEngineStatus()
  }

  if (!getGnaniApiKey() && !process.env.DEEPGRAM_API_KEY) {
    for (const state of speakerStreams.values()) {
      state.activeMode = localProvider ? 'offline-fallback' : 'cloud'
    }
    updateStatus(localProvider
      ? {
        status: 'ready',
        mode: 'offline-fallback',
        message: 'GNANI_API_KEY is missing; using local Sherpa-ONNX offline fallback.',
      }
      : {
        status: 'error',
        mode: 'offline-fallback',
        message: 'Cloud streaming needs GNANI_API_KEY, and local Sherpa is unavailable.',
      })
    return getCurrentEngineStatus()
  }

  if (speakerStreams.size === 0) {
    const providerName = getGnaniApiKey() ? 'Gnani AI (prisma-v3.0)' : 'Deepgram'
    updateStatus({ status: 'ready', mode: 'cloud', message: `${providerName} live mode is selected and will connect when recording starts.` })
    return getCurrentEngineStatus()
  }

  for (const state of speakerStreams.values()) {
    state.activeMode = 'cloud'
  }
  updateStatus({ status: 'loading', mode: 'cloud', message: 'Connecting to Deepgram live transcription.' })
  await connectCloudStreams()
  return getCurrentEngineStatus()
}

export async function retryLocalTranscriber(): Promise<EngineStatus> {
  try {
    const newProvider = new SherpaOnnxProvider()
    localProvider = newProvider
    for (const speaker of SPEAKERS) {
      if (activeSessionId) {
        newProvider.startStream(speaker)
      }
    }
    if (requestedMode === 'local') {
      updateStatus({ status: 'ready', mode: 'local', message: 'Local Sherpa Zipformer streaming is ready.' })
    }
  } catch (error) {
    localProvider = null
    updateStatus({ status: 'error', mode: requestedMode, message: errorMessage(error) })
  }
  return getCurrentEngineStatus()
}

function getGnaniApiKey(): string | undefined {
  return process.env.GNANI_API_KEY || process.env.GNANI_API
}

function connectCloudStreams(): Promise<void> {
  const gnaniKey = getGnaniApiKey()
  const deepgramKey = process.env.DEEPGRAM_API_KEY
  if (!gnaniKey && !deepgramKey) {
    for (const state of speakerStreams.values()) {
      state.activeMode = localProvider ? 'offline-fallback' : 'cloud'
    }
    updateStatus(localProvider
      ? {
        status: 'ready',
        mode: 'offline-fallback',
        message: 'GNANI_API_KEY is missing; using local Sherpa-ONNX offline fallback.',
      }
      : {
        status: 'error',
        mode: 'offline-fallback',
        message: 'Cloud streaming needs GNANI_API_KEY, and local Sherpa is unavailable.',
      })
    return Promise.resolve()
  }

  const useGnani = Boolean(gnaniKey)
  const providerName = useGnani ? 'Gnani AI (prisma-v3.0)' : 'Deepgram'
  const gnaniLanguage = process.env.GNANI_LANGUAGE === 'en-IN' ? 'en-IN' : 'indic-auto'
  updateStatus({ status: 'loading', mode: 'cloud', message: `Connecting to ${providerName} live transcription.` })

  return Promise.all([...speakerStreams.values()].map(async (state) => {
    const previousProvider = state.cloudProvider
    state.cloudProvider = null
    if (previousProvider) {
      await previousProvider.close()
    }
    state.activeMode = 'cloud'
    state.cloudReady = false
    state.pendingCloudFrames = []

    let provider!: CloudStreamProvider
    if (useGnani && gnaniKey) {
      provider = new GnaniStreamProvider(
        gnaniKey,
        state.speaker,
        gnaniLanguage,
        (transcript) => {
          if (state.activeMode === 'cloud') {
            emitTranscript(state, {
              ...transcript,
              mode: 'cloud',
            })
          }
        },
        (error) => fallbackToLocal(state, provider, error),
        () => {
          if (state.cloudProvider === provider && state.activeMode === 'cloud' && activeSessionId !== null) {
            state.cloudReady = false
            void reconnectGnaniStream(state, gnaniKey, gnaniLanguage)
          }
        },
      )
    } else {
      provider = new DeepgramLiveProvider(
        deepgramKey ?? '',
        state.speaker,
        (transcript) => {
          if (state.activeMode === 'cloud') {
            emitTranscript(state, {
              ...transcript,
              mode: 'cloud',
            })
          }
        },
        (error) => fallbackToLocal(state, provider, error),
      )
    }

    state.cloudProvider = provider
    try {
      await provider.connect()
      if (state.cloudProvider !== provider || activeSessionId === null) {
        await provider.close()
        return
      }
      state.cloudReady = true
      for (const frame of state.pendingCloudFrames) {
        provider.send(frame.pcm, frame.timestampMs)
      }
      state.pendingCloudFrames = []
      const hasFallback = [...speakerStreams.values()].some((stream) => stream.activeMode === 'offline-fallback')
      updateStatus(hasFallback
        ? { status: localProvider ? 'ready' : 'error', mode: 'offline-fallback', message: 'One or more cloud streams fell back to local Sherpa-ONNX.' }
        : { status: 'ready', mode: 'cloud', message: `${providerName} live transcription is connected.` })
    } catch (error) {
      fallbackToLocal(state, provider, error)
    }
  })).then(() => undefined)
}

function reconnectGnaniStream(
  state: SpeakerStream,
  apiKey: string,
  languageCode: 'indic-auto' | 'en-IN',
): Promise<void> {
  if (state.activeMode !== 'cloud' || activeSessionId === null) {
    return Promise.resolve()
  }
  let provider!: GnaniStreamProvider
  provider = new GnaniStreamProvider(
    apiKey,
    state.speaker,
    languageCode,
    (transcript) => {
      if (state.activeMode === 'cloud') {
        emitTranscript(state, {
          ...transcript,
          mode: 'cloud',
        })
      }
    },
    (error) => fallbackToLocal(state, provider, error),
    () => {
      if (state.cloudProvider === provider && state.activeMode === 'cloud' && activeSessionId !== null) {
        state.cloudReady = false
        void reconnectGnaniStream(state, apiKey, languageCode)
      }
    },
  )
  state.cloudProvider = provider
  return provider.connect().then(() => {
    if (state.cloudProvider !== provider || activeSessionId === null) {
      return provider.close()
    }
    state.cloudReady = true
    for (const frame of state.pendingCloudFrames) {
      provider.send(frame.pcm, frame.timestampMs)
    }
    state.pendingCloudFrames = []
  }).catch((error) => {
    fallbackToLocal(state, provider, error)
  })
}

function fallbackToLocal(state: SpeakerStream, provider: CloudStreamProvider, error: unknown): void {
  if (state.cloudProvider !== provider) {
    return
  }
  state.cloudProvider = null
  state.cloudReady = false
  state.pendingCloudFrames = []
  state.activeMode = 'offline-fallback'
  void provider.close()
  const message = `Cloud live transcription failed for ${state.speaker}; switched to local Sherpa-ONNX. ${errorMessage(error)}`
  console.warn(message)
  updateStatus(localProvider
    ? { status: 'ready', mode: 'offline-fallback', message }
    : { status: 'error', mode: 'offline-fallback', message: `Cloud and local Sherpa are unavailable. ${message}` })
}

function failLocalProvider(error: unknown): void {
  localProvider = null
  updateStatus({
    status: 'error',
    mode: requestedMode,
    message: `Local Sherpa streaming failed. ${errorMessage(error)}`,
  })
}

function emitTranscript(state: SpeakerStream, transcript: StreamingTranscript): void {
  if (!transcript.text.trim() || !/[\p{L}\p{N}]/u.test(transcript.text)) {
    return
  }
  const mode = state.activeMode === 'offline-fallback'
    ? 'offline-fallback'
    : state.activeMode === 'cloud'
      ? 'cloud'
      : transcript.mode
  segmentHandler?.({
    id: transcript.id,
    sessionId: activeSessionId ?? '',
    speaker: transcript.speaker,
    text: transcript.text.trim(),
    timestampMs: transcript.timestampMs,
    mode,
    isFinal: transcript.isFinal,
    source: transcript.source,
    language: transcript.language,
  })
}

function emitMockTranscript(state: SpeakerStream, timestampMs: number): void {
  state.mockFrames += 1
  if (state.mockFrames % 5 !== 0) {
    return
  }
  const words = MOCK_LINES[state.mockLine].split(' ')
  const revealed = Math.min(words.length, Math.floor(state.mockFrames / 5))
  const text = words.slice(0, revealed).join(' ')
  const isFinal = revealed === words.length
  segmentHandler?.({
    id: state.mockId,
    sessionId: activeSessionId ?? '',
    speaker: state.speaker,
    text,
    timestampMs,
    mode: 'mock',
    isFinal,
  })
  if (isFinal) {
    state.mockFrames = 0
    state.mockLine = (state.mockLine + 1) % MOCK_LINES.length
    state.mockId = randomUUID()
  }
}

function updateStatus(status: EngineStatus): void {
  engineStatus = status
  statusHandler?.(getCurrentEngineStatus())
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}
