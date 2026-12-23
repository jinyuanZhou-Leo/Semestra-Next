<div align="center">

# Semestra

**Your whole degree in one place: courses, grades, schedule, tasks, and an AI assistant that knows all of it.**

[简体中文](README.zh-CN.md) · [Quick start](#quick-start) · [Self-hosting](deploy/selfhost/README.md) · [Docs](docs/specs/README.md)

![FastAPI](https://img.shields.io/badge/FastAPI-Python_3.14-009688?logo=fastapi&logoColor=white)
![React](https://img.shields.io/badge/React_19-TanStack_Router-61DAFB?logo=react&logoColor=black)
![SQLite](https://img.shields.io/badge/SQLite-Alembic-003B57?logo=sqlite&logoColor=white)
![shadcn/ui](https://img.shields.io/badge/shadcn%2Fui-Base_UI-000000?logo=shadcnui&logoColor=white)
![i18n](https://img.shields.io/badge/i18n-English_%7C_简体中文-blue)

<br />

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/assets/screenshots/grades-dark.webp" />
  <img alt="A course gradebook in Semestra: assessments, category averages, the current mark and the score needed to reach a target GPA" src="docs/assets/screenshots/grades-light.webp" />
</picture>

</div>

## What is Semestra?

Semestra is a semester planner for university students. Set up your program once, add terms and courses, and Semestra keeps the rest connected: the gradebook works out your current mark and what you need on the final, the calendar knows your lectures, labs and exams, deadlines turn into tasks, and **Sem**, the built-in assistant, can read and update all of it in plain language.

This repository is a ground-up rewrite of the original [Semestra](https://github.com/jinyuanZhou-Leo/Semestra). Every feature is a module that declares typed capabilities, so the same operation is available in the UI, to the assistant, to plugins and over MCP.

## Features

### Grades and GPA

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/assets/screenshots/academics-dark.webp" />
  <img alt="Terms and courses page: the current term's courses with credits and current marks" src="docs/assets/screenshots/academics-light.webp" />
</picture>

- **A gradebook for every course** with weighted categories, dropped assessments, scores as points or percentages, and a live current mark. If you already know a course's grade, enter it as the final grade.
- **Forecasts and plan mode.** Set a target and see the average you need on what's left, or try "what if" scores without touching your real marks.
- **Term and cumulative GPA** with built-in scales (UofT 4.0 by default, plus US 4.33, standard 4.0, Australian 7 and Korean 4.5) or your own conversion table.
- **Pass/fail courses** keep assessments too, and the forecast tells you whether you're on track to pass.
- **Full-year courses** that can belong to any terms in the program and still carry one final grade.
- **An academic summary** for the whole program, with cumulative GPA and charts of GPA and credits by term. Hide your grades whenever you'd rather not have them on screen.

### Schedule and calendar

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/assets/screenshots/schedule-dark.webp" />
  <img alt="Week view of a term calendar with lectures, tutorials, practicals, deadlines and events" src="docs/assets/screenshots/schedule-light.webp" />
</picture>

- **Weekly class meetings by section** (lecture, tutorial, practical, office hours) with rooms, week ranges and one-off cancellations.
- **One calendar for everything:** classes, assessment deadlines, task due dates, events and your LMS calendar, in week, month, list or timetable view. Filter by course or class type, and drag to reschedule.
- **Conflict warnings** when two meetings overlap.
- **Export and subscribe.** Save the calendar as an image, a PDF or an `.ics` file, or add one subscription link per program to Google Calendar, Apple Calendar or Outlook. The link can be reset or turned off at any time.
- **Your week starts when you say**, and week numbers follow it everywhere: in the app, in subscribed calendars and in reminders.

### Today and tasks

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/assets/screenshots/today-dark.webp" />
  <img alt="The Today page: today's classes with a current-time line, what's due this week and today's tasks" src="docs/assets/screenshots/today-light.webp" />
</picture>

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/assets/screenshots/tasks-dark.webp" />
  <img alt="Task list with priorities, flags, due dates and course tags" src="docs/assets/screenshots/tasks-light.webp" />
</picture>

- **A Today page** with your next class, what's due in the next 7 days and today's tasks. Choose the page Semestra opens on in **Settings → Preferences → Start page**.
- **Tasks with lists, smart lists and quick add.** Type `Fri lab report !!!` and the date and priority fill themselves in. Tasks can repeat, have a location and belong to a course, and their term follows from the course and the due date.
- **Paste to import.** Paste an announcement or an email into a new task, review the deadlines and events found in it, and they become tasks.
- **Tasks that check themselves off.** Every assessment gets a matching task, done once you enter a score or submit on your LMS.
- **Apple Reminders.** On a self-hosted server, tasks sync with Reminders on iPhone, iPad and Mac, both ways.
- **Pages you arrange yourself.** Every program, term and course page is a board of cards you can reorder, resize and extend with plugins.
- **On your phone**, Semestra opens a smaller app with Today, Tasks, Courses and Sem, and can be added to the home screen.

### Notifications

- **Class, deadline and exam reminders**, as early as you like, plus an optional morning summary of your day.
- **LMS updates:** new grades, changed assignments and announcements as they happen.
- **Quiet hours** stay quiet. Notifications reach your computer and phone; on iPhone, add Semestra to the home screen first.

### Course files

- **Upload slides, notes and readings to each course** and sort them into folders. Previews let you find text in a file and come with page thumbnails and bookmarks.
- **Search inside your files** by keyword or, with an embedding model, by meaning, in the current folder, the whole course or the whole term.
- **Scanned pages and handwritten notes are read too**, through your AI provider or, on a self-hosted server, a local OCR model.
- **Ask Sem while you read.** Ask about a file right next to its preview. Sem's answers cite your files and link to the exact pages.

### Sem, the AI assistant

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/assets/screenshots/assistant-dark.webp" />
  <img alt="Sem explaining how a student is doing in a course and what they need on the midterm" src="docs/assets/screenshots/assistant-light.webp" />
</picture>

- **Ask about anything in your account**, like "what do I need on the midterm?" or "move my ECE243 lab to Friday". Sem uses the same capabilities as the app, by default asks before it changes your data and lists what it changed. Long jobs, like setting up a whole term, get done in one go.
- **Routines.** Have Sem run your instructions on a schedule or when something new happens in a course, like tidying up your tasks every week. Each routine has its own permissions, and Sem only notifies you when something needs you.
- **Bring your own key** for Anthropic, OpenAI, Google Gemini, Ollama, or any OpenAI- or Anthropic-compatible endpoint. Pick a model for each conversation, track usage and cost per model, and set a monthly spending limit.
- **Smart import.** Drop in a syllabus, a timetable or an ICS file, then review the extracted courses, meetings and assessments before anything is saved.
- **Memory, skills and temporary chats.** Long conversations are compacted automatically, and the context ring shows how much room is left.
- **Permissions per feature** decide what Sem may do on its own and what needs your confirmation.
- **Bring your own AI over MCP.** ChatGPT and Claude connect by signing in; Cursor and other clients use an API token. They get the same tools and skills as Sem, and can only delete data once you allow it.

### Deep Canvas integration

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/assets/screenshots/plugins-dark.webp" />
  <img alt="Plugin catalog in settings: habit streak, Pomodoro, sticky note, counter, world clock and Canvas tab" src="docs/assets/screenshots/plugins-light.webp" />
</picture>

- **Link once, sync in the background.** Link every course at once in program settings. Assignments, quizzes, announcements, grades and calendar events keep up on their own, and Semestra only asks you about conflicts and new assignments.
- **A gradebook that's ready to go.** Assignment groups become grade categories, scores included. Open any assignment to see its instructions, your submission and your instructor's feedback, even when Canvas is unreachable.
- **Course materials in your files.** Slides and handouts on Canvas sync into the course's files in their original folders, searchable and ready for Sem.
- **Announcements you won't miss.** Flag and search announcements, or turn one into a task. Announcements that move a deadline or an exam are listed for you to review and apply.
- **A Canvas tab** for announcements, assignments and grades, modules, pages and quizzes, with shortcut cards on your overview.

### Make it yours

- **First-party plugins**, installed per account: habit streak, Pomodoro timer, sticky notes, counter and world clock. See the [plugin authoring guide](apps/docs/content/docs/plugins.mdx).
- **A command palette.** Press Ctrl K to search pages, courses, commands, tasks, assessments and files.
- **Settings that inherit** from account to program, term and course, all in one sidebar with search across every setting; light and dark themes with an accent color; full English and Simplified Chinese; and a small surprise on holidays.
- **Passkeys.** Sign in with your fingerprint or face instead of a password.
- **Your data stays yours:** export everything to one archive, import it into another instance, or delete your account.

## Tech stack

| Layer | Choice |
|---|---|
| Backend | FastAPI, SQLAlchemy 2, Alembic, SQLite (with FTS5 and sqlite-vec), Python 3.14 via uv |
| AI | Pydantic AI agent loop on the official provider SDKs, through an SSRF-safe HTTP client |
| Frontend | React 19, TypeScript 7, Vite 8, TanStack Router (SPA), TanStack Query and Table, React Compiler (Oxc) |
| UI | shadcn/ui on Base UI, Tailwind CSS 4, AI Elements, FullCalendar |
| i18n | Paraglide JS (`en`, `zh-CN`) |
| API client | Generated from the OpenAPI schema with `@hey-api/openapi-ts` |
| Tooling | pnpm workspaces, oxlint and oxfmt, ruff, pyright, Vitest, pytest, Playwright |
| Deployment | Docker (self-host compose) |

## Quick start

You need [uv](https://docs.astral.sh/uv/) 0.13+, Node 26+ and pnpm 12+.

```bash
git clone https://github.com/jinyuanZhou-Leo/Semestra-Next.git
cd Semestra-Next

uv python install 3.14
pnpm install
uv sync --project apps/api
pnpm --filter @semestra/api migrate

pnpm dev        # API on http://localhost:8000, web on http://localhost:5173
```

Open <http://localhost:5173> and sign in with any email address. In development no email is sent: the verification code is printed in the API log and written to `apps/api/data/dev-outbox.jsonl`.

To chat with Sem, open **Settings → AI → Providers** and add an API key, or point it at a local Ollama. Outbound requests to localhost and private addresses are blocked by default, so for a local Ollama add `SEMESTRA_ALLOW_PRIVATE_EGRESS=true` to `apps/api/.env` and restart `pnpm dev`.

### Common commands

| Command | What it does |
|---|---|
| `pnpm dev` | Run the API (with auto-reload) and the web app together |
| `pnpm lint` / `pnpm format` | oxlint, oxfmt, i18n and React Compiler checks for the web app; ruff for the API |
| `pnpm typecheck` | `tsc` and pyright |
| `pnpm test` | Vitest and pytest |
| `pnpm gen:api` | Export the OpenAPI schema and regenerate `packages/api-client` |
| `pnpm --filter @semestra/web e2e` | Playwright smoke tests (run `pnpm --filter @semestra/web exec playwright install chromium` once first) |

## Desktop app

Semestra also runs as an app on your own computer (macOS on Apple silicon, Windows, Linux), with no account and no server to set up. [Download it and see how to open it the first time](apps/docs/content/docs/desktop.mdx).

## Self-hosting

A single container serves both the API and the web app:

```bash
cd Semestra-Next/deploy/selfhost
cp .env.example .env    # optional
docker compose up -d    # then open http://localhost:8000
```

The images are public on `ghcr.io`. [deploy/selfhost/README.md](deploy/selfhost/README.md) covers running on your local network, on a server with a domain (bundled Caddy with automatic HTTPS) or behind your own reverse proxy, plus upgrades. Email, backups, image choice, optional features such as local OCR, and every setting are in the [self-hosting docs](apps/docs/content/docs/self-hosting), and every environment variable is listed in [deploy/.env.example](deploy/.env.example).

## Project structure

```
apps/
  api/                 FastAPI backend: src/semestra/{core, modules/*}
  web/                 React SPA: src/{routes, app, modules/*, ui, components, lib}
  docs/                Documentation site (Fumadocs, static): self-hosting, AI, MCP, LMS, API
  site/                Landing page (Astro)
  desktop/             Desktop app (Electron): window, server process, downloads and updates
packages/
  api-client/          TypeScript client generated from OpenAPI (don't edit src/generated)
  desktop-bridge/      What the web app can ask of the desktop app
deploy/                Dockerfile, self-host compose and Caddyfile
docs/
  specs/               One design spec per module, M00 to M19
```

Most features are a module on both sides: `academics`, `grading`, `schedule`, `tasks`, `files`, `imports`, `lms`, `ai`, `plugins`, `settings`, `portability` and more (the assistant is `agent` in the API and `assistant` in the web app). A backend module declares **capabilities**, and by default each one becomes a REST route, an assistant tool and an MCP tool from a single definition. A frontend module registers its pages, cards and settings with `defineModule`.

## Roadmap

- **Single-user mode for self-hosting** (planned): with `SEMESTRA_SINGLE_USER=true`, the first visitor creates an admin account with email and password, then sign-up closes.

## Documentation

- [Module specs](docs/specs/README.md): the design of every module, with implementation notes
- [CLAUDE.md](CLAUDE.md): development conventions and known pitfalls
- [Documentation site](apps/docs) (locally `pnpm docs:dev`, then open `http://localhost:3001/docs`): self-hosting, AI providers, MCP, Canvas, the API reference and [plugin authoring](apps/docs/content/docs/plugins.mdx)
- [Deployment](deploy/README.md)

Most design documents are written in Chinese.
