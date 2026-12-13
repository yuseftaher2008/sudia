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

- Backend errors use `AppError` subclasses; never throw raw errors across route handlers without mapping.
- Services return safe user objects (strip `passwordHash`).
- Frontend validation source of truth is the Zod schema; keep backend DTO password policy in sync with frontend `passwordSchema`.

## Out of Scope / Future Work

- Task management: **backend complete (FR-10–FR-17)**; tasks UI next — agreed direction: dedicated `/tasks` page, list grouped by priority, date-only due dates, all three filters (course/status/priority), designed in Stitch first like courses. Then file-attachments UI (backend already complete; agreed direction: direct upload flow sign -> PUT -> confirm, inline view for PDF/images and download for DOCX/TXT), then dashboard features per SRD v0.2 FR-24–FR-26.
- Sharing, notifications, calendar integrations, mobile app, instructor/admin roles, collaboration.
