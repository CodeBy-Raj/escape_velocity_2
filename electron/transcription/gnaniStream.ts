import { randomUUID } from 'node:crypto'
import WebSocket from 'ws'
import type { AudioSpeaker, GnaniLanguageCode } from '../../src/types/ipc'

const GNANI_STREAM_URL = 'wss://api.vachana.ai/stt/v3/stream'
const CONNECT_TIMEOUT_MS = 10_000
const MAX_PENDING_FRAMES = 30
const GNANI_CHUNK_BYTES = 1_024

export interface GnaniTranscript {
  id: string
  speaker: AudioSpeaker
  text: string
  timestampMs: number
  isFinal: boolean
  source: 'gnani'
  language?: string
}

interface GnaniServerMessage {
  event?: string
  type?: string
  status?: string
  text?: string
  transcript?: string
  is_final?: boolean
  utterance_id?: string
  detected_language_code?: string
  message?: string
  error?: string
}

export class GnaniStreamProvider {
  private socket: WebSocket | null = null
  private connected = false
  private intentionalClose = false
  private failureReported = false
  private connectTimer: NodeJS.Timeout | null = null
  private pendingFrames: Array<{ pcm: ArrayBuffer; timestampMs: number }> = []
  private lastTimestampMs = 0
  private utteranceId = randomUUID()

  constructor(
    private readonly apiKey: string,
    private readonly speaker: AudioSpeaker,
    private readonly languageCode: GnaniLanguageCode,
    private readonly onTranscript: (transcript: GnaniTranscript) => void,
    private readonly onFailure: (error: Error) => void,
    private readonly onIdleClose?: () => void,
  ) {}

  async connect(): Promise<void> {
    if (this.socket) {
      return
    }

    await new Promise<void>((resolve, reject) => {
      let settled = false
      const settleResolve = () => {
        if (!settled) {
          settled = true
          this.clearConnectTimer()
          resolve()
        }
      }
      const settleReject = (error: Error) => {
        if (!settled) {
          settled = true
          this.clearConnectTimer()
          reject(error)
        }
      }

      const socket = new WebSocket(GNANI_STREAM_URL, {
        headers: {
          'x-api-key-id': this.apiKey,
          'x-model': 'prisma-v3.0',
          language_code: this.languageCode,
          format: 'transcribe',
        },
      })
      this.socket = socket

      this.connectTimer = setTimeout(() => {
        const timeoutError = new Error(`Gnani WebSocket connection timed out for ${this.speaker}.`)
        if (!settled) {
          this.intentionalClose = true
          socket.terminate()
          settleReject(timeoutError)
        } else {
          this.reportFailure(timeoutError)
        }
      }, CONNECT_TIMEOUT_MS)

      socket.on('message', (rawData) => {
        let message: GnaniServerMessage
        try {
          const text = typeof rawData === 'string' ? rawData : rawData.toString('utf-8')
          message = JSON.parse(text) as GnaniServerMessage
        } catch {
          return
        }

        const eventName = (message.event ?? message.type ?? message.status ?? '').toLowerCase()

        if (eventName === 'connected') {
          this.connected = true
          for (const frame of this.pendingFrames) {
            this.forwardPcm(frame.pcm, frame.timestampMs)
          }
          this.pendingFrames = []
          settleResolve()
          return
        }

        if (eventName === 'processing' || eventName === 'speech_start' || eventName === 'speech_end') {
          return
        }

        if (eventName === 'error' || message.error) {
          const errorText = message.message || message.error || `Gnani stream error for ${this.speaker}.`
          if (/no speech segment received/i.test(errorText) && settled && this.onIdleClose) {
            this.intentionalClose = true
            this.clearConnectTimer()
            socket.close()
            this.onIdleClose()
            return
          }
          const err = new Error(errorText)
          if (!settled) {
            settleReject(err)
          } else {
            this.reportFailure(err)
          }
          return
        }

        if (eventName === 'transcript' || typeof message.text === 'string' || typeof message.transcript === 'string') {
          const text = (message.text ?? message.transcript ?? '').trim()
          if (!text) {
            return
          }
          const isFinal = message.is_final !== false
          const id = this.utteranceId
          if (isFinal) {
            this.utteranceId = randomUUID()
          }
          this.onTranscript({
            id,
            speaker: this.speaker,
            text,
            timestampMs: this.lastTimestampMs,
            isFinal,
            source: 'gnani',
            language: typeof message.detected_language_code === 'string'
              ? message.detected_language_code
              : undefined,
          })
        }
      })

      socket.on('error', (error) => {
        const err = error instanceof Error ? error : new Error(String(error))
        if (!settled) {
          settleReject(err)
        } else {
          this.reportFailure(err)
        }
      })

      socket.on('close', (code, reasonBuffer) => {
        this.connected = false
        if (this.intentionalClose) {
          return
        }
        const reason = reasonBuffer ? reasonBuffer.toString('utf-8').trim() : ''
        if (/no speech segment received/i.test(reason) && settled && this.onIdleClose) {
          this.clearConnectTimer()
          this.onIdleClose()
          return
        }
        const detail = reason ? `${code}: ${reason}` : String(code)
        const err = new Error(`Gnani WebSocket closed unexpectedly (${detail}).`)
        if (!settled) {
          settleReject(err)
        } else {
          this.reportFailure(err)
        }
      })
    })
  }

  send(pcm: ArrayBuffer, timestampMs: number): void {
    this.lastTimestampMs = timestampMs
    if (!this.socket || this.intentionalClose) {
      return
    }
    if (!this.connected || this.socket.readyState !== WebSocket.OPEN) {
      this.pendingFrames.push({ pcm, timestampMs })
      if (this.pendingFrames.length > MAX_PENDING_FRAMES) {
        this.pendingFrames.shift()
      }
      return
    }
    this.forwardPcm(pcm, timestampMs)
  }

  async close(): Promise<void> {
    this.intentionalClose = true
    this.connected = false
    this.pendingFrames = []
    this.clearConnectTimer()
    const socket = this.socket
    this.socket = null
    if (!socket) {
      return
    }
    if (socket.readyState === WebSocket.OPEN || socket.readyState === WebSocket.CONNECTING) {
      socket.close()
    }
  }

  private forwardPcm(pcm: ArrayBuffer, timestampMs: number): void {
    this.lastTimestampMs = timestampMs
    if (!this.socket || this.socket.readyState !== WebSocket.OPEN) {
      return
    }
    try {
      const buffer = Buffer.from(pcm)
      for (let offset = 0; offset < buffer.length; offset += GNANI_CHUNK_BYTES) {
        const slice = buffer.subarray(offset, Math.min(offset + GNANI_CHUNK_BYTES, buffer.length))
        this.socket.send(slice, { binary: true })
      }
    } catch (error) {
      this.reportFailure(error instanceof Error ? error : new Error(String(error)))
    }
  }

  private clearConnectTimer(): void {
    if (this.connectTimer) {
      clearTimeout(this.connectTimer)
      this.connectTimer = null
    }
  }

  private reportFailure(error: Error): void {
    if (this.intentionalClose || this.failureReported) {
      return
    }
    this.failureReported = true
    this.connected = false
    this.clearConnectTimer()
    this.onFailure(error)
  }
}
