import { contextBridge, ipcRenderer } from 'electron'
import type { VinxaAPI } from '../src/types/ipc'

const api: VinxaAPI = {
  onRecordingState(callback) {
    const listener = (_event: Electron.IpcRendererEvent, state: Parameters<typeof callback>[0]) => callback(state)
    ipcRenderer.on('recording:state', listener)
    return () => ipcRenderer.removeListener('recording:state', listener)
  },
  toggleRecording() {
    ipcRenderer.send('recording:toggle')
  },
  togglePause() {
    ipcRenderer.send('recording:pause-toggle')
  },
  toggleOverlay() {
    ipcRenderer.send('overlay:toggle')
  },
  hideOverlay() {
    ipcRenderer.send('overlay:hide')
  },
  openLibrary() {
    ipcRenderer.send('overlay:open-library')
  },
  resizeOverlay(collapsed) {
    ipcRenderer.send('overlay:resize', collapsed)
  },
  copyConsentNotice() {
    return ipcRenderer.invoke('overlay:copy-consent')
  },
  setOverlayIgnoreMouseEvents(ignore) {
    ipcRenderer.send('overlay:ignore-mouse-events', ignore)
  },
  enableLoopbackAudio() {
    return ipcRenderer.invoke('enable-loopback-audio')
  },
  disableLoopbackAudio() {
    return ipcRenderer.invoke('disable-loopback-audio')
  },
  sendAudioChunk(payload) {
    return ipcRenderer.invoke('audio:chunk', payload)
  },
  stopSession(sessionId) {
    return ipcRenderer.invoke('session:stop', sessionId)
  },
  listSessions() {
    return ipcRenderer.invoke('sessions:list')
  },
  getSession(id) {
    return ipcRenderer.invoke('sessions:get', id)
  },
  updateSession(id, input) {
    return ipcRenderer.invoke('sessions:update', id, input)
  },
  searchSessions(query) {
    return ipcRenderer.invoke('sessions:search', query)
  },
  deleteSession(id) {
    return ipcRenderer.invoke('sessions:delete', id)
  },
  summarizeSession(id) {
    return ipcRenderer.invoke('session:summarize', id)
  },
  exportSessionMd(id) {
    return ipcRenderer.invoke('session:export-md', id)
  },
  pushSessionToCrm(id) {
    return ipcRenderer.invoke('session:push-crm', id)
  },
  getSettings() {
    return ipcRenderer.invoke('settings:get')
  },
  saveSettings(settings) {
    return ipcRenderer.invoke('settings:save', settings)
  },
  onSessionsChanged(callback) {
    const listener = () => callback()
    ipcRenderer.on('sessions:changed', listener)
    return () => ipcRenderer.removeListener('sessions:changed', listener)
  },
  sendAudioLevel(payload) {
    ipcRenderer.send('audio:level', payload)
  },
  reportAudioError(message) {
    ipcRenderer.send('audio:capture-error', message)
  },
  onSessionStart(callback) {
    const listener = (_event: Electron.IpcRendererEvent, sessionId: string) => callback(sessionId)
    ipcRenderer.on('session:start', listener)
    return () => ipcRenderer.removeListener('session:start', listener)
  },
  onSessionStop(callback) {
    const listener = (_event: Electron.IpcRendererEvent, sessionId: string) => callback(sessionId)
    ipcRenderer.on('session:stop', listener)
    return () => ipcRenderer.removeListener('session:stop', listener)
  },
  onAudioLevel(callback) {
    const listener = (_event: Electron.IpcRendererEvent, payload: Parameters<typeof callback>[0]) => callback(payload)
    ipcRenderer.on('audio:level', listener)
    return () => ipcRenderer.removeListener('audio:level', listener)
  },
  onAudioError(callback) {
    const listener = (_event: Electron.IpcRendererEvent, message: string) => callback(message)
    ipcRenderer.on('audio:error', listener)
    return () => ipcRenderer.removeListener('audio:error', listener)
  },
  onTranscriptSegment(callback) {
    const listener = (_event: Electron.IpcRendererEvent, segment: Parameters<typeof callback>[0]) => callback(segment)
    ipcRenderer.on('transcript:segment', listener)
    return () => ipcRenderer.removeListener('transcript:segment', listener)
  },
  getEngineStatus() {
    return ipcRenderer.invoke('engine:status')
  },
  setMode(mode) {
    return ipcRenderer.invoke('engine:set-mode', mode)
  },
  retryEngine() {
    return ipcRenderer.invoke('engine:retry')
  },
  onEngineStatus(callback) {
    const listener = (_event: Electron.IpcRendererEvent, status: Parameters<typeof callback>[0]) => callback(status)
    ipcRenderer.on('engine:status', listener)
    return () => ipcRenderer.removeListener('engine:status', listener)
  },
}

contextBridge.exposeInMainWorld('vinxaAPI', api)
