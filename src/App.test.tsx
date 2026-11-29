import 'fake-indexeddb/auto'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import App from './App'
import { getLessons, openLessonDatabase } from './storage/indexedDb'
import { findTaskCompletionTarget } from './domain/workflow'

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
    fireEvent.click(screen.getByRole('button', { name: 'Speak lesson update' }))
    expect(screen.getByRole('dialog')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Keep typing' }))
    const editor = screen.getByRole('textbox', { name: 'Lesson update text' }) as HTMLTextAreaElement
    fireEvent.change(editor, { target: { value: 'Class 7 science: photosynthesis completed.' } })
    expect(editor.value).toContain('photosynthesis')

    fireEvent.click(screen.getByRole('button', { name: 'Speak lesson update' }))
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
    fireEvent.click(screen.getByRole('button', { name: 'Speak lesson update' }))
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
    await waitFor(() => expect(screen.getByRole('status').textContent).toContain('Lesson update saved on this device.'))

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
    await waitFor(() => expect(screen.getByRole('status').textContent).toContain('Topic correction confirmed'))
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
    expect(screen.getByRole('status').textContent).toContain('Review this one task')

    const beforeConfirmationDb = await openLessonDatabase()
    const beforeConfirmation = (await getLessons(beforeConfirmationDb)).find((lesson) => lesson.id === 'demo-class-7-science')!
    expect(beforeConfirmation.tasks[0]).toMatchObject({ label: 'Diagrams', status: 'open' })
    beforeConfirmationDb.close()
    expect(findTaskCompletionTarget([beforeConfirmation], 'Class 7', 'science', 'diagrams').status).toBe('matched')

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
})
