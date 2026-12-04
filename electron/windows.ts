import { BrowserWindow } from 'electron'
import { join } from 'node:path'

const isDevelopment = Boolean(process.env.VITE_DEV_SERVER_URL)

function loadView(window: BrowserWindow, view: 'main' | 'overlay') {
  const query = { view }

  if (isDevelopment && process.env.VITE_DEV_SERVER_URL) {
    void window.loadURL(`${process.env.VITE_DEV_SERVER_URL}?view=${view}`)
    return
  }

  void window.loadFile(join(__dirname, '../dist/index.html'), { query })
}

export function createMainWindow(): BrowserWindow {
  const window = new BrowserWindow({
    width: 1100,
    height: 720,
    minWidth: 760,
    minHeight: 540,
    show: false,
    backgroundColor: '#101116',
    webPreferences: {
      preload: join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
    },
  })

  loadView(window, 'main')
  window.once('ready-to-show', () => window.show())
  return window
}

export function createOverlayWindow(): BrowserWindow {
  const window = new BrowserWindow({
    width: 460,
    height: 240,
    frame: false,
    transparent: true,
    alwaysOnTop: true,
    resizable: true,
    skipTaskbar: true,
    show: false,
    webPreferences: {
      preload: join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
    },
  })

  window.setAlwaysOnTop(true, 'screen-saver')
  loadView(window, 'overlay')
  return window
}

export function resizeOverlayWindow(window: BrowserWindow, collapsed: boolean): void {
  const width = collapsed ? 340 : 460
  const height = collapsed ? 52 : 240
  window.setMinimumSize(collapsed ? 340 : 380, collapsed ? 52 : 200)
  window.setSize(width, height, true)
}
