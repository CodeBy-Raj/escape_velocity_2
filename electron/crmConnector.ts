import type { CrmPushResult, SessionDetail, TranscriptRecord } from '../src/types/ipc'

const DECISION_CUE_PATTERN = /\b(decided|action\s+item|next\s+step|follow[\s-]up|i['’]ll\s+send|deadline|agree(?:d)?)\b/i

function formatTimestamp(milliseconds: number): string {
  const seconds = Math.max(0, Math.floor(milliseconds / 1000))
  const minutes = Math.floor(seconds / 60)
  return `${String(minutes).padStart(2, '0')}:${String(seconds % 60).padStart(2, '0')}`
}

/**
 * Offline decision and action-item extractor.
 * Scans transcript segments and manual notes for decision/action cues with no LLM required.
 */
export function extractDecisions(segments: TranscriptRecord[], notes: string): string[] {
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
    if (!text) {
      continue
    }
    if (DECISION_CUE_PATTERN.test(text)) {
      pushUnique(`[${formatTimestamp(segment.timestamp_ms)}] ${segment.speaker}: ${text}`)
    }
  }

  for (const rawLine of notes.split(/\r?\n/)) {
    const line = rawLine.replace(/^[-*•]\s*/, '').trim()
    if (!line) {
      continue
    }
    if (DECISION_CUE_PATTERN.test(line)) {
      pushUnique(`Note: ${line}`)
    }
  }

  return items
}

function isOfflineNetworkError(error: unknown): boolean {
  if (!(error instanceof Error)) {
    return false
  }
  const message = error.message.toLowerCase()
  const causeCode = (error as { cause?: { code?: string } }).cause?.code ?? ''
  return (
    message.includes('fetch failed')
    || message.includes('network')
    || message.includes('enotfound')
    || message.includes('econnrefused')
    || message.includes('enetunreach')
    || message.includes('eai_again')
    || ['ENOTFOUND', 'ECONNREFUSED', 'ENETUNREACH', 'EAI_AGAIN', 'ETIMEDOUT'].includes(causeCode)
  )
}

export async function pushSessionToCrm(
  session: SessionDetail,
  webhookUrl: string,
): Promise<CrmPushResult> {
  const trimmedUrl = webhookUrl.trim()
  if (!trimmedUrl) {
    return {
      ok: false,
      error: 'Add a CRM Webhook URL in Settings before syncing.',
      decisionsCount: 0,
    }
  }

  let parsedUrl: URL
  try {
    parsedUrl = new URL(trimmedUrl)
  } catch {
    return {
      ok: false,
      error: 'The CRM Webhook URL is not a valid URL.',
      decisionsCount: 0,
    }
  }

  if (parsedUrl.protocol !== 'http:' && parsedUrl.protocol !== 'https:') {
    return {
      ok: false,
      error: 'CRM Webhook URL must use http:// or https://.',
      decisionsCount: 0,
    }
  }

  const decisions = extractDecisions(session.segments, session.notes)

  try {
    const response = await fetch(parsedUrl.toString(), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        sessionId: session.id,
        title: session.title,
        startedAt: session.started_at,
        durationMs: session.duration_ms,
        summary: session.summary,
        decisions,
        notes: session.notes,
      }),
    })

    if (!response.ok) {
      return {
        ok: false,
        status: response.status,
        error: `CRM webhook returned HTTP ${response.status}.`,
        decisionsCount: decisions.length,
      }
    }

    return {
      ok: true,
      status: response.status,
      decisionsCount: decisions.length,
    }
  } catch (error) {
    if (isOfflineNetworkError(error)) {
      return {
        ok: false,
        offline: true,
        error: 'Offline: connect to Wi-Fi to sync CRM',
        decisionsCount: decisions.length,
      }
    }
    return {
      ok: false,
      error: error instanceof Error ? error.message : String(error),
      decisionsCount: decisions.length,
    }
  }
}

