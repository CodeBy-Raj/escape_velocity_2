import { app } from 'electron'
import { rmSync } from 'node:fs'
import { join, resolve, sep } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import type {
  SearchResult,
  SessionDetail,
  SessionRecord,
  TranscriptRecord,
} from '../src/types/ipc'

interface CreateSessionInput {
  id: string
  title: string
  startedAt: number
  micWavPath: string
  systemWavPath: string
  appDetected?: string | null
  mode: string
}

interface UpdateSessionInput {
  title?: string
  notes?: string
  summary?: string
}

let database: DatabaseSync | null = null

export function initDatabase(): void {
  if (database) {
    return
  }

  const db = new DatabaseSync(join(app.getPath('userData'), 'vinxa.db'))
  db.exec('PRAGMA foreign_keys = ON; PRAGMA journal_mode = WAL;')
  executeTransaction(db, () => db.exec(`
    CREATE TABLE IF NOT EXISTS sessions (
      id TEXT PRIMARY KEY,
      title TEXT NOT NULL,
      started_at INTEGER NOT NULL,
      ended_at INTEGER,
      duration_ms INTEGER DEFAULT 0,
      app_detected TEXT,
      notes TEXT DEFAULT '',
      summary TEXT DEFAULT '',
      mic_wav_path TEXT,
      system_wav_path TEXT,
      mode TEXT DEFAULT 'local'
    );

    CREATE TABLE IF NOT EXISTS segments (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      session_id TEXT NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
      speaker TEXT NOT NULL,
      text TEXT NOT NULL,
      timestamp_ms INTEGER NOT NULL,
      source TEXT DEFAULT 'local',
      language TEXT
    );

    CREATE VIRTUAL TABLE IF NOT EXISTS segments_fts USING fts5(
      text,
      speaker,
      session_id UNINDEXED,
      content='segments',
      content_rowid='id'
    );

    CREATE TRIGGER IF NOT EXISTS segments_ai AFTER INSERT ON segments BEGIN
      INSERT INTO segments_fts(rowid, text, speaker, session_id)
      VALUES (new.id, new.text, new.speaker, new.session_id);
    END;

    CREATE TRIGGER IF NOT EXISTS segments_ad AFTER DELETE ON segments BEGIN
      INSERT INTO segments_fts(segments_fts, rowid, text, speaker, session_id)
      VALUES ('delete', old.id, old.text, old.speaker, old.session_id);
    END;
  `))
  const segmentColumns = db.prepare('PRAGMA table_info(segments)').all() as Array<{ name?: string }>
  if (!segmentColumns.some((column) => column.name === 'language')) {
    db.exec('ALTER TABLE segments ADD COLUMN language TEXT;')
  }
  database = db
}

export function closeDatabase(): void {
  database?.close()
  database = null
}

export function createSession(input: CreateSessionInput): void {
  const db = getDatabase()
  db.prepare(`
    INSERT INTO sessions (
      id, title, started_at, mic_wav_path, system_wav_path, app_detected, mode
    ) VALUES (
      @id, @title, @startedAt, @micWavPath, @systemWavPath, @appDetected, @mode
    )
  `).run({
    ...input,
    title: input.title || `Meeting — ${new Date(input.startedAt).toLocaleString()}`,
    appDetected: input.appDetected ?? null,
  })
}

export function finishSession(id: string, endedAt: number, durationMs: number): void {
  const result = getDatabase().prepare(`
    UPDATE sessions SET ended_at = ?, duration_ms = ? WHERE id = ?
  `).run(endedAt, Math.max(0, durationMs), id)
  if (result.changes === 0) {
    throw new Error(`Cannot finish unknown session ${id}.`)
  }
}

export function insertSegment(input: {
  sessionId: string
  speaker: string
  text: string
  timestampMs: number
  source: string
  language?: string
}): void {
  const text = input.text.trim()
  if (!text) {
    return
  }
  getDatabase().prepare(`
    INSERT INTO segments (session_id, speaker, text, timestamp_ms, source, language)
    VALUES (@sessionId, @speaker, @text, @timestampMs, @source, @language)
  `).run({ ...input, text, language: input.language ?? null })
}

export function listSessions(): SessionRecord[] {
  const rows = getDatabase().prepare(`
    SELECT sessions.*, COUNT(segments.id) AS segment_count
    FROM sessions
    LEFT JOIN segments ON segments.session_id = sessions.id
    GROUP BY sessions.id
    ORDER BY sessions.started_at DESC
  `).all()
  return rows.map(toSessionRecord)
}

export function getSession(id: string): SessionDetail | null {
  const db = getDatabase()
  const sessionRow = db.prepare(`
    SELECT sessions.*, COUNT(segments.id) AS segment_count
    FROM sessions
    LEFT JOIN segments ON segments.session_id = sessions.id
    WHERE sessions.id = ?
    GROUP BY sessions.id
  `).get(id)
  if (!sessionRow) {
    return null
  }
  const session = toSessionRecord(sessionRow)
  const segmentRows = db.prepare(`
    SELECT id, session_id, speaker, text, timestamp_ms, source, language
    FROM segments WHERE session_id = ? ORDER BY timestamp_ms ASC, id ASC
  `).all(id)
  const segments = segmentRows.map(toTranscriptRecord)
  return { ...session, segments }
}

export function updateSession(id: string, input: UpdateSessionInput): void {
  const fields: string[] = []
  const values: string[] = []
  for (const field of ['title', 'notes', 'summary'] as const) {
    const value = input[field]
    if (value !== undefined) {
      fields.push(`${field} = ?`)
      values.push(value)
    }
  }
  if (fields.length === 0) {
    return
  }
  values.push(id)
  const result = getDatabase().prepare(`UPDATE sessions SET ${fields.join(', ')} WHERE id = ?`).run(...values)
  if (result.changes === 0) {
    throw new Error(`Cannot update unknown session ${id}.`)
  }
}

export function searchSessions(query: string): SearchResult[] {
  const tokens = query.match(/[\p{L}\p{N}_]+/gu) ?? []
  if (tokens.length === 0) {
    return []
  }
  const matchExpression = tokens
    .map((token) => `"${token.replaceAll('"', '""')}"`)
    .join(' AND ')
  const rows = getDatabase().prepare(`
    SELECT
      sessions.id AS sessionId,
      sessions.title,
      sessions.started_at AS startedAt,
      segments.timestamp_ms AS timestampMs,
      segments.speaker,
      snippet(segments_fts, 0, '<mark>', '</mark>', '…', 12) AS snippet
    FROM segments_fts
    JOIN segments ON segments.id = segments_fts.rowid
    JOIN sessions ON sessions.id = segments.session_id
    WHERE segments_fts MATCH ?
    ORDER BY sessions.started_at DESC, segments.timestamp_ms ASC
  `).all(matchExpression)
  return rows.map(toSearchResult)
}

export function deleteSession(id: string): void {
  if (!/^[\da-f-]{36}$/i.test(id)) {
    throw new Error('The session ID is invalid.')
  }
  const db = getDatabase()
  const sessionsRoot = resolve(app.getPath('userData'), 'sessions')
  const sessionDirectory = resolve(sessionsRoot, id)
  if (!sessionDirectory.startsWith(`${sessionsRoot}${sep}`)) {
    throw new Error('Refusing to delete a session directory outside the sessions folder.')
  }

  const deleted = executeTransaction(db, () => {
    const session = db.prepare('SELECT id FROM sessions WHERE id = ?').get(id)
    if (!session) {
      return false
    }
    db.prepare('DELETE FROM sessions WHERE id = ?').run(id)
    return true
  })
  if (!deleted) {
    return
  }

  rmSync(sessionDirectory, { recursive: true, force: true })
}

function getDatabase(): DatabaseSync {
  if (!database) {
    throw new Error('The session database has not been initialized.')
  }
  return database
}

function executeTransaction<T>(db: DatabaseSync, operation: () => T): T {
  db.exec('BEGIN')
  try {
    const result = operation()
    db.exec('COMMIT')
    return result
  } catch (error) {
    try {
      db.exec('ROLLBACK')
    } catch (rollbackError) {
      throw new AggregateError(
        [error, rollbackError],
        'The SQLite operation failed and its transaction could not be rolled back.',
      )
    }
    throw error
  }
}

function toSessionRecord(row: Record<string, unknown>): SessionRecord {
  return {
    id: requiredString(row, 'id'),
    title: requiredString(row, 'title'),
    started_at: requiredNumber(row, 'started_at'),
    ended_at: nullableNumber(row, 'ended_at'),
    duration_ms: requiredNumber(row, 'duration_ms'),
    app_detected: nullableString(row, 'app_detected'),
    notes: requiredString(row, 'notes'),
    summary: requiredString(row, 'summary'),
    mic_wav_path: nullableString(row, 'mic_wav_path'),
    system_wav_path: nullableString(row, 'system_wav_path'),
    mode: requiredString(row, 'mode'),
    segment_count: requiredNumber(row, 'segment_count'),
  }
}

function toTranscriptRecord(row: Record<string, unknown>): TranscriptRecord {
  const speaker = requiredString(row, 'speaker')
  if (speaker !== 'You' && speaker !== 'Remote') {
    throw new Error(`The database contains unsupported transcript speaker "${speaker}".`)
  }
  return {
    id: requiredNumber(row, 'id'),
    session_id: requiredString(row, 'session_id'),
    speaker,
    text: requiredString(row, 'text'),
    timestamp_ms: requiredNumber(row, 'timestamp_ms'),
    source: requiredString(row, 'source'),
    language: nullableString(row, 'language'),
  }
}

function toSearchResult(row: Record<string, unknown>): SearchResult {
  const speaker = requiredString(row, 'speaker')
  if (speaker !== 'You' && speaker !== 'Remote') {
    throw new Error(`The database contains unsupported transcript speaker "${speaker}".`)
  }
  return {
    sessionId: requiredString(row, 'sessionId'),
    title: requiredString(row, 'title'),
    startedAt: requiredNumber(row, 'startedAt'),
    timestampMs: requiredNumber(row, 'timestampMs'),
    speaker,
    snippet: requiredString(row, 'snippet'),
  }
}

function requiredString(row: Record<string, unknown>, key: string): string {
  const value = row[key]
  if (typeof value !== 'string') {
    throw new Error(`The database returned an invalid "${key}" value.`)
  }
  return value
}

function nullableString(row: Record<string, unknown>, key: string): string | null {
  const value = row[key]
  if (value === null || value === undefined) {
    return null
  }
  if (typeof value !== 'string') {
    throw new Error(`The database returned an invalid "${key}" value.`)
  }
  return value
}

function requiredNumber(row: Record<string, unknown>, key: string): number {
  const value = row[key]
  if (typeof value === 'number') {
    return value
  }
  if (typeof value === 'bigint' && value >= BigInt(Number.MIN_SAFE_INTEGER) && value <= BigInt(Number.MAX_SAFE_INTEGER)) {
    return Number(value)
  }
  throw new Error(`The database returned an invalid "${key}" value.`)
}

function nullableNumber(row: Record<string, unknown>, key: string): number | null {
  return row[key] === null || row[key] === undefined ? null : requiredNumber(row, key)
}
