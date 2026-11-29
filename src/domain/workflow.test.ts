import { describe, expect, it } from 'vitest'
import { applyTopicCorrection, completeTask, findTaskCompletionCandidates, findTaskCompletionTarget, getPendingWork, newLesson } from './workflow'
import type { LessonEntry } from './types'

const entry = (overrides: Partial<LessonEntry> = {}): LessonEntry => ({
  id: 'lesson-1', className: 'Class 7', subject: 'science', date: '2026-11-29',
  topics: [
    { id: 'topic-1', label: 'acids and bases', status: 'partial' },
    { id: 'topic-2', label: 'light', status: 'pending' },
  ],
  tasks: [{ id: 'task-1', label: 'diagrams', instruction: 'continue diagrams next class', status: 'open' }],
  history: [], ...overrides,
})

describe('lesson workflow', () => {
  it('creates a confirmed structured lesson with separate topic and task identities', () => {
    const lesson = newLesson({
      className: 'Class 7', subject: 'science', date: '2026-11-29',
      topics: [{ label: 'photosynthesis', status: 'completed' }],
      tasks: [{ label: 'diagrams', instruction: 'continue diagrams next class' }],
    }, () => 'fixed')

    expect(lesson).toMatchObject({ topics: [{ id: 'fixed', status: 'completed' }], tasks: [{ id: 'fixed', status: 'open' }] })
    expect(lesson.history[0].kind).toBe('lesson_created')
  })

  it('returns partial topics, pending topics and open tasks in separate scoped groups', () => {
    const result = getPendingWork([
      entry(),
      entry({ id: 'other', className: 'Class 8' }),
      entry({ id: 'other-subject', subject: 'maths' }),
    ], 'class 7', 'SCIENCE')

    expect(result).toEqual({
      pendingTopics: [{ lessonDate: '2026-11-29', label: 'light' }],
      partialTopics: [{ lessonDate: '2026-11-29', label: 'acids and bases' }],
      openTasks: [{ lessonDate: '2026-11-29', label: 'diagrams', instruction: 'continue diagrams next class', taskId: 'task-1' }],
    })
  })

  it('matches one exact open task and reports zero or multiple task matches accurately', () => {
    expect(findTaskCompletionTarget([entry()], 'Class 7', 'science', 'diagrams').status).toBe('matched')
    expect(findTaskCompletionTarget([entry()], 'Class 7', 'science', 'other').status).toBe('not_found')
    expect(findTaskCompletionTarget([entry(), entry({ id: 'lesson-2', tasks: [{ id: 'task-2', label: 'diagrams', instruction: 'draw', status: 'open' }] })], 'Class 7', 'science', 'diagrams').status).toBe('ambiguous')
    expect(findTaskCompletionTarget([entry({ topics: [{ id: 'topic-3', label: 'diagrams', status: 'partial' }] })], 'Class 7', 'science', 'diagrams').status).toBe('matched')
  })

  it('returns only open task candidates and ignores same-label topics', () => {
    const result = findTaskCompletionCandidates([
      entry({ topics: [{ id: 'topic-same', label: 'diagrams', status: 'partial' }] }),
      entry({ id: 'lesson-2', tasks: [{ id: 'task-2', label: 'Diagrams', instruction: 'review the chart', status: 'open' }] }),
      entry({ id: 'lesson-3', tasks: [{ id: 'task-3', label: 'Diagrams', instruction: 'finished', status: 'completed' }] }),
      entry({ id: 'lesson-4', className: 'Class 8' }),
    ], 'Class 7', 'science', 'Diagrams')

    expect(result.map(({ lessonId, taskId }) => ({ lessonId, taskId }))).toEqual([
      { lessonId: 'lesson-1', taskId: 'task-1' },
      { lessonId: 'lesson-2', taskId: 'task-2' },
    ])
    expect(findTaskCompletionTarget([
      entry({ topics: [{ id: 'topic-same', label: 'diagrams', status: 'partial' }] }),
    ], 'Class 7', 'science', 'diagrams').status).toBe('matched')
  })

  it('gives identical-date and identical-instruction candidates a stable visible record label', () => {
    const duplicate = entry({ id: 'lesson-2', tasks: [{ id: 'task-2', label: 'diagrams', instruction: 'continue diagrams next class', status: 'open' }] })
    const candidates = findTaskCompletionCandidates([duplicate, entry()], 'Class 7', 'science', 'diagrams')

    expect(candidates.map((candidate) => candidate.lessonDate)).toEqual(['2026-11-29', '2026-11-29'])
    expect(candidates.map((candidate) => candidate.instruction)).toEqual(['continue diagrams next class', 'continue diagrams next class'])
    expect(candidates.map((candidate) => candidate.recordLabel)).toEqual(['Lesson record 1 of 2', 'Lesson record 2 of 2'])
  })

  it('preserves the prior confirmed topic status in history when corrected', () => {
    const updated = applyTopicCorrection(entry(), 'topic-1', 'completed', '2026-11-29T10:00:00.000Z', 'change-1')
    expect(updated.topics[0].status).toBe('completed')
    expect(updated.history[0]).toMatchObject({ kind: 'topic_corrected', targetId: 'topic-1', before: 'partial', after: 'completed' })
  })

  it('completes only the requested task and preserves a task status history event', () => {
    const updated = completeTask(entry(), 'task-1', '2026-11-29T10:00:00.000Z', 'change-2')
    expect(updated.tasks[0].status).toBe('completed')
    expect(updated.history[0]).toMatchObject({ kind: 'task_completed', targetId: 'task-1', before: 'open', after: 'completed' })
    expect(completeTask(entry(), 'missing', 'now', 'change-3')).toEqual(entry())
  })
})
