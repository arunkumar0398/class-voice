# ClassVoice pre-submission validation

**Date:** 2026-11-29 · **Branch:** `main`

This report preserves the original pre-merge validation record and adds the separate post-merge CI result below. Historical local, container, and HTTP checks are labeled by when they were performed; they are not evidence from post-merge CI.

## Repository state

At the start of validation, `git status --short` showed only untracked prototype files and `git diff --stat` / `git diff --check` showed no tracked changes. No `AGENTS.md` was present in the project root or its parent. The existing README documents local startup, Docker, and the teacher walkthrough. The only file added by this validation pass is this report; no implementation changes were needed.

## Initial pre-merge automated checks

- `npm test -- --reporter=dot` — **passed**, 4 test files and 20 tests.
- `npm run lint` — **passed**.
- `npx tsc -b --pretty false` — **passed**.
- `npm run build` — **passed**; TypeScript build and Vite production bundle completed.

These initial checks were recorded before PR #2 merged. The existing tests cover lesson parsing and review, confirmed creation, separate completed/partial/pending topic and next-class task groups, class/subject scoping, ambiguous and colliding task matches, confirmation before task completion, correction history, IndexedDB persistence after reopen, denied/unsupported speech text fallback, and editing recognized text. English and the documented narrow Roman-script Hinglish parser fixtures pass. Tests use fictional records and mocked speech APIs; they do not establish real browser recognition.

## Separate pre-merge follow-up local results

- An earlier Codex Desktop response supplied by the user reported **45 tests**, lint, production build/TypeScript checks, and Docker image build passing locally before merge. These checks were **not rerun locally on `main`**.
- The PR #2 description reports **38 tests** for its local run. This is a separate reported count and is not the post-merge CI result.

These two local reports are retained as separate pre-merge evidence and are not combined with or presented as post-merge CI.

## Privacy inspection

Source inspection found no app-side `fetch`, `XMLHttpRequest`, or console logging in `src`. IndexedDB stores structured lesson entries and required change history; the schema has no raw audio or transcript fields. The interface discloses that browser recognition availability and processing depend on the browser and may involve its speech provider before presenting its in-app voice opt-in. Declining leaves text entry available. ClassVoice does not claim that browser speech is on-device. No real audio or classroom data was used during this pass.

This inspection covers the app implementation; it cannot establish how a browser or its speech provider processes audio.

## Pre-merge Docker and HTTP

The container and HTTP observations below were made before PR #2 merged and remain historical pre-merge evidence.

- Existing container `classvoice-check` was already healthy and mapped `0.0.0.0:3000->3000/tcp`; it was reused and left running.
- `docker build -t classvoice .` — **passed** (Docker reported the build complete; build layers were cached).
- `curl.exe --fail --silent --show-error -I http://localhost:3000` — **passed**, HTTP `200 OK`, `Content-Type: text/html`; served HTML identifies the ClassVoice app.
- The documented run command is `docker run --rm -p 3000:3000 classvoice`. It was not run because the existing app container was reused, as requested.

These checks validate the image build and HTTP serving only. They do not validate host-browser microphone access or speech recognition.

## Host-browser speech (initial validation, 2026-11-29)

**Live speech: unverified.** No browser/device/locale was used for live recognition. No person opted in, no microphone permission was granted, and no live capture was started. Automated tests mock recognition, including unsupported and denied states. The parser supports a small documented set of Indian-English and Roman-script Hinglish patterns; this does not prove that `en-IN`, `hi-IN`, or code-switched Hinglish will be recognized by any browser. Hinglish is not a guaranteed browser locale.

## Teacher walkthrough

**Not performed with a real teacher.** Checklist for a future teacher session:

1. Log a lesson update: choose a class and subject, review and correct the proposed topics/tasks, then confirm the save.
2. Find unfinished work: retrieve pending, partial, and open-task groups for the selected class and subject and check that they remain distinct.
3. Complete a next-class task: propose a task completion, review the single matched task, and confirm the change.

## Remaining validation and submission gates

- For any further live speech check, a person must opt in through the app and grant browser microphone permission themselves; record browser/version, OS, available locale, and outcome without retaining the phrase, transcript, or audio.
- A real teacher walkthrough remains necessary to assess usability and value; no teacher result is claimed here.
- Recheck any remaining hackathon submission requirements separately. These checks alone do not establish teacher value or complete submission validation.

## Post-merge verification (2026-11-29)

- [PR #2](https://github.com/arunkumar0398/class-voice/pull/2) was merged into `main` at merge commit `e7245899d5ac30a5b614d85744925a6749df285e`.
- [GitHub Actions run #6](https://github.com/arunkumar0398/class-voice/actions/runs/46270588910), run ID `46270588910`, was triggered by `push`, completed successfully, and checked out `main` at `e7245899d5ac30a5b614d85744925a6749df285e`.
- Run #6 logs show dependency installation, `npm test` (**4 test files; 45 tests passed**), lint, `npm run build`, and Docker image build passed. The repository's `build` script is `tsc -b && vite build`, so TypeScript checking is included in that build result.
- The Docker image build does not verify a running container or HTTP serving. The separately recorded container and HTTP smoke checks above are pre-merge only.

Comprehensive live browser speech validation remains **unverified/pending**. The real-teacher walkthrough remains **unverified/pending**. CI and mocked speech tests do not satisfy these human validation gates, and this report does not claim submission readiness.

## Reported manual speech test (date not supplied)

Codex Desktop reported one manual speech test against source commit `d9e817f8080fd6e3a9e6ca57b17033138aa6a774`:

- Environment: desktop Google Chrome on Windows, with `en-IN` selected. Browser version was unavailable.
- The user reported opting in and granting permission; the browser's microphone permission state was not independently exposed.
- The app's availability check succeeded. Recognition construction was reached, `.start()` was called, and `onstart` fired.
- A final result reached the draft and `onend` fired. No startup exception or recognition error was observed.
- No lesson or task was saved, and the test content was cleared.
- The earlier in-app browser network fallback remains unexplained. This Chrome result does not establish its cause or prove audio is processed locally.

This is one reported manual test, not comprehensive speech validation. Broader browser speech behavior remains **unverified/pending**. The real-teacher walkthrough remains **unverified/pending**; this report does not claim submission readiness.
