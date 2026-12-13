# Studia - Agent Guidelines

Context for AI coding agents working in this repository.

## Project Overview

**Studia** is a web application that helps university students organize their studies - managing courses, to-do tasks with due dates/priorities, file attachments, and a study dashboard.

- **Product owner:** Youssef Taher
- **Current SRD version:** v0.2 (draft for review; supersedes v0.1)
- **Current implementation phase:** MVP authentication complete; courses complete end-to-end — backend (FR-06–FR-09) and frontend UI. Tasks backend complete (FR-10–FR-17); tasks UI pending. File attachments backend complete (FR-18–FR-23) on Supabase Storage; files UI pending.

## Requirements & Design Docs

Primary sources of truth live in `digrams/`:

- `Studia_SRD_v0.2.pdf` - System Requirements Document. Scope v0.2: registration/login, course management, tasks with due dates/priorities, file attachments, dashboard. Out of scope: sharing, notifications, calendar, native app, instructor/admin roles, collaboration.
- Functional requirements FR-01-FR-26 (auth FR-01-FR-05, courses FR-06-FR-09, tasks FR-10-FR-17, files FR-18-FR-23, dashboard FR-24-FR-26). Non-functional requirements NFR-01-NFR-08.
- `Studia_Feasibility_Analysis_Simple.pdf` - technical/economic/operational/schedule/legal-security feasibility; ~7-10 week MVP build estimate.
- `studia-use-case-diagram.svg` - UML use case diagram, single actor: Student. Groups: Account & Authentication, Course Management, Task Management, File Management, Dashboard. Includes ownership/privacy rule: students can access only their own courses, tasks, and attached files.
- `Studia MVP auth schema.png` - MVP authentication data model (users, refresh tokens, OTP codes).

## Current Implementation Status

- **Backend (`backend/`):** authentication implemented end-to-end (register, verify-email, resend-verification, login, refresh, logout, forgot-password, verify-reset-code, reset-password, me). Course management implemented end-to-end (list, create, edit, delete — FR-06–FR-09). Task management implemented end-to-end (list with filters, create, edit, complete/reopen, delete — FR-10–FR-17). File attachments implemented end-to-end (sign/confirm/list/view/download/delete for courses and tasks — FR-18–FR-23) on Supabase Storage.
- **Frontend (`frontend/`):** authentication UI (SignUp, LogIn, ForgotPassword, VerifyEmail, VerifyResetCode, ResetPassword, Dashboard) and courses UI (Courses list page with add/edit/delete dialogs), with shared components and design system in CSS.
- **Not yet implemented:** tasks UI, file-attachments UI, dashboard features (FR-24–FR-26).

## Tech Stack

- **Backend:** Node.js + Express 5, TypeScript (ESM, NodeNext), Prisma 7 (`prisma-client` generator -> `backend/generated/prisma`, `@prisma/adapter-pg` + `pg`), PostgreSQL (Supabase), Zod 4, `jsonwebtoken`, `bcrypt`, `nodemailer` (Gmail), `express-rate-limit`, `helmet`, `cors`, `cookie-parser`. Runs via `tsx`; Prisma migrations via Prisma 7 config (`prisma7.config.ts`, `DIRECT_URL` for migrate, runtime `DATABASE_URL` via pg adapter.
- **Frontend:** React 19, Vite 8, react-router-dom 7, Zod 4.

## Commands

- Backend: `npm run dev` (runs `npx tsx src/server.ts`, port from `PORT`, default 3000). `npm run bucket:ensure` (idempotent creation of the private `attachments` Supabase Storage bucket; needs `SUPABASE_*` env). No build/test scripts yet — API tests are standalone `node *.mjs` scripts hitting a running server. Entry split: `src/app.ts` exports the configured Express `app` (middleware, routes, error handlers) and `src/server.ts` only calls `app.listen()` — import `app` directly in tests to avoid binding a port.
- Frontend: `npm run dev` (Vite, port 5173), `npm run typecheck` (`tsc --noEmit`), `npm run build`.

## Environment Variables

- **Backend (required):** `JWT_SECRET` (>=32 chars), `OTP_SECRET` (>=32 chars), `BCRYPT_SALT_ROUNDS` (integer 10-15, default 12), `DATABASE_URL`, `DIRECT_URL`, `PORT`, `EMAIL_USER`, `EMAIL_PASSWORD`, `CORS_ORIGIN` (required in production), `SUPABASE_URL` (project https:// URL), `SUPABASE_SERVICE_ROLE_KEY` (>=32 chars; server-only, mints all signed upload/download URLs — never expose to the browser). Optional: `NODE_ENV`, `TRUST_PROXY`.
- **Frontend:** `VITE_API_URL` (default `http://localhost:3000`).

Never commit secrets. `backend/.env` is gitignored.

## Backend Architecture

Layered pattern under `backend/src/auth/`, `backend/src/courses/`, `backend/src/tasks/` and `backend/src/files/`: `routes -> controllers -> services -> repositories`, wired via factories (`createAuthRouter(authService, tokenService)`, `createAuthController(authService)`, `createCourseRouter(courseService, tokenService)`, `createTaskRouter(taskService, tokenService)`, `createCourseFileRouter/createTaskFileRouter/createFileRouter(fileService, tokenService)`).

Entry point split: `src/app.ts` is the composition root (instantiates repositories/services, builds and exports the Express `app` with middleware, routes, and error handlers); `src/server.ts` only reads `PORT` and calls `app.listen()`.

- **Auth routes:** `/api/auth/*` - register, verify-email, resend-verification, login, refresh, logout, forgot-password, verify-reset-code, reset-password, GET /me (protected). Router-level `authRateLimit` (30/15 min); strict limits (5/15 min) on login/forgot/verify/reset endpoints; `requireAuth` on /me.
- **Course routes:** `/api/courses/*` - GET / (list, includes `_count.tasks` for the delete dialog), POST / (create), PATCH /:id (edit), DELETE /:id (delete); all behind `requireAuth`. Create/edit validated by `CreateCourseDto` / `UpdateCourseDto` (Zod strict; `name` required, `courseCode`/`instructor` optional nullable); `:id` validated as UUID by `validateParams`; delete accepts `?tasks=keep|delete` via `validateQuery` + `DeleteCourseQueryDto`. Ownership enforced by user-scoped queries — foreign/missing courses return 404 (not 403).
- **Course deletion policy (FR-09 extension):** default/`?tasks=keep` keeps linked tasks — the FK's `SetNull` unlinks them (SRD behavior). `?tasks=delete` removes them in one `prisma.$transaction` (tasks first, before the course delete would unlink them). Response: `{ message, deletedTasks }`. Product decision: the UI forces an explicit keep/delete choice (no preselection) when a course has linked tasks.
- **Task routes:** `/api/tasks/*` - GET / (list, FR-17 filters `courseId`/`status`=`todo|done`/`priority` via `validateQuery` -> `req.validatedQuery`), POST / (create, FR-10–FR-13), PATCH /:id (edit + complete/reopen via `completed` boolean, FR-14/FR-15), DELETE /:id (FR-16); all behind `requireAuth`. DTOs `CreateTaskDto` / `UpdateTaskDto` / `ListTasksQueryDto` (Zod strict); due dates are date-only `YYYY-MM-DD` (`z.iso.date()`, stored as `DATE`). `TaskService` takes `CourseRepository` too — linking a task to a course verifies ownership (404 otherwise). Empty strings normalize to null; new tasks default `priority: MEDIUM`, `completed: false`. List order: due date asc (nulls last), then createdAt desc. The API serializes `dueDate` as ISO (`2026-12-20T00:00:00.000Z`); clients slice to `YYYY-MM-DD` for date-only display.
- **File routes (FR-18–FR-23):** parent-nested routers mounted after the resource routers in `app.ts` — `POST /api/courses/:id/files/urls` (step ① sign), `POST /api/courses/:id/files` (step ③ confirm), `GET /api/courses/:id/files` (list), the same three under `/api/tasks/:id/...`, plus `/api/files/:id/url` (GET, `?download=1` -> attachment with original filename) and `/api/files/:id` (DELETE); all behind `requireAuth`. **Direct two-step upload:** ① server validates metadata (FR-20: ext + mime whitelist pdf/png/jpg/jpeg/docx/txt, <=10 MB claimed, <=10 files/request, strict DTO) and returns `{uploads:[{path, uploadUrl, token}]}` with paths minted as `{userId}/{uuid}{ext}` — the client never chooses the path; browser PUTs bytes straight to Supabase (our server never sees them); ③ confirm echoes `{path, name, mime}`, server re-validates, **stats the real object** (existence + actual size, claims untrusted), rejects non-minted paths (400) and already-attached `storagePath` (409), then inserts rows -> 201 `{files}`. Reads are short-lived (10 min) signed URLs — `expiresAt` returned; view = inline URL, `?download=1` = `Content-Disposition: attachment` with the original name. `DELETE /api/files/:id` (FR-23): row first, then best-effort object delete — an orphaned object is harmless, a dangling row is not. Ownership = 404 throughout.
- **File delete integration (FR-09/FR-16):** `CourseService.delete` collects storage paths (course files, plus task files when `?tasks=delete`) before deleting, then sweeps storage after; `TaskService.delete` does the same for its files. DB rows go first (cascades), storage sweep is best-effort and logged on failure.
- **Storage (`src/lib/storage.ts`):** single private bucket `attachments` (bootstrap idempotently via `npm run bucket:ensure` / `scripts/ensure-bucket.ts`), `@supabase/storage-js` `StorageClient` with the service-role key. Bucket enforces `fileSizeLimit` 10 MB + allowed mimes as defense-in-depth. No multer — bytes never pass through Express.
- **Middleware:** `validate` (Zod `safeParse` on `req.body` -> `BadRequest` with joined issue messages), `validateParams` (same for `req.params`, used on `/courses/:id` and `/tasks/:id`), `validateQuery` (same for `req.query`; lives in `auth/middleware/` beside `validate`, stores the result on `req.validatedQuery` because Express 5's `req.query` is a getter; used by task list filters and the course delete policy), `requireAuth` (Bearer JWT -> `req.userId`), `asyncHandler`.
- **Errors:** `AppError` with helpers (`BadRequest`, `Unauthorized`, `Forbidden`, `Conflict`, `NotFound`); global error handler maps `AppError`, JSON parse failures (400), body-too-large (413).
- **Security:** helmet security headers, CORS with credentials, JSON body limit 10kb, general rate limit 300/15 min.

### Authentication Flow (implemented)

- Access token: JWT (HS256, `JWT_SECRET`), payload `{ sub: userId }`, TTL **15 min**.
- Refresh token: opaque random (48 bytes, base64url), stored as SHA-256 hash, TTL **7 days**, rotated on each refresh; reuse of a revoked token triggers revocation of all sessions (theft detection).
- Refresh token delivered via `httpOnly` cookie (`refreshToken`, scoped `path:/api/auth`, `sameSite:strict`, `secure` in production, 7-day maxAge) and returned in the login response body.
- Passwords: bcrypt (`BCRYPT_SALT_ROUNDS`), policy min 8 chars, max 72 bytes, must include lower/upper/number/symbol.

### OTP Flow (implemented)

- 6-digit code (100000-999999), HMAC-SHA256 hash with `OTP_SECRET` (not plain hash).
- TTL **10 min**, max **5** attempts; one active code per `(userId, purpose)` via upsert (resend replaces).
- Purposes: `EMAIL_VERIFICATION`, `PASSWORD_RESET`.
- `verifyOtp` consumes the code; `checkOtp` validates without consuming (used for final reset step).

## Backend API Reference (for frontend agents)

Complete contract for every endpoint. All routes are JSON under `http://localhost:3000` (`VITE_API_URL`), except the direct-to-Supabase file PUTs.

### Conventions

- **Auth:** send `Authorization: Bearer <accessToken>` on everything except register/login/refresh/OTP endpoints. Access token TTL is 15 min — the existing `request()` in `frontend/src/lib/api.ts` already handles 401 -> `/api/auth/refresh` -> retry (single-flight, safe under StrictMode); do not write your own fetch wrapper.
- **Success shapes:** every response is an envelope object — `{courses}`, `{course}`, `{tasks}`, `{task}`, `{files}`, `{uploads}`, `{user}`, `{accessToken, user}`, `{message}`, `{url, expiresAt}`, `{message, deletedTasks}`. Never assume a bare array.
- **Error shape:** `{ "message": "..." }` with a status code. There is **no field-level error object** — Zod validation failures come back as one joined 400 message: `"<path>: <message>; <path>: <message>"` (e.g. `"name: Course name is required"`), where `<path>` is the body/param/query field name. Frontend maps these to fields by splitting on `"; "` and the first `": "` (see `fieldErrorsFromZod` in `frontend/src/lib/schemas.ts`).
- **Status codes:** `400` validation/bad input (including malformed JSON, bad UUID params, bad query enums), `401` missing/invalid/expired token, `404` resource not found **or not owned by the caller** (ownership is always 404, never 403), `409` conflict (e.g. file already attached, email already registered), `413` body > 10 KB, `429` rate limited, `500` unexpected.
- **Strict DTOs:** unknown body fields are rejected with 400 — never send extra keys.
- **Rate limits:** general 300/15 min per IP; `/api/auth` router 30/15 min; **login / forgot-password / verify-reset-code / reset-password are strict 5/15 min** (in-memory per process — restarting the backend resets them; E2E suites must not spam login).
- **Nullable vs optional:** `nullish()` fields accept `null` or absent (send `null` to clear); `optional()` fields are absent-if-not-changing. PATCH bodies must contain at least one field (`400` otherwise).
- **IDs** are UUID v4 strings; `:id` params are validated as UUIDs (`400` on garbage).

### Auth — `/api/auth/*` (FR-01–FR-05)

| Endpoint | Method | Request | Success |
|---|---|---|---|
| `/register` | POST | `{fullName, email, password}` (password: min 8, upper+lower+number+symbol) | `201 {user}` |
| `/verify-email` | POST | `{email, code}` (6 digits) | `200 {message}` |
| `/resend-verification` | POST | `{email}` | `200 {message}` (same message whether or not the email exists) |
| `/login` | POST | `{email, password}` | `200 {accessToken, user}` + `refreshToken` httpOnly cookie (path `/api/auth`) |
| `/refresh` | POST | body `{}`; needs the cookie (sent automatically with `credentials:"include"`) | `200 {accessToken}`; `401 {message:"Missing refresh token"}` if no cookie |
| `/logout` | POST | — | `200 {message}` (revokes the refresh session, clears cookie) |
| `/forgot-password` | POST | `{email}` | `200 {message}` (always the same wording) |
| `/verify-reset-code` | POST | `{email, code}` | `200 {message:"Code valid"}` |
| `/reset-password` | POST | `{email, code, newPassword}` | `200 {message}` |
| `/me` | GET | Bearer | `200 {user}` |

`user` shape: `{id, email, fullName, emailVerifiedAt: string|null, createdAt, updatedAt}` (no passwordHash ever).

### Courses — `/api/courses/*` (FR-06–FR-09)

| Endpoint | Method | Request | Success |
|---|---|---|---|
| `/` | GET | — | `200 {courses: Course[]}` — each has `_count: {tasks}` (used by the delete dialog); ordered by name |
| `/` | POST | `{name, courseCode?, instructor?}` (`name` 1–200; code ≤50; instructor ≤200; nullish = clear) | `201 {course}` |
| `/:id` | PATCH | any subset of the create fields; empty body → `400` | `200 {course}` |
| `/:id` | DELETE | query `?tasks=keep\|delete` (default `keep`; strict enum) | `200 {message:"Course deleted", deletedTasks: number}` |

`Course` shape: `{id, userId, name, courseCode|null, instructor|null, createdAt, updatedAt, _count?}`.
**Delete semantics:** `keep` (default) unlinks tasks (`courseId` -> null, tasks survive — SRD FR-09); `delete` removes tasks in the same transaction. In both cases the course's own files **and** any deleted tasks' files are swept from storage.

### Tasks — `/api/tasks/*` (FR-10–FR-17)

| Endpoint | Method | Request | Success |
|---|---|---|---|
| `/` | GET | optional query `?courseId=<uuid>&status=todo\|done&priority=LOW\|MEDIUM\|HIGH` (combinable, strict) | `200 {tasks: Task[]}` |
| `/` | POST | `{title, description?, courseId?, dueDate?, priority?}` (`title` 1–200, `description` ≤2000, `dueDate` `"YYYY-MM-DD"`, priority defaults `MEDIUM`) | `201 {task}` (starts `completed:false`) |
| `/:id` | PATCH | any subset incl. `completed: boolean` (complete/reopen); empty body → `400` | `200 {task}` |
| `/:id` | DELETE | — | `200 {message:"Task deleted"}` (its files are swept too) |

`Task` shape: `{id, userId, courseId|null, title, description|null, dueDate: string|null, priority: "LOW"|"MEDIUM"|"HIGH", completed: boolean, createdAt, updatedAt}`.
**Gotchas:** `dueDate` serializes as full ISO (`"2026-12-20T00:00:00.000Z"`) — slice `.slice(0,10)` for date-only display. Linking a `courseId` you don't own → `404 Course not found`. List order: due date asc (nulls last), then createdAt desc — the UI groups by priority client-side.

### Files — `/api/courses/:id/files`, `/api/tasks/:id/files`, `/api/files/*` (FR-18–FR-23)

Two-step **direct upload**: bytes go browser -> Supabase, never through our server.

```
1) POST /api/courses/{id}/files/urls      body: {files:[{name, size, mime}, ...]}   (1..10 files)
   -> 201 {uploads:[{path, uploadUrl, token}]}      paths are minted server-side, ignore them for naming
2) for each: PUT uploadUrl                      headers: {content-type: <mime>, x-upsert: "false"}
   body: the raw bytes                          (no Authorization header — the URL is the capability)
3) POST /api/courses/{id}/files             body: {files:[{path, name, mime}, ...]}  (echo exactly what step 1 returned)
   -> 201 {files: File[]}
```

| Endpoint | Method | Request | Success |
|---|---|---|---|
| `/api/courses/:id/files/urls` · `/api/tasks/:id/files/urls` | POST | `{files:[{name, size, mime}]}` — ext **and** mime must be pdf/png/jpg/jpeg/docx/txt, `size` ≤ 10 MB claimed | `201 {uploads}` |
| `/api/courses/:id/files` · `/api/tasks/:id/files` | POST | `{files:[{path, name, mime}]}` (echo of step 1) | `201 {files}`; `400` if the object was never uploaded / path not minted for this user; `409` if already attached |
| same paths | GET | — | `200 {files}` (createdAt asc) |
| `/api/files/:id/url` | GET | query `?download=1` optional | `200 {url, expiresAt}` — **10 min TTL**; without the query the URL renders inline (PDF/images), with it `Content-Disposition: attachment` + original filename |
| `/api/files/:id` | DELETE | — | `200 {message:"File deleted"}`; `404` if unknown/foreign/already deleted |

`File` shape: `{id, userId, courseId|null, taskId|null, originalName, storagePath, mimeType, sizeBytes, createdAt}`.

Client rules: **fetch a fresh signed URL per view/download** (they expire; don't cache past `expiresAt`). FR-20 rejection messages name the allowed types (`"Unsupported file type ... Allowed types: PDF, PNG, JPG, DOCX, TXT"` and `"... must be 10 MB or smaller ..."`). Deleting a course or task implicitly deletes its files — the UI must not try to list them afterwards. A file belongs to exactly one parent: a course file has `taskId: null`, a task file has `courseId: null`.

## Database

Prisma schema (`backend/prisma/schema.prisma`): `User`, `RefreshToken`, `OtpCode`, `Course`, `Task`, `File` (PostgreSQL). Migrations in `backend/prisma/migrations/`. RLS enabled on all three auth tables (defense in depth; app connects as `postgres` which bypasses RLS). Note: Prisma 7 config uses `DIRECT_URL` for migrate; runtime client uses `DATABASE_URL` via the pg adapter.

Course model (FR-06–FR-09): `id` (uuid), `userId` (FK -> users, cascade), `name` (required), `courseCode?`, `instructor?`, timestamps; `@@index([userId])`. Hard delete; deleting a user cascades to their courses.

Task model (FR-10–FR-17): `id` (uuid), `userId` (FK -> users, cascade), `courseId?` (FK -> courses, **`onDelete: SetNull`** so FR-09's "tasks kept and become unlinked" holds), `title` (required), `description?`, `dueDate?` (date-only `DATE`), `priority` (`TaskPriority` enum LOW/MEDIUM/HIGH, default MEDIUM), `completed` (bool, default false), timestamps; `@@index([userId])`, `@@index([courseId])`. Task deletion cascades to attached files (FR-16).

File model (FR-18–FR-23): `id` (uuid), `userId` (FK cascade), `courseId?` (FK -> courses, **cascade**), `taskId?` (FK -> tasks, **cascade**), `originalName`, `storagePath` (**unique** — one object can only be attached once), `mimeType`, `sizeBytes`, `createdAt`; indexes on `userId`/`courseId`/`taskId`. **Exactly one parent** (`num_nonnulls(courseId, taskId) = 1`) is enforced in `FileService` — Prisma 7 has no `@@check` support (verified). Storage objects are NOT covered by DB cascades: services sweep them explicitly, rows first.

## Frontend Architecture

- Routing in `src/App.tsx`: `/` -> redirect to `/login`; guarded `/dashboard` and `/courses` via `RequireAuth`; auth pages wrapped in `RedirectIfAuthenticated`.
- `src/auth/AuthContext.tsx`: session status `loading | authenticated | anonymous`; boot-time refresh via `/api/auth/refresh` + `/api/auth/me`.
- `src/lib/api.ts`: `tokenStore` (in-memory access token), `ApiError` with status, `request()` with 401 -> refresh -> retry logic, `authApi` and `coursesApi` endpoint wrappers.
- `src/lib/schemas.ts`: Zod schemas (register with confirm-password refinement, reset password, `courseSchema`, password strength/checks helpers, `fieldErrorsFromZod`).
- Components: `Alert`, `AuthShell` (brand + form panels), `Field`, `PasswordField` (show/hide toggle), `OtpInput` (6-digit, paste/arrows/backspace), `StrengthMeter`, `Icon`, `DeskHeader` (brand + nav + user chip + logout, shared by desk pages), `Modal` (dimmed backdrop, Escape/backdrop close, `closeDisabled` during submits), `CourseFormDialog` (create FR-06 / edit FR-08), `DeleteCourseDialog` (FR-09 confirmation; when the course has linked tasks it forces an explicit keep/delete radio choice — no preselection, confirm disabled until chosen — and on task deletion shows a success state reporting the removed count; the dialog owns its closing, `onDeleted` in `Courses.tsx` only updates the list).
- Styling: `src/styles.css` design tokens (colors, fonts, spacing scale, radii) plus desk/courses/modal component styles. Fonts: Newsreader (display), Plus Jakarta Sans (body), JetBrains Mono (mono).
- Design workflow: courses UI was designed first in Stitch MCP (project "Studia — Courses UI": courses list, add/edit modals, delete confirmation), then implemented to match the existing Nocturne Scholar design system.

## Conventions

- **Never `git push` without explicit permission first** — commit locally, then ask the product owner whether to push (rule from Youssef, 2026-12-13).
- Backend errors use `AppError` subclasses; never throw raw errors across route handlers without mapping.
- Services return safe user objects (strip `passwordHash`).
- Frontend validation source of truth is the Zod schema; keep backend DTO password policy in sync with frontend `passwordSchema`.

## Out of Scope / Future Work

- Task management: **backend complete (FR-10–FR-17)**; tasks UI next — agreed direction: dedicated `/tasks` page, list grouped by priority, date-only due dates, all three filters (course/status/priority), designed in Stitch first like courses. Then file-attachments UI (backend already complete; agreed direction: direct upload flow sign -> PUT -> confirm, inline view for PDF/images and download for DOCX/TXT), then dashboard features per SRD v0.2 FR-24–FR-26.
- Sharing, notifications, calendar integrations, mobile app, instructor/admin roles, collaboration.
