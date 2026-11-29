export type TopicStatus = 'completed' | 'partial' | 'pending'

export type Topic = { id: string; label: string; status: TopicStatus }
export type NextClassTask = { id: string; label: string; instruction: string; status: 'open' | 'completed' }
export type ChangeEvent = {
  id: string
  at: string
  kind: 'lesson_created' | 'topic_corrected' | 'task_completed'
  targetId?: string
  before?: string
  after?: string
}
export type LessonEntry = {
  id: string
  className: string
  subject: string
  date: string
  topics: Topic[]
  tasks: NextClassTask[]
  history: ChangeEvent[]
}

export type ParsedTopic = { label: string; status: TopicStatus }
export type ParsedTask = { label: string; instruction: string }
export type ParseIntent = 'lesson' | 'pending_query' | 'complete_task' | 'unsupported'
export type ParseResult = {
  intent: ParseIntent
  className: string | null
  subject: string | null
  topics: ParsedTopic[]
  tasks: ParsedTask[]
  taskLabel: string | null
  message: string | null
}

export type PendingWork = {
  pendingTopics: Array<{ lessonDate: string; label: string }>
  partialTopics: Array<{ lessonDate: string; label: string }>
  openTasks: Array<{ lessonDate: string; label: string; instruction: string; taskId: string }>
}
