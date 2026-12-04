import { useEffect, useMemo, useRef, useState } from 'react'
import {
  AudioLines,
  CheckCircle2,
  Clock3,
  Copy,
  Download,
  Eye,
  EyeOff,
  FileText,
  LockKeyhole,
  Monitor,
  Radio,
  Search,
  Send,
  Settings,
  ShieldCheck,
  Sparkles,
  Square,
  Trash2,
  WifiOff,
  X,
} from 'lucide-react'
import type { AudioCapture } from '../audio/capture'
import { startAudioCapture } from '../audio/capture'
import type {
  AppSettings,
  AudioLevelPayload,
  AudioSpeaker,
  EngineStatus,
  GnaniLanguageCode,
  RecordingState,
  SearchResult,
  SessionDetail,
  SessionRecord,
  TranscriptRecord,
  TranscriptionMode,
} from '../types/ipc'

const DECISION_CUE_PATTERN = /\b(decided|action\s+item|next\s+step|follow[\s-]up|i['’]ll\s+send|deadline|agree(?:d)?)\b/i

interface ToastNotice {
  kind: 'success' | 'error' | 'offline'
  message: string
}

export default function LibraryView() {
  const [recordingState, setRecordingState] = useState<RecordingState>('idle')
  const [activeRecordingId, setActiveRecordingId] = useState<string | null>(null)
  const [query, setQuery] = useState('')
  const [settingsOpen, setSettingsOpen] = useState(false)
  const [privacyOpen, setPrivacyOpen] = useState(false)
  const [audioError, setAudioError] = useState<string | null>(null)
  const [toast, setToast] = useState<ToastNotice | null>(null)
  const [engineStatus, setEngineStatus] = useState<EngineStatus>({ status: 'loading', mode: 'local' })
  const [audioLevels, setAudioLevels] = useState<Record<AudioSpeaker, number>>({ You: 0, Remote: 0 })

  const [sessions, setSessions] = useState<SessionRecord[]>([])
  const [searchResults, setSearchResults] = useState<SearchResult[]>([])
  const [selectedSession, setSelectedSession] = useState<SessionDetail | null>(null)
  const [editedTitle, setEditedTitle] = useState('')
  const [editedNotes, setEditedNotes] = useState('')
  const [editedSummary, setEditedSummary] = useState('')
  const [saveState, setSaveState] = useState<'idle' | 'saving' | 'saved'>('idle')
  const [sessionsLoading, setSessionsLoading] = useState(true)
  const [sessionsRevision, setSessionsRevision] = useState(0)
  const [pushingCrm, setPushingCrm] = useState(false)
  const [exportingMd, setExportingMd] = useState(false)
  const [summarizing, setSummarizing] = useState(false)

  const [settings, setSettings] = useState<AppSettings>({
    mode: 'local',
    gnaniApiKey: '',
    gnaniLanguage: 'indic-auto',
    deepgramApiKey: '',
    crmWebhookUrl: '',
    autoDetect: true,
  })
  const [showGnaniKey, setShowGnaniKey] = useState(false)
  const [showApiKey, setShowApiKey] = useState(false)
  const [savingSettings, setSavingSettings] = useState(false)

  const recordingStateRef = useRef(recordingState)
  const selectedSessionIdRef = useRef<string | null>(null)

  useEffect(() => {
    selectedSessionIdRef.current = selectedSession?.id ?? null
  }, [selectedSession?.id])

  useEffect(() => {
    if (!toast) {
      return
    }
    const timer = window.setTimeout(() => setToast(null), 5_000)
    return () => window.clearTimeout(timer)
  }, [toast])

  useEffect(() => {
    void window.vinxaAPI.getSettings().then(setSettings).catch((error: unknown) => {
      setAudioError(errorMessage(error))
    })
  }, [])

  useEffect(() => {
    let activeSessionId: string | null = null
    let capture: AudioCapture | null = null
    let captureStarting: Promise<AudioCapture> | null = null
    let disposed = false

    const removeRecordingListener = window.vinxaAPI.onRecordingState((state) => {
      recordingStateRef.current = state
      setRecordingState(state)
      if (state === 'idle') {
        setActiveRecordingId(null)
      }
      capture?.setPaused(state === 'paused')
    })

    const removeStartListener = window.vinxaAPI.onSessionStart((sessionId) => {
      if (disposed || activeSessionId === sessionId) {
        return
      }
      activeSessionId = sessionId
      setActiveRecordingId(sessionId)
      setAudioError(null)
      void openSession(sessionId)

      const starting = startAudioCapture(sessionId, {
        onLevel: (payload) => window.vinxaAPI.sendAudioLevel(payload),
        onError: (message) => window.vinxaAPI.reportAudioError(message),
      })
      captureStarting = starting
      void starting.then((startedCapture) => {
        if (disposed || activeSessionId !== sessionId) {
          void startedCapture.stop().catch((error: unknown) => {
            window.vinxaAPI.reportAudioError(errorMessage(error))
          })
          return
        }
        capture = startedCapture
        capture.setPaused(recordingStateRef.current === 'paused')
      }).catch((error: unknown) => {
        const message = errorMessage(error)
        setAudioError(message)
        window.vinxaAPI.reportAudioError(message)
      }).finally(() => {
        if (captureStarting === starting) {
          captureStarting = null
        }
      })
    })

    const removeStopListener = window.vinxaAPI.onSessionStop((sessionId) => {
      if (activeSessionId !== sessionId) {
        return
      }
      activeSessionId = null
      setActiveRecordingId(null)
      const currentCapture = capture
      capture = null
      if (currentCapture) {
        void currentCapture.stop().catch((error: unknown) => {
          window.vinxaAPI.reportAudioError(errorMessage(error))
        })
      } else if (captureStarting) {
        void captureStarting.then((startedCapture) => startedCapture.stop()).catch((error: unknown) => {
          window.vinxaAPI.reportAudioError(errorMessage(error))
          void window.vinxaAPI.stopSession(sessionId)
        })
      } else {
        void window.vinxaAPI.stopSession(sessionId)
      }
    })

    const removeLevelListener = window.vinxaAPI.onAudioLevel(({ speaker, level }) => {
      setAudioLevels((current) => ({ ...current, [speaker]: level }))
    })
    const removeErrorListener = window.vinxaAPI.onAudioError((message) => {
      setAudioError(message)
    })
    const removeEngineListener = window.vinxaAPI.onEngineStatus(setEngineStatus)
    void window.vinxaAPI.getEngineStatus().then(setEngineStatus).catch((error: unknown) => {
      setAudioError(errorMessage(error))
    })

    const removeSegmentListener = window.vinxaAPI.onTranscriptSegment((segment) => {
      if (!segment.isFinal || selectedSessionIdRef.current !== segment.sessionId) {
        return
      }
      setSelectedSession((current) => {
        if (!current || current.id !== segment.sessionId) {
          return current
        }
        const alreadyPresent = current.segments.some(
          (item) => item.timestamp_ms === segment.timestampMs && item.speaker === segment.speaker && item.text === segment.text,
        )
        if (alreadyPresent) {
          return current
        }
        const appended: TranscriptRecord = {
          id: Date.now() + current.segments.length,
          session_id: segment.sessionId,
          speaker: segment.speaker,
          text: segment.text,
          timestamp_ms: segment.timestampMs,
          source: segment.source ?? segment.mode,
          language: segment.language ?? null,
        }
        return {
          ...current,
          segment_count: current.segments.length + 1,
          segments: [...current.segments, appended],
        }
      })
    })

    return () => {
      disposed = true
      removeRecordingListener()
      removeStartListener()
      removeStopListener()
      removeLevelListener()
      removeErrorListener()
      removeEngineListener()
      removeSegmentListener()
      if (capture) {
        void capture.stop().catch((error: unknown) => {
          window.vinxaAPI.reportAudioError(errorMessage(error))
        })
      }
    }
  }, [])

  useEffect(() => window.vinxaAPI.onSessionsChanged(() => {
    setSessionsRevision((revision) => revision + 1)
  }), [])

  useEffect(() => {
    let cancelled = false
    const load = async () => {
      setSessionsLoading(true)
      try {
        if (query.trim()) {
          const results = await window.vinxaAPI.searchSessions(query)
          if (!cancelled) {
            setSearchResults(results)
          }
        } else {
          const records = await window.vinxaAPI.listSessions()
          if (!cancelled) {
            setSessions(records)
            setSearchResults([])
            if (!selectedSessionIdRef.current && records.length > 0) {
              void openSession(records[0].id)
            }
          }
        }
      } catch (error) {
        if (!cancelled) {
          setAudioError(errorMessage(error))
        }
      } finally {
        if (!cancelled) {
          setSessionsLoading(false)
        }
      }
    }
    const timeout = window.setTimeout(() => { void load() }, query.trim() ? 150 : 0)
    return () => {
      cancelled = true
      window.clearTimeout(timeout)
    }
  }, [query, recordingState, sessionsRevision])

  useEffect(() => {
    if (!selectedSession) {
      return
    }
    if (
      editedTitle === selectedSession.title
      && editedNotes === selectedSession.notes
      && editedSummary === selectedSession.summary
    ) {
      return
    }
    const targetId = selectedSession.id
    const nextTitle = editedTitle.trim() || selectedSession.title
    const nextNotes = editedNotes
    const nextSummary = editedSummary
    setSaveState('saving')

    const timer = window.setTimeout(() => {
      void window.vinxaAPI.updateSession(targetId, {
        title: nextTitle,
        notes: nextNotes,
        summary: nextSummary,
      }).then(() => {
        setSelectedSession((current) => (
          current && current.id === targetId
            ? { ...current, title: nextTitle, notes: nextNotes, summary: nextSummary }
            : current
        ))
        setSaveState('saved')
      }).catch((error: unknown) => {
        setSaveState('idle')
        setAudioError(errorMessage(error))
      })
    }, 400)

    return () => window.clearTimeout(timer)
  }, [editedTitle, editedNotes, editedSummary, selectedSession])

  async function openSession(id: string) {
    try {
      const detail = await window.vinxaAPI.getSession(id)
      setSelectedSession(detail)
      setEditedTitle(detail?.title ?? '')
      setEditedNotes(detail?.notes ?? '')
      setEditedSummary(detail?.summary ?? '')
      setSaveState('idle')
    } catch (error) {
      setAudioError(errorMessage(error))
    }
  }

  async function handleGenerateSummary() {
    if (!selectedSession || summarizing) {
      return
    }
    setSummarizing(true)
    try {
      if (editedTitle !== selectedSession.title || editedNotes !== selectedSession.notes) {
        await window.vinxaAPI.updateSession(selectedSession.id, {
          title: editedTitle.trim() || selectedSession.title,
          notes: editedNotes,
        })
      }
      const generated = await window.vinxaAPI.summarizeSession(selectedSession.id)
      setEditedSummary(generated)
      setSelectedSession((current) => (
        current && current.id === selectedSession.id
          ? { ...current, summary: generated }
          : current
      ))
      setSaveState('saved')
      setToast({ kind: 'success', message: 'Meeting summary generated.' })
    } catch (error) {
      setToast({ kind: 'error', message: `Summary failed: ${errorMessage(error)}` })
    } finally {
      setSummarizing(false)
    }
  }

  async function handleExportMd() {
    if (!selectedSession || exportingMd) {
      return
    }
    setExportingMd(true)
    try {
      const result = await window.vinxaAPI.exportSessionMd(selectedSession.id)
      if (!result.canceled && result.filePath) {
        setToast({ kind: 'success', message: `Exported Markdown to ${result.filePath}` })
      }
    } catch (error) {
      setToast({ kind: 'error', message: `Export failed: ${errorMessage(error)}` })
    } finally {
      setExportingMd(false)
    }
  }

  async function handlePushCrm() {
    if (!selectedSession || pushingCrm) {
      return
    }
    setPushingCrm(true)
    try {
      const result = await window.vinxaAPI.pushSessionToCrm(selectedSession.id)
      if (result.ok) {
        setToast({
          kind: 'success',
          message: `Synced ${result.decisionsCount} decision(s) to CRM (HTTP ${result.status ?? 200}).`,
        })
      } else if (result.offline) {
        setToast({
          kind: 'offline',
          message: result.error ?? 'Offline: connect to Wi-Fi to sync CRM',
        })
      } else {
        setToast({
          kind: 'error',
          message: result.error ?? 'CRM sync failed.',
        })
      }
    } catch (error) {
      setToast({ kind: 'error', message: `CRM sync failed: ${errorMessage(error)}` })
    } finally {
      setPushingCrm(false)
    }
  }

  async function handleDeleteSession() {
    if (!selectedSession) {
      return
    }
    if (!window.confirm(`Permanently delete "${selectedSession.title}", its transcript, and .wav audio files?`)) {
      return
    }
    const deletedId = selectedSession.id
    try {
      await window.vinxaAPI.deleteSession(deletedId)
      setSelectedSession(null)
      setSessions((current) => current.filter((session) => session.id !== deletedId))
      setSearchResults((current) => current.filter((result) => result.sessionId !== deletedId))
      setToast({ kind: 'success', message: 'Meeting session and audio files deleted.' })
    } catch (error) {
      setAudioError(errorMessage(error))
    }
  }

  async function handleSaveSettings(nextPartial: Partial<AppSettings>) {
    const next = { ...settings, ...nextPartial }
    setSettings(next)
    setSavingSettings(true)
    try {
      const saved = await window.vinxaAPI.saveSettings(next)
      setSettings(saved)
      const latestStatus = await window.vinxaAPI.getEngineStatus()
      setEngineStatus(latestStatus)
      setToast({ kind: 'success', message: 'Settings saved.' })
    } catch (error) {
      setAudioError(errorMessage(error))
    } finally {
      setSavingSettings(false)
    }
  }

  async function handleCopyConsent() {
    try {
      await window.vinxaAPI.copyConsentNotice()
      setToast({ kind: 'success', message: 'Consent notice copied to clipboard.' })
    } catch (error) {
      setAudioError(errorMessage(error))
    }
  }

  const extractedDecisions = useMemo(
    () => (selectedSession ? extractDecisionsLocally(selectedSession.segments, editedNotes) : []),
    [selectedSession, editedNotes],
  )

  const engineBadge = getEngineBadge(engineStatus)
  const visibleCount = query.trim() ? searchResults.length : sessions.length

  return (
    <div className="dashboard-shell">
      <aside className="library-sidebar">
        <div className="sidebar-header">
          <div className="brand">
            <span className="brand-mark"><AudioLines size={17} /></span>
            <span>vinxa</span>
            <span className="brand-dot">.</span>
          </div>
          <div className="sidebar-header-actions">
            <button
              className="icon-button"
              title="Toggle floating overlay"
              aria-label="Toggle floating overlay"
              onClick={() => window.vinxaAPI.toggleOverlay()}
            >
              <Sparkles size={15} />
            </button>
            <button
              className={`icon-button ${settingsOpen ? 'active' : ''}`}
              title="Settings"
              aria-label="Settings"
              onClick={() => setSettingsOpen(true)}
            >
              <Settings size={15} />
            </button>
          </div>
        </div>

        <div className="sidebar-recorder">
          <button
            className={`record-button full-width ${recordingState !== 'idle' ? 'recording' : ''}`}
            onClick={() => window.vinxaAPI.toggleRecording()}
          >
            {recordingState === 'idle' ? <Radio size={15} /> : <Square size={13} fill="currentColor" />}
            <span>{recordingState === 'idle' ? 'Record' : 'Stop'}</span>
            <kbd>Ctrl+Shift+R</kbd>
          </button>

          <div className={`engine-badge ${engineBadge.tone}`} title={engineStatus.message ?? ''}>
            <span className="engine-badge-dot" />
            <span>{engineBadge.label}</span>
          </div>

          {recordingState !== 'idle' && (
            <div className="compact-meters" aria-label="Audio input levels">
              <CompactMeter speaker="You" level={audioLevels.You} />
              <CompactMeter speaker="Remote" level={audioLevels.Remote} />
            </div>
          )}
        </div>

        <div className="sidebar-search">
          <label className="search-field full-width">
            <Search size={14} />
            <input
              value={query}
              onChange={(event) => setQuery(event.target.value)}
              placeholder="Search transcripts (FTS5)…"
              aria-label="Search transcripts"
            />
            {query && (
              <button
                type="button"
                className="clear-search"
                aria-label="Clear search"
                onClick={() => setQuery('')}
              >
                <X size={12} />
              </button>
            )}
          </label>
          <div className="sidebar-section-label">
            <span>{query.trim() ? 'SEARCH RESULTS' : 'RECENT SESSIONS'}</span>
            <span className="meeting-count">{visibleCount}</span>
          </div>
        </div>

        <div className="sidebar-session-list">
          {query.trim()
            ? searchResults.map((result) => (
              <button
                key={`${result.sessionId}-${result.timestampMs}-${result.speaker}`}
                className={`session-item ${selectedSession?.id === result.sessionId ? 'selected' : ''}`}
                onClick={() => { void openSession(result.sessionId) }}
              >
                <div className="session-item-top">
                  <strong>{result.title}</strong>
                  <time>{formatDuration(result.timestampMs)}</time>
                </div>
                <div className="session-item-meta">
                  <span>{new Date(result.startedAt).toLocaleDateString()}</span>
                  <span>·</span>
                  <span>{result.speaker}</span>
                </div>
                <p className="search-snippet">{renderHighlightedSnippet(result.snippet)}</p>
              </button>
            ))
            : sessions.map((session) => (
              <button
                key={session.id}
                className={`session-item ${selectedSession?.id === session.id ? 'selected' : ''}`}
                onClick={() => { void openSession(session.id) }}
              >
                <div className="session-item-top">
                  <strong>{session.title}</strong>
                  {activeRecordingId === session.id && <span className="live-dot-badge">LIVE</span>}
                </div>
                <div className="session-item-meta">
                  <span>{new Date(session.started_at).toLocaleString()}</span>
                </div>
                <div className="session-item-meta">
                  <Clock3 size={11} />
                  <span>{formatDuration(session.duration_ms)}</span>
                  <span>·</span>
                  <span>{session.segment_count} segments</span>
                </div>
              </button>
            ))}

          {sessionsLoading && <div className="empty-sidebar">Loading sessions…</div>}
          {!sessionsLoading && visibleCount === 0 && (
            <div className="empty-sidebar">
              {query.trim()
                ? `No transcript matches "${query}".`
                : 'No saved meetings yet. Click Record to start.'}
            </div>
          )}
        </div>

        <div className="sidebar-footer">
          <button
            type="button"
            className="privacy-footer-button"
            onClick={() => setPrivacyOpen(true)}
          >
            <LockKeyhole size={13} />
            <span>Privacy Policy & Consent · AES-256</span>
          </button>
        </div>
      </aside>

      <main className="library-main">
        {audioError && (
          <div className="audio-error" role="alert">
            <strong>Audio capture needs attention</strong>
            <span>{audioError}</span>
            <button onClick={() => setAudioError(null)} aria-label="Dismiss audio error">×</button>
          </div>
        )}

        {toast && (
          <div className={`toast-banner ${toast.kind}`} role="status">
            {toast.kind === 'offline' ? <WifiOff size={15} /> : <CheckCircle2 size={15} />}
            <span>{toast.message}</span>
            <button onClick={() => setToast(null)} aria-label="Dismiss notification">×</button>
          </div>
        )}

        {selectedSession ? (
          <div className="session-workspace">
            <header className="session-header">
              <div className="session-title-group">
                <input
                  className="session-title-input"
                  value={editedTitle}
                  onChange={(event) => setEditedTitle(event.target.value)}
                  aria-label="Meeting title"
                />
                <div className="session-meta-bar">
                  <span>{new Date(selectedSession.started_at).toLocaleString()}</span>
                  <span className="meta-dot">•</span>
                  <span><Clock3 size={12} /> {formatDuration(selectedSession.duration_ms)}</span>
                  {selectedSession.app_detected && (
                    <>
                      <span className="meta-dot">•</span>
                      <span className="meta-pill app"><Monitor size={11} /> {selectedSession.app_detected}</span>
                    </>
                  )}
                  <span className="meta-dot">•</span>
                  <span className={`meta-pill ${selectedSession.mode === 'cloud' ? 'hybrid' : 'local'}`}>
                    <ShieldCheck size={11} />
                    {selectedSession.mode === 'cloud' ? 'Hybrid' : 'Local Only'}
                  </span>
                  {saveState !== 'idle' && (
                    <span className="save-indicator">
                      {saveState === 'saving' ? 'Saving…' : 'Saved'}
                    </span>
                  )}
                </div>
              </div>

              <div className="action-toolbar">
                <button
                  className="toolbar-button"
                  disabled={summarizing}
                  onClick={() => { void handleGenerateSummary() }}
                >
                  <Sparkles size={14} />
                  <span>{summarizing ? 'Summarizing…' : 'Generate Summary'}</span>
                </button>
                <button
                  className="toolbar-button"
                  disabled={exportingMd}
                  onClick={() => { void handleExportMd() }}
                >
                  <Download size={14} />
                  <span>{exportingMd ? 'Exporting…' : 'Export .md'}</span>
                </button>
                <button
                  className="toolbar-button primary"
                  disabled={pushingCrm}
                  onClick={() => { void handlePushCrm() }}
                >
                  <Send size={14} />
                  <span>{pushingCrm ? 'Sending…' : 'Send Decisions to CRM'}</span>
                </button>
                <button
                  className="toolbar-button danger"
                  disabled={activeRecordingId === selectedSession.id}
                  title={activeRecordingId === selectedSession.id ? 'Stop recording before deleting' : 'Delete session and audio files'}
                  onClick={() => { void handleDeleteSession() }}
                >
                  <Trash2 size={14} />
                  <span>Delete Session & Audio</span>
                </button>
              </div>
            </header>

            <div className="session-split">
              <section className="transcript-pane" aria-label="Transcript feed">
                <div className="pane-header">
                  <h2><FileText size={14} /> Transcript Feed</h2>
                  <span>{selectedSession.segments.length} segments</span>
                </div>
                <div className="transcript-feed">
                  {selectedSession.segments.length === 0 ? (
                    <div className="empty-pane">
                      {activeRecordingId === selectedSession.id
                        ? 'Listening… final transcript segments will appear here.'
                        : 'No transcript segments were saved for this meeting.'}
                    </div>
                  ) : (
                    selectedSession.segments.map((segment) => (
                      <article key={segment.id} className="transcript-row">
                        <div className="transcript-row-meta">
                          <time>[{formatDuration(segment.timestamp_ms)}]</time>
                          <span className={`speaker-pill ${segment.speaker === 'You' ? 'you' : 'remote'}`}>
                            {segment.speaker}
                          </span>
                        </div>
                        <p>{segment.text}</p>
                      </article>
                    ))
                  )}
                </div>
              </section>

              <section className="notes-pane" aria-label="Consultant notes, summary, and decisions">
                <div className="summary-card">
                  <div className="pane-header">
                    <h2><Sparkles size={14} /> Meeting Summary</h2>
                    <button
                      type="button"
                      className="inline-action-button"
                      disabled={summarizing}
                      onClick={() => { void handleGenerateSummary() }}
                    >
                      {summarizing ? 'Generating…' : editedSummary.trim() ? 'Regenerate' : 'Generate'}
                    </button>
                  </div>
                  <textarea
                    className="summary-textarea"
                    value={editedSummary}
                    onChange={(event) => setEditedSummary(event.target.value)}
                    placeholder="Click Generate to summarize transcript highlights, notes, and decisions offline…"
                  />
                </div>

                <div className="notes-card">
                  <div className="pane-header">
                    <h2>Consultant Notes</h2>
                    <span>Auto-saves</span>
                  </div>
                  <textarea
                    className="notes-textarea"
                    value={editedNotes}
                    onChange={(event) => setEditedNotes(event.target.value)}
                    placeholder="Write meeting notes, action items, or next steps…"
                  />
                </div>

                <div className="decisions-card">
                  <div className="pane-header">
                    <h2><Sparkles size={14} /> Extracted Decisions & Action Items</h2>
                    <span>{extractedDecisions.length}</span>
                  </div>
                  {extractedDecisions.length === 0 ? (
                    <p className="decisions-empty">
                      No decision cues detected yet. Phrases like “decided”, “action item”, “next step”, “follow up”, “I’ll send”, “deadline”, or “agree” appear here automatically.
                    </p>
                  ) : (
                    <ul className="decisions-list">
                      {extractedDecisions.map((item) => (
                        <li key={item}>{item}</li>
                      ))}
                    </ul>
                  )}
                </div>
              </section>
            </div>
          </div>
        ) : (
          <div className="empty-workspace">
            <div className="empty-workspace-card">
              <AudioLines size={28} />
              <h2>Select or record a meeting</h2>
              <p>Choose a session from the left library, search past transcripts with FTS5, or click Record to capture a new meeting.</p>
              <button className="record-button" onClick={() => window.vinxaAPI.toggleRecording()}>
                <Radio size={15} />
                <span>Start recording</span>
              </button>
            </div>
          </div>
        )}
      </main>

      {settingsOpen && (
        <div className="modal-backdrop" role="dialog" aria-modal="true" aria-label="Settings">
          <div className="settings-modal">
            <header className="settings-modal-header">
              <div>
                <div className="eyebrow">PREFERENCES</div>
                <h2>Settings</h2>
              </div>
              <button className="icon-button" aria-label="Close settings" onClick={() => setSettingsOpen(false)}>
                <X size={16} />
              </button>
            </header>

            <div className="settings-modal-body">
              <div className="setting-group">
                <label className="setting-label">Transcription Mode</label>
                <div className="mode-toggle-group">
                  <button
                    type="button"
                    className={`mode-option ${settings.mode === 'local' ? 'active' : ''}`}
                    onClick={() => { void handleSaveSettings({ mode: 'local' satisfies TranscriptionMode }) }}
                  >
                    <strong>Offline Only (Sherpa-ONNX)</strong>
                    <span>Audio never leaves your Windows PC.</span>
                  </button>
                  <button
                    type="button"
                    className={`mode-option ${settings.mode === 'cloud' ? 'active' : ''}`}
                    onClick={() => { void handleSaveSettings({ mode: 'cloud' satisfies TranscriptionMode }) }}
                  >
                    <strong>Hybrid (Gnani AI + Offline Fallback)</strong>
                    <span>Streams to Gnani AI (prisma-v3.0) and falls back to local Sherpa if offline.</span>
                  </button>
                </div>
              </div>

              <div className="setting-group">
                <label className="setting-label" htmlFor="gnani-key-input">Gnani AI API Key (optional)</label>
                <div className="input-with-action">
                  <input
                    id="gnani-key-input"
                    type={showGnaniKey ? 'text' : 'password'}
                    value={settings.gnaniApiKey}
                    onChange={(event) => setSettings((current) => ({ ...current, gnaniApiKey: event.target.value }))}
                    placeholder="Enter GNANI_API_KEY…"
                  />
                  <button
                    type="button"
                    className="icon-button"
                    aria-label={showGnaniKey ? 'Hide Gnani API key' : 'Show Gnani API key'}
                    onClick={() => setShowGnaniKey((visible) => !visible)}
                  >
                    {showGnaniKey ? <EyeOff size={14} /> : <Eye size={14} />}
                  </button>
                </div>
                <span className="setting-hint">Primary online streaming STT (prisma-v3.0). Leave blank to use .env if configured.</span>
              </div>

              <div className="setting-group">
                <label className="setting-label" htmlFor="gnani-lang-select">Gnani Language Mode</label>
                <select
                  id="gnani-lang-select"
                  className="text-input"
                  value={settings.gnaniLanguage}
                  onChange={(event) => {
                    const lang: GnaniLanguageCode = event.target.value === 'en-IN' ? 'en-IN' : 'indic-auto'
                    void handleSaveSettings({ gnaniLanguage: lang })
                  }}
                >
                  <option value="indic-auto">indic-auto (Indian English + Hindi/regional code-mixing)</option>
                  <option value="en-IN">en-IN (Indian English)</option>
                </select>
              </div>

              <div className="setting-group">
                <label className="setting-label" htmlFor="deepgram-key-input">Deepgram API Key (optional)</label>
                <div className="input-with-action">
                  <input
                    id="deepgram-key-input"
                    type={showApiKey ? 'text' : 'password'}
                    value={settings.deepgramApiKey}
                    onChange={(event) => setSettings((current) => ({ ...current, deepgramApiKey: event.target.value }))}
                    placeholder="dg_..."
                  />
                  <button
                    type="button"
                    className="icon-button"
                    aria-label={showApiKey ? 'Hide API key' : 'Show API key'}
                    onClick={() => setShowApiKey((visible) => !visible)}
                  >
                    {showApiKey ? <EyeOff size={14} /> : <Eye size={14} />}
                  </button>
                </div>
                <span className="setting-hint">Used when Hybrid mode is active. Leave blank to use .env if configured.</span>
              </div>

              <div className="setting-group">
                <label className="setting-label" htmlFor="crm-webhook-input">CRM Webhook URL</label>
                <input
                  id="crm-webhook-input"
                  type="url"
                  className="text-input"
                  value={settings.crmWebhookUrl}
                  onChange={(event) => setSettings((current) => ({ ...current, crmWebhookUrl: event.target.value }))}
                  placeholder="https://webhook.site/your-endpoint"
                />
                <span className="setting-hint">Receives JSON payload with session metadata, extracted decisions, and notes.</span>
              </div>

              <div className="setting-toggle-row">
                <div>
                  <strong>Auto-Detect Meetings</strong>
                  <span>Poll Windows titles every 5s for Zoom Meeting, Google Meet, or Microsoft Teams.</span>
                </div>
                <button
                  type="button"
                  role="switch"
                  aria-checked={settings.autoDetect}
                  className={`switch ${settings.autoDetect ? 'on' : ''}`}
                  onClick={() => { void handleSaveSettings({ autoDetect: !settings.autoDetect }) }}
                >
                  <span />
                </button>
              </div>
            </div>

            <footer className="settings-modal-footer">
              <button type="button" className="inline-action-button" onClick={() => { setSettingsOpen(false); setPrivacyOpen(true) }}>
                Privacy Policy & Consent
              </button>
              <div className="settings-modal-actions">
                <button type="button" className="toolbar-button" onClick={() => setSettingsOpen(false)}>Close</button>
                <button
                  type="button"
                  className="toolbar-button primary"
                  disabled={savingSettings}
                  onClick={() => {
                    void handleSaveSettings({
                      gnaniApiKey: settings.gnaniApiKey,
                      gnaniLanguage: settings.gnaniLanguage,
                      deepgramApiKey: settings.deepgramApiKey,
                      crmWebhookUrl: settings.crmWebhookUrl,
                    }).then(() => setSettingsOpen(false))
                  }}
                >
                  {savingSettings ? 'Saving…' : 'Save Settings'}
                </button>
              </div>
            </footer>
          </div>
        </div>
      )}

      {privacyOpen && (
        <div className="modal-backdrop" role="dialog" aria-modal="true" aria-label="Privacy Policy and Consent">
          <div className="settings-modal privacy-modal">
            <header className="settings-modal-header">
              <div>
                <div className="eyebrow">PRIVACY, ENCRYPTION & CONSENT</div>
                <h2>Your Meetings Stay Private</h2>
              </div>
              <button className="icon-button" aria-label="Close privacy policy" onClick={() => setPrivacyOpen(false)}>
                <X size={16} />
              </button>
            </header>

            <div className="settings-modal-body privacy-modal-body">
              <div className="privacy-section">
                <h3><LockKeyhole size={14} /> AES-256-GCM Audio Chunk Encryption</h3>
                <p>
                  Every 100 ms microphone (<code>You</code>) and system audio (<code>Remote</code>) chunk saved to disk is encrypted at rest using <strong>AES-256-GCM</strong> (<code>mic.pcm.enc</code> / <code>system.pcm.enc</code>) with a local 256-bit key protected by Windows DPAPI (<code>safeStorage</code>) in <code>%APPDATA%/vinxa-desktop/</code>.
                </p>
              </div>

              <div className="privacy-section">
                <h3><ShieldCheck size={14} /> Local Model for Full Privacy</h3>
                <p>
                  In <strong>Offline Only (Sherpa-ONNX)</strong> mode, speech recognition runs 100% on your device using the local Zipformer ONNX model—no audio, transcript, or metadata ever leaves your PC.
                </p>
                <p>
                  If you enable <strong>Hybrid</strong> mode, live audio streams over encrypted WSS/TLS to your configured cloud STT provider (Gnani AI or Deepgram) and automatically falls back to the local Sherpa-ONNX model if Wi-Fi drops.
                </p>
              </div>

              <div className="privacy-section">
                <h3>Participant Consent & Transparency</h3>
                <p>
                  No bots join your calls. A visible <code>REC • Local Only</code> status pill and tray indicator show when capture is active. Share this notice in meeting chat before recording:
                </p>
                <blockquote className="consent-quote">
                  “Hey everyone—I'm running local-only live transcription on my laptop for my notes (no cloud bots joining). Let me know if you'd like me to pause.”
                </blockquote>
              </div>

              <div className="privacy-section">
                <h3>Local Storage & Permanent Deletion</h3>
                <p>
                  All transcripts (<code>vinxa.db</code>), settings (<code>settings.json</code>), and encrypted audio chunks live locally in <code>%APPDATA%/vinxa-desktop/</code>. Clicking <strong>Delete Session & Audio</strong> permanently purges both database rows and encrypted audio files.
                </p>
              </div>
            </div>

            <footer className="settings-modal-footer">
              <button type="button" className="toolbar-button" onClick={() => { void handleCopyConsent() }}>
                <Copy size={13} />
                <span>Copy Consent Notice</span>
              </button>
              <button type="button" className="toolbar-button primary" onClick={() => setPrivacyOpen(false)}>
                Got it
              </button>
            </footer>
          </div>
        </div>
      )}
    </div>
  )
}

function getEngineBadge(status: EngineStatus): { label: string; tone: 'ready' | 'loading' | 'error' } {
  if (status.status === 'error') {
    return { label: status.message || 'Engine Error', tone: 'error' }
  }
  if (status.status === 'loading') {
    return { label: status.mode === 'cloud' ? 'Connecting Cloud STT…' : 'Loading Sherpa-ONNX…', tone: 'loading' }
  }
  if (status.mode === 'cloud') {
    return { label: 'Gnani AI + Offline Fallback', tone: 'ready' }
  }
  if (status.mode === 'offline-fallback') {
    return { label: 'Sherpa-ONNX (Offline Fallback)', tone: 'loading' }
  }
  return { label: 'Sherpa-ONNX Ready', tone: 'ready' }
}

function extractDecisionsLocally(segments: TranscriptRecord[], notes: string): string[] {
  const items: string[] = []
  const seen = new Set<string>()
  const pushUnique = (entry: string) => {
    const normalized = entry.trim()
    if (!normalized) {
      return
    }
    const key = normalized.toLowerCase()
    if (!seen.has(key)) {
      seen.add(key)
      items.push(normalized)
    }
  }
  for (const segment of segments) {
    const text = segment.text.trim()
    if (text && DECISION_CUE_PATTERN.test(text)) {
      pushUnique(`[${formatDuration(segment.timestamp_ms)}] ${segment.speaker}: ${text}`)
    }
  }
  for (const rawLine of notes.split(/\r?\n/)) {
    const line = rawLine.replace(/^[-*•]\s*/, '').trim()
    if (line && DECISION_CUE_PATTERN.test(line)) {
      pushUnique(`Note: ${line}`)
    }
  }
  return items
}

function renderHighlightedSnippet(snippet: string) {
  const parts = snippet.split(/(<mark>.*?<\/mark>)/gi)
  return parts.map((part, index) => {
    if (part.toLowerCase().startsWith('<mark>') && part.toLowerCase().endsWith('</mark>')) {
      return <mark key={index}>{part.slice(6, -7)}</mark>
    }
    return <span key={index}>{part}</span>
  })
}

function formatDuration(milliseconds: number): string {
  const seconds = Math.max(0, Math.floor(milliseconds / 1000))
  const minutes = Math.floor(seconds / 60)
  return `${String(minutes).padStart(2, '0')}:${String(seconds % 60).padStart(2, '0')}`
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

function CompactMeter({ speaker, level }: AudioLevelPayload) {
  return (
    <div className="compact-meter">
      <span>{speaker}</span>
      <div className="audio-level-track" role="meter" aria-label={`${speaker} level`} aria-valuemin={0} aria-valuemax={100} aria-valuenow={level}>
        <i style={{ width: `${level}%` }} />
      </div>
    </div>
  )
}
