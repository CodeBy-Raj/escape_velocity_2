import { useEffect, useRef, useState } from 'react'
import {
  AudioLines,
  ChevronDown,
  ChevronUp,
  Copy,
  ExternalLink,
  LockKeyhole,
  Minus,
  Pause,
  Play,
  ShieldCheck,
  Square,
  X,
} from 'lucide-react'
import type {
  AudioLevelPayload,
  AudioSpeaker,
  EngineStatus,
  RecordingState,
  TranscriptSegment,
} from '../types/ipc'

const CONSENT_COPIED_MS = 2_000

export default function OverlayView() {
  const [recordingState, setRecordingState] = useState<RecordingState>('idle')
  const [audioLevels, setAudioLevels] = useState<Record<AudioSpeaker, number>>({ You: 0, Remote: 0 })
  const [audioError, setAudioError] = useState<string | null>(null)
  const [engineStatus, setEngineStatus] = useState<EngineStatus>({ status: 'loading', mode: 'local' })
  const [committedSegments, setCommittedSegments] = useState<TranscriptSegment[]>([])
  const [interimBySpeaker, setInterimBySpeaker] = useState<Partial<Record<AudioSpeaker, TranscriptSegment>>>({})
  const [collapsed, setCollapsed] = useState(false)
  const [copied, setCopied] = useState(false)
  const [elapsedMs, setElapsedMs] = useState(0)
  const [followingLive, setFollowingLive] = useState(true)
  const transcriptRef = useRef<HTMLDivElement>(null)
  const timerStartedAtRef = useRef<number | null>(null)
  const elapsedBeforeRef = useRef(0)
  const previousRecordingStateRef = useRef<RecordingState>('idle')

  useEffect(() => {
    document.body.classList.add('overlay-body')
    return () => document.body.classList.remove('overlay-body')
  }, [])

  useEffect(() => {
    const removeRecordingListener = window.vinxaAPI.onRecordingState(setRecordingState)
    const removeLevelListener = window.vinxaAPI.onAudioLevel(({ speaker, level }) => {
      setAudioLevels((current) => ({ ...current, [speaker]: level }))
    })
    const removeErrorListener = window.vinxaAPI.onAudioError(setAudioError)
    const removeEngineListener = window.vinxaAPI.onEngineStatus(setEngineStatus)
    const removeTranscriptListener = window.vinxaAPI.onTranscriptSegment((segment) => {
      if (segment.isFinal) {
        setInterimBySpeaker((current) => {
          const next = { ...current }
          delete next[segment.speaker]
          return next
        })
        setCommittedSegments((current) => {
          const existingIndex = current.findIndex((existing) => existing.id === segment.id)
          if (existingIndex >= 0) {
            const updated = [...current]
            updated[existingIndex] = segment
            return updated
          }
          return [...current.slice(-49), segment]
        })
        return
      }

      setInterimBySpeaker((current) => ({ ...current, [segment.speaker]: segment }))
    })
    void window.vinxaAPI.getEngineStatus().then(setEngineStatus).catch((error: unknown) => {
      setAudioError(error instanceof Error ? error.message : String(error))
    })
    return () => {
      removeRecordingListener()
      removeLevelListener()
      removeErrorListener()
      removeEngineListener()
      removeTranscriptListener()
    }
  }, [])

  useEffect(() => {
    if (recordingState === 'recording') {
      if (timerStartedAtRef.current === null) {
        if (previousRecordingStateRef.current === 'idle') {
          elapsedBeforeRef.current = 0
          setElapsedMs(0)
        }
        timerStartedAtRef.current = Date.now()
      }
      const interval = window.setInterval(() => {
        setElapsedMs(elapsedBeforeRef.current + Date.now() - (timerStartedAtRef.current ?? Date.now()))
      }, 250)
      previousRecordingStateRef.current = recordingState
      return () => window.clearInterval(interval)
    }

    if (recordingState === 'paused' && timerStartedAtRef.current !== null) {
      elapsedBeforeRef.current += Date.now() - timerStartedAtRef.current
      timerStartedAtRef.current = null
      setElapsedMs(elapsedBeforeRef.current)
    } else if (recordingState === 'idle') {
      timerStartedAtRef.current = null
      elapsedBeforeRef.current = 0
      setElapsedMs(0)
    }
    previousRecordingStateRef.current = recordingState
  }, [recordingState])

  useEffect(() => {
    const timer = window.setTimeout(() => setCopied(false), copied ? CONSENT_COPIED_MS : 0)
    return () => window.clearTimeout(timer)
  }, [copied])

  const visibleSegments = [
    ...committedSegments,
    ...Object.values(interimBySpeaker).filter((segment): segment is TranscriptSegment => Boolean(segment)),
  ].sort((left, right) => left.timestampMs - right.timestampMs)

  useEffect(() => {
    if (followingLive && transcriptRef.current) {
      transcriptRef.current.scrollTop = transcriptRef.current.scrollHeight
    }
  }, [visibleSegments, followingLive])

  const modeLabel = engineStatus.mode === 'cloud'
    ? 'Cloud Stream'
    : engineStatus.mode === 'offline-fallback'
      ? 'Local Only'
      : engineStatus.mode === 'mock'
        ? 'Mock Mode'
        : 'Local Only'
  const statusLabel = recordingState === 'idle'
    ? `Ready • ${modeLabel}`
    : recordingState === 'paused'
      ? `Paused • ${modeLabel}`
      : `REC • ${modeLabel}`
  const elapsedLabel = formatElapsed(elapsedMs)

  async function copyConsentNotice() {
    try {
      await window.vinxaAPI.copyConsentNotice()
      setCopied(true)
    } catch (error) {
      setAudioError(`Could not copy the consent notice: ${error instanceof Error ? error.message : String(error)}`)
    }
  }

  function toggleCollapsed() {
    const nextCollapsed = !collapsed
    setCollapsed(nextCollapsed)
    window.vinxaAPI.resizeOverlay(nextCollapsed)
  }

  return (
    <main className="overlay-shell">
      <div className={`overlay-card${collapsed ? ' collapsed' : ''}`}>
        <header className="overlay-header">
          <div className="overlay-brand">
            {!collapsed && <span className="overlay-logo"><AudioLines size={14} /></span>}
            {!collapsed && <strong>vinxa</strong>}
            <span className={`overlay-status ${recordingState}`}>
              <i />
              {engineStatus.mode !== 'cloud' && <LockKeyhole size={10} className="privacy-lock" />}
              <span>{statusLabel}</span>
            </span>
            {engineStatus.mode === 'cloud' && !collapsed && <span className="offline-ready">Offline Ready</span>}
          </div>
          {!collapsed && (
            <div className="overlay-header-meters">
              <OverlayLevel speaker="You" level={audioLevels.You} />
              <OverlayLevel speaker="Remote" level={audioLevels.Remote} />
            </div>
          )}
          <div className="overlay-controls">
            <span className="overlay-timer" aria-label="Elapsed recording time">{elapsedLabel}</span>
            {recordingState !== 'idle' && <PauseControl recordingState={recordingState} />}
            {recordingState !== 'idle' && <StopControl />}
            <button className="overlay-control" onClick={toggleCollapsed} title={collapsed ? 'Expand overlay' : 'Collapse overlay'} aria-label={collapsed ? 'Expand overlay' : 'Collapse overlay'}>
              {collapsed ? <ChevronDown size={15} /> : <ChevronUp size={15} />}
            </button>
            <button className="overlay-control" onClick={() => window.vinxaAPI.hideOverlay()} title="Hide overlay" aria-label="Hide overlay">
              <X size={15} />
            </button>
          </div>
        </header>

        {!collapsed && (
          <>
            <section className="transcript-area">
              <div
                className="transcript-list"
                ref={transcriptRef}
                onScroll={(event) => {
                  const element = event.currentTarget
                  setFollowingLive(element.scrollHeight - element.scrollTop - element.clientHeight < 28)
                }}
              >
                {visibleSegments.map((segment) => (
                  <TranscriptRow key={`${segment.speaker}-${segment.id}`} segment={segment} />
                ))}
                {visibleSegments.length === 0 && (
                  <div className="overlay-empty">
                    <span className={`empty-wave${recordingState === 'paused' ? ' paused' : ''}`}>
                      {recordingState === 'paused' ? <Pause size={18} /> : <AudioLines size={21} />}
                    </span>
                    <strong>{recordingState === 'idle' ? 'Your captions will appear here' : recordingState === 'paused' ? 'Capture paused' : 'Listening for conversation…'}</strong>
                    <span>{recordingState === 'idle' ? 'Start recording to follow along in real time.' : recordingState === 'paused' ? 'Resume when you’re ready.' : 'Live captions will appear as people speak.'}</span>
                  </div>
                )}
              </div>
              {!followingLive && (
                <button className="live-jump" onClick={() => {
                  setFollowingLive(true)
                  if (transcriptRef.current) {
                    transcriptRef.current.scrollTop = transcriptRef.current.scrollHeight
                  }
                }}>↓ Live</button>
              )}
            </section>
            {audioError && <div className="overlay-error" role="alert">{audioError}</div>}
            <footer className="overlay-footer">
              <span className="privacy-caption"><ShieldCheck size={13} /> Private to this device</span>
              <div className="overlay-actions">
                <button className="overlay-action" onClick={() => void copyConsentNotice()} title="Copy a consent notice">
                  <Copy size={12} /> {copied ? 'Copied!' : 'Copy consent'}
                </button>
                <button className="overlay-action" onClick={() => window.vinxaAPI.openLibrary()} title="Open Library">
                  <ExternalLink size={12} /> Library
                </button>
              </div>
            </footer>
          </>
        )}
      </div>
    </main>
  )
}

function PauseControl({ recordingState }: { recordingState: RecordingState }) {
  const paused = recordingState === 'paused'
  return (
    <button className="overlay-control" onClick={() => window.vinxaAPI.togglePause()} title={paused ? 'Resume (Ctrl+Shift+P)' : 'Pause (Ctrl+Shift+P)'} aria-label={paused ? 'Resume recording' : 'Pause recording'}>
      {paused ? <Play size={14} /> : <Pause size={14} />}
    </button>
  )
}

function StopControl() {
  return (
    <button className="overlay-control stop-control" onClick={() => window.vinxaAPI.toggleRecording()} title="Stop (Ctrl+Shift+R)" aria-label="Stop recording">
      <Square size={12} />
    </button>
  )
}

function OverlayLevel({ speaker, level }: AudioLevelPayload) {
  return (
    <div className={`overlay-level ${speaker === 'You' ? 'you' : 'remote'}`} title={`${speaker} audio level: ${level}%`}>
      <span>{speaker}</span>
      <div className="meter-bars" aria-hidden="true">
        {[0.2, 0.5, 0.8].map((threshold, index) => (
          <i className={level >= threshold * 100 ? 'active' : ''} key={index} />
        ))}
      </div>
    </div>
  )
}

function TranscriptRow({ segment }: { segment: TranscriptSegment }) {
  return (
    <article className={`transcript-segment ${segment.isFinal ? 'final' : 'interim'}`}>
      <div className="caption-meta">
        <span className={`speaker-badge ${segment.speaker === 'You' ? 'you' : 'remote'}`}>{segment.speaker}</span>
        <time>{formatElapsed(segment.timestampMs)}</time>
      </div>
      <p>{segment.text}</p>
    </article>
  )
}

function formatElapsed(milliseconds: number): string {
  const totalSeconds = Math.max(0, Math.floor(milliseconds / 1_000))
  const minutes = Math.floor(totalSeconds / 60).toString().padStart(2, '0')
  const seconds = (totalSeconds % 60).toString().padStart(2, '0')
  return `${minutes}:${seconds}`
}
