# ClassVoice — Speak. Track. Teach.

ClassVoice is a small, voice-first lesson notebook for teachers. It records class and subject progress, separates completed, partly done, and explicitly pending topics from next-class tasks, and keeps a history of confirmed corrections and task completion.

## Start locally

Requires Node.js 20.19+ (or 22.12+) and npm. No API keys, accounts, network services, or external AI are used by the app.

```sh
npm ci
npm run dev
```

Open the Vite URL printed by the command. Production assets can be built with `npm run build` and previewed with `npm run preview`.

## Docker

```sh
docker build -t classvoice .
docker run --rm -p 3000:3000 classvoice
```

Open <http://localhost:3000>. Nginx listens on container port 3000, so the documented host mapping is `3000:3000`.

## Teacher walkthrough

1. Choose or enter a class and subject in the left panel.
2. Enter an update such as `Class 7 science: photosynthesis completed, acids and bases partly done, continue diagrams next class.`
3. Select **Review update**, correct any labels or statuses, then select **Confirm & save lesson**.
4. Open **Pending work**. Ask `What is pending for Class 7 science?` or confirm the selected class and subject. Read the three separately labeled groups.
5. Ask `Mark diagrams complete for Class 7 science.` or type it. Review the single task match, then confirm it.
6. Open **Lesson history** to review lesson records and correct a topic status. Each confirmed correction keeps its prior and new status in history.

Fictional sample records for Class 7 Science and Class 6 English are seeded when this browser has no saved lessons. They are labeled as sample data in the interface.

## Voice and language limits

The local parser intentionally supports a narrow set of Indian-English and Roman-script Hinglish patterns. Its tested examples include:

- `Class 7 science: photosynthesis completed, acids and bases partly done, continue diagrams next class.`
- `What is pending for Class 7 science?`
- `Mark diagrams complete for Class 7 science.`
- `Class 7 science mein photosynthesis complete, acids and bases aadha hua, next class diagrams continue karna.`
- `Class 7 science ka pending kya hai?`
- `Class 7 science ke diagrams complete mark karo.`

These fixtures test the deterministic text parser. They do **not** show that browser speech recognition can reliably recognize code-switched Hinglish. Browser speech recognition is optional and may be unavailable. The app offers `en-IN` and `hi-IN` recognition locales where supported; Hinglish is not a guaranteed recognition locale. Review/edit recognized text or type it if recognition changes script or misses words. Interim recognition is ignored.

Before the browser speech API is invoked, the app explains that availability and audio processing depend on the browser and may involve its speech provider. The teacher must explicitly opt in inside the app. Microphone permission alone is not treated as consent. The app does not upload audio, transcripts, or structured classroom records, and it makes no claim that browser audio stays on-device.

## Local data and scope

Confirmed lesson entries live in this browser's IndexedDB. Stored fields are class, subject, date, structured topics and tasks, their statuses, and necessary change history. Raw audio and full transcripts are not stored. There are no student-level records. Clearing this browser's site data removes the local notebook.

The parser and state logic are deterministic and local. There is no LLM or external AI service. The app covers lesson progress, next-class follow-ups, pending-work retrieval, task completion, and lesson history only.

## Checks

```sh
npm test
npm run lint
npm run build
```
