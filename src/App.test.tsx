import 'fake-indexeddb/auto'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import App from './App'
import { getLessons, openLessonDatabase, putLesson } from './storage/indexedDb'
import { findTaskCompletionTarget } from './domain/workflow'
import type { LessonEntry, PendingWork } from './domain/types'

type MockRecognition = {
  lang: string
  start: ReturnType<typeof vi.fn>
  stop: ReturnType<typeof vi.fn>
  onresult: ((event: { resultIndex: number; results: ArrayLike<{ isFinal: boolean; 0: { transcript: string } }> }) => void) | null
  onerror: ((event: { error: string }) => void) | null
  onend: (() => void) | null
}

let recognitionInstances: MockRecognition[] = []

function installRecognitionMock(startError?: Error) {
  class RecognitionMock implements MockRecognition {
    lang = ''
    continuous = false
    interimResults = false
    onresult: MockRecognition['onresult'] = null
    onerror: MockRecognition['onerror'] = null
    onend: MockRecognition['onend'] = null
    start = vi.fn(() => { if (startError) throw startError })
    stop = vi.fn()
    constructor() { recognitionInstances.push(this) }
  }
  Object.defineProperty(window, 'SpeechRecognition', { configurable: true, value: RecognitionMock })
}

function speechResult(recognition: MockRecognition, transcript: string, isFinal: boolean) {
  act(() => recognition.onresult?.({ resultIndex: 0, results: [{ isFinal, 0: { transcript } }] }))
}

async function waitForDemoSeed() {
  await waitFor(() => expect(document.querySelector('#class-options option[value="Class 7"]')).toBeTruthy())
}

async function readLessonRecords() {
  const database = await openLessonDatabase()
  try { return await getLessons(database) } finally { database.close() }
}

async function openPending(className = 'Class 7', subject = 'Science') {
  await waitForDemoSeed()
  fireEvent.click(screen.getByRole('button', { name: /Pending work/ }))
  fireEvent.change(screen.getByLabelText('Class'), { target: { value: className } })
  fireEvent.change(screen.getByLabelText('Subject'), { target: { value: subject } })
}

async function addDuplicateDemoTask(andTopicCollision = false) {
  const database = await openLessonDatabase()
  const lessons = await getLessons(database)
  const original = lessons.find((lesson) => lesson.id === 'demo-class-7-science')!
  const duplicate: LessonEntry = {
    ...original,
    id: 'lesson-duplicate-diagrams',
    topics: [
      ...original.topics.map((topic) => ({ ...topic, id: `duplicate-${topic.id}` })),
      ...(andTopicCollision ? [{ id: 'duplicate-topic-diagrams', label: 'Diagrams', status: 'partial' as const }] : []),
    ],
    tasks: original.tasks.map((task) => ({ ...task, id: `duplicate-${task.id}` })),
    history: original.history.map((event) => ({ ...event, id: `duplicate-${event.id}` })),
  }
  await putLesson(database, duplicate)
  database.close()
  cleanup()
  render(<App />)
  await waitForDemoSeed()
}

function resetDatabase(): Promise<void> {
  return new Promise((resolve, reject) => {
    const request = indexedDB.deleteDatabase('classvoice')
    request.onsuccess = () => resolve()
    request.onerror = () => reject(request.error)
    request.onblocked = () => reject(new Error('Test database was blocked.'))
  })
}

beforeEach(async () => {
  await resetDatabase()
  recognitionInstances = []
  delete (window as Window & { SpeechRecognition?: unknown }).SpeechRecognition
  delete (window as Window & { webkitSpeechRecognition?: unknown }).webkitSpeechRecognition
})
afterEach(() => { cleanup(); vi.restoreAllMocks() })

describe('ClassVoice teacher flow', () => {
  it('keeps the topic label input focused while editing one character at a time', () => {
    render(<App />)
    fireEvent.change(screen.getByRole('textbox', { name: 'Lesson update text' }), {
      target: { value: 'Class 7 science: photosynthesis completed, continue diagrams next class.' },
    })
    fireEvent.click(screen.getByRole('button', { name: /Review update/ }))

    let topicInput = screen.getByRole('textbox', { name: 'Topic 1' }) as HTMLInputElement
    topicInput.focus()
    for (const character of ' updated') {
      fireEvent.change(topicInput, { target: { value: `${topicInput.value}${character}` } })
      topicInput = screen.getByRole('textbox', { name: 'Topic 1' }) as HTMLInputElement
      expect(document.activeElement).toBe(topicInput)
    }

    expect(topicInput.value).toBe('photosynthesis updated')
  })

  it('keeps the task label input focused while editing one character at a time', () => {
    render(<App />)
    fireEvent.change(screen.getByRole('textbox', { name: 'Lesson update text' }), {
      target: { value: 'Class 7 science: photosynthesis completed, continue diagrams next class.' },
    })
    fireEvent.click(screen.getByRole('button', { name: /Review update/ }))

    let taskInput = screen.getByRole('textbox', { name: 'Task 1' }) as HTMLInputElement
    taskInput.focus()
    for (const character of ' updated') {
      fireEvent.change(taskInput, { target: { value: `${taskInput.value}${character}` } })
      taskInput = screen.getByRole('textbox', { name: 'Task 1' }) as HTMLInputElement
      expect(document.activeElement).toBe(taskInput)
    }

    expect(taskInput.value).toBe('diagrams updated')
  })

  it('keeps text entry usable when speech is unsupported or the teacher declines consent', async () => {
    render(<App />)
    fireEvent.click(screen.getByRole('button', { name: 'Voice input for lesson update' }))
    expect(screen.getByRole('dialog')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Keep typing' }))
    const editor = screen.getByRole('textbox', { name: 'Lesson update text' }) as HTMLTextAreaElement
    fireEvent.change(editor, { target: { value: 'Class 7 science: photosynthesis completed.' } })
    expect(editor.value).toContain('photosynthesis')

    fireEvent.click(screen.getByRole('button', { name: 'Voice input for lesson update' }))
    fireEvent.click(screen.getByRole('button', { name: 'I understand · enable voice' }))
    await waitFor(() => expect(screen.getByText(/Speech recognition is unavailable here/)).toBeTruthy())
    expect(editor.value).toContain('photosynthesis')
    expect(screen.getByText(/Voice unavailable/)).toBeTruthy()
  })

  it('preserves recognized text and falls back to editing after microphone permission is denied', async () => {
    let recognition: { onresult: ((event: unknown) => void) | null; onerror: ((event: { error: string }) => void) | null; onend: (() => void) | null; start: ReturnType<typeof vi.fn>; stop: ReturnType<typeof vi.fn> }
    class RecognitionMock {
      lang = ''
      continuous = false
      interimResults = false
      onresult: ((event: unknown) => void) | null = null
      onerror: ((event: { error: string }) => void) | null = null
      onend: (() => void) | null = null
      start = vi.fn()
      stop = vi.fn()
      // The test needs the constructed instance so it can dispatch browser speech events.
      // eslint-disable-next-line @typescript-eslint/no-this-alias
      constructor() { recognition = this }
    }
    Object.defineProperty(window, 'SpeechRecognition', { configurable: true, value: RecognitionMock })
    render(<App />)
    fireEvent.click(screen.getByRole('button', { name: 'Voice input for lesson update' }))
    fireEvent.click(screen.getByRole('button', { name: 'I understand · enable voice' }))
    await waitFor(() => expect(recognition!.start).toHaveBeenCalledOnce())
    recognition!.onresult?.({ resultIndex: 0, results: [{ isFinal: true, 0: { transcript: 'Class 7 science: photosynthesis completed.' } }] })
    const editor = screen.getByRole('textbox', { name: 'Lesson update text' }) as HTMLTextAreaElement
    await waitFor(() => expect(editor.value).toContain('photosynthesis'))
    recognition!.onerror?.({ error: 'not-allowed' })
    await waitFor(() => expect(screen.getByText(/Microphone access was denied/)).toBeTruthy())
    expect(editor.value).toContain('photosynthesis')
    fireEvent.change(editor, { target: { value: `${editor.value} Edited by teacher.` } })
    expect(editor.value).toContain('Edited by teacher')
  })

  it('reviews and saves a corrected lesson only after confirmation, then retains correction history', async () => {
    render(<App />)
    const editor = screen.getByRole('textbox', { name: 'Lesson update text' })
    fireEvent.change(editor, { target: { value: 'Class 7 science: photosynthesis completed, acids and bases partly done, continue diagrams next class.' } })
    fireEvent.click(screen.getByRole('button', { name: /Review update/ }))
    const topicName = screen.getByRole('textbox', { name: 'Topic 1' })
    fireEvent.change(topicName, { target: { value: 'Photosynthesis lesson' } })
    fireEvent.change(screen.getByRole('combobox', { name: 'Status for Photosynthesis lesson' }), { target: { value: 'partial' } })
    fireEvent.change(screen.getByLabelText('Date'), { target: { value: '2026-11-28' } })
    const beforeConfirmation = await openLessonDatabase()
    expect((await getLessons(beforeConfirmation)).some((lesson) => lesson.topics.some((topic) => topic.label === 'Photosynthesis lesson'))).toBe(false)
    beforeConfirmation.close()
    const confirmButton = screen.getByRole('button', { name: /Confirm & save lesson/ }) as HTMLButtonElement
    await waitFor(() => expect(confirmButton.disabled).toBe(false))
    fireEvent.click(confirmButton)
    await waitFor(() => expect(screen.getByText('Lesson update saved on this device.')).toBeTruthy())

    const database = await openLessonDatabase()
    const saved = (await getLessons(database)).find((lesson) => lesson.topics.some((topic) => topic.label === 'Photosynthesis lesson'))!
    expect(saved.date).toBe('2026-11-28')
    expect(saved.topics.find((topic) => topic.label === 'Photosynthesis lesson')?.status).toBe('partial')
    expect(JSON.stringify(saved)).not.toMatch(/transcript|audio|student/i)
    expect(JSON.stringify(saved)).not.toContain('draftId')

    fireEvent.click(screen.getByRole('button', { name: /Lesson history/ }))
    fireEvent.change(screen.getByRole('combobox', { name: 'Correct status for Photosynthesis lesson' }), { target: { value: 'completed' } })
    expect(screen.getByRole('button', { name: 'Confirm correction' })).toBeTruthy()
    expect((await getLessons(database)).find((lesson) => lesson.id === saved.id)?.topics[0].status).toBe('partial')
    fireEvent.click(screen.getByRole('button', { name: 'Confirm correction' }))
    await waitFor(() => expect(screen.getByText('Topic correction confirmed and recorded in history.')).toBeTruthy())
    const updated = (await getLessons(database)).find((lesson) => lesson.id === saved.id)!
    expect(updated.history[0]).toMatchObject({ kind: 'topic_corrected', before: 'partial', after: 'completed' })
    database.close()
  })

  it('refreshes pending groups after confirmed task completion and topic correction', async () => {
    render(<App />)
    await waitFor(() => expect(document.querySelector('#class-options option[value="Class 7"]')).toBeTruthy())
    fireEvent.click(screen.getByRole('button', { name: /Pending work/ }))
    fireEvent.change(screen.getByRole('combobox', { name: 'Class' }), { target: { value: 'Class 7' } })
    fireEvent.change(screen.getByRole('combobox', { name: 'Subject' }), { target: { value: 'Science' } })
    const queryInput = screen.getByRole('textbox', { name: 'Ask about pending work' })
    fireEvent.change(queryInput, { target: { value: 'What is pending for Class 7 science?' } })
    fireEvent.click(screen.getByRole('button', { name: /Ask/ }))
    const openTasks = screen.getByRole('heading', { name: 'Next-class tasks' }).closest('section') as HTMLElement
    expect(within(openTasks).getByText('Diagrams')).toBeTruthy()

    const completionInput = screen.getByRole('textbox', { name: 'Task completion request' })
    fireEvent.change(completionInput, { target: { value: 'Mark diagrams complete for Class 7 science.' } })
    fireEvent.click(screen.getByRole('button', { name: 'Find task' }))
    expect(screen.getByText('One open task found')).toBeTruthy()
    expect(screen.getByText('Lesson record')).toBeTruthy()
    expect(screen.getByText(/Class 7 · Science · Lesson date/)).toBeTruthy()
    expect(screen.getByText('Topics: Photosynthesis, Acids and bases, Light and shadows')).toBeTruthy()
    expect(screen.getByText('Instruction: Continue diagrams next class')).toBeTruthy()

    const beforeConfirmationDb = await openLessonDatabase()
    const beforeConfirmation = (await getLessons(beforeConfirmationDb)).find((lesson) => lesson.id === 'demo-class-7-science')!
    expect(beforeConfirmation.tasks[0]).toMatchObject({ label: 'Diagrams', status: 'open' })
    beforeConfirmationDb.close()
    expect(findTaskCompletionTarget([beforeConfirmation], 'Class 7', 'science', 'diagrams').status).toBe('matched')

    fireEvent.click(screen.getByRole('radio', { name: 'Select Diagrams from Lesson record' }))
    fireEvent.click(screen.getByRole('button', { name: 'Review selected task' }))
    expect(screen.getByText('REVIEW SELECTED TASK · Class 7 · Science')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Confirm completion' }))
    await waitFor(async () => {
      const database = await openLessonDatabase()
      const after = (await getLessons(database)).find((lesson) => lesson.id === 'demo-class-7-science')!
      expect(after.tasks[0].status).toBe('completed')
      expect(after.history[0]).toMatchObject({ kind: 'task_completed', before: 'open', after: 'completed' })
      database.close()
    })
    expect(within(openTasks).queryByText('Diagrams')).toBeNull()

    fireEvent.click(screen.getByRole('button', { name: /Ask/ }))
    fireEvent.click(screen.getByRole('button', { name: /Lesson history/ }))
    fireEvent.change(screen.getByRole('combobox', { name: 'Correct status for Light and shadows' }), { target: { value: 'partial' } })
    fireEvent.click(screen.getByRole('button', { name: 'Confirm correction' }))
    await waitFor(async () => {
      const database = await openLessonDatabase()
      const updated = (await getLessons(database)).find((lesson) => lesson.id === 'demo-class-7-science')!
      expect(updated.topics.find((topic) => topic.label === 'Light and shadows')?.status).toBe('partial')
      expect(updated.history[0]).toMatchObject({ kind: 'topic_corrected', before: 'pending', after: 'partial' })
      database.close()
    })

    fireEvent.click(screen.getByRole('button', { name: /Pending work/ }))
    const pendingTopics = screen.getByRole('heading', { name: 'Pending topics' }).closest('section') as HTMLElement
    const partialTopics = screen.getByRole('heading', { name: 'Partly done' }).closest('section') as HTMLElement
    expect(within(pendingTopics).queryByText('Light and shadows')).toBeNull()
    expect(within(partialTopics).getByText('Light and shadows')).toBeTruthy()
  })

  it('shows a clear zero-match state without changing any task or history', async () => {
    render(<App />)
    await openPending()
    fireEvent.change(screen.getByRole('textbox', { name: 'Task completion request' }), {
      target: { value: 'Mark unknown task complete for Class 7 science.' },
    })
    fireEvent.click(screen.getByRole('button', { name: 'Find task' }))
    expect(screen.getByText(/No open task exactly named/)).toBeTruthy()
    expect(screen.queryByRole('group', { name: 'Matching open tasks' })).toBeNull()

    const database = await openLessonDatabase()
    const lesson = (await getLessons(database)).find((item) => item.id === 'demo-class-7-science')!
    expect(lesson.tasks[0].status).toBe('open')
    expect(lesson.history.filter((event) => event.kind === 'task_completed')).toHaveLength(0)
    database.close()
  })

  it('requires selection and confirmation for one match, with cancellation leaving storage unchanged', async () => {
    render(<App />)
    await openPending()
    fireEvent.change(screen.getByRole('textbox', { name: 'Task completion request' }), {
      target: { value: 'Mark diagrams complete for Class 7 science.' },
    })
    fireEvent.click(screen.getByRole('button', { name: 'Find task' }))
    expect(screen.queryByRole('button', { name: 'Confirm completion' })).toBeNull()
    expect((await readLessonRecords()).find((lesson) => lesson.id === 'demo-class-7-science')?.tasks[0].status).toBe('open')
    fireEvent.click(screen.getByRole('radio', { name: 'Select Diagrams from Lesson record' }))
    fireEvent.click(screen.getByRole('button', { name: 'Review selected task' }))
    fireEvent.click(screen.getByRole('button', { name: 'Cancel completion' }))

    const database = await openLessonDatabase()
    const lesson = (await getLessons(database)).find((item) => item.id === 'demo-class-7-science')!
    expect(lesson.tasks[0].status).toBe('open')
    expect(lesson.history.filter((event) => event.kind === 'task_completed')).toHaveLength(0)
    database.close()
  })

  it('distinguishes duplicate task records and changes only the confirmed task ID', async () => {
    render(<App />)
    await waitForDemoSeed()
    const originalDb = await openLessonDatabase()
    const originalRecords = await getLessons(originalDb)
    const original = originalRecords.find((item) => item.id === 'demo-class-7-science')!
    originalDb.close()
    await addDuplicateDemoTask(true)
    const duplicateBefore = (await readLessonRecords()).find((item) => item.id === 'lesson-duplicate-diagrams')!
    await openPending()
    fireEvent.change(screen.getByRole('textbox', { name: 'Task completion request' }), {
      target: { value: 'Mark diagrams complete for Class 7 science.' },
    })
    fireEvent.click(screen.getByRole('button', { name: 'Find task' }))

    const radios = screen.getAllByRole('radio')
    expect(radios).toHaveLength(2)
    expect(screen.getByText('Lesson record 1 of 2')).toBeTruthy()
    expect(screen.getByText('Lesson record 2 of 2')).toBeTruthy()
    expect(screen.getAllByText('Instruction: Continue diagrams next class')).toHaveLength(2)
    expect(screen.getAllByText(/Lesson date/)).toHaveLength(2)
    expect((await readLessonRecords()).find((lesson) => lesson.id === original.id)?.tasks[0].status).toBe('open')

    fireEvent.click(radios[1])
    fireEvent.click(screen.getByRole('button', { name: 'Review selected task' }))
    expect(screen.getByText(/REVIEW SELECTED TASK/)).toBeTruthy()
    const beforeConfirmDb = await openLessonDatabase()
    expect((await getLessons(beforeConfirmDb)).filter((lesson) => lesson.tasks[0]?.label === 'Diagrams').every((lesson) => lesson.tasks[0].status === 'open')).toBe(true)
    beforeConfirmDb.close()

    fireEvent.click(screen.getByRole('button', { name: 'Confirm completion' }))
    await waitFor(() => expect(screen.getByText('Task marked complete and recorded in history.')).toBeTruthy())
    const database = await openLessonDatabase()
    const records = (await getLessons(database)).filter((lesson) => lesson.tasks[0]?.label === 'Diagrams')
    expect(records.find((lesson) => lesson.id === original.id)?.tasks[0].status).toBe('open')
    const selected = records.find((lesson) => lesson.id === 'lesson-duplicate-diagrams')!
    expect(selected.tasks[0].status).toBe('completed')
    expect(selected.topics.find((topic) => topic.label === 'Diagrams')?.status).toBe('partial')
    expect(selected.topics).toEqual(duplicateBefore.topics)
    expect(selected.history.slice(1)).toEqual(duplicateBefore.history)
    expect(records.flatMap((lesson) => lesson.history).filter((event) => event.kind === 'task_completed')).toHaveLength(1)
    expect(records.find((lesson) => lesson.id === original.id)?.history).toEqual(original.history)
    expect(records.find((lesson) => lesson.id === original.id)?.topics).toEqual(original.topics)
    expect(selected.history.filter((event) => event.kind === 'task_completed')).toMatchObject([
      { targetId: selected.tasks[0].id, before: 'open', after: 'completed' },
    ])
    database.close()
  })

  it('does not duplicate seeded sample records after remount', async () => {
    const first = render(<App />)
    await waitForDemoSeed()
    const firstDb = await openLessonDatabase()
    expect(await getLessons(firstDb)).toHaveLength(2)
    firstDb.close()
    first.unmount()

    render(<App />)
    await waitForDemoSeed()
    const secondDb = await openLessonDatabase()
    expect(await getLessons(secondDb)).toHaveLength(2)
    secondDb.close()
  })

  it('clears pending results independently when class or subject changes, but retains them in the same context', async () => {
    render(<App />)
    await openPending()
    const pendingInput = screen.getByRole('textbox', { name: 'Ask about pending work' })
    fireEvent.change(pendingInput, { target: { value: 'What is pending for Class 7 science?' } })
    fireEvent.click(screen.getByRole('button', { name: /^Ask/ }))
    await screen.findByText('Light and shadows')

    fireEvent.change(screen.getByLabelText('Class'), { target: { value: 'Class 6' } })
    expect(screen.queryByText('Light and shadows')).toBeNull()
    fireEvent.change(screen.getByLabelText('Class'), { target: { value: 'Class 7' } })
    fireEvent.click(screen.getByRole('button', { name: /^Ask/ }))
    await screen.findByText('Light and shadows')
    fireEvent.change(screen.getByLabelText('Subject'), { target: { value: 'English' } })
    expect(screen.queryByText('Light and shadows')).toBeNull()

    fireEvent.change(screen.getByLabelText('Subject'), { target: { value: 'Science' } })
    fireEvent.click(screen.getByRole('button', { name: /^Ask/ }))
    await screen.findByText('Light and shadows')
    fireEvent.change(screen.getByRole('textbox', { name: 'Task completion request' }), {
      target: { value: 'Mark diagrams complete for Class 7 science.' },
    })
    fireEvent.click(screen.getByRole('button', { name: 'Find task' }))
    expect(screen.getByText('One open task found')).toBeTruthy()
    expect(screen.getByText('Light and shadows')).toBeTruthy()
  })

  it('discards a pending lookup that resolves after a newer class and subject query', async () => {
    const resolvers: Array<(value: PendingWork) => void> = []
    const pendingLookup = vi.fn(() => new Promise<PendingWork>((resolve) => resolvers.push(resolve)))
    render(<App pendingLookup={pendingLookup} />)
    await openPending()
    const queryInput = screen.getByRole('textbox', { name: 'Ask about pending work' })
    fireEvent.change(queryInput, { target: { value: 'What is pending for Class 7 science?' } })
    fireEvent.click(screen.getByRole('button', { name: /^Ask/ }))
    await waitFor(() => expect(resolvers).toHaveLength(1))

    fireEvent.change(screen.getByLabelText('Class'), { target: { value: 'Class 6' } })
    fireEvent.change(screen.getByLabelText('Subject'), { target: { value: 'English' } })
    fireEvent.change(queryInput, { target: { value: 'What is pending for Class 6 English?' } })
    fireEvent.click(screen.getByRole('button', { name: /^Ask/ }))
    await waitFor(() => expect(resolvers).toHaveLength(2))

    await act(async () => {
      resolvers[1]({ pendingTopics: [], partialTopics: [], openTasks: [] })
      await Promise.resolve()
    })
    await act(async () => {
      resolvers[0]({ pendingTopics: [], partialTopics: [{ lessonDate: '2026-11-29', label: 'Class A only' }], openTasks: [] })
      await Promise.resolve()
    })
    expect(screen.queryByText('Class A only')).toBeNull()
    expect(pendingLookup).toHaveBeenNthCalledWith(1, expect.any(Array), 'Class 7', 'science')
    expect(pendingLookup).toHaveBeenNthCalledWith(2, expect.any(Array), 'Class 6', 'English')
  })

  it('clears cached results when a completion proposal switches context and reports not-found', async () => {
    render(<App />)
    await openPending()
    fireEvent.change(screen.getByRole('textbox', { name: 'Ask about pending work' }), {
      target: { value: 'What is pending for Class 7 science?' },
    })
    fireEvent.click(screen.getByRole('button', { name: /^Ask/ }))
    await screen.findByText('Light and shadows')

    fireEvent.change(screen.getByRole('textbox', { name: 'Task completion request' }), {
      target: { value: 'Mark story reading complete for Class 6 English.' },
    })
    fireEvent.click(screen.getByRole('button', { name: 'Find task' }))
    expect(screen.getByText(/No open task exactly named/)).toBeTruthy()
    expect(screen.queryByText('Light and shadows')).toBeNull()
  })

  it('keeps both pending voice controls behind consent and preserves text fallback on refusal or close', async () => {
    render(<App />)
    await openPending()
    fireEvent.click(screen.getByRole('button', { name: 'Voice input for pending-work question' }))
    expect(screen.getByRole('dialog')).toBeTruthy()
    expect(recognitionInstances).toHaveLength(0)
    fireEvent.click(screen.getByRole('button', { name: 'Keep typing' }))
    expect(recognitionInstances).toHaveLength(0)
    fireEvent.change(screen.getByRole('textbox', { name: 'Ask about pending work' }), { target: { value: 'typed pending question' } })
    expect((screen.getByRole('textbox', { name: 'Ask about pending work' }) as HTMLInputElement).value).toBe('typed pending question')

    fireEvent.click(screen.getByRole('button', { name: 'Voice input for task completion request' }))
    expect(screen.getByRole('dialog')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Close' }))
    expect(recognitionInstances).toHaveLength(0)
    fireEvent.change(screen.getByRole('textbox', { name: 'Task completion request' }), { target: { value: 'typed completion request' } })
    expect((screen.getByRole('textbox', { name: 'Task completion request' }) as HTMLInputElement).value).toBe('typed completion request')
  })

  it('announces unsupported, denied, and locale-error fallback on the secondary voice controls', async () => {
    render(<App />)
    await openPending()
    fireEvent.click(screen.getByRole('button', { name: 'Voice input for pending-work question' }))
    fireEvent.click(screen.getByRole('button', { name: 'I understand · enable voice' }))
    expect(screen.getByText('Voice unavailable · type below')).toBeTruthy()
    fireEvent.change(screen.getByRole('textbox', { name: 'Ask about pending work' }), { target: { value: 'typed after unsupported' } })
    expect((screen.getByRole('textbox', { name: 'Ask about pending work' }) as HTMLInputElement).value).toBe('typed after unsupported')

    installRecognitionMock()
    fireEvent.click(screen.getByRole('button', { name: 'Voice input for task completion request' }))
    const denied = recognitionInstances[0]
    expect(denied.start).toHaveBeenCalledOnce()
    act(() => denied.onerror?.({ error: 'not-allowed' }))
    expect(screen.getByText('Microphone denied · type below')).toBeTruthy()
    fireEvent.change(screen.getByRole('textbox', { name: 'Task completion request' }), { target: { value: 'typed after denial' } })
    expect((screen.getByRole('textbox', { name: 'Task completion request' }) as HTMLInputElement).value).toBe('typed after denial')

    fireEvent.click(screen.getByRole('button', { name: 'Voice input for task completion request' }))
    const localeError = recognitionInstances[1]
    act(() => localeError.onerror?.({ error: 'language-not-supported' }))
    expect(screen.getByText('Voice error · type below')).toBeTruthy()
    expect((screen.getByRole('textbox', { name: 'Task completion request' }) as HTMLInputElement).value).toBe('typed after denial')
  })

  it('falls back without constructing recognition when the selected locale is unavailable', async () => {
    installRecognitionMock()
    const Speech = (window as unknown as { SpeechRecognition: { available?: (options: { langs: string[]; processLocally: boolean }) => Promise<string> } }).SpeechRecognition
    Speech.available = vi.fn().mockResolvedValue('unavailable')
    render(<App />)
    await openPending()
    fireEvent.click(screen.getByRole('button', { name: 'Voice input for pending-work question' }))
    fireEvent.click(screen.getByRole('button', { name: 'I understand · enable voice' }))
    await waitFor(() => expect(screen.getByText('Voice unavailable · type below')).toBeTruthy())
    expect(Speech.available).toHaveBeenCalledWith({ langs: ['en-IN'], processLocally: false })
    expect(recognitionInstances).toHaveLength(0)
    expect(screen.getByRole('textbox', { name: 'Ask about pending work' })).toBeTruthy()
  })

  it('binds each recognition session to its target and locale and ignores late callbacks after switches', async () => {
    installRecognitionMock()
    render(<App />)
    await openPending()
    const queryButton = screen.getByRole('button', { name: 'Voice input for pending-work question' })
    expect(queryButton.tagName).toBe('BUTTON')
    expect(queryButton.tabIndex).toBe(0)
    fireEvent.click(queryButton)
    fireEvent.click(screen.getByRole('button', { name: 'I understand · enable voice' }))
    const querySession = recognitionInstances[0]
    expect(querySession.lang).toBe('en-IN')
    expect(queryButton.getAttribute('aria-pressed')).toBe('true')
    expect(screen.getByText('Listening · select stop to finish')).toBeTruthy()
    speechResult(querySession, 'unfinished question', false)
    expect((screen.getByRole('textbox', { name: 'Ask about pending work' }) as HTMLInputElement).value).toContain('unfinished question')

    fireEvent.click(screen.getByRole('button', { name: 'Voice input for task completion request' }))
    const completionSession = recognitionInstances[1]
    expect(querySession.stop).toHaveBeenCalledOnce()
    expect((screen.getByRole('textbox', { name: 'Ask about pending work' }) as HTMLInputElement).value).toBe('')
    expect(screen.getAllByText('Stopped · text remains editable').length).toBeGreaterThan(0)
    expect(screen.getByRole('button', { name: 'Voice input for task completion request' }).getAttribute('aria-pressed')).toBe('true')

    act(() => {
      querySession.onresult?.({ resultIndex: 0, results: [{ isFinal: true, 0: { transcript: 'late old target' } }] })
      querySession.onerror?.({ error: 'not-allowed' })
      querySession.onend?.()
    })
    expect((screen.getByRole('textbox', { name: 'Task completion request' }) as HTMLInputElement).value).toBe('')
    expect(screen.getByRole('button', { name: 'Voice input for task completion request' }).getAttribute('aria-pressed')).toBe('true')
    expect(screen.getByText('Listening · select stop to finish')).toBeTruthy()

    fireEvent.change(screen.getAllByLabelText('Voice language')[0], { target: { value: 'hi-IN' } })
    expect(completionSession.stop).toHaveBeenCalledOnce()
    expect(screen.getAllByText('Stopped · text remains editable').length).toBeGreaterThan(0)
    act(() => {
      completionSession.onresult?.({ resultIndex: 0, results: [{ isFinal: true, 0: { transcript: 'late locale result' } }] })
      completionSession.onerror?.({ error: 'audio-capture' })
      completionSession.onend?.()
    })
    expect((screen.getByRole('textbox', { name: 'Task completion request' }) as HTMLInputElement).value).toBe('')
    fireEvent.click(screen.getByRole('button', { name: 'Voice input for task completion request' }))
    expect(recognitionInstances[2].lang).toBe('hi-IN')

    fireEvent.change(screen.getByLabelText('Class'), { target: { value: 'Class 6' } })
    expect(recognitionInstances[2].stop).toHaveBeenCalledOnce()
    act(() => {
      recognitionInstances[2].onresult?.({ resultIndex: 0, results: [{ isFinal: true, 0: { transcript: 'late after context change' } }] })
      recognitionInstances[2].onerror?.({ error: 'audio-capture' })
      recognitionInstances[2].onend?.()
    })
    expect((screen.getByRole('textbox', { name: 'Task completion request' }) as HTMLInputElement).value).toBe('')
    expect(screen.getAllByText('Stopped · text remains editable').length).toBeGreaterThan(0)

    fireEvent.click(screen.getByRole('button', { name: 'Voice input for task completion request' }))
    const subjectSession = recognitionInstances[3]
    fireEvent.change(screen.getByLabelText('Subject'), { target: { value: 'English' } })
    expect(subjectSession.stop).toHaveBeenCalledOnce()
    act(() => {
      subjectSession.onresult?.({ resultIndex: 0, results: [{ isFinal: true, 0: { transcript: 'late after subject change' } }] })
      subjectSession.onerror?.({ error: 'not-allowed' })
      subjectSession.onend?.()
    })
    expect((screen.getByRole('textbox', { name: 'Task completion request' }) as HTMLInputElement).value).toBe('')
    expect(screen.getAllByText('Stopped · text remains editable').length).toBeGreaterThan(0)
  })

  it('discards interim text on stop and invalidates the session on view switch and unmount', async () => {
    installRecognitionMock()
    const view = render(<App />)
    await openPending()
    fireEvent.click(screen.getByRole('button', { name: 'Voice input for pending-work question' }))
    fireEvent.click(screen.getByRole('button', { name: 'I understand · enable voice' }))
    const session = recognitionInstances[0]
    speechResult(session, 'temporary words', false)
    expect((screen.getByRole('textbox', { name: 'Ask about pending work' }) as HTMLInputElement).value).toContain('temporary words')
    fireEvent.click(screen.getByRole('button', { name: 'Voice input for pending-work question' }))
    expect(session.stop).toHaveBeenCalledOnce()
    expect((screen.getByRole('textbox', { name: 'Ask about pending work' }) as HTMLInputElement).value).toBe('')
    expect(screen.getAllByText('Stopped · text remains editable').length).toBeGreaterThan(0)
    speechResult(session, 'ignored after stop', true)
    expect((screen.getByRole('textbox', { name: 'Ask about pending work' }) as HTMLInputElement).value).toBe('')

    fireEvent.click(screen.getByRole('button', { name: 'Voice input for pending-work question' }))
    const second = recognitionInstances[1]
    fireEvent.click(screen.getByRole('button', { name: /Lesson history/ }))
    expect(second.stop).toHaveBeenCalledOnce()
    act(() => second.onerror?.({ error: 'audio-capture' }))

    fireEvent.click(screen.getByRole('button', { name: /Pending work/ }))
    expect(screen.getByText('Stopped · text remains editable')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Voice input for pending-work question' }))
    const unmounted = recognitionInstances[2]
    view.unmount()
    expect(unmounted.stop).toHaveBeenCalledOnce()
    act(() => {
      unmounted.onresult?.({ resultIndex: 0, results: [{ isFinal: true, 0: { transcript: 'ignored after unmount' } }] })
      unmounted.onerror?.({ error: 'not-allowed' })
      unmounted.onend?.()
    })
    const records = await readLessonRecords()
    expect(records).toHaveLength(2)
  })

  it('keeps speech-derived lesson data out of IndexedDB until confirmation', async () => {
    installRecognitionMock()
    render(<App />)
    await waitForDemoSeed()
    fireEvent.click(screen.getByRole('button', { name: 'Voice input for lesson update' }))
    fireEvent.click(screen.getByRole('button', { name: 'I understand · enable voice' }))
    const session = recognitionInstances[0]
    speechResult(session, 'Class 7 science: photosynthesis completed.', true)
    const editor = screen.getByRole('textbox', { name: 'Lesson update text' }) as HTMLTextAreaElement
    expect(editor.value).toContain('photosynthesis')
    expect(await readLessonRecords()).toHaveLength(2)
    fireEvent.click(screen.getByRole('button', { name: /Review update/ }))
    expect(await readLessonRecords()).toHaveLength(2)
    fireEvent.click(screen.getByRole('button', { name: /Confirm & save lesson/ }))
    await waitFor(() => expect(screen.getByText('Lesson update saved on this device.')).toBeTruthy())
    expect(session.stop).toHaveBeenCalledOnce()
    const saved = await readLessonRecords()
    expect(saved).toHaveLength(3)
    const created = saved.find((lesson) => lesson.topics.some((topic) => topic.label.toLowerCase().includes('photosynthesis')) && lesson.id !== 'demo-class-7-science')!
    expect(created).toMatchObject({ className: 'Class 7', subject: 'science', topics: [{ label: 'photosynthesis', status: 'completed' }] })
    expect(Object.keys(created)).not.toContain('transcript')
    expect(created.history).toHaveLength(1)
  })

  it('stops an active speech session on confirmed completion and ignores its late callbacks', async () => {
    installRecognitionMock()
    render(<App />)
    await openPending()
    fireEvent.change(screen.getByRole('textbox', { name: 'Task completion request' }), { target: { value: 'Mark diagrams complete for Class 7 science.' } })
    fireEvent.click(screen.getByRole('button', { name: 'Find task' }))
    fireEvent.click(screen.getByRole('radio', { name: 'Select Diagrams from Lesson record' }))
    fireEvent.click(screen.getByRole('button', { name: 'Review selected task' }))
    fireEvent.click(screen.getByRole('button', { name: 'Voice input for pending-work question' }))
    fireEvent.click(screen.getByRole('button', { name: 'I understand · enable voice' }))
    const active = recognitionInstances[0]
    fireEvent.click(screen.getByRole('button', { name: 'Confirm completion' }))
    await waitFor(() => expect(screen.getByText('Task marked complete and recorded in history.')).toBeTruthy())
    expect(active.stop).toHaveBeenCalledOnce()
    act(() => {
      active.onresult?.({ resultIndex: 0, results: [{ isFinal: true, 0: { transcript: 'late speech must not enter data' } }] })
      active.onerror?.({ error: 'not-allowed' })
      active.onend?.()
    })
    expect((screen.getByRole('textbox', { name: 'Ask about pending work' }) as HTMLInputElement).value).toBe('')
    expect(screen.getByText('Stopped · text remains editable')).toBeTruthy()
    const record = (await readLessonRecords()).find((lesson) => lesson.id === 'demo-class-7-science')!
    expect(record.tasks[0].status).toBe('completed')
    expect(record.history.filter((event) => event.kind === 'task_completed')).toHaveLength(1)
    expect(JSON.stringify(record)).not.toContain('late speech must not enter data')
  })
})
