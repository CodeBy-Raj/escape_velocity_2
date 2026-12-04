import { initMain } from 'electron-audio-loopback'
import {
  app,
  BrowserWindow,
  clipboard,
  globalShortcut,
  ipcMain,
  Menu,
  nativeImage,
  Tray,
} from 'electron'
import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { loadEnvFile } from 'node:process'
import { createMainWindow, createOverlayWindow, resizeOverlayWindow } from './windows'
import {
  closeDatabase,
  createSession as createDatabaseSession,
  deleteSession as deleteDatabaseSession,
  finishSession as finishDatabaseSession,
  getSession as getDatabaseSession,
  insertSegment,
  initDatabase,
  listSessions,
  searchSessions,
  updateSession as updateDatabaseSession,
} from './db'
import {
  appendAudioChunk,
  startSession as createAudioSession,
  stopSession as closeAudioSession,
} from './audioManager'
import {
  acceptAudioFrame,
  changeTranscriptionMode,
  getCurrentEngineStatus,
  retryLocalTranscriber,
  startTranscriptionSession,
  startTranscriptionQueue,
  stopTranscriptionSession,
  stopTranscriptionQueue,
} from './transcription/queue'
import { exportSessionMarkdown } from './export'
import { pushSessionToCrm } from './crmConnector'
import { startMeetingDetector } from './meetingDetector'
import { getSettings, loadSettings, saveSettings } from './settings'
import { generateMeetingSummary } from './summarizer'
import type {
  AppSettings,
  AudioChunkPayload,
  AudioLevelPayload,
  EngineStatus,
  RecordingState,
  TranscriptSegment,
  TranscriptionMode,
} from '../src/types/ipc'

const envFilePath = join(app.getAppPath(), '.env')
if (existsSync(envFilePath)) {
  loadEnvFile(envFilePath)
}
const envDeepgramApiKey = process.env.DEEPGRAM_API_KEY ?? ''
const envGnaniApiKey = process.env.GNANI_API_KEY || process.env.GNANI_API || ''

initMain()

let mainWindow: BrowserWindow | null = null
let overlayWindow: BrowserWindow | null = null
let tray: Tray | null = null
let stopMeetingDetector: (() => void) | null = null
let recordingState: RecordingState = 'idle'
let isQuitting = false
let quitAfterStop = false
let activeSessionId: string | null = null
let activeSessionStartedAt: number | null = null
const recentTranscriptSegments: TranscriptSegment[] = []
const deletedSessionIds = new Set<string>()
let stopInProgress: Promise<void> | null = null
let pendingStop: {
  sessionId: string
  timer: NodeJS.Timeout
  finalize: () => Promise<void>
} | null = null

function sendToWindows(channel: string, ...args: unknown[]) {
  for (const window of [mainWindow, overlayWindow]) {
    if (window && !window.isDestroyed()) {
      window.webContents.send(channel, ...args)
    }
  }
}

function publishInitialState(window: BrowserWindow) {
  window.webContents.on('did-finish-load', () => {
    if (!window.isDestroyed()) {
      window.webContents.send('recording:state', recordingState)
      window.webContents.send('engine:status', getCurrentEngineStatus())
      for (const segment of recentTranscriptSegments) {
        window.webContents.send('transcript:segment', segment)
      }
      if (activeSessionId && recordingState !== 'idle' && window === mainWindow) {
        window.webContents.send('session:start', activeSessionId)
      }
    }
  })
}

function setRecordingState(state: RecordingState, actionChannel?: string) {
  recordingState = state
  if (actionChannel) {
    sendToWindows(actionChannel)
  }
  sendToWindows('recording:state', recordingState)
  updateTrayMenu()
}

async function startRecording(appDetected?: string) {
  if (recordingState !== 'idle' || activeSessionId) {
    return
  }

  const sessionId = await createAudioSession()
  const startedAt = Date.now()
  try {
    createDatabaseSession({
      id: sessionId,
      title: `Meeting — ${new Date(startedAt).toLocaleString()}`,
      startedAt,
      micWavPath: join(app.getPath('userData'), 'sessions', sessionId, 'mic.pcm.enc'),
      systemWavPath: join(app.getPath('userData'), 'sessions', sessionId, 'system.pcm.enc'),
      appDetected: appDetected ?? null,
      mode: getCurrentEngineStatus().mode,
    })
    sendToWindows('sessions:changed')
  } catch (error) {
    await closeAudioSession(sessionId)
    throw error
  }
  activeSessionId = sessionId
  activeSessionStartedAt = startedAt
  void startTranscriptionSession(sessionId).catch(reportAudioError)
  setRecordingState('recording')
  mainWindow?.webContents.send('session:start', sessionId)
}

async function finishSession(sessionId: string) {
  if (activeSessionId !== sessionId) {
    return
  }
  await stopTranscriptionSession(sessionId)
  await closeAudioSession(sessionId)
  const endedAt = Date.now()
  finishDatabaseSession(sessionId, endedAt, endedAt - (activeSessionStartedAt ?? endedAt))
  sendToWindows('sessions:changed')
  activeSessionId = null
  activeSessionStartedAt = null
  sendToWindows('session:stopped', sessionId)
}

async function requestStopRecording(): Promise<void> {
  const sessionId = activeSessionId
  if (!sessionId) {
    return
  }
  if (stopInProgress) {
    return stopInProgress
  }

  setRecordingState('idle')

  let resolveStop!: () => void
  let rejectStop!: (error: unknown) => void
  stopInProgress = new Promise<void>((resolve, reject) => {
    resolveStop = resolve
    rejectStop = reject
  })
  const stopPromise = stopInProgress

  const finalize = async () => {
    if (pendingStop?.sessionId !== sessionId) {
      return stopPromise
    }
    const pending = pendingStop
    pendingStop = null
    clearTimeout(pending.timer)
    try {
      await finishSession(sessionId)
      resolveStop()
    } catch (error) {
      rejectStop(error)
    } finally {
      stopInProgress = null
    }
    return stopPromise
  }

  pendingStop = {
    sessionId,
    timer: setTimeout(() => {
      void finalize().catch((error: unknown) => {
        sendToWindows('audio:error', `Could not finalize the recording: ${errorMessage(error)}`)
      })
    }, 5_000),
    finalize,
  }
  mainWindow?.webContents.send('session:stop', sessionId)
  return stopPromise
}

async function toggleRecording() {
  if (recordingState === 'idle') {
    await startRecording()
  } else {
    await requestStopRecording()
  }
}

function togglePause() {
  if (recordingState === 'idle') {
    return
  }
  setRecordingState(recordingState === 'recording' ? 'paused' : 'recording', 'recording:pause-toggle')
}

function showLibrary() {
  if (!mainWindow || mainWindow.isDestroyed()) {
    mainWindow = createMainWindow()
    publishInitialState(mainWindow)
    registerMainWindowCloseBehavior()
  }
  mainWindow.show()
  mainWindow.focus()
}

function showOverlay() {
  if (!overlayWindow || overlayWindow.isDestroyed()) {
    overlayWindow = createOverlayWindow()
    publishInitialState(overlayWindow)
    overlayWindow.once('ready-to-show', () => {
      overlayWindow?.show()
      overlayWindow?.focus()
    })
    overlayWindow.on('closed', () => {
      overlayWindow = null
    })
    return
  }
  overlayWindow.show()
  overlayWindow.focus()
}

function toggleOverlay() {
  if (!overlayWindow || overlayWindow.isDestroyed()) {
    overlayWindow = createOverlayWindow()
    publishInitialState(overlayWindow)
    overlayWindow.once('ready-to-show', () => overlayWindow?.show())
    overlayWindow.on('closed', () => {
      overlayWindow = null
    })
    return
  }

  if (overlayWindow.isVisible()) {
    overlayWindow.hide()
  } else {
    overlayWindow.show()
  }
}

function updateTrayMenu() {
  if (!tray) {
    return
  }

  const recordingLabel = recordingState === 'idle' ? 'Start Recording' : 'Stop Recording'
  tray.setContextMenu(
    Menu.buildFromTemplate([
      { label: 'Show Library', click: showLibrary },
      { label: 'Toggle Overlay', click: toggleOverlay },
      { label: recordingLabel, click: () => { void toggleRecording().catch(reportAudioError) } },
      { type: 'separator' },
      { label: 'Quit', click: () => { isQuitting = true; app.quit() } },
    ]),
  )
}

function registerMainWindowCloseBehavior() {
  mainWindow?.on('close', (event) => {
    if (!isQuitting) {
      event.preventDefault()
      mainWindow?.hide()
    }
  })
  mainWindow?.on('closed', () => {
    mainWindow = null
  })
}

function createTray() {
  const icon = nativeImage.createFromPath(join(__dirname, '../resources/tray-icon.png'))
  tray = new Tray(icon)
  tray.setToolTip('Vinxa')
  updateTrayMenu()
}

function registerIpcHandlers() {
  ipcMain.on('recording:toggle', () => {
    void toggleRecording().catch(reportAudioError)
  })
  ipcMain.on('recording:pause-toggle', togglePause)
  ipcMain.on('overlay:toggle', toggleOverlay)
  ipcMain.on('overlay:hide', () => overlayWindow?.hide())
  ipcMain.on('overlay:open-library', showLibrary)
  ipcMain.on('overlay:resize', (_event, collapsed: boolean) => {
    if (typeof collapsed !== 'boolean') {
      return
    }
    if (overlayWindow && !overlayWindow.isDestroyed()) {
      resizeOverlayWindow(overlayWindow, collapsed)
    }
  })
  ipcMain.handle('overlay:copy-consent', async () => {
    await clipboard.writeText("Hey everyone—I'm running local-only live transcription on my laptop for my notes (no cloud bots joining). Let me know if you'd like me to pause.")
  })
  ipcMain.on('overlay:ignore-mouse-events', (_event, ignore: boolean) => {
    overlayWindow?.setIgnoreMouseEvents(ignore, { forward: true })
  })
  ipcMain.handle('session:start', async () => {
    await startRecording()
    return activeSessionId
  })
  ipcMain.handle('session:stop', async (_event, sessionId: string) => {
    if (pendingStop?.sessionId === sessionId) {
      return pendingStop.finalize()
    }
    await finishSession(sessionId)
  })
  ipcMain.handle('audio:chunk', async (_event, payload: AudioChunkPayload) => {
    await appendAudioChunk(payload)
    acceptAudioFrame(payload)
  })
  ipcMain.handle('sessions:list', () => listSessions())
  ipcMain.handle('sessions:get', (_event, id: string) => getDatabaseSession(id))
  ipcMain.handle('sessions:update', (_event, id: string, input: { title?: string; notes?: string; summary?: string }) => {
    updateDatabaseSession(id, input)
    sendToWindows('sessions:changed')
  })
  ipcMain.handle('sessions:search', (_event, query: string) => searchSessions(query))
  ipcMain.handle('session:summarize', (_event, id: string) => {
    const session = getDatabaseSession(id)
    if (!session) {
      throw new Error('Meeting session not found.')
    }
    const summary = generateMeetingSummary(session)
    updateDatabaseSession(id, { summary })
    sendToWindows('sessions:changed')
    return summary
  })
  ipcMain.handle('session:export-md', async (_event, id: string) => {
    const session = getDatabaseSession(id)
    if (!session) {
      throw new Error('Meeting session not found.')
    }
    return exportSessionMarkdown(session, mainWindow)
  })
  ipcMain.handle('session:push-crm', async (_event, id: string) => {
    const session = getDatabaseSession(id)
    if (!session) {
      throw new Error('Meeting session not found.')
    }
    return pushSessionToCrm(session, getSettings().crmWebhookUrl)
  })
  ipcMain.handle('settings:get', () => getSettings())
  ipcMain.handle('settings:save', async (_event, input: Partial<AppSettings>) => {
    const previous = getSettings()
    const updated = saveSettings(input)
    if (updated.gnaniApiKey) {
      process.env.GNANI_API_KEY = updated.gnaniApiKey
    } else if (envGnaniApiKey) {
      process.env.GNANI_API_KEY = envGnaniApiKey
    } else {
      delete process.env.GNANI_API_KEY
    }
    process.env.GNANI_LANGUAGE = updated.gnaniLanguage
    if (updated.deepgramApiKey) {
      process.env.DEEPGRAM_API_KEY = updated.deepgramApiKey
    } else if (envDeepgramApiKey) {
      process.env.DEEPGRAM_API_KEY = envDeepgramApiKey
    } else {
      delete process.env.DEEPGRAM_API_KEY
    }
    if (
      updated.mode !== previous.mode
      || (updated.mode === 'cloud' && (
        updated.gnaniApiKey !== previous.gnaniApiKey
        || updated.gnaniLanguage !== previous.gnaniLanguage
        || updated.deepgramApiKey !== previous.deepgramApiKey
      ))
    ) {
      await changeTranscriptionMode(updated.mode)
    }
    return updated
  })
  ipcMain.handle('sessions:delete', (_event, id: string) => {
    if (id === activeSessionId) {
      throw new Error('Stop the active recording before deleting this meeting.')
    }
    deletedSessionIds.add(id)
    try {
      deleteDatabaseSession(id)
      for (let index = recentTranscriptSegments.length - 1; index >= 0; index -= 1) {
        if (recentTranscriptSegments[index].sessionId === id) {
          recentTranscriptSegments.splice(index, 1)
        }
      }
      sendToWindows('sessions:changed')
    } catch (error) {
      deletedSessionIds.delete(id)
      throw error
    }
  })
  ipcMain.on('audio:level', (_event, payload: AudioLevelPayload) => {
    if (
      (payload.speaker === 'You' || payload.speaker === 'Remote')
      && Number.isFinite(payload.level)
    ) {
      sendToWindows('audio:level', {
        speaker: payload.speaker,
        level: Math.max(0, Math.min(100, payload.level)),
      } satisfies AudioLevelPayload)
    }
  })
  ipcMain.on('audio:capture-error', (_event, message: string) => {
    reportAudioError(message)
  })
  ipcMain.handle('engine:status', () => getCurrentEngineStatus())
  ipcMain.handle('engine:set-mode', async (_event, mode: TranscriptionMode): Promise<EngineStatus> => {
    if (mode !== 'local' && mode !== 'cloud') {
      throw new Error('Unsupported transcription mode.')
    }
    return changeTranscriptionMode(mode)
  })
  ipcMain.handle('engine:retry', async (): Promise<EngineStatus> => {
    return retryLocalTranscriber()
  })
}

function reportAudioError(error: unknown) {
  const message = error instanceof Error ? error.message : String(error)
  sendToWindows('audio:error', message)
  void requestStopRecording().catch((stopError: unknown) => {
    sendToWindows('audio:error', `Could not finalize the recording: ${errorMessage(stopError)}`)
  })
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

function registerShortcuts() {
  globalShortcut.register('CommandOrControl+Shift+R', () => {
    void toggleRecording().catch(reportAudioError)
  })
  globalShortcut.register('CommandOrControl+Shift+P', togglePause)
  globalShortcut.register('CommandOrControl+Shift+O', toggleOverlay)
}

app.whenReady().then(() => {
  const initialSettings = loadSettings()
  if (initialSettings.gnaniApiKey) {
    process.env.GNANI_API_KEY = initialSettings.gnaniApiKey
  } else if (envGnaniApiKey) {
    process.env.GNANI_API_KEY = envGnaniApiKey
  }
  process.env.GNANI_LANGUAGE = initialSettings.gnaniLanguage
  if (initialSettings.deepgramApiKey) {
    process.env.DEEPGRAM_API_KEY = initialSettings.deepgramApiKey
  }
  initDatabase()
  mainWindow = createMainWindow()
  publishInitialState(mainWindow)
  registerMainWindowCloseBehavior()
  overlayWindow = createOverlayWindow()
  publishInitialState(overlayWindow)
  overlayWindow.on('closed', () => {
    overlayWindow = null
  })
  createTray()
  registerIpcHandlers()
  registerShortcuts()
  startTranscriptionQueue((segment) => {
    if (deletedSessionIds.has(segment.sessionId)) {
      return
    }
    if (segment.isFinal) {
      try {
        insertSegment({
          sessionId: segment.sessionId,
          speaker: segment.speaker,
          text: segment.text,
          timestampMs: segment.timestampMs,
          source: segment.source ?? segment.mode,
          language: segment.language,
        })
        sendToWindows('sessions:changed')
      } catch (error) {
        sendToWindows('audio:error', `Could not save a transcript segment: ${errorMessage(error)}`)
      }
    }
    const existingIndex = recentTranscriptSegments.findIndex((recent) => recent.id === segment.id)
    if (existingIndex >= 0) {
      recentTranscriptSegments[existingIndex] = segment
    } else {
      recentTranscriptSegments.push(segment)
    }
    if (recentTranscriptSegments.length > 100) {
      recentTranscriptSegments.shift()
    }
    sendToWindows('transcript:segment', segment)
  }, (status) => {
    sendToWindows('engine:status', status)
    sendToWindows('engine:mode', status.mode)
  })
  if (initialSettings.mode === 'cloud') {
    void changeTranscriptionMode('cloud')
  }
  stopMeetingDetector = startMeetingDetector({
    getRecordingState: () => recordingState,
    isAutoDetectEnabled: () => getSettings().autoDetect,
    onDetectedClick: (appName) => {
      showOverlay()
      void startRecording(appName).catch(reportAudioError)
    },
  })
  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) {
      showLibrary()
    } else {
      showLibrary()
    }
  })
})

app.on('will-quit', () => {
  stopMeetingDetector?.()
  stopMeetingDetector = null
  globalShortcut.unregisterAll()
  stopTranscriptionQueue()
  closeDatabase()
})

app.on('before-quit', (event) => {
  if (activeSessionId || stopInProgress) {
    if (quitAfterStop) {
      return
    }
    event.preventDefault()
    quitAfterStop = true
    isQuitting = true
    void requestStopRecording()
      .catch((error: unknown) => {
        sendToWindows('audio:error', `Could not finalize the recording before quitting: ${errorMessage(error)}`)
      })
      .finally(() => app.quit())
    return
  }
  isQuitting = true
})
