import { app, safeStorage } from 'electron'
import { createCipheriv, randomBytes, randomUUID } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { mkdir, open, type FileHandle } from 'node:fs/promises'
import { join } from 'node:path'
import type { AudioChunkPayload, AudioSpeaker } from '../src/types/ipc'

const SAMPLE_RATE = 16_000
const MAGIC_HEADER = Buffer.from('VXENC01\0', 'ascii') // 8-byte encrypted chunk stream header
const KEY_LENGTH_BYTES = 32
const IV_LENGTH_BYTES = 12

interface AudioFileWriter {
  handle: FileHandle
  fileOffset: number
  pendingWrites: Set<Promise<void>>
}

interface ActiveSession {
  id: string
  key: Buffer
  files: Record<AudioSpeaker, AudioFileWriter>
}

let activeSession: ActiveSession | null = null
let cachedMasterKey: Buffer | null = null

async function getOrCreateMasterKey(): Promise<Buffer> {
  if (cachedMasterKey) {
    return cachedMasterKey
  }

  const userDataDir = app.getPath('userData')
  const keyPath = join(userDataDir, 'audio.key')
  mkdirSync(userDataDir, { recursive: true })

  if (existsSync(keyPath)) {
    const raw = readFileSync(keyPath)
    if (safeStorage.isEncryptionAvailable() && raw.subarray(0, 6).toString('ascii') === 'DPAPI:') {
      const { result: hex } = await safeStorage.decryptStringAsync(raw.subarray(6))
      const decoded = Buffer.from(hex, 'hex')
      if (decoded.length === KEY_LENGTH_BYTES) {
        cachedMasterKey = decoded
        return decoded
      }
    }
    if (raw.length === KEY_LENGTH_BYTES) {
      cachedMasterKey = raw
      return raw
    }
  }

  const generated = randomBytes(KEY_LENGTH_BYTES)
  if (safeStorage.isEncryptionAvailable()) {
    const wrapped = await safeStorage.encryptStringAsync(generated.toString('hex'))
    writeFileSync(keyPath, Buffer.concat([Buffer.from('DPAPI:', 'ascii'), wrapped]))
  } else {
    writeFileSync(keyPath, generated)
  }
  cachedMasterKey = generated
  return generated
}

function encryptAudioChunk(pcm: Buffer, key: Buffer): Buffer {
  const iv = randomBytes(IV_LENGTH_BYTES)
  const cipher = createCipheriv('aes-256-gcm', key, iv)
  const ciphertext = Buffer.concat([cipher.update(pcm), cipher.final()])
  const authTag = cipher.getAuthTag()
  const lengthPrefix = Buffer.alloc(4)
  lengthPrefix.writeUInt32LE(ciphertext.length, 0)
  return Buffer.concat([iv, authTag, lengthPrefix, ciphertext])
}

export async function startSession(): Promise<string> {
  if (activeSession) {
    throw new Error('An audio session is already active.')
  }

  const sessionId = randomUUID()
  const key = await getOrCreateMasterKey()
  const directory = join(app.getPath('userData'), 'sessions', sessionId)
  await mkdir(directory, { recursive: true })

  let micHandle: FileHandle | undefined
  let systemHandle: FileHandle | undefined
  try {
    micHandle = await open(join(directory, 'mic.pcm.enc'), 'w')
    await writeAll(micHandle, MAGIC_HEADER, 0)
    systemHandle = await open(join(directory, 'system.pcm.enc'), 'w')
    await writeAll(systemHandle, MAGIC_HEADER, 0)
  } catch (error) {
    await Promise.allSettled([micHandle?.close(), systemHandle?.close()].filter(Boolean) as Promise<void>[])
    throw new Error(`Could not create encrypted session audio files: ${errorMessage(error)}`)
  }

  activeSession = {
    id: sessionId,
    key,
    files: {
      You: { handle: micHandle, fileOffset: MAGIC_HEADER.length, pendingWrites: new Set() },
      Remote: { handle: systemHandle, fileOffset: MAGIC_HEADER.length, pendingWrites: new Set() },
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

  const encryptedFrame = encryptAudioChunk(Buffer.from(payload.pcmBuffer), session.key)
  const writeOffset = writer.fileOffset
  writer.fileOffset += encryptedFrame.length
  const write = writeAll(writer.handle, encryptedFrame, writeOffset)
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
    throw new Error(`Could not finalize encrypted session audio: ${failures.map((failure) => errorMessage(failure.reason)).join('; ')}`)
  }
}

async function finalizeWriter(writer: AudioFileWriter): Promise<void> {
  try {
    await Promise.all(writer.pendingWrites)
  } finally {
    await writer.handle.close()
  }
}

async function writeAll(handle: FileHandle, buffer: Buffer, position: number): Promise<void> {
  let offset = 0
  while (offset < buffer.length) {
    const { bytesWritten } = await handle.write(buffer, offset, buffer.length - offset, position + offset)
    if (bytesWritten === 0) {
      throw new Error('An encrypted audio file write completed without writing any bytes.')
    }
    offset += bytesWritten
  }
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}
