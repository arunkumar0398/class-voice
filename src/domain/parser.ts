import type { ParseResult, ParsedTask, ParsedTopic, TopicStatus } from './types'

const unsupported = (message: string | null = null): ParseResult => ({
  intent: 'unsupported', className: null, subject: null, topics: [], tasks: [], taskLabel: null, message,
})

function context(text: string): { className: string | null; subject: string | null } {
  const classMatch = text.match(/\bclass\s+([\w-]+)/i)
  const className = classMatch ? `Class ${classMatch[1]}` : null
  const tail = classMatch ? text.slice(classMatch.index! + classMatch[0].length).replace(/[?.!]+$/g, '') : ''
  const subjectMatch = tail.match(/^\s+(?:of\s+)?([a-z][a-z &-]*?)(?=\s*(?::|,|\bmein\b|\bka\b|\bke\b|\bwhat\b|\bpending\b|$))/i)
  const subject = subjectMatch?.[1]?.trim().replace(/\s+/g, ' ') || null
  return { className, subject }
}

function cleanLabel(value: string): string {
  return value.replace(/^[\s:,-]+|[\s:,.!?-]+$/g, '').replace(/\s+/g, ' ').trim()
}

export function parseInput(input: string, options: { isFinal?: boolean } = {}): ParseResult {
  if (options.isFinal === false) return unsupported('Wait for the final speech result before reviewing it.')
  const text = input.trim()
  if (!text || /\b(?:do not|don't|dont|never|mat karo|nahi)\b/i.test(text)) return unsupported()
  const ctx = context(text)
  const lower = text.toLowerCase()

  if (/(?:\bwhat\s+is\s+pending\b|\bpending\s+for\b|\bpending\s+kya\s+hai\b)/i.test(text)) {
    return { intent: 'pending_query', ...ctx, topics: [], tasks: [], taskLabel: null, message: null }
  }

  const completion = text.match(/(?:mark\s+(.+?)\s+complete|(.+?)\s+complete\s+mark\s+karo)/i)
  if (completion) {
    const rawTarget = completion[1] || completion[2] || ''
    const taskLabel = cleanLabel(rawTarget.replace(/^class\s+[\w-]+\s+[a-z][a-z &-]*?\s+ke\s+/i, ''))
    if (!taskLabel) return unsupported()
    return { intent: 'complete_task', ...ctx, topics: [], tasks: [], taskLabel, message: null }
  }

  const taskMatch = text.match(/(?:continue\s+(.+?)\s+next\s+class|next\s+class\s+(.+?)\s+continue\s+karna)/i)
  const tasks: ParsedTask[] = []
  let withoutTask = text
  if (taskMatch) {
    const phrase = cleanLabel(taskMatch[1] || taskMatch[2] || '')
    const label = cleanLabel(phrase.replace(/\bcontinue\b/ig, ''))
    if (label) tasks.push({ label, instruction: cleanLabel(taskMatch[0]) })
    withoutTask = text.replace(taskMatch[0], ' ')
  }

  const classPattern = /\bclass\s+[\w-]+(?:\s+[a-z][a-z &-]*?)?(?=\s*(?::|\bmein\b|,))/i
  const body = withoutTask.replace(classPattern, ' ').replace(/^\s*(?:mein\s+)?/i, '')
  const topics: ParsedTopic[] = []
  const markers: Array<{ regex: RegExp; status: TopicStatus }> = [
    { regex: /\b(?:partly\s+done|partially\s+done|aadha\s+hua)\b/i, status: 'partial' },
    { regex: /\b(?:pending|not\s+(?:yet\s+)?(?:completed|complete|done))\b/i, status: 'pending' },
    { regex: /(?<!not )\b(?:completed|complete)\b/i, status: 'completed' },
  ]
  for (const part of body.split(/[,;]+/)) {
    for (const marker of markers) {
      const match = part.match(marker.regex)
      if (match && lower.includes(match[0].toLowerCase())) {
        const label = cleanLabel(part.replace(marker.regex, ''))
        if (label) topics.push({ label, status: marker.status })
        break
      }
    }
  }

  if (topics.length || tasks.length) {
    return { intent: 'lesson', ...ctx, topics, tasks, taskLabel: null, message: null }
  }
  return unsupported('I could not identify a supported lesson update, pending query, or task completion request.')
}
