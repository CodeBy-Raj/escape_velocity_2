import { Notification } from 'electron'
import { execFile } from 'node:child_process'
import type { RecordingState } from '../src/types/ipc'

const POLL_INTERVAL_MS = 5_000
const COOLDOWN_MS = 10 * 60 * 1_000
const MEETING_TITLE_PATTERN = /Zoom Meeting|Google Meet|Microsoft Teams/i

export interface MeetingDetectorOptions {
  getRecordingState: () => RecordingState
  isAutoDetectEnabled: () => boolean
  onDetectedClick: (appName: string) => void
}

function normalizeAppName(matched: string): string {
  const lower = matched.toLowerCase()
  if (lower.includes('zoom')) {
    return 'Zoom Meeting'
  }
  if (lower.includes('google meet')) {
    return 'Google Meet'
  }
  return 'Microsoft Teams'
}

export function startMeetingDetector(options: MeetingDetectorOptions): () => void {
  const lastNotifiedAt = new Map<string, number>()
  let checkInFlight = false
  let stopped = false

  const poll = () => {
    if (stopped || checkInFlight) {
      return
    }
    if (options.getRecordingState() !== 'idle' || !options.isAutoDetectEnabled()) {
      return
    }

    checkInFlight = true
    execFile(
      'powershell',
      [
        '-NoProfile',
        '-Command',
        "Get-Process | Where-Object {$_.MainWindowTitle -ne ''} | Select-Object -ExpandProperty MainWindowTitle",
      ],
      { windowsHide: true, timeout: 4_000 },
      (error, stdout) => {
        checkInFlight = false
        if (stopped || error || !stdout) {
          return
        }
        if (options.getRecordingState() !== 'idle' || !options.isAutoDetectEnabled()) {
          return
        }

        const now = Date.now()
        for (const line of stdout.split(/\r?\n/)) {
          const match = line.match(MEETING_TITLE_PATTERN)
          if (!match) {
            continue
          }
          const appName = normalizeAppName(match[0])
          const previous = lastNotifiedAt.get(appName) ?? 0
          if (now - previous < COOLDOWN_MS) {
            continue
          }
          lastNotifiedAt.set(appName, now)

          if (Notification.isSupported()) {
            const notification = new Notification({
              title: `Call detected (${appName})`,
              body: 'Click to start local-only transcription',
            })
            notification.on('click', () => {
              options.onDetectedClick(appName)
            })
            notification.show()
          }
          break
        }
      },
    )
  }

  const timer = setInterval(poll, POLL_INTERVAL_MS)
  return () => {
    stopped = true
    clearInterval(timer)
  }
}

