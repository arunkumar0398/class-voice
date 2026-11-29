import 'fake-indexeddb/auto'
import { beforeEach, describe, expect, it } from 'vitest'
import { getLessons, openLessonDatabase, putLesson } from './indexedDb'
import type { LessonEntry } from '../domain/types'

const lesson: LessonEntry = {
  id: 'lesson-1', className: 'Class 7', subject: 'science', date: '2026-11-29',
  topics: [{ id: 'topic-1', label: 'photosynthesis', status: 'completed' }],
  tasks: [{ id: 'task-1', label: 'diagrams', instruction: 'continue diagrams next class', status: 'open' }],
  history: [{ id: 'event-1', at: '2026-11-29T10:00:00.000Z', kind: 'lesson_created' }],
}

beforeEach(() => {
  indexedDB.deleteDatabase('classvoice-test')
})

describe('IndexedDB lesson storage', () => {
  it('persists structured lesson data across database reopen without transcript or audio fields', async () => {
    const first = await openLessonDatabase('classvoice-test')
    await putLesson(first, lesson)
    first.close()

    const reopened = await openLessonDatabase('classvoice-test')
    const loaded = await getLessons(reopened)
    reopened.close()

    expect(loaded).toEqual([lesson])
    expect(JSON.stringify(loaded)).not.toMatch(/transcript|audio|student|attendance|marks/i)
  })
})
