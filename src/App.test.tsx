import 'fake-indexeddb/auto'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import App, { joinSpeechText } from './App'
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

function installRecognitionMock(options: { constructorError?: Error; startError?: Error; onStart?: (recognition: MockRecognition) => void } = {}) {
  class RecognitionMock implements MockRecognition {
    lang = ''
    continuous = false
    interimResults = false
    onresult: MockRecognition['onresult'] = null
    onerror: MockRecognition['onerror'] = null
    onend: MockRecognition['onend'] = null
    start = vi.fn(() => {
      options.onStart?.(this)
      if (options.startError) throw options.startError
    })
    stop = vi.fn()
    constructor() {
      if (options.constructorError) throw options.constructorError
      recognitionInstances.push(this)
    }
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

  it.each([
    ['not-allowed', 'Microphone access was denied. Please use or edit the text entry.', 'Microphone denied · type below'],
    ['service-not-allowed', 'The browser or its speech policy blocked the selected recognition service. Please use or edit the text entry.', 'Voice error · type below'],
    ['language-not-supported', 'This browser does not support the selected speech language. Please use or edit the text entry.', 'Voice unavailable · type below'],
    ['no-speech', 'No speech was detected. Please use or edit the text entry.', 'Voice error · type below'],
    ['audio-capture', 'An audio input is unavailable. Please use or edit the text entry.', 'Voice error · type below'],
    ['network', 'The speech service could not complete a network request. Please use or edit the text entry.', 'Voice error · type below'],
    ['aborted', 'Speech recognition stopped before completing. Please use or edit the text entry.', 'Voice error · type below'],
    ['future-error-code', 'Speech recognition failed. Please use or edit the text entry.', 'Voice error · type below'],
  ])('handles the %s recognition error without saving or retaining interim text', async (code, message, status) => {
    installRecognitionMock()
    render(<App />)
    await waitForDemoSeed()
    const editor = screen.getByRole('textbox', { name: 'Lesson update text' }) as HTMLTextAreaElement
    fireEvent.change(editor, { target: { value: 'Typed lesson note' } })
    fireEvent.click(screen.getByRole('button', { name: 'Voice input for lesson update' }))
    fireEvent.click(screen.getByRole('button', { name: 'I understand · enable voice' }))
    const session = recognitionInstances[0]
    speechResult(session, 'final note', true)
    speechResult(session, 'interim note', false)

    act(() => session.onerror?.({ error: code }))

    expect(editor.value).toBe('Typed lesson note final note')
    expect(screen.getByText(message, { exact: true })).toBeTruthy()
    expect(screen.getByText(status)).toBeTruthy()
    if (code === 'service-not-allowed') expect(screen.queryByText('Microphone access was denied. Please use or edit the text entry.')).toBeNull()
    expect(screen.getByRole('button', { name: 'Voice input for lesson update' }).getAttribute('aria-pressed')).toBe('false')
    expect(session.stop).toHaveBeenCalledOnce()
    expect(editor.disabled).toBe(false)
    expect(await readLessonRecords()).toHaveLength(2)

    act(() => {
      session.onresult?.({ resultIndex: 2, results: [{ isFinal: true, 0: { transcript: 'late final' } }] })
      session.onerror?.({ error: 'not-allowed' })
      session.onend?.()
    })
    expect(editor.value).toBe('Typed lesson note final note')
    expect(screen.getByText(message, { exact: true })).toBeTruthy()
    expect(await readLessonRecords()).toHaveLength(2)
  })

  it.each([
    ['NotAllowedError', 'Microphone access was denied. Please use or edit the text entry.', 'Microphone denied · type below'],
    ['SecurityError', 'Speech recognition is blocked by this browser or page security context. Please use or edit the text entry.', 'Voice error · type below'],
    ['LanguageNotSupportedError', 'This browser does not support the selected speech language. Please use or edit the text entry.', 'Voice unavailable · type below'],
    ['NotFoundError', 'An audio input is unavailable. Please use or edit the text entry.', 'Voice error · type below'],
    ['NotReadableError', 'An audio input is unavailable. Please use or edit the text entry.', 'Voice error · type below'],
    ['NetworkError', 'The speech service could not complete a network request. Please use or edit the text entry.', 'Voice error · type below'],
    ['AbortError', 'Speech recognition stopped before completing. Please use or edit the text entry.', 'Voice error · type below'],
    ['Error', 'Speech recognition failed. Please use or edit the text entry.', 'Voice error · type below'],
  ])('classifies a thrown %s exception by stable name', async (name, expectedMessage, expectedStatus) => {
    const thrown = new Error('unstable implementation message')
    thrown.name = name
    installRecognitionMock({ startError: thrown })
    render(<App />)
    await waitForDemoSeed()
    const editor = screen.getByRole('textbox', { name: 'Lesson update text' }) as HTMLTextAreaElement
    fireEvent.change(editor, { target: { value: 'Typed note' } })
    fireEvent.click(screen.getByRole('button', { name: 'Voice input for lesson update' }))
    fireEvent.click(screen.getByRole('button', { name: 'I understand · enable voice' }))
    await waitFor(() => expect(screen.getByText(expectedMessage, { exact: true })).toBeTruthy())
    expect(screen.getByText(expectedStatus)).toBeTruthy()
    expect(editor.value).toBe('Typed note')
    expect(screen.getByRole('button', { name: 'Voice input for lesson update' }).getAttribute('aria-pressed')).toBe('false')
    expect(recognitionInstances[0].stop).toHaveBeenCalledOnce()
    expect(await readLessonRecords()).toHaveLength(2)
  })

  it('preserves typed and finalized text but discards interim text when start throws', async () => {
    const startError = new Error('network failure')
    startError.name = 'NetworkError'
    installRecognitionMock({
      startError,
      onStart: (session) => {
        speechResult(session, 'final note', true)
        speechResult(session, 'interim note', false)
      },
    })
    render(<App />)
    await waitForDemoSeed()
    const editor = screen.getByRole('textbox', { name: 'Lesson update text' }) as HTMLTextAreaElement
    fireEvent.change(editor, { target: { value: 'Typed note' } })
    fireEvent.click(screen.getByRole('button', { name: 'Voice input for lesson update' }))
    fireEvent.click(screen.getByRole('button', { name: 'I understand · enable voice' }))

    await waitFor(() => expect(screen.getByText('The speech service could not complete a network request. Please use or edit the text entry.', { exact: true })).toBeTruthy())
    expect(editor.value).toBe('Typed note final note')
    expect(editor.value).not.toContain('interim note')
    expect(recognitionInstances[0].stop).toHaveBeenCalledOnce()
    expect(screen.getByRole('button', { name: 'Voice input for lesson update' }).getAttribute('aria-pressed')).toBe('false')
    expect(await readLessonRecords()).toHaveLength(2)
  })

  it.each([
    ['NotAllowedError', 'Microphone access was denied. Please use or edit the text entry.'],
    ['service-not-allowed', 'The browser or its speech policy blocked the selected recognition service. Please use or edit the text entry.'],
    ['language-not-supported', 'This browser does not support the selected speech language. Please use or edit the text entry.'],
    ['network', 'The speech service could not complete a network request. Please use or edit the text entry.'],
    ['SecurityError', 'Speech recognition is blocked by this browser or page security context. Please use or edit the text entry.'],
    ['unknown-code', 'Speech recognition failed. Please use or edit the text entry.'],
  ])('uses a recoverable fallback when Speech.available rejects with %s', async (failureCode, message) => {
    installRecognitionMock()
    const speech = (window as unknown as { SpeechRecognition: { available?: (options: { langs: string[]; processLocally: boolean }) => Promise<string> } }).SpeechRecognition
    const failure = failureCode === 'SecurityError' ? Object.assign(new Error('varying message'), { name: failureCode }) : Object.assign(new Error('varying message'), { code: failureCode })
    speech.available = vi.fn().mockRejectedValue(failure)
    render(<App />)
    await waitForDemoSeed()
    const editor = screen.getByRole('textbox', { name: 'Lesson update text' }) as HTMLTextAreaElement
    fireEvent.change(editor, { target: { value: 'Typed note' } })
    fireEvent.click(screen.getByRole('button', { name: 'Voice input for lesson update' }))
    fireEvent.click(screen.getByRole('button', { name: 'I understand · enable voice' }))
    await waitFor(() => expect(screen.getByText(message, { exact: true })).toBeTruthy())
    expect(editor.value).toBe('Typed note')
    expect(screen.getByRole('button', { name: 'Voice input for lesson update' }).getAttribute('aria-pressed')).toBe('false')
    expect(await readLessonRecords()).toHaveLength(2)
    expect(recognitionInstances).toHaveLength(0)
  })

  it('handles construction exceptions and never constructs before explicit consent', async () => {
    const deniedConstructor = vi.fn()
    class NeverConstructed { constructor() { deniedConstructor() } }
    Object.defineProperty(window, 'SpeechRecognition', { configurable: true, value: NeverConstructed })
    render(<App />)
    fireEvent.click(screen.getByRole('button', { name: 'Voice input for lesson update' }))
    expect(deniedConstructor).not.toHaveBeenCalled()
    fireEvent.click(screen.getByRole('button', { name: 'Keep typing' }))
    expect(deniedConstructor).not.toHaveBeenCalled()

    cleanup()
    await resetDatabase()
    const constructorError = new Error('constructor failed')
    constructorError.name = 'NotAllowedError'
    installRecognitionMock({ constructorError })
    render(<App />)
    await waitForDemoSeed()
    fireEvent.click(screen.getByRole('button', { name: 'Voice input for lesson update' }))
    expect(recognitionInstances).toHaveLength(0)
    fireEvent.click(screen.getByRole('button', { name: 'I understand · enable voice' }))
    await waitFor(() => expect(screen.getByText('Microphone access was denied. Please use or edit the text entry.', { exact: true })).toBeTruthy())
    expect(screen.getByRole('button', { name: 'Voice input for lesson update' }).getAttribute('aria-pressed')).toBe('false')
    expect(await readLessonRecords()).toHaveLength(2)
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
    expect(screen.getAllByText('Voice unavailable · type below').length).toBeGreaterThan(0)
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
    expect(screen.getAllByText('Voice unavailable · type below').length).toBeGreaterThan(0)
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
  it('analyzes only typed and finalized lesson text when review is clicked before the interim render', async () => {
    installRecognitionMock()
    render(<App />)
    await waitForDemoSeed()
    const editor = screen.getByRole('textbox', { name: 'Lesson update text' }) as HTMLTextAreaElement
    fireEvent.change(editor, { target: { value: 'Class 7 science: ' } })
    fireEvent.click(screen.getByRole('button', { name: 'Voice input for lesson update' }))
    fireEvent.click(screen.getByRole('button', { name: 'I understand · enable voice' }))
    const session = recognitionInstances[0]
    const finalized = { isFinal: true, 0: { transcript: 'photosynthesis completed' } }
    const interim = { isFinal: false, 0: { transcript: 'invented interim topic pending' } }
    act(() => {
      session.onresult?.({ resultIndex: 0, results: [finalized] })
      session.onresult?.({ resultIndex: 1, results: [finalized, interim] })
      fireEvent.click(screen.getByRole('button', { name: /Review update/ }))
    })
    await screen.findByRole('textbox', { name: 'Topic 1' })
    expect(editor.value).toBe('Class 7 science: photosynthesis completed')
    expect(screen.queryByDisplayValue(/invented interim topic/)).toBeNull()
    expect(await readLessonRecords()).toHaveLength(2)
    act(() => session.onresult?.({ resultIndex: 1, results: [finalized, { isFinal: true, 0: { transcript: 'late result pending' } }] }))
    expect(editor.value).toBe('Class 7 science: photosynthesis completed')
    expect(screen.queryByDisplayValue(/late result/)).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: /Confirm & save lesson/ }))
    await waitFor(() => expect(screen.getByText('Lesson update saved on this device.')).toBeTruthy())
    const saved = await readLessonRecords()
    expect(saved).toHaveLength(3)
    const lesson = saved.find((entry) => entry.id !== 'demo-class-7-science' && entry.id !== 'demo-class-6-english')!
    expect(lesson.topics.map((topic) => topic.label.toLowerCase())).toContain('photosynthesis')
    expect(JSON.stringify(lesson).toLowerCase()).not.toContain('invented interim topic')
    expect(JSON.stringify(lesson).toLowerCase()).not.toContain('late result')
    expect(Object.keys(lesson)).not.toContain('transcript')
  })

  it('queries only typed and finalized pending-work text when Ask follows an interim callback immediately', async () => {
    installRecognitionMock()
    const pendingLookup = vi.fn(async (_entries: LessonEntry[], className: string, subject: string): Promise<PendingWork> => ({
      pendingTopics: [{ lessonDate: '2026-11-29', label: className + ' ' + subject }], partialTopics: [], openTasks: [],
    }))
    render(<App pendingLookup={pendingLookup} />)
    await openPending()
    const editor = screen.getByRole('textbox', { name: 'Ask about pending work' }) as HTMLInputElement
    fireEvent.change(editor, { target: { value: 'What is pending for Class 7 ' } })
    fireEvent.click(screen.getByRole('button', { name: 'Voice input for pending-work question' }))
    fireEvent.click(screen.getByRole('button', { name: 'I understand · enable voice' }))
    const session = recognitionInstances[0]
    const finalized = { isFinal: true, 0: { transcript: 'science?' } }
    const interim = { isFinal: false, 0: { transcript: 'Class 6 English?' } }
    act(() => {
      session.onresult?.({ resultIndex: 0, results: [finalized] })
      session.onresult?.({ resultIndex: 1, results: [finalized, interim] })
      fireEvent.click(screen.getByRole('button', { name: /^Ask/ }))
    })
    await waitFor(() => expect(pendingLookup).toHaveBeenCalledOnce())
    expect(pendingLookup).toHaveBeenCalledWith(expect.any(Array), 'Class 7', 'science')
    await screen.findByText('Class 7 science')
    act(() => session.onresult?.({ resultIndex: 1, results: [finalized, { isFinal: true, 0: { transcript: 'Class 6 English' } }] }))
    expect(editor.value).toBe('What is pending for Class 7 science?')
    expect(screen.queryByText('Class 6 English')).toBeNull()
    expect(await readLessonRecords()).toHaveLength(2)
  })

  it('proposes completion only from typed and finalized text before confirmation', async () => {
    installRecognitionMock()
    render(<App />)
    await openPending()
    const editor = screen.getByRole('textbox', { name: 'Task completion request' }) as HTMLInputElement
    fireEvent.change(editor, { target: { value: 'Mark ' } })
    fireEvent.click(screen.getByRole('button', { name: 'Voice input for task completion request' }))
    fireEvent.click(screen.getByRole('button', { name: 'I understand · enable voice' }))
    const session = recognitionInstances[0]
    const finalized = { isFinal: true, 0: { transcript: 'diagrams complete for Class 7 science' } }
    const interim = { isFinal: false, 0: { transcript: 'Light and shadows' } }
    act(() => {
      session.onresult?.({ resultIndex: 0, results: [finalized] })
      session.onresult?.({ resultIndex: 1, results: [finalized, interim] })
      fireEvent.click(screen.getByRole('button', { name: 'Find task' }))
    })
    await screen.findByText('One open task found')
    expect(editor.value).toBe('Mark diagrams complete for Class 7 science')
    expect(editor.value).not.toContain('Light and shadows')
    expect(screen.getAllByText('Diagrams')).toHaveLength(2)
    act(() => session.onresult?.({ resultIndex: 1, results: [finalized, { isFinal: true, 0: { transcript: 'different task complete' } }] }))
    expect(editor.value).toBe('Mark diagrams complete for Class 7 science')
    expect(screen.getByText('One open task found')).toBeTruthy()
    const record = (await readLessonRecords()).find((entry) => entry.id === 'demo-class-7-science')!
    expect(record.tasks[0].status).toBe('open')
    expect(record.history.filter((event) => event.kind === 'task_completed')).toHaveLength(0)
    fireEvent.click(screen.getByRole('button', { name: 'Cancel task selection' }))
    expect(await readLessonRecords()).toHaveLength(2)
  })

  it('replaces newer interim text and deduplicates final result identities but retains repeated spoken phrases', async () => {
    installRecognitionMock()
    render(<App />)
    await openPending()
    const editor = screen.getByRole('textbox', { name: 'Ask about pending work' }) as HTMLInputElement
    fireEvent.change(editor, { target: { value: 'Class 7   ' } })
    fireEvent.click(screen.getByRole('button', { name: 'Voice input for pending-work question' }))
    fireEvent.click(screen.getByRole('button', { name: 'I understand · enable voice' }))
    const session = recognitionInstances[0]
    const firstFinal = { isFinal: true, 0: { transcript: 'science' } }
    const repeatedFinal = { isFinal: true, 0: { transcript: 'science' } }
    const interimOne = { isFinal: false, 0: { transcript: 'old interim' } }
    const interimTwo = { isFinal: false, 0: { transcript: 'new interim' } }
    act(() => {
      session.onresult?.({ resultIndex: 0, results: [firstFinal] })
      session.onresult?.({ resultIndex: 0, results: [firstFinal] })
      session.onresult?.({ resultIndex: 1, results: [firstFinal, repeatedFinal] })
      session.onresult?.({ resultIndex: 1, results: [firstFinal, repeatedFinal] })
      session.onresult?.({ resultIndex: 2, results: [firstFinal, repeatedFinal, interimOne] })
      session.onresult?.({ resultIndex: 2, results: [firstFinal, repeatedFinal, interimTwo] })
    })
    expect(editor.value).toBe('Class 7 science science new interim')
    fireEvent.click(screen.getByRole('button', { name: 'Voice input for pending-work question' }))
    expect(editor.value).toBe('Class 7 science science')
    act(() => session.onresult?.({ resultIndex: 2, results: [firstFinal, repeatedFinal, { isFinal: true, 0: { transcript: 'late phrase' } }] }))
    expect(editor.value).toBe('Class 7 science science')
  })

  it('restores finalized text with one boundary space on stop and target switch, and trims empty boundaries', async () => {
    installRecognitionMock()
    render(<App />)
    await openPending()
    const query = screen.getByRole('textbox', { name: 'Ask about pending work' }) as HTMLInputElement
    const completion = screen.getByRole('textbox', { name: 'Task completion request' }) as HTMLInputElement
    fireEvent.change(query, { target: { value: 'Class 7 ' } })
    fireEvent.click(screen.getByRole('button', { name: 'Voice input for pending-work question' }))
    fireEvent.click(screen.getByRole('button', { name: 'I understand · enable voice' }))
    const first = recognitionInstances[0]
    act(() => {
      first.onresult?.({ resultIndex: 0, results: [{ isFinal: true, 0: { transcript: ' science ' } }] })
      first.onresult?.({ resultIndex: 1, results: [{ isFinal: true, 0: { transcript: ' science ' } }, { isFinal: false, 0: { transcript: 'discard this' } }] })
      fireEvent.click(screen.getByRole('button', { name: 'Voice input for task completion request' }))
    })
    expect(query.value).toBe('Class 7 science')
    const second = recognitionInstances[1]
    fireEvent.change(completion, { target: { value: 'typed base   ' } })
    fireEvent.click(screen.getByRole('button', { name: 'Voice input for task completion request' }))
    const third = recognitionInstances[2]
    act(() => third.onresult?.({ resultIndex: 0, results: [{ isFinal: false, 0: { transcript: 'discard interim' } }] }))
    fireEvent.click(screen.getByRole('button', { name: 'Voice input for task completion request' }))
    expect(completion.value).toBe('typed base')
    act(() => {
      first.onresult?.({ resultIndex: 1, results: [{ isFinal: true, 0: { transcript: ' science ' } }, { isFinal: true, 0: { transcript: 'late' } }] })
      first.onerror?.({ error: 'audio-capture' })
      first.onend?.()
      third.onresult?.({ resultIndex: 0, results: [{ isFinal: true, 0: { transcript: 'late' } }] })
    })
    expect(query.value).toBe('Class 7 science')
    expect(completion.value).toBe('typed base')
    expect(second.stop).toHaveBeenCalledOnce()
  })

  it('joins base and finalized speech with a single trimmed boundary space', () => {
    expect(joinSpeechText('Class 7', 'science')).toBe('Class 7 science')
    expect(joinSpeechText('Class 7   ', ' science')).toBe('Class 7 science')
    expect(joinSpeechText('Class  7', 'science  completed')).toBe('Class  7 science  completed')
    expect(joinSpeechText('', 'science')).toBe('science')
    expect(joinSpeechText('   ', ' science ')).toBe('science')
    expect(joinSpeechText('Class 7   ', '')).toBe('Class 7')
    expect(joinSpeechText('Class 7', '   ')).toBe('Class 7')
    expect(joinSpeechText('   ', '   ')).toBe('')
  })

  it('leaves IndexedDB unchanged when an interim-only lesson draft is discarded', async () => {
    installRecognitionMock()
    render(<App />)
    await waitForDemoSeed()
    fireEvent.change(screen.getByRole('textbox', { name: 'Lesson update text' }), { target: { value: 'Class 7 science: ' } })
    fireEvent.click(screen.getByRole('button', { name: 'Voice input for lesson update' }))
    fireEvent.click(screen.getByRole('button', { name: 'I understand · enable voice' }))
    const session = recognitionInstances[0]
    act(() => {
      session.onresult?.({ resultIndex: 0, results: [{ isFinal: false, 0: { transcript: 'transient interim material' } }] })
      fireEvent.click(screen.getByRole('button', { name: /Review update/ }))
    })
    expect(screen.queryByDisplayValue(/transient interim/)).toBeNull()
    expect(await readLessonRecords()).toHaveLength(2)
    fireEvent.click(screen.getByRole('button', { name: 'Discard draft' }))
    expect(await readLessonRecords()).toHaveLength(2)
  })

})
