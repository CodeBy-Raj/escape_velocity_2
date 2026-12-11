import { DeepgramClient, type Deepgram } from '@deepgram/sdk'
import { app } from 'electron'
import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { randomUUID } from 'node:crypto'
import { OnlineRecognizer, type OnlineStream } from 'sherpa-onnx-node'
import type { AudioSpeaker, EngineMode } from '../../src/types/ipc'

export interface StreamingTranscript {
  id: string
  speaker: AudioSpeaker
  text: string
  timestampMs: number
  mode: EngineMode
  isFinal: boolean
  source?: string
  language?: string
}

export class GnaniRestProvider {
  constructor(private readonly apiKey: string) {}

  async transcribeWav(
    wavBuffer: Buffer,
    fileName = 'audio.wav',
    languageCode: 'indic-auto' | 'en-IN' = 'indic-auto',
  ): Promise<{ transcript: string; detectedLanguageCode?: string }> {
    const formData = new FormData()
    formData.append('audio_file', new Blob([new Uint8Array(wavBuffer)], { type: 'audio/wav' }), fileName)
    formData.append('model', 'prisma-v3.0')
    formData.append('language_code', languageCode)

    const response = await fetch('https://api.vachana.ai/stt/v3', {
      method: 'POST',
      headers: {
        'X-API-Key-ID': this.apiKey,
      },
      body: formData,
    })

    if (!response.ok) {
      throw new Error(`Gnani REST transcription failed with HTTP ${response.status}.`)
    }

    const payload = (await response.json()) as {
      text?: string
      transcript?: string
      detected_language_code?: string
    }
    return {
      transcript: (payload.text ?? payload.transcript ?? '').trim(),
      detectedLanguageCode: payload.detected_language_code,
    }
  }
}

export type StreamingTranscriptHandler = (transcript: StreamingTranscript) => void

interface SherpaStreamState {
  stream: OnlineStream
  id: string
  lastText: string
  startedAtMs: number
}

export class SherpaOnnxProvider {
  private readonly recognizer: OnlineRecognizer
  private readonly streams = new Map<AudioSpeaker, SherpaStreamState>()

  constructor() {
    const modelDirectory = process.env.SHERPA_MODEL_DIR
      ? join(process.env.SHERPA_MODEL_DIR)
      : app.isPackaged
        ? join(process.resourcesPath, 'models')
        : join(process.cwd(), 'resources', 'models')
    const encoder = join(modelDirectory, 'encoder-epoch-99-avg-1.int8.onnx')
    const decoder = join(modelDirectory, 'decoder-epoch-99-avg-1.int8.onnx')
    const joiner = join(modelDirectory, 'joiner-epoch-99-avg-1.int8.onnx')
    const tokens = join(modelDirectory, 'tokens.txt')
    const missing = [encoder, decoder, joiner, tokens].filter((path) => !existsSync(path))
    if (missing.length > 0) {
      throw new Error(`Sherpa streaming model files are missing: ${missing.join(', ')}. See resources/models/README.md.`)
    }

    this.recognizer = new OnlineRecognizer({
      featConfig: { sampleRate: 16_000, featureDim: 80 },
      modelConfig: {
        transducer: { encoder, decoder, joiner },
        tokens,
        numThreads: Math.max(1, Math.min(4, Number(process.env.SHERPA_NUM_THREADS) || 2)),
        provider: 'cpu',
      },
      decodingMethod: 'greedy_search',
      enableEndpoint: true,
    })
  }

  startStream(speaker: AudioSpeaker): void {
    this.streams.set(speaker, {
      stream: this.recognizer.createStream(),
      id: randomUUID(),
      lastText: '',
      startedAtMs: 0,
    })
  }

  acceptFrame(
    speaker: AudioSpeaker,
    pcm: ArrayBuffer,
    timestampMs: number,
    onTranscript: StreamingTranscriptHandler,
  ): void {
    const state = this.streams.get(speaker)
    if (!state) {
      return
    }

    const samples = new Int16Array(pcm)
    const waveform = new Float32Array(samples.length)
    for (let index = 0; index < samples.length; index += 1) {
      waveform[index] = samples[index] / 0x8000
    }
    state.stream.acceptWaveform({ samples: waveform, sampleRate: 16_000 })
    while (this.recognizer.isReady(state.stream)) {
      this.recognizer.decode(state.stream)
    }

    const text = this.recognizer.getResult(state.stream).text.trim()
    if (text && text !== state.lastText) {
      if (!state.lastText) {
        state.startedAtMs = timestampMs
      }
      state.lastText = text
      onTranscript({
        id: state.id,
        speaker,
        text,
        timestampMs: state.startedAtMs,
        mode: 'local',
        isFinal: false,
      })
    }

    if (this.recognizer.isEndpoint(state.stream)) {
      if (text) {
        onTranscript({
          id: state.id,
          speaker,
          text,
          timestampMs: state.startedAtMs,
          mode: 'local',
          isFinal: true,
        })
      }
      this.recognizer.reset(state.stream)
      state.id = randomUUID()
      state.lastText = ''
      state.startedAtMs = timestampMs
    }
  }

  finishStream(speaker: AudioSpeaker, onTranscript: StreamingTranscriptHandler): void {
    const state = this.streams.get(speaker)
    if (!state) {
      return
    }
    state.stream.inputFinished()
    while (this.recognizer.isReady(state.stream)) {
      this.recognizer.decode(state.stream)
    }
    const text = this.recognizer.getResult(state.stream).text.trim()
    if (text) {
      onTranscript({
        id: state.id,
        speaker,
        text,
        timestampMs: state.startedAtMs,
        mode: 'local',
        isFinal: true,
      })
    }
    this.streams.delete(speaker)
  }
}

export interface DeepgramTranscript {
  id: string
  speaker: AudioSpeaker
  text: string
  timestampMs: number
  isFinal: boolean
}

export class DeepgramLiveProvider {
  private socket: Awaited<ReturnType<DeepgramClient['listen']['v1']['connect']>> | null = null
  private utteranceId = randomUUID()
  private finalizedText = ''
  private lastText = ''
  private startedAtMs = 0
  private intentionalClose = false
  private failureReported = false
  private resolveFinalization: (() => void) | null = null
  private readonly client: DeepgramClient

  constructor(
    apiKey: string,
    private readonly speaker: AudioSpeaker,
    private readonly onTranscript: (transcript: DeepgramTranscript) => void,
    private readonly onFailure: (error: Error) => void,
  ) {
    this.client = new DeepgramClient({ apiKey })
  }

  async connect(): Promise<void> {
    const socket = await this.client.listen.v1.connect({
      model: process.env.DEEPGRAM_MODEL === 'nova-2' ? 'nova-2' : 'nova-3',
      language: 'en-US',
      interim_results: 'true',
      encoding: 'linear16',
      sample_rate: 16_000,
      reconnectAttempts: 0,
      connectionTimeoutInSeconds: 10,
    })
    this.socket = socket
    socket.on('message', (message) => {
      if (message.type !== 'Results') {
        return
      }
      this.handleResult(message)
    })
    socket.on('error', (error) => this.reportFailure(error))
    socket.on('close', (event) => {
      this.resolveFinalization?.()
      if (!this.intentionalClose) {
        this.reportFailure(new Error(`Deepgram WebSocket closed unexpectedly (${event.code ?? 'unknown code'}).`))
      }
    })
    socket.connect()
    await socket.waitForOpen()
  }

  send(pcm: ArrayBuffer, timestampMs: number): void {
    if (!this.socket || this.socket.readyState !== 1) {
      return
    }
    if (this.startedAtMs === 0) {
      this.startedAtMs = timestampMs
    }
    try {
      this.socket.sendMedia(pcm)
    } catch (error) {
      this.reportFailure(error instanceof Error ? error : new Error(String(error)))
    }
  }

  async close(): Promise<void> {
    this.intentionalClose = true
    const socket = this.socket
    this.socket = null
    if (!socket) {
      return
    }
    if (socket.readyState === 1) {
      const finalization = this.lastText || this.finalizedText
        ? new Promise<void>((resolve) => {
          this.resolveFinalization = resolve
        })
        : Promise.resolve()
      try {
        socket.sendCloseStream({ type: 'CloseStream' })
        await Promise.race([finalization, delay(1_500)])
      } catch (error) {
        console.warn(`Could not flush the final Deepgram transcript for ${this.speaker}: ${errorMessage(error)}`)
      } finally {
        this.resolveFinalization?.()
        this.resolveFinalization = null
      }
    }
    socket.close()
  }

  private handleResult(message: Deepgram.listen.ListenV1Results): void {
    const transcript = message.channel.alternatives[0]?.transcript.trim() ?? ''
    if (message.is_final && transcript) {
      this.finalizedText = joinTranscript(this.finalizedText, transcript)
    }

    if (message.speech_final) {
      if (!message.is_final && transcript) {
        this.finalizedText = joinTranscript(this.finalizedText, transcript)
      }
      if (this.finalizedText) {
        this.onTranscript({
          id: this.utteranceId,
          speaker: this.speaker,
          text: this.finalizedText,
          timestampMs: Math.max(0, Math.round(message.start * 1000)),
          isFinal: true,
        })
      }
      this.utteranceId = randomUUID()
      this.finalizedText = ''
      this.lastText = ''
      this.startedAtMs = 0
      this.resolveFinalization?.()
      return
    }

    const combined = message.is_final
      ? this.finalizedText
      : joinTranscript(this.finalizedText, transcript)
    if (combined && combined !== this.lastText) {
      this.lastText = combined
      this.onTranscript({
        id: this.utteranceId,
        speaker: this.speaker,
        text: combined,
        timestampMs: Math.max(0, Math.round(message.start * 1000)),
        isFinal: false,
      })
    }
  }

  private reportFailure(error: Error): void {
    if (this.intentionalClose || this.failureReported) {
      return
    }
    this.failureReported = true
    this.onFailure(error)
  }
}

function joinTranscript(previous: string, next: string): string {
  return [previous.trim(), next.trim()].filter(Boolean).join(' ')
}

function delay(milliseconds: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, milliseconds))
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}
