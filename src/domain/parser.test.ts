import { describe, expect, it } from 'vitest'
import { parseInput } from './parser'

describe('parseInput', () => {
  it('parses the required English lesson update into distinct topic and task groups', () => {
    const result = parseInput('Class 7 science: photosynthesis completed, acids and bases partly done, continue diagrams next class.')

    expect(result).toMatchObject({
      intent: 'lesson',
      className: 'Class 7',
      subject: 'science',
      topics: [
        { label: 'photosynthesis', status: 'completed' },
        { label: 'acids and bases', status: 'partial' },
      ],
      tasks: [{ label: 'diagrams', instruction: 'continue diagrams next class' }],
    })
  })

  it('parses the required Hinglish lesson update without merging the task into topic status', () => {
    const result = parseInput('Class 7 science mein photosynthesis complete, acids and bases aadha hua, next class diagrams continue karna.')

    expect(result).toMatchObject({
      intent: 'lesson',
      className: 'Class 7',
      subject: 'science',
      topics: [
        { label: 'photosynthesis', status: 'completed' },
        { label: 'acids and bases', status: 'partial' },
      ],
      tasks: [{ label: 'diagrams', instruction: 'next class diagrams continue karna' }],
    })
  })

  it.each([
    'What is pending for Class 7 science?',
    'Class 7 science ka pending kya hai?',
  ])('recognizes a pending-work query: %s', (text) => {
    expect(parseInput(text)).toMatchObject({ intent: 'pending_query', className: 'Class 7', subject: 'science' })
  })

  it.each([
    'Mark diagrams complete for Class 7 science.',
    'Class 7 science ke diagrams complete mark karo.',
  ])('recognizes a task completion proposal: %s', (text) => {
    expect(parseInput(text)).toMatchObject({ intent: 'complete_task', className: 'Class 7', subject: 'science', taskLabel: 'diagrams' })
  })

  it('does not turn negated completion language into a write proposal', () => {
    expect(parseInput('Do not mark diagrams complete for Class 7 science.').intent).toBe('unsupported')
  })

  it('classifies an explicitly not-completed lesson topic as pending, never completed', () => {
    expect(parseInput('Class 7 science: photosynthesis not completed.')).toMatchObject({
      intent: 'lesson', topics: [{ label: 'photosynthesis', status: 'pending' }],
    })
  })

  it('does not treat interim recognition as a final command', () => {
    expect(parseInput('Mark diagrams complete for Class 7 science.', { isFinal: false }).intent).toBe('unsupported')
  })

  it('asks for missing class and subject instead of guessing', () => {
    expect(parseInput('What is pending?')).toMatchObject({ intent: 'pending_query', className: null, subject: null })
  })
})
