import 'fake-indexeddb/auto'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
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

  it('proposes one exact task without mutation, then changes it only after teacher confirmation', async () => {
    render(<App />)
    fireEvent.click(screen.getByRole('button', { name: /Pending work/ }))
    fireEvent.change(screen.getByRole('combobox', { name: 'Class' }), { target: { value: 'Class 7' } })
    fireEvent.change(screen.getByRole('combobox', { name: 'Subject' }), { target: { value: 'Science' } })
    await waitFor(() => expect(screen.getByRole('button', { name: /Pending work 3/ })).toBeTruthy())
    const database = await openLessonDatabase()
    const before = (await getLessons(database)).find((lesson) => lesson.id === 'demo-class-7-science')!
    expect(before.tasks[0]).toMatchObject({ label: 'Diagrams', status: 'open' })
    expect(findTaskCompletionTarget([before], 'Class 7', 'science', 'diagrams').status).toBe('matched')
    const completionInput = screen.getByRole('textbox', { name: 'Task completion request' })
    fireEvent.change(completionInput, { target: { value: 'Mark diagrams complete for Class 7 science.' } })
    fireEvent.click(screen.getByRole('button', { name: 'Find task' }))
    expect(screen.getByRole('status').textContent).toContain('Review this one task')
    expect(before.tasks[0].status).toBe('open')
    fireEvent.click(screen.getByRole('button', { name: 'Confirm completion' }))
    await waitFor(async () => {
      const after = (await getLessons(database)).find((lesson) => lesson.id === 'demo-class-7-science')!
      expect(after.tasks[0].status).toBe('completed')
    })
    database.close()
  })
})
