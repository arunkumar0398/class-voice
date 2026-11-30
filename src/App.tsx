import { useEffect, useMemo, useRef, useState } from 'react'
import type { ChangeEvent, LessonEntry, ParseResult, ParsedTask, ParsedTopic, PendingWork, TopicStatus } from './domain/types'
import { parseInput } from './domain/parser'
import { applyTopicCorrection, completeTask, findTaskCompletionCandidates, getPendingWork, newLesson } from './domain/workflow'
import type { TaskCompletionCandidate } from './domain/workflow'
import { getLessons, openLessonDatabase, putLesson } from './storage/indexedDb'

type SpeechRecognitionResult = { isFinal: boolean; 0: { transcript: string } }
type SpeechRecognitionEvent = { resultIndex: number; results: ArrayLike<SpeechRecognitionResult> }
type SpeechErrorEvent = { error: string }
type SpeechRecognitionLike = {
  lang: string; continuous: boolean; interimResults: boolean
  onresult: ((event: SpeechRecognitionEvent) => void) | null
  onerror: ((event: SpeechErrorEvent) => void) | null
  onend: (() => void) | null
  start: () => void; stop: () => void
}
type SpeechConstructor = (new () => SpeechRecognitionLike) & { available?: (options: { langs: string[]; processLocally: boolean }) => Promise<string> }
type SpeechWindow = Window & { SpeechRecognition?: SpeechConstructor; webkitSpeechRecognition?: SpeechConstructor }
type SpeechTarget = 'lesson' | 'query' | 'completion'
type SpeechUiState = 'ready' | 'listening' | 'recognized' | 'stopped' | 'unsupported' | 'permission-denied' | 'error'
type SpeechFailure = { state: 'unsupported' | 'permission-denied' | 'error'; message: string }
type SpeechSession = {
  target: SpeechTarget
  locale: 'en-IN' | 'hi-IN'
  recognition: SpeechRecognitionLike
  invalidated: boolean
  baseText: string
  finalText: string
  finalResultIndexes: Set<number>
  interimText: string
}
type PendingLookup = (entries: LessonEntry[], className: string, subject: string) => Promise<PendingWork>

type View = 'log' | 'pending' | 'history'
type CorrectionProposal = { lessonId: string; topicId: string; label: string; before: TopicStatus; after: TopicStatus }
type ReviewDraft = Omit<ParseResult, 'topics' | 'tasks'> & {
  topics: Array<ParsedTopic & { draftId: string }>
  tasks: Array<ParsedTask & { draftId: string }>
}

const today = () => {
  const date = new Date()
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`
}
const uid = () => crypto.randomUUID()

// Exported for focused boundary-spacing regression tests.
// eslint-disable-next-line react-refresh/only-export-components
export function joinSpeechText(baseText: string, finalizedText: string): string {
  const base = baseText.trimEnd()
  const finalized = finalizedText.trim()
  return base && finalized ? `${base} ${finalized}` : base || finalized
}

function classifySpeechFailure(value: unknown): SpeechFailure {
  const error = typeof value === 'object' && value !== null ? value as { name?: unknown; code?: unknown } : null
  const code = typeof value === 'string' ? value : typeof error?.code === 'string' ? error.code : ''
  const name = typeof error?.name === 'string' ? error.name : ''
  const values = [code, name]

  if (values.some((item) => item === 'not-allowed' || item === 'NotAllowedError')) {
    return { state: 'permission-denied', message: 'Microphone access was denied. Please use or edit the text entry.' }
  }
  if (values.some((item) => item === 'service-not-allowed' || item === 'ServiceNotAllowedError')) {
    return { state: 'error', message: 'The browser or its speech policy blocked the selected recognition service. Please use or edit the text entry.' }
  }
  if (values.some((item) => item === 'language-not-supported' || item === 'LanguageNotSupportedError')) {
    return { state: 'unsupported', message: 'This browser does not support the selected speech language. Please use or edit the text entry.' }
  }
  if (values.some((item) => item === 'no-speech' || item === 'NoSpeechError')) {
    return { state: 'error', message: 'No speech was detected. Please use or edit the text entry.' }
  }
  if (values.some((item) => ['audio-capture', 'AudioCaptureError', 'NotFoundError', 'NotReadableError'].includes(item))) {
    return { state: 'error', message: 'An audio input is unavailable. Please use or edit the text entry.' }
  }
  if (values.some((item) => item === 'network' || item === 'NetworkError')) {
    return { state: 'error', message: 'The speech service could not complete a network request. Please use or edit the text entry.' }
  }
  if (values.some((item) => item === 'aborted' || item === 'AbortError')) {
    return { state: 'error', message: 'Speech recognition stopped before completing. Please use or edit the text entry.' }
  }
  if (values.includes('SecurityError')) {
    return { state: 'error', message: 'Speech recognition is blocked by this browser or page security context. Please use or edit the text entry.' }
  }
  return { state: 'error', message: 'Speech recognition failed. Please use or edit the text entry.' }
}

function sampleLessons(): LessonEntry[] {
  return [
    {
      id: 'demo-class-7-science', className: 'Class 7', subject: 'Science', date: today(),
      topics: [
        { id: 'demo-topic-photosynthesis', label: 'Photosynthesis', status: 'completed' },
        { id: 'demo-topic-acids', label: 'Acids and bases', status: 'partial' },
        { id: 'demo-topic-light', label: 'Light and shadows', status: 'pending' },
      ],
      tasks: [{ id: 'demo-task-diagrams', label: 'Diagrams', instruction: 'Continue diagrams next class', status: 'open' }],
      history: [{ id: 'demo-event-1', at: new Date().toISOString(), kind: 'lesson_created' }],
    },
    {
      id: 'demo-class-6-english', className: 'Class 6', subject: 'English', date: today(),
      topics: [{ id: 'demo-topic-story', label: 'Story reading', status: 'completed' }], tasks: [],
      history: [{ id: 'demo-event-2', at: new Date().toISOString(), kind: 'lesson_created' }],
    },
  ]
}

const statusLabel: Record<TopicStatus, string> = { completed: 'Completed', partial: 'Partly done', pending: 'Pending' }

const defaultPendingLookup: PendingLookup = async (entries, className, subject) => getPendingWork(entries, className, subject)

export default function App({ pendingLookup = defaultPendingLookup }: { pendingLookup?: PendingLookup } = {}) {
  const [entries, setEntries] = useState<LessonEntry[]>([])
  const [db, setDb] = useState<IDBDatabase | null>(null)
  const [className, setClassName] = useState('')
  const [subject, setSubject] = useState('')
  const [lessonDate, setLessonDate] = useState(today())
  const [view, setView] = useState<View>('log')
  const [lessonText, setLessonText] = useState('')
  const [queryText, setQueryText] = useState('')
  const [completeText, setCompleteText] = useState('')
  const [draft, setDraft] = useState<ReviewDraft | null>(null)
  const [queryResult, setQueryResult] = useState<{ className: string; subject: string; result: PendingWork } | null>(null)
  const [completionCandidates, setCompletionCandidates] = useState<TaskCompletionCandidate[] | null>(null)
  const [selectedCandidateId, setSelectedCandidateId] = useState('')
  const [selectedCompletion, setSelectedCompletion] = useState<TaskCompletionCandidate | null>(null)
  const [topicCorrection, setTopicCorrection] = useState<CorrectionProposal | null>(null)
  const [notice, setNotice] = useState('')
  const [speechStates, setSpeechStates] = useState<Record<SpeechTarget, SpeechUiState>>({ lesson: 'ready', query: 'ready', completion: 'ready' })
  const [locale, setLocale] = useState<'en-IN' | 'hi-IN'>('en-IN')
  const inputTextRef = useRef<Record<SpeechTarget, string>>({ lesson: '', query: '', completion: '' })
  const [consented, setConsented] = useState(false)
  const [showConsent, setShowConsent] = useState(false)
  const [pendingConsentTarget, setPendingConsentTarget] = useState<SpeechTarget>('lesson')
  const speechSessionRef = useRef<SpeechSession | null>(null)
  const dbRef = useRef<IDBDatabase | null>(null)
  const contextRef = useRef({ className: '', subject: '' })
  const pendingQueryGenerationRef = useRef(0)
  const speechAttemptRef = useRef(0)

  contextRef.current = { className, subject }

  useEffect(() => {
    let active = true
    openLessonDatabase().then(async (database) => {
      if (!active) { database.close(); return }
      dbRef.current = database
      let saved = await getLessons(database)
      if (!saved.length) {
        saved = sampleLessons()
        for (const lesson of saved) await putLesson(database, lesson)
      }
      if (active) {
        setEntries(saved)
        setDb(database)
      }
    }).catch(() => setNotice('Local storage could not be opened. Your updates cannot be saved in this browser.'))
    return () => {
      active = false
      speechAttemptRef.current += 1
      const session = speechSessionRef.current
      if (session) {
        session.invalidated = true
        speechSessionRef.current = null
        try { session.recognition.stop() } catch { /* Already stopped by the browser. */ }
      }
      dbRef.current?.close()
    }
  }, [])

  const classes = useMemo(() => [...new Set([...entries.map((entry) => entry.className), className].filter(Boolean))].sort(), [entries, className])
  const subjects = useMemo(() => [...new Set([...entries.filter((entry) => !className || entry.className.toLowerCase() === className.toLowerCase()).map((entry) => entry.subject), subject].filter(Boolean))].sort(), [entries, className, subject])
  const pending = useMemo(() => getPendingWork(entries, className, subject), [entries, className, subject])
  const classEntries = entries.filter((entry) => entry.className.toLowerCase() === className.toLowerCase() && entry.subject.toLowerCase() === subject.toLowerCase())
  const demoVisible = entries.some((entry) => entry.id.startsWith('demo-'))
  const currentQueryResult = queryResult
    && queryResult.className.toLocaleLowerCase('en-IN') === className.toLocaleLowerCase('en-IN')
    && queryResult.subject.toLocaleLowerCase('en-IN') === subject.toLocaleLowerCase('en-IN')
    ? queryResult.result : null

  function setSpeechText(target: SpeechTarget, text: string) {
    inputTextRef.current[target] = text
    if (target === 'lesson') setLessonText(text)
    else if (target === 'query') setQueryText(text)
    else setCompleteText(text)
  }

  function captureAndStopInput(target: SpeechTarget): string {
    const session = speechSessionRef.current
    const captured = session?.target === target
      ? joinSpeechText(session.baseText, session.finalText)
      : inputTextRef.current[target]
    invalidateSpeechSession()
    return captured
  }

  function setSpeechTargetStatus(target: SpeechTarget, status: SpeechUiState) {
    setSpeechStates((current) => ({ ...current, [target]: status }))
  }

  function invalidateSpeechSession() {
    speechAttemptRef.current += 1
    const session = speechSessionRef.current
    if (!session) return
    session.invalidated = true
    speechSessionRef.current = null
    setSpeechText(session.target, joinSpeechText(session.baseText, session.finalText))
    session.interimText = ''
    setSpeechTargetStatus(session.target, 'stopped')
    try { session.recognition.stop() } catch { /* Already stopped by the browser. */ }
  }

  function updateContext(nextClass: string, nextSubject: string) {
    const current = contextRef.current
    if (current.className !== nextClass || current.subject !== nextSubject) {
      contextRef.current = { className: nextClass, subject: nextSubject }
      pendingQueryGenerationRef.current += 1
      setQueryResult(null)
      setCompletionCandidates(null)
      setSelectedCandidateId('')
      setSelectedCompletion(null)
      setTopicCorrection(null)
      invalidateSpeechSession()
    }
    setClassName(nextClass)
    setSubject(nextSubject)
  }

  function changeClassName(value: string) { updateContext(value, contextRef.current.subject) }
  function changeSubject(value: string) { updateContext(contextRef.current.className, value) }
  function changeView(value: View) {
    if (view !== value) invalidateSpeechSession()
    setView(value)
  }

  async function persist(updated: LessonEntry) {
    if (!db) { setNotice('Local storage is not ready yet. Please try again.'); return false }
    try {
      await putLesson(db, updated)
      pendingQueryGenerationRef.current += 1
      setEntries((current) => [updated, ...current.filter((entry) => entry.id !== updated.id)])
      setQueryResult(null)
      return true
    } catch {
      setNotice('The change could not be saved locally. Please try again.')
      return false
    }
  }

  function requestRecognition(target: SpeechTarget) {
    const current = speechSessionRef.current
    if (current?.target === target) { invalidateSpeechSession(); return }
    if (current) invalidateSpeechSession()
    if (!consented) {
      setPendingConsentTarget(target)
      setShowConsent(true)
      return
    }
    startRecognition(target, locale)
  }

  function declineVoice() {
    invalidateSpeechSession()
    setShowConsent(false)
    setSpeechTargetStatus(pendingConsentTarget, 'stopped')
  }

  async function startRecognition(target: SpeechTarget, capturedLocale: 'en-IN' | 'hi-IN') {
    const attempt = ++speechAttemptRef.current
    const Speech = (window as SpeechWindow).SpeechRecognition || (window as SpeechWindow).webkitSpeechRecognition
    if (!Speech) {
      setSpeechTargetStatus(target, 'unsupported')
      setNotice('Speech recognition is unavailable here. You can still type or edit the text below.')
      return
    }
    let session: SpeechSession | null = null
    try {
      if (Speech.available) {
        const availability = await Speech.available({ langs: [capturedLocale], processLocally: false })
        if (attempt !== speechAttemptRef.current) return
        if (availability === 'unavailable') {
          setSpeechTargetStatus(target, 'unsupported')
          setNotice(`This browser does not offer ${capturedLocale} speech recognition here. Text entry remains available.`)
          return
        }
      }
      if (attempt !== speechAttemptRef.current) return
      const recognition = new Speech()
      recognition.lang = capturedLocale
      recognition.continuous = false
      recognition.interimResults = true
      const currentText = inputTextRef.current[target]
      const activeSession: SpeechSession = {
        target, locale: capturedLocale, recognition, invalidated: false,
        baseText: currentText, finalText: '', finalResultIndexes: new Set(), interimText: '',
      }
      session = activeSession
      speechSessionRef.current = activeSession
      setSpeechTargetStatus(target, 'listening')
      setNotice('Listening. Speech text remains an unconfirmed draft until you review and confirm it.')
      recognition.onresult = (event) => {
        if (activeSession.invalidated || speechSessionRef.current !== activeSession) return
        for (let index = event.resultIndex; index < event.results.length; index += 1) {
          const result = event.results[index]
          const phrase = result[0]?.transcript?.trim()
          if (!phrase) continue
          if (result.isFinal) {
            if (activeSession.finalResultIndexes.has(index)) continue
            activeSession.finalResultIndexes.add(index)
            activeSession.finalText = joinSpeechText(activeSession.finalText, phrase)
            activeSession.interimText = ''
          } else activeSession.interimText = phrase
        }
        setSpeechText(target, joinSpeechText(joinSpeechText(activeSession.baseText, activeSession.finalText), activeSession.interimText))
      }
      recognition.onerror = (event) => {
        if (activeSession.invalidated || speechSessionRef.current !== activeSession) return
        activeSession.invalidated = true
        speechSessionRef.current = null
        setSpeechText(target, joinSpeechText(activeSession.baseText, activeSession.finalText))
        activeSession.interimText = ''
        try { activeSession.recognition.stop() } catch { /* The browser may already have stopped it. */ }
        const failure = classifySpeechFailure(event.error)
        setSpeechTargetStatus(target, failure.state)
        setNotice(failure.message)
      }
      recognition.onend = () => {
        if (activeSession.invalidated || speechSessionRef.current !== activeSession) return
        activeSession.invalidated = true
        speechSessionRef.current = null
        setSpeechText(target, joinSpeechText(activeSession.baseText, activeSession.finalText))
        activeSession.interimText = ''
        setSpeechTargetStatus(target, activeSession.finalText ? 'recognized' : 'stopped')
      }
      recognition.start()
    } catch (error) {
      if (attempt !== speechAttemptRef.current) return
      if (session) {
        session.invalidated = true
        if (speechSessionRef.current === session) speechSessionRef.current = null
        setSpeechText(target, joinSpeechText(session.baseText, session.finalText))
        session.interimText = ''
        try { session.recognition.stop() } catch { /* The browser may already have stopped it. */ }
      }
      const failure = classifySpeechFailure(error)
      setSpeechTargetStatus(target, failure.state)
      setNotice(failure.message)
    }
  }

  function analyzeLesson() {
    const input = captureAndStopInput('lesson')
    const result = parseInput(input)
    updateContext(result.className || className, result.subject || subject)
    setDraft({
      ...result,
      topics: result.topics.map((topic) => ({ ...topic, draftId: uid() })),
      tasks: result.tasks.map((task) => ({ ...task, draftId: uid() })),
    })
    setQueryResult(null)
    setCompletionCandidates(null)
    setSelectedCompletion(null)
    setNotice(result.intent === 'lesson' ? 'Review each topic and task, then confirm to save.' : result.message || 'Choose a supported lesson update to continue.')
  }

  function updateTopic(index: number, changes: Partial<ParsedTopic>) {
    setDraft((current) => current ? { ...current, topics: current.topics.map((topic, i) => i === index ? { ...topic, ...changes } : topic) } : null)
  }
  function updateTask(index: number, changes: Partial<ParsedTask>) {
    setDraft((current) => current ? { ...current, tasks: current.tasks.map((task, i) => i === index ? { ...task, ...changes } : task) } : null)
  }

  async function confirmLesson() {
    if (!draft || draft.intent !== 'lesson') return
    if (!className.trim() || !subject.trim()) { setNotice('Enter both a class and a subject before saving.'); return }
    if (![...draft.topics, ...draft.tasks].some((item) => item.label.trim())) { setNotice('Add at least one topic or next-class task before saving.'); return }
    invalidateSpeechSession()
    const created = newLesson({
      className: className.trim(), subject: subject.trim(), date: lessonDate,
      topics: draft.topics.filter((topic) => topic.label.trim()).map(({ label, status }) => ({ label, status })),
      tasks: draft.tasks.filter((task) => task.label.trim()).map(({ label, instruction }) => ({ label, instruction })),
    })
    if (await persist(created)) {
      setDraft(null)
      setSpeechText('lesson', '')
      setLessonDate(today())
      setNotice('Lesson update saved on this device.')
    }
  }

  async function runPendingQuery(allowSelectedContext = false) {
    const captured = captureAndStopInput('query')
    const input = captured || (allowSelectedContext ? 'What is pending?' : '')
    const result = parseInput(input)
    if (result.intent !== 'pending_query') { setNotice('Try: “What is pending for Class 7 science?”'); return }
    if ((!result.className || !result.subject) && !allowSelectedContext) {
      setNotice('This request is missing a class or subject. Confirm the selected class and subject below to continue.')
      setQueryResult(null)
      return
    }
    const targetClass = result.className || className
    const targetSubject = result.subject || subject
    if (!targetClass.trim() || !targetSubject.trim()) {
      setNotice('Choose a class and subject first, then ask again. No records were changed.')
      setQueryResult(null)
      return
    }
    updateContext(targetClass, targetSubject)
    const requestGeneration = ++pendingQueryGenerationRef.current
    const context = { className: targetClass, subject: targetSubject }
    const snapshot = entries
    try {
      const result = await pendingLookup(snapshot, targetClass, targetSubject)
      if (requestGeneration !== pendingQueryGenerationRef.current
        || contextRef.current.className.toLocaleLowerCase('en-IN') !== targetClass.toLocaleLowerCase('en-IN')
        || contextRef.current.subject.toLocaleLowerCase('en-IN') !== targetSubject.toLocaleLowerCase('en-IN')) return
      setQueryResult({ ...context, result })
      setNotice(`Open work for ${targetClass} · ${targetSubject}.`)
    } catch {
      if (requestGeneration === pendingQueryGenerationRef.current) setNotice('Pending work could not be read. Please try again.')
    }
  }

  function proposeCompletion(allowSelectedContext = false, fallbackInput = '') {
    const captured = captureAndStopInput('completion')
    const input = captured || fallbackInput
    const result = parseInput(input)
    setCompletionCandidates(null)
    setSelectedCandidateId('')
    setSelectedCompletion(null)
    if (result.intent !== 'complete_task' || !result.taskLabel) {
      setNotice('Try: “Mark diagrams complete for Class 7 science.”')
      return
    }
    if ((!result.className || !result.subject) && !allowSelectedContext) {
      setNotice('This request is missing a class or subject. Confirm the selected class and subject below to continue.')
      return
    }
    const targetClass = result.className || className
    const targetSubject = result.subject || subject
    if (!targetClass.trim() || !targetSubject.trim()) {
      setNotice('Choose a class and subject first, then find the task again. No records were changed.')
      return
    }
    updateContext(targetClass, targetSubject)
    const candidates = findTaskCompletionCandidates(entries, targetClass, targetSubject, result.taskLabel)
    if (!candidates.length) {
      setNotice(`No open task exactly named “${result.taskLabel}” was found for ${targetClass} · ${targetSubject}. No changes were made.`)
      return
    }
    setCompletionCandidates(candidates)
    setNotice(candidates.length === 1
      ? 'One open task matches. Select it to review before confirming.'
      : `${candidates.length} open tasks match. Select the exact lesson task to review before confirming.`)
  }

  function reviewSelectedCompletion() {
    const candidate = completionCandidates?.find((item) => item.taskId === selectedCandidateId)
    if (!candidate) { setNotice('Select one open task before reviewing it. No changes were made.'); return }
    setSelectedCompletion(candidate)
    setNotice('Review the selected task details. It will change only after confirmation.')
  }

  function cancelCompletion() {
    setCompletionCandidates(null)
    setSelectedCandidateId('')
    setSelectedCompletion(null)
    setNotice('Task completion canceled. No changes were made.')
  }

  async function confirmCompletion() {
    if (!selectedCompletion) return
    invalidateSpeechSession()
    const lesson = entries.find((entry) => entry.id === selectedCompletion.lessonId)
    if (!lesson) { setSelectedCompletion(null); setNotice('The lesson is no longer available. No change was made.'); return }
    const updated = completeTask(lesson, selectedCompletion.taskId, new Date().toISOString(), uid())
    if (updated === lesson) { setSelectedCompletion(null); setNotice('This task is no longer open. No change was made.'); return }
    if (await persist(updated)) {
      setCompletionCandidates(null)
      setSelectedCandidateId('')
      setSelectedCompletion(null)
      setSpeechText('completion', '')
      setNotice('Task marked complete and recorded in history.')
    }
  }

  async function changeTopic(lesson: LessonEntry, topicId: string, nextStatus: TopicStatus) {
    const current = lesson.topics.find((topic) => topic.id === topicId)
    if (!current || current.status === nextStatus) return
    setTopicCorrection({ lessonId: lesson.id, topicId, label: current.label, before: current.status, after: nextStatus })
  }

  async function confirmTopicCorrection() {
    if (!topicCorrection) return
    invalidateSpeechSession()
    const lesson = entries.find((entry) => entry.id === topicCorrection.lessonId)
    if (!lesson) { setTopicCorrection(null); setNotice('The lesson is no longer available. No change was made.'); return }
    const updated = applyTopicCorrection(lesson, topicCorrection.topicId, topicCorrection.after, new Date().toISOString(), uid())
    if (updated !== lesson && await persist(updated)) {
      setTopicCorrection(null)
      setNotice('Topic correction confirmed and recorded in history.')
    }
  }

  const speechMessage: Record<SpeechUiState, string> = {
    ready: 'Ready · type or start voice', listening: 'Listening · select stop to finish', stopped: 'Stopped · text remains editable',
    recognized: 'Stopped · review recognized text', unsupported: 'Voice unavailable · type below',
    'permission-denied': 'Microphone denied · type below', error: 'Voice error · type below',
  }

  return (
    <div className="app-shell">
      <header className="topbar">
        <a className="brand" href="#home" aria-label="ClassVoice home"><span className="brand-mark">cv</span><span>classvoice<small>Speak. Track. Teach.</small></span></a>
        <div className="topbar-right"><span className="local-pill"><i /> Saved on this device</span><button className="icon-button profile" aria-label="Teacher workspace">T</button></div>
      </header>
      <div className="app-layout">
        <aside className="sidebar">
          <p className="side-label">YOUR CLASSROOM</p>
          <label className="field-label" htmlFor="class-select">Class</label>
          <input id="class-select" list="class-options" value={className} onChange={(event) => changeClassName(event.target.value)} placeholder="Select or enter class" aria-required="true" />
          <datalist id="class-options">{classes.map((item) => <option key={item} value={item} />)}</datalist>
          <label className="field-label" htmlFor="subject-select">Subject</label>
          <input id="subject-select" list="subject-options" value={subject} onChange={(event) => changeSubject(event.target.value)} placeholder="Select or enter subject" aria-required="true" />
          <datalist id="subject-options">{subjects.map((item) => <option key={item} value={item} />)}</datalist>
          <div className="side-divider" />
          <p className="side-label">WORKSPACE</p>
          <nav className="nav-list" aria-label="Workspace">
            <button className={view === 'log' ? 'nav-item active' : 'nav-item'} onClick={() => changeView('log')}><span className="nav-icon">＋</span> Log a lesson</button>
            <button className={view === 'pending' ? 'nav-item active' : 'nav-item'} onClick={() => changeView('pending')}><span className="nav-icon">◷</span> Pending work <b>{pending.pendingTopics.length + pending.partialTopics.length + pending.openTasks.length}</b></button>
            <button className={view === 'history' ? 'nav-item active' : 'nav-item'} onClick={() => changeView('history')}><span className="nav-icon">▤</span> Lesson history</button>
          </nav>
          <div className="sidebar-note"><div className="note-spark">✳</div><strong>A little clarity,<br />every class.</strong><span>Small notes today.<br />Smoother starts tomorrow.</span></div>
          <div className="sidebar-foot"><span className="privacy-dot" /> Private to this browser</div>
        </aside>

        <main className="main-content">
          <div className="page-heading"><div><div className="eyebrow">TEACHER WORKSPACE <span>·</span> {new Intl.DateTimeFormat('en-IN', { dateStyle: 'medium' }).format(new Date())}</div><h1>{view === 'log' ? 'A quick note from class.' : view === 'pending' ? 'Pick up where you left off.' : 'Your teaching, remembered.'}</h1><p>{view === 'log' ? 'Capture what moved forward, and what comes next.' : view === 'pending' ? 'A clear view of what needs another moment.' : 'Every lesson and confirmed change, in one place.'}</p></div><div className="class-chip"><span className="class-chip-icon">▦</span><span><b>{className || 'Choose a class'}</b><small>{subject || 'Choose a subject'}</small></span><span className="chevron">⌄</span></div></div>

          {demoVisible && <div className="demo-banner"><span>✦</span><span><b>Sample classroom data</b> · Fictional examples are included so you can explore the prototype. Replace them with your own lesson notes.</span></div>}
          {notice && <div className="notice" role="status"><span>{notice}</span><button onClick={() => setNotice('')} aria-label="Dismiss message">×</button></div>}

          {view === 'log' && <>
            <section className="capture-card card">
              <div className="section-title"><div><span className="step-marker">01</span><span className="eyebrow">CAPTURE THE CLASS</span><h2>What did you cover?</h2></div><span className="date-chip">◷ &nbsp;Today, {new Intl.DateTimeFormat('en-IN', { day: 'numeric', month: 'short' }).format(new Date())}</span></div>
              <p className="helper">Say it naturally. We’ll sort the progress and follow-up for you.</p>
              <div className="voice-row"><button className={`mic-button ${speechStates.lesson === 'listening' ? 'is-listening' : ''}`} onClick={() => requestRecognition('lesson')} aria-label="Voice input for lesson update" aria-pressed={speechStates.lesson === 'listening'}>{speechStates.lesson === 'listening' ? '◼ Stop' : '🎙 Speak'}</button><div className="voice-copy"><span className={`voice-status status-${speechStates.lesson}`} role="status" aria-live="polite"><i />{speechMessage[speechStates.lesson]}</span><small>Try: “Photosynthesis completed, acids and bases partly done…”</small></div><label className="locale-select">Voice language<select aria-label="Voice language" value={locale} onChange={(event) => { invalidateSpeechSession(); setLocale(event.target.value as 'en-IN' | 'hi-IN') }}><option value="en-IN">English (India)</option><option value="hi-IN">Hindi</option></select></label></div>
              <p className="helper">Locale availability depends on the browser. You can always type instead.</p>
              <div className="or-divider"><span>OR TYPE YOUR UPDATE</span></div>
              <textarea className="entry-box" value={lessonText} onChange={(event) => { invalidateSpeechSession(); setSpeechText('lesson', event.target.value) }} placeholder="e.g. Class 7 science: photosynthesis completed, acids and bases partly done, continue diagrams next class." rows={3} aria-label="Lesson update text" />
              <div className="capture-footer"><span><span className="keyboard-icon">⌨</span> Your words stay yours. Review before saving.</span><button className="button-primary" onClick={analyzeLesson} disabled={!lessonText.trim()}>Review update <span>→</span></button></div>
            </section>

            {draft && <section className="review-card card">
              <div className="section-title"><div><span className="step-marker amber">02</span><span className="eyebrow">REVIEW BEFORE SAVING</span><h2>Does this look right?</h2></div><button className="text-button" onClick={() => setDraft(null)}>Discard draft</button></div>
              <p className="helper">Edit anything that needs a correction. Nothing is saved until you confirm.</p>
              <div className="context-row"><label>Class<input value={className} onChange={(event) => changeClassName(event.target.value)} /></label><label>Subject<input value={subject} onChange={(event) => changeSubject(event.target.value)} /></label><label>Date<input type="date" value={lessonDate} onChange={(event) => setLessonDate(event.target.value)} /></label></div>
              {draft.intent === 'lesson' ? <>
                {draft.topics.length > 0 && <div className="review-group"><h3>Lesson topics <span>· {draft.topics.length}</span></h3>{draft.topics.map((topic, index) => <div className="editable-row" key={topic.draftId}><span className={`status-marker ${topic.status}`} /><input aria-label={`Topic ${index + 1}`} value={topic.label} onChange={(event) => updateTopic(index, { label: event.target.value })} /><select aria-label={`Status for ${topic.label}`} value={topic.status} onChange={(event) => updateTopic(index, { status: event.target.value as TopicStatus })}>{Object.entries(statusLabel).map(([value, label]) => <option key={value} value={value}>{label}</option>)}</select><button className="remove-button" aria-label={`Remove ${topic.label}`} onClick={() => setDraft((current) => current ? { ...current, topics: current.topics.filter((_, i) => i !== index) } : null)}>×</button></div>)}</div>}
                {draft.tasks.length > 0 && <div className="review-group"><h3>Next-class tasks <span>· {draft.tasks.length}</span></h3>{draft.tasks.map((task, index) => <div className="editable-row task-row" key={task.draftId}><span className="task-marker">↗</span><input aria-label={`Task ${index + 1}`} value={task.label} onChange={(event) => updateTask(index, { label: event.target.value })} /><input aria-label={`Task instruction ${index + 1}`} value={task.instruction} onChange={(event) => updateTask(index, { instruction: event.target.value })} /><button className="remove-button" aria-label={`Remove task ${task.label}`} onClick={() => setDraft((current) => current ? { ...current, tasks: current.tasks.filter((_, i) => i !== index) } : null)}>×</button></div>)}</div>}
                <button className="button-primary confirm-button" onClick={confirmLesson} disabled={!db}>Confirm & save lesson <span>✓</span></button>
              </> : <div className="empty-explain">This text did not produce a lesson update. Edit it and try again.</div>}
            </section>}
          </>}

          {view === 'pending' && <>
            <section className="card pending-controls"><div><span className="eyebrow">OPEN WORK</span><h2>What still needs attention?</h2><p className="helper">Ask by voice or type a question. Results stay separate by kind.</p></div><div className="query-row"><input value={queryText} onChange={(event) => { invalidateSpeechSession(); setSpeechText('query', event.target.value) }} placeholder={`What is pending for ${className} ${subject.toLowerCase()}?`} aria-label="Ask about pending work" /><button className={`speech-mini ${speechStates.query === 'listening' ? 'is-listening' : ''}`} onClick={() => requestRecognition('query')} aria-label="Voice input for pending-work question" aria-pressed={speechStates.query === 'listening'}>{speechStates.query === 'listening' ? '◼ Stop' : '🎙 Speak'}</button><button className="button-primary" onClick={() => runPendingQuery()}>Ask <span>→</span></button></div><div className="voice-control-meta"><span role="status" aria-live="polite">{speechMessage[speechStates.query]}</span><label>Voice language<select aria-label="Voice language" value={locale} onChange={(event) => { invalidateSpeechSession(); setLocale(event.target.value as 'en-IN' | 'hi-IN') }}><option value="en-IN">English (India)</option><option value="hi-IN">Hindi</option></select></label><small>Locale availability depends on this browser; typing remains available.</small></div><button className="text-button selected-context" onClick={() => runPendingQuery(true)}>Use selected class & subject: {className} · {subject}</button></section>
            <section className="pending-grid" aria-label="Pending work categories">
              <PendingGroup title="Pending topics" subtitle="Not yet covered" icon="○" items={currentQueryResult?.pendingTopics || pending.pendingTopics} />
              <PendingGroup title="Partly done" subtitle="Needs more class time" icon="◐" items={currentQueryResult?.partialTopics || pending.partialTopics} />
              <PendingGroup title="Next-class tasks" subtitle="Follow-ups you set" icon="↗" items={currentQueryResult?.openTasks || pending.openTasks} />
            </section>
            <section className="card completion-card"><div className="section-title"><div><span className="step-marker violet">✓</span><span className="eyebrow">TASK FOLLOW-UP</span><h2>Did you finish a task?</h2></div></div><p className="helper">Name the task exactly. Select the matching open task, review its lesson details, then confirm.</p><div className="query-row"><input value={completeText} onChange={(event) => { invalidateSpeechSession(); setSpeechText('completion', event.target.value) }} placeholder={`Mark diagrams complete for ${className} ${subject.toLowerCase()}.`} aria-label="Task completion request" /><button className={`speech-mini ${speechStates.completion === 'listening' ? 'is-listening' : ''}`} onClick={() => requestRecognition('completion')} aria-label="Voice input for task completion request" aria-pressed={speechStates.completion === 'listening'}>{speechStates.completion === 'listening' ? '◼ Stop' : '🎙 Speak'}</button><button className="button-secondary" onClick={() => proposeCompletion()}>Find task</button></div><div className="voice-control-meta"><span role="status" aria-live="polite">{speechMessage[speechStates.completion]}</span><label>Voice language<select aria-label="Voice language" value={locale} onChange={(event) => { invalidateSpeechSession(); setLocale(event.target.value as 'en-IN' | 'hi-IN') }}><option value="en-IN">English (India)</option><option value="hi-IN">Hindi</option></select></label><small>Locale availability depends on this browser; typing remains available.</small></div><button className="text-button selected-context" onClick={() => proposeCompletion(true, `Mark ${pending.openTasks[0]?.label || 'task'} complete`)}>Use selected class & subject: {className} · {subject}</button>
              {completionCandidates && !selectedCompletion && <div className="task-candidates" role="group" aria-label="Matching open tasks"><h3>{completionCandidates.length === 1 ? 'One open task found' : `${completionCandidates.length} open tasks found`}</h3>{completionCandidates.map((candidate) => <label className="task-candidate" key={candidate.taskId}><input type="radio" name="completion-candidate" value={candidate.taskId} checked={selectedCandidateId === candidate.taskId} onChange={() => setSelectedCandidateId(candidate.taskId)} aria-label={`Select ${candidate.label} from ${candidate.recordLabel}`} /><span><strong>{candidate.label}</strong><b>{candidate.recordLabel}</b><small>{candidate.className} · {candidate.subject} · Lesson date {candidate.lessonDate}</small><small>Topics: {candidate.topicContext.length ? candidate.topicContext.join(', ') : 'No topic notes'}</small><small>Instruction: {candidate.instruction || 'No task instruction'}</small>{candidate.recordedAt && <small>Lesson recorded: {candidate.recordedAt}</small>}</span></label>)}<div className="candidate-actions"><button className="button-primary" disabled={!selectedCandidateId} onClick={reviewSelectedCompletion}>Review selected task</button><button className="button-quiet" onClick={cancelCompletion}>Cancel task selection</button></div></div>}
              {selectedCompletion && <div className="completion-proposal"><div className="task-check">✓</div><div><small>REVIEW SELECTED TASK · {selectedCompletion.className} · {selectedCompletion.subject}</small><strong>{selectedCompletion.label}</strong><span>{selectedCompletion.recordLabel} · Lesson date {selectedCompletion.lessonDate}</span><span>Topics: {selectedCompletion.topicContext.length ? selectedCompletion.topicContext.join(', ') : 'No topic notes'}</span><span>Instruction: {selectedCompletion.instruction || 'No task instruction'}</span>{selectedCompletion.recordedAt && <span>Lesson recorded: {selectedCompletion.recordedAt}</span>}</div><button className="button-quiet" onClick={cancelCompletion}>Cancel completion</button><button className="button-primary" onClick={confirmCompletion}>Confirm completion</button></div>}
            </section>
          </>}

          {view === 'history' && <section className="card history-card"><div className="section-title"><div><span className="eyebrow">LESSON HISTORY</span><h2>{className} · {subject}</h2></div><span className="date-chip">{classEntries.length} lesson{classEntries.length === 1 ? '' : 's'}</span></div><p className="helper">Confirmed lesson notes and later changes. Corrected values retain their earlier confirmed status in the history.</p>
              {classEntries.length ? classEntries.map((lesson) => <article className="history-lesson" key={lesson.id}><div className="history-date"><b>{new Intl.DateTimeFormat('en-IN', { day: 'numeric', month: 'short' }).format(new Date(`${lesson.date}T00:00:00`))}</b><small>{lesson.id.startsWith('demo-') ? 'SAMPLE' : 'LESSON'}</small></div><div className="history-content"><h3>{lesson.className} · {lesson.subject}</h3><div className="history-chips">{lesson.topics.map((topic) => <label key={topic.id} className={`history-chip ${topic.status}`}><i />{topic.label}<select aria-label={`Correct status for ${topic.label}`} value={topic.status} onChange={(event) => changeTopic(lesson, topic.id, event.target.value as TopicStatus)}>{Object.entries(statusLabel).map(([value, label]) => <option key={value} value={value}>{label}</option>)}</select></label>)}</div>{lesson.tasks.length > 0 && <div className="history-tasks">{lesson.tasks.map((task) => <span key={task.id} className={task.status}><i>{task.status === 'completed' ? '✓' : '↗'}</i>{task.label} · {task.status === 'completed' ? 'Complete' : 'Open'}</span>)}</div>}{lesson.history.length > 0 && <details className="change-history"><summary>{lesson.history.length} confirmed change{lesson.history.length === 1 ? '' : 's'}</summary>{lesson.history.map((change) => <ChangeLine key={change.id} change={change} lesson={lesson} />)}</details>}</div></article>) : <div className="empty-state"><span>▤</span><strong>No lesson notes for this class yet.</strong><p>Log a class update to start your history.</p><button className="button-secondary" onClick={() => changeView('log')}>Log a lesson</button></div>}
            {topicCorrection && <div className="correction-proposal"><div><small>REVIEW TOPIC CORRECTION</small><strong>{topicCorrection.label}</strong><span>{statusLabel[topicCorrection.before]} <b>→</b> {statusLabel[topicCorrection.after]}</span></div><button className="button-quiet" onClick={() => setTopicCorrection(null)}>Cancel</button><button className="button-primary" onClick={confirmTopicCorrection}>Confirm correction</button></div>}
          </section>}

          <footer className="page-foot"><span>ClassVoice is a private teaching notebook on this device.</span><span>Made for the little things that keep learning moving. <b>✳</b></span></footer>
        </main>
      </div>

      {showConsent && <div className="modal-backdrop" role="presentation"><section className="consent-modal" role="dialog" aria-modal="true" aria-labelledby="consent-heading"><button className="modal-close" onClick={() => declineVoice()} aria-label="Close">×</button><span className="consent-icon">🎙</span><p className="eyebrow">BEFORE YOU SPEAK</p><h2 id="consent-heading">A note about voice input</h2><p>Voice recognition availability and audio processing depend on your browser and may involve its speech provider. ClassVoice does not upload audio, transcripts, or lesson records. We do not claim that speech audio stays on your device.</p><p>You can choose not to enable voice and keep using text entry.</p><div className="modal-actions"><button className="button-quiet" onClick={() => declineVoice()}>Keep typing</button><button className="button-primary" onClick={() => { setConsented(true); setShowConsent(false); startRecognition(pendingConsentTarget, locale) }}>I understand · enable voice</button></div></section></div>}
    </div>
  )
}

function PendingGroup({ title, subtitle, icon, items }: { title: string; subtitle: string; icon: string; items: Array<{ lessonDate: string; label: string; instruction?: string }> }) {
  return <section className="pending-group card"><div className="pending-group-head"><span className="pending-icon">{icon}</span><div><h3>{title}</h3><small>{subtitle}</small></div><b>{items.length}</b></div>{items.length ? <ul>{items.map((item, index) => <li key={`${item.label}-${index}`}><span>{item.label}</span>{item.instruction && <small>{item.instruction}</small>}<time>{new Intl.DateTimeFormat('en-IN', { day: 'numeric', month: 'short' }).format(new Date(`${item.lessonDate}T00:00:00`))}</time></li>)}</ul> : <div className="group-empty">Nothing here right now <span>✓</span></div>}</section>
}

function ChangeLine({ change, lesson }: { change: ChangeEvent; lesson: LessonEntry }) {
  const target = lesson.topics.find((topic) => topic.id === change.targetId)?.label || lesson.tasks.find((task) => task.id === change.targetId)?.label
  const sentence = change.kind === 'lesson_created' ? 'Lesson entry confirmed' : change.kind === 'topic_corrected'
    ? `${target || 'Topic'} status corrected: ${change.before} → ${change.after}`
    : `${target || 'Task'} marked complete`
  return <div className="change-line"><span>·</span><span>{sentence}</span><time>{new Intl.DateTimeFormat('en-IN', { dateStyle: 'short', timeStyle: 'short' }).format(new Date(change.at))}</time></div>
}
