# ClassVoice MVP Implementation Plan

**Goal:** Build the requested local first classroom progress and follow up assistant in the empty `class-voice` repository.

**Architecture:** A React + TypeScript Vite app uses a deterministic parser and pure workflow functions, with IndexedDB for confirmed records. Browser speech recognition is an optional input path behind an explicit consent prompt; the same review and confirmation steps apply to text input.

**Tech Stack:** React, TypeScript, Vite, Vitest, fake-indexeddb, Docker, Nginx.

## Global Constraints

- Store only class, subject, date, structured topics/tasks/statuses, and necessary change history.
- Keep partial topics, explicitly pending topics, and open next-class tasks distinct.
- Never save unconfirmed lesson or completion changes.
- Do not store raw audio, full transcripts, or student-level records.
- Implement only the ClassVoice MVP in the user specification; no commits or external AI services.

## Planned Files

- `src/domain/types.ts`: typed lesson, topic, task, history and proposal data.
- `src/domain/parser.ts`: deterministic English and narrow Roman Hinglish patterns.
- `src/domain/workflow.ts`: validation, query grouping, exact task matching and confirmed transitions.
- `src/storage/indexedDb.ts`: local persistence for structured data and version history.
- `src/App.tsx`, `src/main.tsx`, `src/styles.css`: teacher flow, speech consent/state, accessible review and history.
- `src/domain/parser.test.ts`, `src/domain/workflow.test.ts`, `src/storage/indexedDb.test.ts`: deterministic fixture, no-mutation and persistence coverage.
- `Dockerfile`, `nginx.conf`, `README.md`, and Vite/package configuration: reproducible local and Docker startup, language/privacy notes, and teacher walkthrough.

## Execution Steps

1. Add the Vite/TypeScript app shell and test scripts, then establish parser fixtures and failing tests before parser implementation.
2. Implement typed records, parser classification and intent detection; cover required English/Hinglish fixtures and unsupported/negated/interim input.
3. Add pure workflow transitions for save review, scoped pending queries, ambiguity and confirmed exact task completion; test change history and collisions.
4. Add IndexedDB persistence and reload coverage, storing only structured confirmed records.
5. Build the UI for class/subject selection, text/speech entry, explicit speech consent, recognized-text editing, review/correction/confirmation, pending results, completion review and history.
6. Add Docker/Nginx and README; run unit tests, lint/type checks, production build, Docker build/start, and inspect the final diff.
