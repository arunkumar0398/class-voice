import { useEffect, useMemo, useRef, useState } from 'react'
import type { ChangeEvent, LessonEntry, ParseResult, ParsedTask, ParsedTopic, TopicStatus } from './domain/types'
import { parseInput } from './domain/parser'
import { applyTopicCorrection, completeTask, findTaskCompletionTarget, getPendingWork, newLesson } from './domain/workflow'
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
type SpeechWindow = Window & { SpeechRecognition?: new () => SpeechRecognitionLike; webkitSpeechRecognition?: new () => SpeechRecognitionLike }

type View = 'log' | 'pending' | 'history'
type CompletionProposal = { lessonId: string; taskId: string; label: string; instruction: string }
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

export default function App() {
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
  const [queryResult, setQueryResult] = useState<ReturnType<typeof getPendingWork> | null>(null)
  const [completion, setCompletion] = useState<CompletionProposal | null>(null)
  const [topicCorrection, setTopicCorrection] = useState<CorrectionProposal | null>(null)
  const [notice, setNotice] = useState('')
  const [speechState, setSpeechState] = useState<'ready' | 'listening' | 'recognized' | 'unsupported' | 'permission-denied' | 'error'>('ready')
  const [locale, setLocale] = useState<'en-IN' | 'hi-IN'>('en-IN')
  const [consented, setConsented] = useState(false)
  const [showConsent, setShowConsent] = useState(false)
  const recognitionRef = useRef<SpeechRecognitionLike | null>(null)
  const dbRef = useRef<IDBDatabase | null>(null)
  const speechTargetRef = useRef<'lesson' | 'query' | 'completion'>('lesson')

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
    return () => { active = false; dbRef.current?.close(); recognitionRef.current?.stop() }
  }, [])

  const classes = useMemo(() => [...new Set([...entries.map((entry) => entry.className), className].filter(Boolean))].sort(), [entries, className])
  const subjects = useMemo(() => [...new Set([...entries.filter((entry) => !className || entry.className.toLowerCase() === className.toLowerCase()).map((entry) => entry.subject), subject].filter(Boolean))].sort(), [entries, className, subject])
  const pending = useMemo(() => getPendingWork(entries, className, subject), [entries, className, subject])
  const classEntries = entries.filter((entry) => entry.className.toLowerCase() === className.toLowerCase() && entry.subject.toLowerCase() === subject.toLowerCase())
  const demoVisible = entries.some((entry) => entry.id.startsWith('demo-'))

  async function persist(updated: LessonEntry) {
    if (!db) { setNotice('Local storage is not ready yet. Please try again.'); return false }
    try {
      await putLesson(db, updated)
      setEntries((current) => [updated, ...current.filter((entry) => entry.id !== updated.id)])
      setQueryResult(null)
      return true
    } catch {
      setNotice('The change could not be saved locally. Please try again.')
      return false
    }
  }

  function recognize() {
    if (!consented) { setShowConsent(true); return }
    startRecognition()
  }

  function startRecognition() {
    if (speechState === 'listening') { recognitionRef.current?.stop(); setSpeechState('ready'); return }
    const Speech = (window as SpeechWindow).SpeechRecognition || (window as SpeechWindow).webkitSpeechRecognition
    if (!Speech) { setSpeechState('unsupported'); setNotice('Speech recognition is unavailable here. You can still type or edit the text below.'); return }
    try {
      const recognition = new Speech()
      recognition.lang = locale
      recognition.continuous = false
      recognition.interimResults = true
      recognitionRef.current = recognition
      setSpeechState('listening')
      setNotice('Listening. Only a final speech result will be added for review.')
      recognition.onresult = (event) => {
        for (let index = event.resultIndex; index < event.results.length; index += 1) {
          const result = event.results[index]
          if (result.isFinal && result[0]?.transcript) {
            const phrase = result[0].transcript.trim()
            const target = speechTargetRef.current
            if (target === 'lesson') setLessonText((previous) => `${previous}${previous ? ' ' : ''}${phrase}`)
            if (target === 'query') setQueryText((previous) => `${previous}${previous ? ' ' : ''}${phrase}`)
            if (target === 'completion') setCompleteText((previous) => `${previous}${previous ? ' ' : ''}${phrase}`)
            setSpeechState('recognized')
            setNotice('Speech recognized. Review and edit the text before using it.')
          }
        }
      }
      recognition.onerror = (event) => {
        setSpeechState(event.error === 'not-allowed' || event.error === 'service-not-allowed' ? 'permission-denied' : 'error')
        setNotice(event.error === 'not-allowed' || event.error === 'service-not-allowed'
          ? 'Microphone access was denied. Text entry remains available.'
          : 'Speech recognition had an error. Please use or edit the text entry.')
      }
      recognition.onend = () => setSpeechState((current) => current === 'listening' ? 'ready' : current)
      recognition.start()
    } catch {
      setSpeechState('error')
      setNotice('Speech recognition could not start. Text entry remains available.')
    }
  }

  function analyzeLesson() {
    const result = parseInput(lessonText)
    if (result.className) setClassName(result.className)
    if (result.subject) setSubject(result.subject)
    setDraft({
      ...result,
      topics: result.topics.map((topic) => ({ ...topic, draftId: uid() })),
      tasks: result.tasks.map((task) => ({ ...task, draftId: uid() })),
    })
    setQueryResult(null)
    setCompletion(null)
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
    const created = newLesson({
      className: className.trim(), subject: subject.trim(), date: lessonDate,
      topics: draft.topics.filter((topic) => topic.label.trim()).map(({ label, status }) => ({ label, status })),
      tasks: draft.tasks.filter((task) => task.label.trim()).map(({ label, instruction }) => ({ label, instruction })),
    })
    if (await persist(created)) {
      setDraft(null)
      setLessonText('')
      setLessonDate(today())
      setNotice('Lesson update saved on this device.')
    }
  }

  function recognizeFor(target: 'lesson' | 'query' | 'completion') {
    speechTargetRef.current = target
    recognize()
  }

  function runPendingQuery(input: string, allowSelectedContext = false) {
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
    setClassName(targetClass)
    setSubject(targetSubject)
    setQueryResult(getPendingWork(entries, targetClass, targetSubject))
    setNotice(`Open work for ${targetClass} · ${targetSubject}.`)
  }

  function proposeCompletion(input: string, allowSelectedContext = false) {
    const result = parseInput(input)
    setCompletion(null)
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
    setClassName(targetClass)
    setSubject(targetSubject)
    const target = findTaskCompletionTarget(entries, targetClass, targetSubject, result.taskLabel)
    if (target.status === 'not_found') { setNotice(`No open task exactly named “${result.taskLabel}” was found for ${targetClass} · ${targetSubject}. No changes were made.`); return }
    if (target.status === 'ambiguous') { setNotice(`More than one item matches “${result.taskLabel}” (including a topic/task name collision). Clarify the task name. No changes were made.`); return }
    const lesson = entries.find((entry) => entry.id === target.lessonId)!
    const task = lesson.tasks.find((item) => item.id === target.taskId)!
    setCompletion({ lessonId: lesson.id, taskId: task.id, label: task.label, instruction: task.instruction })
    setNotice('Review this one task. It will change only after confirmation.')
  }

  async function confirmCompletion() {
    if (!completion) return
    const lesson = entries.find((entry) => entry.id === completion.lessonId)
    if (!lesson) { setCompletion(null); setNotice('The lesson is no longer available. No change was made.'); return }
    const updated = completeTask(lesson, completion.taskId, new Date().toISOString(), uid())
    if (updated === lesson) { setCompletion(null); setNotice('This task is no longer open. No change was made.'); return }
    if (await persist(updated)) { setCompletion(null); setCompleteText(''); setNotice('Task marked complete and recorded in history.') }
  }

  async function changeTopic(lesson: LessonEntry, topicId: string, nextStatus: TopicStatus) {
    const current = lesson.topics.find((topic) => topic.id === topicId)
    if (!current || current.status === nextStatus) return
    setTopicCorrection({ lessonId: lesson.id, topicId, label: current.label, before: current.status, after: nextStatus })
  }

  async function confirmTopicCorrection() {
    if (!topicCorrection) return
    const lesson = entries.find((entry) => entry.id === topicCorrection.lessonId)
    if (!lesson) { setTopicCorrection(null); setNotice('The lesson is no longer available. No change was made.'); return }
    const updated = applyTopicCorrection(lesson, topicCorrection.topicId, topicCorrection.after, new Date().toISOString(), uid())
    if (updated !== lesson && await persist(updated)) {
      setTopicCorrection(null)
      setNotice('Topic correction confirmed and recorded in history.')
    }
  }

  const speechMessage: Record<typeof speechState, string> = {
    ready: 'Ready for voice or text', listening: 'Listening for your update…', recognized: 'Recognized · review before use',
    unsupported: 'Voice unavailable · type below', 'permission-denied': 'Microphone permission denied · type below', error: 'Voice error · type below',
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
          <input id="class-select" list="class-options" value={className} onChange={(event) => { setClassName(event.target.value); setQueryResult(null); setCompletion(null); setTopicCorrection(null) }} placeholder="Select or enter class" aria-required="true" />
          <datalist id="class-options">{classes.map((item) => <option key={item} value={item} />)}</datalist>
          <label className="field-label" htmlFor="subject-select">Subject</label>
          <input id="subject-select" list="subject-options" value={subject} onChange={(event) => { setSubject(event.target.value); setQueryResult(null); setCompletion(null); setTopicCorrection(null) }} placeholder="Select or enter subject" aria-required="true" />
          <datalist id="subject-options">{subjects.map((item) => <option key={item} value={item} />)}</datalist>
          <div className="side-divider" />
          <p className="side-label">WORKSPACE</p>
          <nav className="nav-list" aria-label="Workspace">
            <button className={view === 'log' ? 'nav-item active' : 'nav-item'} onClick={() => setView('log')}><span className="nav-icon">＋</span> Log a lesson</button>
            <button className={view === 'pending' ? 'nav-item active' : 'nav-item'} onClick={() => setView('pending')}><span className="nav-icon">◷</span> Pending work <b>{pending.pendingTopics.length + pending.partialTopics.length + pending.openTasks.length}</b></button>
            <button className={view === 'history' ? 'nav-item active' : 'nav-item'} onClick={() => setView('history')}><span className="nav-icon">▤</span> Lesson history</button>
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
              <div className="voice-row"><button className={`mic-button ${speechState === 'listening' ? 'is-listening' : ''}`} onClick={() => recognizeFor('lesson')} aria-label="Speak lesson update">{speechState === 'listening' ? '◼' : '🎙'}</button><div className="voice-copy"><span className={`voice-status status-${speechState}`}><i />{speechMessage[speechState]}</span><small>Try: “Photosynthesis completed, acids and bases partly done…”</small></div><label className="locale-select">Voice language<select value={locale} onChange={(event) => setLocale(event.target.value as 'en-IN' | 'hi-IN')}><option value="en-IN">English (India)</option><option value="hi-IN">Hindi</option></select></label></div>
              <div className="or-divider"><span>OR TYPE YOUR UPDATE</span></div>
              <textarea className="entry-box" value={lessonText} onChange={(event) => setLessonText(event.target.value)} placeholder="e.g. Class 7 science: photosynthesis completed, acids and bases partly done, continue diagrams next class." rows={3} aria-label="Lesson update text" />
              <div className="capture-footer"><span><span className="keyboard-icon">⌨</span> Your words stay yours. Review before saving.</span><button className="button-primary" onClick={analyzeLesson} disabled={!lessonText.trim()}>Review update <span>→</span></button></div>
            </section>

            {draft && <section className="review-card card">
              <div className="section-title"><div><span className="step-marker amber">02</span><span className="eyebrow">REVIEW BEFORE SAVING</span><h2>Does this look right?</h2></div><button className="text-button" onClick={() => setDraft(null)}>Discard draft</button></div>
              <p className="helper">Edit anything that needs a correction. Nothing is saved until you confirm.</p>
              <div className="context-row"><label>Class<input value={className} onChange={(event) => { setClassName(event.target.value); setQueryResult(null); setCompletion(null); setTopicCorrection(null) }} /></label><label>Subject<input value={subject} onChange={(event) => { setSubject(event.target.value); setQueryResult(null); setCompletion(null); setTopicCorrection(null) }} /></label><label>Date<input type="date" value={lessonDate} onChange={(event) => setLessonDate(event.target.value)} /></label></div>
              {draft.intent === 'lesson' ? <>
                {draft.topics.length > 0 && <div className="review-group"><h3>Lesson topics <span>· {draft.topics.length}</span></h3>{draft.topics.map((topic, index) => <div className="editable-row" key={topic.draftId}><span className={`status-marker ${topic.status}`} /><input aria-label={`Topic ${index + 1}`} value={topic.label} onChange={(event) => updateTopic(index, { label: event.target.value })} /><select aria-label={`Status for ${topic.label}`} value={topic.status} onChange={(event) => updateTopic(index, { status: event.target.value as TopicStatus })}>{Object.entries(statusLabel).map(([value, label]) => <option key={value} value={value}>{label}</option>)}</select><button className="remove-button" aria-label={`Remove ${topic.label}`} onClick={() => setDraft((current) => current ? { ...current, topics: current.topics.filter((_, i) => i !== index) } : null)}>×</button></div>)}</div>}
                {draft.tasks.length > 0 && <div className="review-group"><h3>Next-class tasks <span>· {draft.tasks.length}</span></h3>{draft.tasks.map((task, index) => <div className="editable-row task-row" key={task.draftId}><span className="task-marker">↗</span><input aria-label={`Task ${index + 1}`} value={task.label} onChange={(event) => updateTask(index, { label: event.target.value })} /><input aria-label={`Task instruction ${index + 1}`} value={task.instruction} onChange={(event) => updateTask(index, { instruction: event.target.value })} /><button className="remove-button" aria-label={`Remove task ${task.label}`} onClick={() => setDraft((current) => current ? { ...current, tasks: current.tasks.filter((_, i) => i !== index) } : null)}>×</button></div>)}</div>}
                <button className="button-primary confirm-button" onClick={confirmLesson} disabled={!db}>Confirm & save lesson <span>✓</span></button>
              </> : <div className="empty-explain">This text did not produce a lesson update. Edit it and try again.</div>}
            </section>}
          </>}

          {view === 'pending' && <>
            <section className="card pending-controls"><div><span className="eyebrow">OPEN WORK</span><h2>What still needs attention?</h2><p className="helper">Ask by voice or type a question. Results stay separate by kind.</p></div><div className="query-row"><input value={queryText} onChange={(event) => setQueryText(event.target.value)} placeholder={`What is pending for ${className} ${subject.toLowerCase()}?`} aria-label="Ask about pending work" /><button className="speech-mini" onClick={() => recognizeFor('query')} aria-label="Speak pending-work question">🎙</button><button className="button-primary" onClick={() => runPendingQuery(queryText)}>Ask <span>→</span></button></div><button className="text-button selected-context" onClick={() => runPendingQuery(queryText || 'What is pending?', true)}>Use selected class & subject: {className} · {subject}</button></section>
            <section className="pending-grid" aria-label="Pending work categories">
              <PendingGroup title="Pending topics" subtitle="Not yet covered" icon="○" items={queryResult?.pendingTopics || pending.pendingTopics} />
              <PendingGroup title="Partly done" subtitle="Needs more class time" icon="◐" items={queryResult?.partialTopics || pending.partialTopics} />
              <PendingGroup title="Next-class tasks" subtitle="Follow-ups you set" icon="↗" items={queryResult?.openTasks || pending.openTasks} />
            </section>
            <section className="card completion-card"><div className="section-title"><div><span className="step-marker violet">✓</span><span className="eyebrow">TASK FOLLOW-UP</span><h2>Did you finish a task?</h2></div></div><p className="helper">Name the task exactly. We’ll find one match and ask before changing its status.</p><div className="query-row"><input value={completeText} onChange={(event) => setCompleteText(event.target.value)} placeholder={`Mark diagrams complete for ${className} ${subject.toLowerCase()}.`} aria-label="Task completion request" /><button className="speech-mini" onClick={() => recognizeFor('completion')} aria-label="Speak task completion request">🎙</button><button className="button-secondary" onClick={() => proposeCompletion(completeText)}>Find task</button></div><button className="text-button selected-context" onClick={() => proposeCompletion(completeText || `Mark ${pending.openTasks[0]?.label || 'task'} complete`, true)}>Use selected class & subject: {className} · {subject}</button>
              {completion && <div className="completion-proposal"><div className="task-check">✓</div><div><small>ONE TASK MATCHED · {className} · {subject}</small><strong>{completion.label}</strong><span>{completion.instruction}</span></div><button className="button-primary" onClick={confirmCompletion}>Confirm completion</button></div>}
            </section>
          </>}

          {view === 'history' && <section className="card history-card"><div className="section-title"><div><span className="eyebrow">LESSON HISTORY</span><h2>{className} · {subject}</h2></div><span className="date-chip">{classEntries.length} lesson{classEntries.length === 1 ? '' : 's'}</span></div><p className="helper">Confirmed lesson notes and later changes. Corrected values retain their earlier confirmed status in the history.</p>
            {classEntries.length ? classEntries.map((lesson) => <article className="history-lesson" key={lesson.id}><div className="history-date"><b>{new Intl.DateTimeFormat('en-IN', { day: 'numeric', month: 'short' }).format(new Date(`${lesson.date}T00:00:00`))}</b><small>{lesson.id.startsWith('demo-') ? 'SAMPLE' : 'LESSON'}</small></div><div className="history-content"><h3>{lesson.className} · {lesson.subject}</h3><div className="history-chips">{lesson.topics.map((topic) => <label key={topic.id} className={`history-chip ${topic.status}`}><i />{topic.label}<select aria-label={`Correct status for ${topic.label}`} value={topic.status} onChange={(event) => changeTopic(lesson, topic.id, event.target.value as TopicStatus)}>{Object.entries(statusLabel).map(([value, label]) => <option key={value} value={value}>{label}</option>)}</select></label>)}</div>{lesson.tasks.length > 0 && <div className="history-tasks">{lesson.tasks.map((task) => <span key={task.id} className={task.status}><i>{task.status === 'completed' ? '✓' : '↗'}</i>{task.label} · {task.status === 'completed' ? 'Complete' : 'Open'}</span>)}</div>}{lesson.history.length > 0 && <details className="change-history"><summary>{lesson.history.length} confirmed change{lesson.history.length === 1 ? '' : 's'}</summary>{lesson.history.map((change) => <ChangeLine key={change.id} change={change} lesson={lesson} />)}</details>}</div></article>) : <div className="empty-state"><span>▤</span><strong>No lesson notes for this class yet.</strong><p>Log a class update to start your history.</p><button className="button-secondary" onClick={() => setView('log')}>Log a lesson</button></div>}
            {topicCorrection && <div className="correction-proposal"><div><small>REVIEW TOPIC CORRECTION</small><strong>{topicCorrection.label}</strong><span>{statusLabel[topicCorrection.before]} <b>→</b> {statusLabel[topicCorrection.after]}</span></div><button className="button-quiet" onClick={() => setTopicCorrection(null)}>Cancel</button><button className="button-primary" onClick={confirmTopicCorrection}>Confirm correction</button></div>}
          </section>}

          <footer className="page-foot"><span>ClassVoice is a private teaching notebook on this device.</span><span>Made for the little things that keep learning moving. <b>✳</b></span></footer>
        </main>
      </div>

      {showConsent && <div className="modal-backdrop" role="presentation"><section className="consent-modal" role="dialog" aria-modal="true" aria-labelledby="consent-heading"><button className="modal-close" onClick={() => setShowConsent(false)} aria-label="Close">×</button><span className="consent-icon">🎙</span><p className="eyebrow">BEFORE YOU SPEAK</p><h2 id="consent-heading">A note about voice input</h2><p>Voice recognition availability and audio processing depend on your browser and may involve its speech provider. ClassVoice does not upload audio, transcripts, or lesson records. We do not claim that speech audio stays on your device.</p><p>You can choose not to enable voice and keep using text entry.</p><div className="modal-actions"><button className="button-quiet" onClick={() => setShowConsent(false)}>Keep typing</button><button className="button-primary" onClick={() => { setConsented(true); setShowConsent(false); startRecognition() }}>I understand · enable voice</button></div></section></div>}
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
