import { dialog, type BrowserWindow } from 'electron'
import { writeFile } from 'node:fs/promises'
import type { ExportResult, SessionDetail } from '../src/types/ipc'
import { extractDecisions } from './crmConnector'

function sanitizeFilename(title: string): string {
  const cleaned = title
    .replace(/[<>:"/\\|?*\x00-\x1F]+/g, '-')
    .replace(/\s+/g, '-')
    .replace(/-+/g, '-')
    .replace(/^-|-$/g, '')
  return cleaned || 'meeting'
}

function formatDuration(milliseconds: number): string {
  const seconds = Math.max(0, Math.floor(milliseconds / 1000))
  const minutes = Math.floor(seconds / 60)
  return `${String(minutes).padStart(2, '0')}:${String(seconds % 60).padStart(2, '0')}`
}

function formatRecordingMode(mode: string): string {
  return mode === 'cloud' ? 'Hybrid' : 'Local Only'
}

export function formatSessionMarkdown(session: SessionDetail): string {
  const decisions = extractDecisions(session.segments, session.notes)
  const decisionLines = decisions.length > 0
    ? decisions.map((item) => `- ${item}`).join('\n')
    : '_No decisions or action items detected._'
  const summaryBody = session.summary.trim() || '_No summary generated._'
  const notesBody = session.notes.trim() || '_No notes recorded._'
  const transcriptLines = session.segments.length > 0
    ? session.segments
      .map((segment) => `- **[${formatDuration(segment.timestamp_ms)}] ${segment.speaker}:** ${segment.text}`)
      .join('\n')
    : '_No transcript segments recorded._'

  return [
    `# ${session.title}`,
    '',
    `- **Date:** ${new Date(session.started_at).toLocaleString()}`,
    `- **Duration:** ${formatDuration(session.duration_ms)}`,
    `- **Recording Mode:** ${formatRecordingMode(session.mode)}`,
    ...(session.app_detected ? [`- **App Detected:** ${session.app_detected}`] : []),
    '',
    '## Summary',
    '',
    summaryBody,
    '',
    '## Decisions & Action Items',
    '',
    decisionLines,
    '',
    '## Notes',
    '',
    notesBody,
    '',
    '## Transcript',
    '',
    transcriptLines,
    '',
  ].join('\n')
}

export async function exportSessionMarkdown(
  session: SessionDetail,
  parentWindow?: BrowserWindow | null,
): Promise<ExportResult> {
  const defaultPath = `${sanitizeFilename(session.title)}.md`
  const options: Electron.SaveDialogOptions = {
    title: 'Export Meeting as Markdown',
    defaultPath,
    filters: [{ name: 'Markdown', extensions: ['md'] }],
  }
  const result = parentWindow && !parentWindow.isDestroyed()
    ? await dialog.showSaveDialog(parentWindow, options)
    : await dialog.showSaveDialog(options)

  if (result.canceled || !result.filePath) {
    return { canceled: true }
  }

  const markdown = formatSessionMarkdown(session)
  await writeFile(result.filePath, markdown, 'utf-8')
  return { canceled: false, filePath: result.filePath }
}

