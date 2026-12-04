import type { AudioChunkPayload, AudioLevelPayload, AudioSpeaker } from '../types/ipc'

const OUTPUT_SAMPLE_RATE = 16_000
const FRAME_SAMPLE_COUNT = 1_600

export interface AudioCaptureCallbacks {
  onLevel(payload: AudioLevelPayload): void
  onError(message: string): void
}

export interface AudioCapture {
  setPaused(paused: boolean): void
  stop(): Promise<void>
}

interface StreamProcessor {
  stream: MediaStream
  context: AudioContext
  source: MediaStreamAudioSourceNode
  processor: AudioWorkletNode
  silentOutput: MediaStreamAudioDestinationNode
}

interface CapturedAudioBlock {
  samples: ArrayBuffer
  rms: number
}

class StreamingResampler {
  private readonly step: number
  private nextPosition = 0
  private inputFrames = 0
  private previousSample = 0
  private hasPreviousSample = false

  constructor(inputRate: number) {
    this.step = inputRate / OUTPUT_SAMPLE_RATE
  }

  process(input: Float32Array): Float32Array {
    const blockStart = this.inputFrames
    const blockEnd = blockStart + input.length
    const output: number[] = []

    while (this.nextPosition < blockEnd) {
      const lower = Math.floor(this.nextPosition)
      const upper = Math.ceil(this.nextPosition)
      if (upper >= blockEnd) {
        break
      }

      const lowerSample = this.sampleAt(lower, blockStart, input)
      const upperSample = this.sampleAt(upper, blockStart, input)
      const fraction = this.nextPosition - lower
      output.push(lowerSample + (upperSample - lowerSample) * fraction)
      this.nextPosition += this.step
    }

    this.inputFrames = blockEnd
    if (input.length > 0) {
      this.previousSample = input[input.length - 1]
      this.hasPreviousSample = true
    }
    return Float32Array.from(output)
  }

  private sampleAt(index: number, blockStart: number, input: Float32Array): number {
    if (index < blockStart) {
      return this.hasPreviousSample && index === blockStart - 1 ? this.previousSample : 0
    }
    return input[index - blockStart]
  }
}

export async function startAudioCapture(
  sessionId: string,
  callbacks: AudioCaptureCallbacks,
): Promise<AudioCapture> {
  let systemStream: MediaStream | undefined
  let micStream: MediaStream | undefined
  const processors: StreamProcessor[] = []
  const pendingChunks = new Set<Promise<void>>()
  const pendingSamples: Record<AudioSpeaker, number[]> = { You: [], Remote: [] }
  const sessionStartedAt = Date.now()
  let stopped = false
  let paused = false
  let reportedError = false

  const fail = (message: string) => {
    if (!stopped && !reportedError) {
      reportedError = true
      callbacks.onError(message)
    }
  }

  try {
    try {
      await window.vinxaAPI.enableLoopbackAudio()
    } catch (error) {
      throw new Error(`Could not enable system-audio loopback: ${errorMessage(error)}.`)
    }
    try {
      systemStream = await navigator.mediaDevices.getDisplayMedia({ video: true, audio: true })
    } catch (error) {
      throw new Error(`System audio capture failed: ${errorMessage(error)}. Check the Windows audio device and capture permissions.`)
    } finally {
      if (systemStream) {
        for (const track of systemStream.getVideoTracks()) {
          track.stop()
          systemStream.removeTrack(track)
        }
      }
      await window.vinxaAPI.disableLoopbackAudio()
    }

    if (systemStream.getAudioTracks().length === 0) {
      throw new Error('Windows did not provide a system-audio track. Check the audio output device and try again.')
    }

    try {
      micStream = await navigator.mediaDevices.getUserMedia({
        audio: {
          echoCancellation: false,
          noiseSuppression: false,
          autoGainControl: true,
        },
      })
    } catch (error) {
      throw new Error(`Microphone access failed: ${errorMessage(error)}. Check the microphone connection and Windows privacy permission.`)
    }

    if (micStream.getAudioTracks().length === 0) {
      throw new Error('No microphone audio track was available. Check the microphone connection and try again.')
    }

    const levels: Record<AudioSpeaker, number> = { You: 0, Remote: 0 }

    const workletUrl = new URL('./capture-worklet.js', window.location.href)
    const installProcessor = async (speaker: AudioSpeaker, stream: MediaStream) => {
      let context: AudioContext
      try {
        context = new AudioContext({ sampleRate: OUTPUT_SAMPLE_RATE })
      } catch {
        context = new AudioContext()
      }
      await context.audioWorklet.addModule(workletUrl)
      const resampler = context.sampleRate === OUTPUT_SAMPLE_RATE
        ? null
        : new StreamingResampler(context.sampleRate)
      const source = context.createMediaStreamSource(stream)
      const processor = new AudioWorkletNode(context, 'vinxa-capture-processor', {
        numberOfInputs: 1,
        numberOfOutputs: 1,
        outputChannelCount: [1],
      })
      const silentOutput = context.createMediaStreamDestination()
      source.connect(processor)
      processor.connect(silentOutput)
      processors.push({ stream, context, source, processor, silentOutput })
      processor.port.onmessage = (event: MessageEvent<CapturedAudioBlock>) => {
        const { samples: samplesBuffer, rms } = event.data
        levels[speaker] = Math.min(100, Math.round(rms * 100))
        callbacks.onLevel({ speaker, level: levels[speaker] })

        if (paused || stopped) {
          return
        }
        const rawSamples = new Float32Array(samplesBuffer)
        const outputSamples = resampler ? resampler.process(rawSamples) : rawSamples
        const samples = pendingSamples[speaker]
        for (const sample of outputSamples) {
          samples.push(Math.max(-1, Math.min(1, sample)))
          if (samples.length === FRAME_SAMPLE_COUNT) {
            sendFrame(speaker, samples.splice(0, FRAME_SAMPLE_COUNT))
          }
        }
      }

      processor.port.onmessageerror = () => {
        fail(`Audio processing failed for the ${speaker === 'You' ? 'microphone' : 'system audio'} stream.`)
      }

      if (context.state !== 'running') {
        await context.resume()
      }
    }

    await installProcessor('Remote', systemStream)
    await installProcessor('You', micStream)

    for (const [speaker, stream] of [['Remote', systemStream], ['You', micStream]] as const) {
      for (const track of stream.getAudioTracks()) {
        track.addEventListener('ended', () => {
          const sourceName = speaker === 'You' ? 'microphone' : 'system audio'
          fail(`${sourceName} input stopped unexpectedly. Windows may have disconnected or changed this audio device (WASAPI error 0x88890004). Check the selected input/output device and restart recording.`)
        }, { once: true })
      }
    }
  } catch (error) {
    stopped = true
    await cleanup()
    throw new Error(errorMessage(error))
  }

  function sendFrame(speaker: AudioSpeaker, values: number[]) {
    const pcm = new Int16Array(values.length)
    for (let index = 0; index < values.length; index += 1) {
      const sample = values[index]
      pcm[index] = sample < 0 ? Math.round(sample * 0x8000) : Math.round(sample * 0x7fff)
    }

    const bytes = pcm.buffer.slice(pcm.byteOffset, pcm.byteOffset + pcm.byteLength)
    const payload: AudioChunkPayload = {
      sessionId,
      speaker,
      pcmBuffer: bytes,
      timestampMs: Date.now() - sessionStartedAt,
    }
    const request = window.vinxaAPI.sendAudioChunk(payload).catch((error: unknown) => {
      fail(`Could not save ${speaker === 'You' ? 'microphone' : 'system'} audio: ${errorMessage(error)}`)
    }).finally(() => pendingChunks.delete(request))
    pendingChunks.add(request)
  }

  async function cleanup() {
    for (const item of processors) {
      item.processor.port.onmessage = null
      item.processor.port.onmessageerror = null
      item.source.disconnect()
      item.processor.disconnect()
      item.silentOutput.disconnect()
      for (const track of item.stream.getTracks()) {
        track.stop()
      }
      if (item.context.state !== 'closed') {
        await item.context.close()
      }
    }
    for (const stream of [systemStream, micStream]) {
      for (const track of stream?.getTracks() ?? []) {
        track.stop()
      }
    }
  }

  return {
    setPaused(value) {
      paused = value
      if (value) {
        pendingSamples.You.length = 0
        pendingSamples.Remote.length = 0
      }
    },
    async stop() {
      if (stopped) {
        return
      }
      stopped = true
      await cleanup()
      await Promise.all(pendingChunks)
      await window.vinxaAPI.stopSession(sessionId)
    },
  }
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}
