import type { ChangeEvent, LessonEntry, NextClassTask, ParsedTask, ParsedTopic, PendingWork, Topic, TopicStatus } from './types'

type IdFactory = () => string
type LessonDraft = { className: string; subject: string; date: string; topics: ParsedTopic[]; tasks: ParsedTask[] }

const defaultId: IdFactory = () => crypto.randomUUID()
const normalized = (value: string) => value.trim().replace(/\s+/g, ' ').toLocaleLowerCase('en-IN')

export function newLesson(draft: LessonDraft, idFactory: IdFactory = defaultId): LessonEntry {
  const topics: Topic[] = draft.topics.map((topic) => ({ ...topic, id: idFactory() }))
  const tasks: NextClassTask[] = draft.tasks.map((task) => ({ ...task, id: idFactory(), status: 'open' }))
  const history: ChangeEvent[] = [{ id: idFactory(), at: new Date().toISOString(), kind: 'lesson_created' }]
  return { ...draft, id: idFactory(), topics, tasks, history }
}

export function getPendingWork(entries: LessonEntry[], className: string, subject: string): PendingWork {
  const scoped = entries.filter((entry) => normalized(entry.className) === normalized(className) && normalized(entry.subject) === normalized(subject))
  return {
    pendingTopics: scoped.flatMap((entry) => entry.topics.filter((topic) => topic.status === 'pending').map(({ label }) => ({ lessonDate: entry.date, label }))),
    partialTopics: scoped.flatMap((entry) => entry.topics.filter((topic) => topic.status === 'partial').map(({ label }) => ({ lessonDate: entry.date, label }))),
    openTasks: scoped.flatMap((entry) => entry.tasks.filter((task) => task.status === 'open').map((task) => ({ lessonDate: entry.date, label: task.label, instruction: task.instruction, taskId: task.id }))),
  }
}

export type TaskTargetResult =
  | { status: 'matched'; lessonId: string; taskId: string }
  | { status: 'not_found' }
  | { status: 'ambiguous' }

export function findTaskCompletionTarget(entries: LessonEntry[], className: string, subject: string, taskLabel: string): TaskTargetResult {
  const scoped = entries.filter((entry) => normalized(entry.className) === normalized(className) && normalized(entry.subject) === normalized(subject))
  const target = normalized(taskLabel)
  const taskMatches = scoped.flatMap((entry) => entry.tasks.filter((task) => task.status === 'open' && normalized(task.label) === target).map((task) => ({ lessonId: entry.id, taskId: task.id })))
  const topicCollision = scoped.some((entry) => entry.topics.some((topic) => normalized(topic.label) === target))
  if (topicCollision || taskMatches.length > 1) return { status: 'ambiguous' }
  if (!taskMatches.length) return { status: 'not_found' }
  return { status: 'matched', ...taskMatches[0] }
}

export function completeTask(entry: LessonEntry, taskId: string, at: string, eventId: string): LessonEntry {
  const task = entry.tasks.find((candidate) => candidate.id === taskId && candidate.status === 'open')
  if (!task) return entry
  const updatedTask = { ...task, status: 'completed' as const }
  return {
    ...entry,
    tasks: entry.tasks.map((candidate) => candidate.id === taskId ? updatedTask : candidate),
    history: [{ id: eventId, at, kind: 'task_completed', targetId: taskId, before: 'open', after: 'completed' }, ...entry.history],
  }
}

export function applyTopicCorrection(entry: LessonEntry, topicId: string, status: TopicStatus, at: string, eventId: string): LessonEntry {
  const topic = entry.topics.find((candidate) => candidate.id === topicId)
  if (!topic || topic.status === status) return entry
  return {
    ...entry,
    topics: entry.topics.map((candidate) => candidate.id === topicId ? { ...candidate, status } : candidate),
    history: [{ id: eventId, at, kind: 'topic_corrected', targetId: topicId, before: topic.status, after: status }, ...entry.history],
  }
}
