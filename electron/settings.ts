import { app } from 'electron'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import type { AppSettings, GnaniLanguageCode, TranscriptionMode } from '../src/types/ipc'

const DEFAULT_SETTINGS: AppSettings = {
  mode: 'local',
  gnaniApiKey: '',
  gnaniLanguage: 'indic-auto',
  deepgramApiKey: '',
  crmWebhookUrl: '',
  autoDetect: true,
}

let cachedSettings: AppSettings | null = null

function getSettingsPath(): string {
  return join(app.getPath('userData'), 'settings.json')
}

function normalizeSettings(raw: unknown): AppSettings {
  if (!raw || typeof raw !== 'object') {
    return { ...DEFAULT_SETTINGS }
  }
  const obj = raw as Record<string, unknown>
  const mode: TranscriptionMode = obj.mode === 'cloud' ? 'cloud' : 'local'
  const gnaniLanguage: GnaniLanguageCode = obj.gnaniLanguage === 'en-IN' ? 'en-IN' : 'indic-auto'
  return {
    mode,
    gnaniApiKey: typeof obj.gnaniApiKey === 'string' ? obj.gnaniApiKey.trim() : '',
    gnaniLanguage,
    deepgramApiKey: typeof obj.deepgramApiKey === 'string' ? obj.deepgramApiKey.trim() : '',
    crmWebhookUrl: typeof obj.crmWebhookUrl === 'string' ? obj.crmWebhookUrl.trim() : '',
    autoDetect: typeof obj.autoDetect === 'boolean' ? obj.autoDetect : DEFAULT_SETTINGS.autoDetect,
  }
}

export function loadSettings(): AppSettings {
  const settingsPath = getSettingsPath()
  if (!existsSync(settingsPath)) {
    cachedSettings = { ...DEFAULT_SETTINGS }
    return { ...cachedSettings }
  }
  try {
    const raw = readFileSync(settingsPath, 'utf-8')
    cachedSettings = normalizeSettings(JSON.parse(raw))
  } catch {
    cachedSettings = { ...DEFAULT_SETTINGS }
  }
  return { ...cachedSettings }
}

export function getSettings(): AppSettings {
  if (!cachedSettings) {
    return loadSettings()
  }
  return { ...cachedSettings }
}

export function saveSettings(partial: Partial<AppSettings>): AppSettings {
  const current = getSettings()
  const next = normalizeSettings({ ...current, ...partial })
  const settingsPath = getSettingsPath()
  mkdirSync(dirname(settingsPath), { recursive: true })
  writeFileSync(settingsPath, JSON.stringify(next, null, 2), 'utf-8')
  cachedSettings = next
  return { ...next }
}

