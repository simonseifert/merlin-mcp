# Changelog

## 0.8.1 (2026-12-15)

- New read-only tool `moodle_get_approval_history`: what happened to each message or submission request (pending, sent or submitted, failed, rejected, expired), with times and Merlin's outcome line. It reads only the server's own records, so checking a submission no longer needs a Merlin call that teachers can see. Offered whenever a relay or notifier is configured.
- Finished approval requests are now kept 30 days instead of 24 hours. `GET /api/pending` (the relay) still returns only the last 24 hours.
- Dev dependency `cross-spawn` updated (security advisory; Windows-only, never shipped in the server).

## 0.8.0 (2026-12-10)

**Assignment submissions, approved on your phone (opt-in).** With `MERLIN_ENABLE_SUBMIT=1` (and a notifier or `RELAY_BEARER`) the agent can hand in files:
- `moodle_prepare_submission` checks the assignment (takes files, not past the cut-off, not locked, allowed types and count), reserves an empty private draft area and returns one single-use upload link per file. It accepts the assignment id or the id from the assignment's Merlin URL.
- `PUT /api/upload/<stage>/<n>?k=` forwards each file into that draft area (one upload per slot, the assignment's size limit, at most 20 MB; none after the request). Teachers can't see it and nothing is attached yet.
- `moodle_submit_assignment` creates a pending approval like a message send. Your phone shows the course, assignment, due date, every file with size and sha256, the files it replaces, whether it also submits for grading, and any submission statement it accepts. Only the **Submit** tap calls `mod_assign_save_submission` (plus `mod_assign_submit_for_grading` when asked), and only when the draft still holds exactly the approved files. The result says what Merlin shows afterwards.
- Shares the message limits: 10 approved writes a day, 5 undecided at once, 30-minute links. Off by default, never over stdio.
- The notifier, confirm page and `/api/pending` carry a `kind` (`message` or `submission`).

## 0.7.0 (2026-11-26)

**Web dashboard ("Marlon", by leonkreso784-bit, PR #12).** See DASHBOARD.md.
- A read-only page at `/dashboard/`: points per course with item detail, a month calendar, exams, seminars and teachers' announcements, frosted glass over a three.js scene, `?demo` with invented data. Served as Workers static assets, by the Node server, and in the Docker image. `npm run dashboard` runs it locally; `npm run deploy` builds it before deploying.
- `GET /api/dashboard` in three parts (`part=main`, `grades`, `announcements`), each its own request with its own Workers call budget, cached 5, 15 and 10 minutes. The page loads them side by side, shows each as it lands, and starts from its last saved copy.
- Opened by a new optional secret, `DASHBOARD_KEY`, which opens nothing else (`API_BEARER` also works). A loopback-only Node server serves it without a key, but only to requests addressed to loopback (a check against DNS rebinding); `DASHBOARD_OPEN=0` turns that off.
- Exams and seminars are recognised by word starts (no more "Ispitivanje softvera" as an exam or "Projektni menadžment" as a seminar; "Test" is an exam only when it is not a Moodle quiz). `MERLIN_EXAM_WORDS` and `MERLIN_SEMINAR_WORDS` add a faculty's own words. The calendar includes the last 14 days.

**Direct mode (PR #13).** `npm --prefix dashboard run build:direct` makes a static site where each student signs in with their own Merlin account (SRCE's app sign-in) and the browser reads Merlin itself, so no server holds anyone's token. Read-only client with an eight-function allow-list, a call brake and a strict Content-Security-Policy. A token in the address bar is accepted only after a sign-in that browser started.

**For agents.**
- The server sends MCP instructions on connect (the core rules of the `merlin` skill), every tool has a title, and four prompts show up as slash commands: `whats_due`, `weekly_digest`, `exam_prep`, `message_teacher` (drafts only).
- `moodle_get_upcoming_deadlines` takes `quiz_details` (default `true`); `moodle_get_calendar_events` takes `days_back`.
- CLIENTS.md covers Claude Desktop, VS Code, Windsurf and LM Studio.

**Installing.**
- A Deploy to Cloudflare button (secret descriptions in `package.json`, `.dev.vars.example`; a root `build` script builds the dashboard).
- On every version tag the Release workflow publishes `ghcr.io/simonseifert/merlin-mcp` (amd64 and arm64) and creates the GitHub release from this file.
- `server.json` for the MCP registry (validated against the 2025-12-11 schema), and the image carries the registry's ownership label.

**Under the hood.**
- Every cache entry is keyed by a hash of the token as well as the year. `moodle_whoami` and the first user-id lookup share one site-info call.
- The dashboard's data code lives in `src/dashboard-build.ts`, shared by the server and the direct build.
- CI builds and typechecks both dashboard builds and the Docker image. `test/docs.test.ts` keeps README, SECURITY.md, `merlin.env.example`, the version and this changelog in step with the code.
- Dependencies: hono 4.13.20, @hono/node-server 2.1.11, wrangler, vitest and workers-types (Dependabot #9, #10, #11).
- README reordered (token, run, clients first) with a Configuration table; SECURITY.md covers the dashboard and direct mode; CONTRIBUTING has a release checklist; PR and feature-request templates.

## 0.6.2 (2026-11-23)

- README: new "Building on it" section (watchers, a course and teacher catalogue, a file archive, fully local use), 24 tools listed, notes on search scope and the teacher list. Removed the stale Durable Object note.
- `examples/fake-moodle.mjs` now serves the 0.6 functions (`core_search_get_results`, `gradereport_overview_get_course_grades`, `core_course_get_categories`, course contacts), so `moodle_search`, `moodle_get_teachers` and `moodle_get_grades` with `summary=true` work in the demo.

## 0.6.1 (2026-11-23)

- `/api/call` allow-list: `core_course_get_categories` (22 functions), for a catalogue map of courses and teachers built with `core_course_get_courses_by_field`. `core_course_search_courses` is deliberately left out: it logs a `courses_searched` event.

## 0.6.0 (2026-11-23)

- `moodle_search`: full-text search across your own courses in every active year (always filtered to your enrolled courses: unfiltered, the shared site answers with other faculties' course records), through Merlin's own search index (`core_search_get_results`): forum posts, files, pages, books, sections. Optional `areas`, `course_id` and `limit` (up to 50 per year, 10 per request, so at most 5 requests per year). It never calls `core_search_view_results`, the variant that logs a search view.
- `moodle_get_teachers`: who teaches each course, from the course contacts Merlin shows on the course listing (`core_course_get_courses_by_field`, one call per year). Returns names and user ids only; emails and other enrolled users are never read. `core_enrol_get_enrolled_users` was deliberately not used: it lists every student.
- `moodle_get_grades`: grade items now carry `grademin`, `grademax`, `rangeformatted`, and `weightformatted` and `lettergradeformatted` when Merlin shows them, so "1.2" has a scale. New `summary=true` returns each course total from `gradereport_overview_get_course_grades`, one call per year instead of one per course.
- `/api/call` allow-list: `core_search_get_results` and `gradereport_overview_get_course_grades` added (21 functions).

## 0.5.1 (2026-11-16)

- Updates no longer fail a whole course because of one broken activity. Merlin's `core_course_get_updates_since` answered "Error reading from database" on 8 of 18 courses; testing activity by activity showed the cause is specific quizzes, while every other activity answers fine. Why those quizzes fail is not known: since 5.2.2 Moodle hides error details from web-service callers, so only the site's own logs show the failing query. Moodle checks all activities in one pass, so one bad quiz fails the course. On that error the server now uses `core_course_check_updates`, the same read-only code for named activities: other activities in one batch (up to 300, sent in the POST body; a failing batch is split in half until the broken one stands alone), then all quizzes not yet proven fine in one batch, and one by one only if that batch fails. What it learns is kept for a day, in memory and as one note in the approval store (Durable Object on Workers, SQLite on Node), so a fresh isolate doesn't start over and later calls take one or two requests per course. Budget: at most 25 such calls for one course (`moodle_get_updates_since`, `/api/call`) and 10 shared across all courses in `moodle_get_all_updates_since` (at most 4 single-quiz checks per course there), because a Worker on the free plan may make only about 50 outgoing requests per invocation. Courses are worked through one at a time; a course the remaining budget can't cover falls back to file times and is narrowed down on a later call, and activities left over are counted as `notchecked`.
- Only Moodle's `dmlreadexception` starts the fallback or marks an activity broken; other Moodle errors, HTTP failures and the rate brake are passed on as before. The token is now the first field of every request body.
- `moodle_get_updates_since` lists skipped activities in `warnings` (`merlinerror` / `notchecked`). `moodle_get_all_updates_since` lists them once in `skipped_activities` (per course: `broken` and `not_checked_yet`) and shows real changes for those courses instead of only new files; the file-time fallback stays as a last resort.
- `/api/call` with `core_course_get_updates_since` (courseid and since only) goes through the same fallback, so scripts get it without changes. `core_course_check_updates` is not on the `/api/call` list itself.

## 0.5.0 (2026-11-16)

- `moodle_get_quiz_details`: quiz rules without starting an attempt (open/close, time limit, attempts allowed, used and left, grading method, max grade).
- `moodle_get_my_groups`: your groups per course. Groupings are left out: Moodle only shows them to teachers.
- `moodle_get_new_forum_posts`: new discussions across every course since a time (announcement forums by default), through the same non-marking discussion list as `moodle_get_recent_forum_posts`.
- `moodle_get_choices`: sign-ups and polls with options, fill level and your pick. Read-only.
- `moodle_get_all_updates_since`: changes in every course in one call, with activity names. Merlin's `core_course_get_updates_since` fails with a database error on about half the courses (both years, 16 Nov 2026); those are marked `partial` and show new or changed files from the content tree instead.
- `moodle_get_upcoming_deadlines`: quiz items carry the time limit and attempts left.
- Not built: attendance (`mod_attendance` is not in Merlin's mobile service).
- The fake Merlin in `examples/` covers groups, choices and quiz settings.
- Pre-release review fixes: deadline quiz context matches by cmid and course (quiz ids and cmids never share a key); one failing forum no longer blanks a year in `moodle_get_new_forum_posts` (reported in `forum_errors`, at most 30 forums per year); the rate brake surfaces as an error instead of "partial" courses; choice `full` comes from the answer counts; attempt lists are cached for a minute and deadlines look up at most 15 quizzes; PDFs stop cleanly at `max_chars` with a `next_page` to continue from.
- `moodle_read_file`: the text of one course file (PDF page by page via unpdf, plain text, Markdown, CSV, JSON, HTML), with a page range, a character cap, a 20 MB limit and at most 200 PDF pages per call. It shares `/api/file`'s checks (Moodle file URLs only, server-side token, no redirects, no error pages).

## 0.4.2 (2026-11-15)

- Built-in notifier: set `NOTIFY_NTFY_URL` (+ `NOTIFY_NTFY_TOKEN`) or `NOTIFY_WEBHOOK_URL` (+ `NOTIFY_WEBHOOK_FORMAT=json|discord`) and a new send request pushes the recipient, full text and Send / Reject links to your phone, with a short outcome message after. No relay script needed; `RELAY_BEARER` and `/api/pending` still work.
- `GET /api/approve/<id>` and `/api/reject/<id>` now show a confirm page (one `POST` button, strict CSP, never acts) instead of 405.
- The send tool is offered when `RELAY_BEARER` or a notifier is configured.
- The Worker passes `ctx` through so notifications finish after the response.
- `scripts/get-token.mjs` and a step-by-step "Getting your token" guide in the README.
- Tests for every MCP tool through `/mcp`, plus a guard that fails if any tool sends a Moodle function that isn't a plain read (249 tests in total now).
- A fake Merlin for demos and local development (`examples/`), a docker-compose file, a Mermaid architecture diagram and a demo GIF in the README.
- Node: approval links are built from `MERLIN_PUBLIC_URL` or localhost and the listening port, never from the request's Host header or target.
- Worker: the unused `MerlinMCP` Durable Object stub is deleted (migration `v3`). Rolling back to a Worker version before 0.4.2 is no longer possible.
- Hono 4.13.18 and @hono/node-server 2.1.8 (moderate advisories; none affected features used here), TypeScript 7, newer Actions.

## 0.4.1 (2026-10-26)

First tagged release.

- Read tools carry `readOnlyHint: true`, so clients can run them without a confirm prompt; the send tool still asks.
- `moodle_get_assignments` no longer fetches feedback by default (`include_feedback=false`): each feedback read logs a "feedback viewed" event teachers can see.
- A clear error when Moodle rejects the token (`invalidtoken`), pointing to the token guide.
- `GET /healthz` (no auth, no Moodle call) and a Docker `HEALTHCHECK`.
- `/api/file` counts against the rate brake, only proxies Moodle's file scripts, drops caller-supplied tokens and never streams error pages.
- Node: listens on `127.0.0.1` unless `HOST` is set; handles broken response streams; no database file in stdio mode; clean shutdown on SIGTERM.
- The User-Agent carries the version and the repository URL.
- Removed the ignored `approved_by_simon` parameter from `moodle_send_message`.
- `MCP_BEARER` opens `/api/*` only when `LEGACY_API_BEARER="1"` (closed by default).
- MCP SDK 1.32.2; CI (typecheck, tests, Node build, dependency audit) and Dependabot.

## 0.4.0 (2026-10-24)

First public version: stateless Streamable HTTP on Cloudflare Workers and Node/Docker (HTTP or stdio), 16 tools across every active academic year, an exact allow-list for `/api/call`, rate brakes, credential stripping, and message sends gated by a phone approval.
