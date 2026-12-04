import { app } from 'electron'
import { randomUUID } from 'node:crypto'
import { mkdir, open, type FileHandle } from 'node:fs/promises'
import { join } from 'node:path'
import type { AudioChunkPayload, AudioSpeaker } from '../src/types/ipc'

const WAV_HEADER_SIZE = 44
const SAMPLE_RATE = 16_000
const MAX_WAV_DATA_SIZE = 0xffff_ffff - 36

interface AudioFileWriter {
  handle: FileHandle
  dataBytes: number
  pendingWrites: Set<Promise<void>>
}

interface ActiveSession {
  id: string
  files: Record<AudioSpeaker, AudioFileWriter>
}

let activeSession: ActiveSession | null = null

export async function startSession(): Promise<string> {
  if (activeSession) {
    throw new Error('An audio session is already active.')
  }

  const sessionId = randomUUID()
  const directory = join(app.getPath('userData'), 'sessions', sessionId)
  await mkdir(directory, { recursive: true })

  let micHandle: FileHandle | undefined
  let systemHandle: FileHandle | undefined
  try {
    micHandle = await open(join(directory, 'mic.wav'), 'w')
    await writeAll(micHandle, Buffer.alloc(WAV_HEADER_SIZE), 0)
    systemHandle = await open(join(directory, 'system.wav'), 'w')
    await writeAll(systemHandle, Buffer.alloc(WAV_HEADER_SIZE), 0)
  } catch (error) {
    await Promise.allSettled([micHandle?.close(), systemHandle?.close()].filter(Boolean) as Promise<void>[])
    throw new Error(`Could not create session audio files: ${errorMessage(error)}`)
  }

  activeSession = {
    id: sessionId,
    files: {
      You: { handle: micHandle, dataBytes: 0, pendingWrites: new Set() },
      Remote: { handle: systemHandle, dataBytes: 0, pendingWrites: new Set() },
    },
  }
  return sessionId
}

export async function appendAudioChunk(payload: AudioChunkPayload): Promise<void> {
  if (!payload || (payload.speaker !== 'You' && payload.speaker !== 'Remote')) {
    throw new Error('The audio chunk has an unsupported speaker.')
  }
  const session = activeSession
  if (!session || payload.sessionId !== session.id) {
    throw new Error('The audio chunk does not belong to the active recording session.')
  }
  if (
    !Number.isFinite(payload.timestampMs)
    || !payload.pcmBuffer
    || payload.pcmBuffer.byteLength !== SAMPLE_RATE / 10 * 2
  ) {
    throw new Error('An audio frame must contain exactly 100 ms of 16 kHz mono Int16 PCM.')
  }

  const writer = session.files[payload.speaker]
  if (!writer) {
    throw new Error('The audio chunk has an unsupported speaker.')
  }

  const pcm = Buffer.from(payload.pcmBuffer)
  if (writer.dataBytes + pcm.length > MAX_WAV_DATA_SIZE) {
    throw new Error(`The ${payload.speaker} WAV file has reached the standard WAV size limit.`)
  }

  const fileOffset = WAV_HEADER_SIZE + writer.dataBytes
  writer.dataBytes += pcm.length
  const write = writeAll(writer.handle, pcm, fileOffset)
  writer.pendingWrites.add(write)
  try {
    await write
  } finally {
    writer.pendingWrites.delete(write)
  }

}

export async function stopSession(sessionId: string): Promise<void> {
  const session = activeSession
  if (!session || session.id !== sessionId) {
    return
  }

  activeSession = null
  const results = await Promise.allSettled(
    (Object.values(session.files) as AudioFileWriter[]).flatMap((writer) => [
      ...writer.pendingWrites,
      finalizeWriter(writer),
    ]),
  )

  const failures = results.filter((result): result is PromiseRejectedResult => result.status === 'rejected')
  if (failures.length > 0) {
    throw new Error(`Could not finalize session audio: ${failures.map((failure) => errorMessage(failure.reason)).join('; ')}`)
  }
}

async function finalizeWriter(writer: AudioFileWriter): Promise<void> {
  try {
    await Promise.all(writer.pendingWrites)
    await writeAll(writer.handle, createWavHeader(writer.dataBytes), 0)
  } finally {
    await writer.handle.close()
  }
}

function createWavHeader(dataSize: number): Buffer {
  const header = Buffer.alloc(WAV_HEADER_SIZE)
  header.write('RIFF', 0)
  header.writeUInt32LE(36 + dataSize, 4)
  header.write('WAVE', 8)
  header.write('fmt ', 12)
  header.writeUInt32LE(16, 16)
  header.writeUInt16LE(1, 20)
  header.writeUInt16LE(1, 22)
  header.writeUInt32LE(SAMPLE_RATE, 24)
  header.writeUInt32LE(SAMPLE_RATE * 2, 28)
  header.writeUInt16LE(2, 32)
  header.writeUInt16LE(16, 34)
  header.write('data', 36)
  header.writeUInt32LE(dataSize, 40)
  return header
}

async function writeAll(handle: FileHandle, buffer: Buffer, position: number): Promise<void> {
  let offset = 0
  while (offset < buffer.length) {
    const { bytesWritten } = await handle.write(buffer, offset, buffer.length - offset, position + offset)
    if (bytesWritten === 0) {
      throw new Error('A WAV file write completed without writing any bytes.')
    }
    offset += bytesWritten
  }
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}
