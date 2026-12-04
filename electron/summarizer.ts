import type { SessionDetail, TranscriptRecord } from '../src/types/ipc'
import { extractDecisions } from './crmConnector'

const FILLER_PATTERN = /^(uh+|um+|yeah+|yes|no|ok(ay)?|right|sure|hmm+|mhm+|hello|hi|hey|bye|thanks?)[.!?,]*$/i
const IMPORTANT_CUE_PATTERN = /\b(decided|agree|agreed|deadline|action|next step|follow[\s-]up|plan|schedule|launch|budget|client|issue|problem|fix|goal|milestone|deliverable|summary|confirm|conclude|conclusion|wrap up|takeaway)\b/i

function formatDuration(milliseconds: number): string {
  const seconds = Math.max(0, Math.floor(milliseconds / 1000))
  const minutes = Math.floor(seconds / 60)
  return `${String(minutes).padStart(2, '0')}:${String(seconds % 60).padStart(2, '0')}`
}

function cleanSentence(text: string): string {
  const trimmed = text.replace(/\s+/g, ' ').trim()
  if (!trimmed) {
    return ''
  }
  const capitalized = trimmed.charAt(0).toUpperCase() + trimmed.slice(1)
  return /[.!?]$/.test(capitalized) ? capitalized : `${capitalized}.`
}

function stripSpeakerPrefix(entry: string): string {
  return entry
    .replace(/^Note:\s*/i, '')
    .replace(/^\[\d{2}:\d{2}\]\s*(You|Remote):\s*/i, '')
    .trim()
}

function scoreSegment(segment: TranscriptRecord): number {
  const text = segment.text.trim()
  if (!text || FILLER_PATTERN.test(text)) {
    return -1
  }
  const words = text.split(/\s+/).length
  if (words < 4) {
    return 0
  }
  let score = Math.min(words, 28)
  if (IMPORTANT_CUE_PATTERN.test(text)) {
    score += 20
  }
  if (text.includes('?')) {
    score += 4
  }
  return score
}

/**
 * Generates a cohesive, conclusion-oriented offline summary of the meeting as a whole.
 */
export function generateMeetingSummary(session: SessionDetail): string {
  const duration = formatDuration(session.duration_ms)
  const youCount = session.segments.filter((segment) => segment.speaker === 'You').length
  const remoteCount = session.segments.filter((segment) => segment.speaker === 'Remote').length
  const decisions = extractDecisions(session.segments, session.notes)
    .map(stripSpeakerPrefix)
    .map(cleanSentence)
    .filter(Boolean)

  const noteLines = session.notes
    .split(/\r?\n/)
    .map((line) => line.replace(/^[-*•]\s*/, '').trim())
    .map(cleanSentence)
    .filter(Boolean)

  const rankedSegments = session.segments
    .map((segment, index) => ({ segment, index, score: scoreSegment(segment) }))
    .filter((item) => item.score > 0)
    .sort((left, right) => right.score - left.score)
    .slice(0, 4)
    .sort((left, right) => left.index - right.index)
    .map(({ segment }) => cleanSentence(segment.text))
    .filter(Boolean)

  const takeawaySet = new Set<string>()
  const takeaways: string[] = []
  for (const item of [...noteLines, ...rankedSegments]) {
    const key = item.toLowerCase()
    if (!takeawaySet.has(key)) {
      takeawaySet.add(key)
      takeaways.push(item)
    }
  }

  const contextLabel = session.app_detected ? `${session.app_detected} call` : 'meeting'
  const participantSummary = youCount > 0 && remoteCount > 0
    ? 'between you and remote participants'
    : youCount > 0
      ? 'with your spoken notes'
      : remoteCount > 0
        ? 'capturing remote participants'
        : 'with manual notes'

  const overviewSentence = `This ${duration} ${contextLabel} (${session.title}) ${participantSummary} covered ${session.segments.length} transcript segments.`

  let conclusionSentence = ''
  if (decisions.length > 0 && takeaways.length > 0) {
    conclusionSentence = `Overall, the discussion centered on ${takeaways[0].replace(/\.$/, '')}, concluding with ${decisions.length} key decision/action item${decisions.length === 1 ? '' : 's'} — notably: ${decisions[0]}`
  } else if (decisions.length > 0) {
    conclusionSentence = `Overall, the meeting concluded with ${decisions.length} clear decision/action item${decisions.length === 1 ? '' : 's'}, led by: ${decisions[0]}`
  } else if (takeaways.length > 0) {
    conclusionSentence = `Overall, the main takeaway from the conversation was: ${takeaways.slice(0, 2).join(' ')}`
  } else {
    conclusionSentence = 'No substantial speech or notes were captured yet to form a conclusion.'
  }

  const sections: string[] = [
    `Conclusion:\n${overviewSentence} ${conclusionSentence}`,
  ]

  if (takeaways.length > 0) {
    sections.push(`Key Takeaways:\n${takeaways.slice(0, 5).map((item) => `- ${item}`).join('\n')}`)
  }

  if (decisions.length > 0) {
    sections.push(`Agreed Next Steps:\n${decisions.slice(0, 5).map((item) => `- ${item}`).join('\n')}`)
  }

  return sections.join('\n\n')
}
