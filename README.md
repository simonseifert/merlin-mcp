# Merlin MCP

[![CI](https://github.com/simonseifert/merlin-mcp/actions/workflows/ci.yml/badge.svg)](https://github.com/simonseifert/merlin-mcp/actions/workflows/ci.yml) [![Licence: MIT](https://img.shields.io/badge/licence-MIT-blue.svg)](LICENSE) [![MCP](https://img.shields.io/badge/MCP-Streamable%20HTTP-7c3aed.svg)](https://modelcontextprotocol.io)

**TL;DR:** A read-only bridge from your own [Merlin](https://moodle.srce.hr) account (SRCE's Moodle for Croatian universities, Moodle 5.2) to AI agents over the [Model Context Protocol](https://modelcontextprotocol.io). It runs as a Cloudflare Worker or self-hosted on Node or Docker, from the same code. It serves MCP on `/mcp` and a few bearer-gated REST routes for automation. It never writes to Merlin, with two optional, gated exceptions: private messages, which go out only after you tap **Send** on your phone, and (off unless you turn it on) assignment submissions, which are attached only after you tap **Submit**. Two reads leave the same traces a browser would: opening a forum thread marks it read, and asking `moodle_get_assignments` for feedback logs a "feedback viewed" event your teachers can see (off by default). There is also a web dashboard (points, calendar, exams, announcements), including a version classmates can sign into with their own account ([DASHBOARD.md](DASHBOARD.md)). One server holds one person's token; don't host other people's.

> Unofficial. Not affiliated with or endorsed by SRCE or any university. Use it only with your own account, follow your institution's rules (AAI@EduHr included), and keep the call volume low. See [SECURITY.md](SECURITY.md) for the security model.

![Terminal demo: merlin-mcp answering whoami, deadlines and grades from a fake Merlin](docs-assets/demo.gif)

*Recorded against a fake Merlin with invented data. Try it yourself in a few commands: [examples/](examples/README.md).*

## What it does

```mermaid
flowchart LR
    A["MCP clients<br/>(Claude Code, Codex, Cursor)"] -->|"/mcp, stateless streamable HTTP"| S
    B["Your automation<br/>(cron, n8n, scripts)"] -->|"/api/call, /api/file"| S
    C["Your phone<br/>(approval buttons)"] -->|"/api/approve, /api/reject"| S
    S["merlin-mcp<br/>Worker or Node<br/>bearer auth, your token added server-side"] -->|"POST /yyyy-yyyy/webservice/rest/server.php"| M["Merlin<br/>moodle.srce.hr"]
```

- **Every active academic year at once.** Merlin runs one Moodle site per academic year (`https://moodle.srce.hr/<start>-<end>`), each with its own database, so ids are only unique within a year. The server reads the current year (rolls over on 1 October, Europe/Zagreb) plus the previous one, plus next year from 1 September once its site answers. `MERLIN_YEARS="2025-2026,2026-2027"` overrides the list and `MOODLE_URL` pins one year.
- **Polite by design.** An honest `User-Agent` (add your contact with `MOODLE_CONTACT`), the token in a POST body rather than the URL, at most 120 Moodle calls a minute per server process (file downloads included), and a pause for `Retry-After` when Merlin answers 429 or 503.
- **Code layout:** `src/app.ts` is the platform-neutral core (routes, auth, MCP tools, Moodle client). `src/index.ts` is the Cloudflare entry, `src/node.ts` the Node entry (HTTP or stdio), `src/approvals.ts` the pending-send store, `src/lib.ts` the pure helpers (years, auth compare, the allow-list, redaction, HTML stripping). Tests are in `test/`, an agent skill in `skills/merlin/`, client snippets in [CLIENTS.md](CLIENTS.md).

## Getting your token

The server needs a Moodle web-service token for your account. On Merlin you sign in through AAI@EduHr, so `login/token.php` with a password doesn't work. Use the mobile-app sign-in that Moodle documents (`admin/tool/mobile/launch.php`, [source](https://github.com/moodle/moodle/blob/v5.2.2/public/admin/tool/mobile/launch.php)), the same flow the MerlinMobile app uses. You sign in yourself, in your own browser; nothing here sees your AAI password.

1. **Make the link.** `node scripts/get-token.mjs link --year 2026-2027` (use the academic year you need). It prints a `launch.php` link.
2. **Open it and sign in.** In Firefox, open DevTools first (F12, Network tab, tick "Persist logs"); in Chrome, tick "Preserve log". Open the link and sign in with AAI@EduHr if asked.
3. **Copy the answer.** At the end Moodle redirects to an address starting `merlin-token://token=` (it may use another name, such as `moodlemobile://`, if the site forces one). The browser can't open it: Firefox shows it in an error page, otherwise find the `launch.php` request in the Network tab and copy its `Location` header.
4. **Save it.** `node scripts/get-token.mjs save '<that whole address>' --year 2026-2027`. It checks the answer matches your link and writes `MOODLE_TOKEN` into `merlin.env` (readable only by you, and gitignored). It never prints the token unless you add `--print`, and it drops the second "private token" Moodle sends along.
5. **Check it.** Start the server and call `moodle_whoami`: it should show your name for every year you use.

| Problem | What to do |
|---|---|
| No `...token=` address appears anywhere | Log in to Merlin in that browser first, then open the link again in the same browser. |
| "Warning: this answer does not match the last link" | You copied an answer from an older link or another year. Make a new link and repeat. |
| `invalidtoken` later | The token expired or was reset. Repeat these steps. |
| Works for one year only | Make a token per year and set `MOODLE_TOKENS` (see "Multiple years"). |

Things to know:

- **It's the same token the official app uses.** Moodle hands back your existing token, so every client shares one. If it's ever reset, all of them stop working at once.
- **Treat it like a password.** Students usually can't revoke their own token on Merlin, so a leaked one stays valid until it expires or SRCE revokes it. Never commit it, paste it in chats, or put it in a shared server.
- **It expires.** Moodle's default lifetime is 12 weeks (sites can change it). An `invalidtoken` error means you need a fresh one.

## Run it

**Quickest paths**

- **Cloudflare, one click:** [![Deploy to Cloudflare](https://deploy.workers.cloudflare.com/button)](https://deploy.workers.cloudflare.com/?url=https://github.com/simonseifert/merlin-mcp). It copies the repo to your GitHub, asks for `MOODLE_TOKEN`, `MCP_BEARER`, `API_BEARER` and the optional `DASHBOARD_KEY` (descriptions in `package.json`, list in `.dev.vars.example`), and builds the dashboard (`npm run build`) before deploying (the button flow itself is unverified; report problems in an issue). Then open `https://<your-worker>/healthz`.
- **Docker, no build:** from 0.7.0 every release is published as `ghcr.io/simonseifert/merlin-mcp` (amd64 and arm64). `docker run --env-file merlin.env -p 127.0.0.1:8787:8787 -v merlin-data:/data ghcr.io/simonseifert/merlin-mcp:latest`, or with `--stdio` for one local client.
- **MCP registry:** `server.json` describes the Docker image for registries that list MCP servers.


**Cloudflare Worker**

```bash
npm install
npm run typecheck && npm test
npx wrangler secret put MOODLE_TOKEN      # and MCP_BEARER, API_BEARER; optionally RELAY_BEARER, MOODLE_CONTACT, MOODLE_TOKENS, DASHBOARD_KEY
npm run deploy                             # builds the dashboard, then wrangler deploy
```

Make bearers with `openssl rand -hex 32`. `npm run dev` runs it locally from a gitignored `.dev.vars`.

**Node or Docker** (needs Node 22.13+). Configuration is environment variables with the same names (see "Configuration" below and `merlin.env.example`). Pending sends live in SQLite (`MERLIN_DB`, default `./merlin.sqlite`).

```bash
npm ci && npm run build:node
MOODLE_TOKEN=... MCP_BEARER=... API_BEARER=... node dist/node.js   # HTTP on :8787
MOODLE_TOKEN=... node dist/node.js --stdio                          # one local client, read-only

docker build -t merlin-mcp .
docker run --env-file merlin.env -p 8787:8787 -v merlin-data:/data merlin-mcp
```

- **stdio is always read-only:** it never offers `moodle_send_message` and creates no database file.
- **Listening address:** the Node server listens on `127.0.0.1` only unless you set `HOST` (the Docker image sets `HOST=0.0.0.0`). `GET /healthz` answers without auth and without calling Moodle, for health checks.
- **Reachability:** a server on your LAN or tailnet works for CLI agents. claude.ai and ChatGPT connect from their own clouds and need a public HTTPS URL plus OAuth, which this server doesn't have yet. Set `MERLIN_PUBLIC_URL` (for example behind a reverse proxy) so approval links use your public address; without it they point at `localhost`, never at whatever Host header a request carries.

After a deploy, check: `moodle_whoami` answers for each year, `tools/list` returns the tools, and `/api/call?wsfunction=core_webservice_get_site_info` works with the API bearer and fails (401) with the MCP bearer.

## Connecting a client

Snippets for Claude Code, Claude Desktop, Codex, Gemini CLI, Cursor, VS Code, Windsurf, LM Studio, Hermes, OpenClaw, n8n and stdio are in [CLIENTS.md](CLIENTS.md). The server tells every client its rules on connect (MCP instructions) and offers four prompts, which show up as slash commands: `whats_due`, `weekly_digest`, `exam_prep` and `message_teacher` (drafts only). Load the agent skill in [skills/merlin/](skills/merlin/SKILL.md) alongside, so the agent knows which tool answers what and the safety rules.

For Claude Code, keep the bearer out of `~/.claude.json` with a `headersHelper` that reads it from a mode-600 file:

```json
"merlin": {
  "type": "http",
  "url": "https://<your-worker>.workers.dev/mcp",
  "headersHelper": "/path/to/print-merlin-header.sh"
}
```

where the script prints `{"Authorization": "Bearer <MCP_BEARER>"}`.

## MCP tools

There are 27 tools. Two of them exist only when submissions are turned on. All except `moodle_send_message`, `moodle_prepare_submission` and `moodle_submit_assignment` are read-only, and all take an optional `year` (see "Multiple years"). Output is compact JSON: HTML stripped, noise fields dropped, a Zagreb-local string (`*_local`) next to every timestamp. Results are capped at 200k characters by dropping whole trailing items, so the output is always valid JSON; a capped result says `truncated: true` and gives `omitted_items`.

| Tool | Moodle function(s) | What it's for |
|---|---|---|
| `moodle_whoami` | core_webservice_get_site_info | token sanity check |
| `moodle_get_courses` | core_enrol_get_users_courses | enrolled courses |
| `moodle_get_notifications` | message_popup_get_popup_notifications | bell-icon notifications |
| `moodle_get_calendar_events` | core_calendar_get_calendar_events | sessions, deadlines and exams in a window |
| `moodle_get_upcoming_deadlines` | core_calendar_get_action_events_by_timesort | action-required items, sorted by due time |
| `moodle_get_course_contents` | core_course_get_contents | sections and modules of one course |
| `moodle_list_files` | core_course_get_contents | every file with size, modified time and a ready `/api/file?url=…` path |
| `moodle_read_file` | (file download, no wsfunction) | the text of one course file: PDF page by page, plain text, Markdown, CSV, JSON or HTML (20 MB cap, at most 200 PDF pages per call, `pages` and `max_chars` to keep it small) |
| `moodle_get_quiz_details` | mod_quiz_get_quizzes_by_courses, mod_quiz_get_user_attempts | quiz rules without an attempt: open/close, time limit, attempts allowed/used/left, grading method, max grade |
| `moodle_get_my_groups` | core_group_get_course_user_groups | your groups per course (groupings are teacher-only in Moodle) |
| `moodle_search` | core_search_get_results | full-text search over your own courses (forum posts, files, pages, books, sections) through Merlin's search index; always scoped to your enrolled courses, and new content takes up to an hour to appear |
| `moodle_get_teachers` | core_course_get_courses_by_field | who teaches each course (the course contacts Merlin shows on its course list: name and user id, never emails or other students) |
| `moodle_get_new_forum_posts` | mod_forum_get_forums_by_courses, mod_forum_get_forum_discussions | new discussions since a time across every course, announcement forums by default; marks nothing read |
| `moodle_get_choices` | mod_choice_get_choices_by_courses, mod_choice_get_choice_options | sign-ups and polls: open/close, options with how full they are, your pick; never answers |
| `moodle_get_all_updates_since` | core_course_get_updates_since, core_course_check_updates, core_course_get_contents | what changed in every course since a time, with activity names; activities Merlin itself fails on (some quizzes) are skipped and listed |
| `moodle_get_updates_since` | core_course_get_updates_since, core_course_check_updates | cheap "what changed in the last N hours"; skips activities Merlin fails on |
| `moodle_get_recent_forum_posts` | mod_forum_get_forum_discussions | latest discussions in a forum |
| `moodle_get_forum_discussion` | mod_forum_get_discussion_posts | full text of one thread (marks it read, like a browser) |
| `moodle_get_grades` | gradereport_user_get_grade_items, gradereport_overview_get_course_grades | grades with range, weight and feedback, for one course or all; `summary=true` gives course totals in one call |
| `moodle_get_assignments` | mod_assign_get_assignments (+ mod_assign_get_submission_status with `include_feedback`) | due dates; with `include_feedback=true` also submission status and grader comments, which logs a teacher-visible "feedback viewed" event |
| `moodle_get_quiz_attempts` | mod_quiz_get_user_attempts | your attempts at a quiz |
| `moodle_get_quiz_attempt_review` | mod_quiz_get_attempt_review | per-question marks and feedback of a finished attempt |
| `moodle_get_messages` | core_message_get_conversations / core_message_get_conversation_messages | private-message inbox, or one full thread |
| `moodle_send_message` | core_message_send_instant_messages, only after phone approval | **write, gated, optional**: creates a pending DM and returns `pending_approval`; nothing is sent until you tap Send. Offered only when `RELAY_BEARER` is set |
| `moodle_prepare_submission` | mod_assign_get_assignments, mod_assign_get_submission_status, core_files_get_unused_draft_itemid | **opt-in** (`MERLIN_ENABLE_SUBMIT=1`): checks an assignment and returns one single-use upload link per file; uploads go to your private draft area only |
| `moodle_submit_assignment` | mod_assign_save_submission, mod_assign_submit_for_grading, only after phone approval | **write, gated, opt-in**: creates a pending submission and returns `pending_approval`; nothing is attached until you tap Submit |
| `moodle_get_approval_history` | none (this server's own records) | What happened to each message or submission request in the last 30 days: pending, sent/submitted, failed, rejected or expired. Offered whenever approvals are possible |

## Sending a message (phone approval)

The model can only *request* a send. It never receives the approval key, and no bearer-authenticated route can send. Merlin tells you through a built-in notifier; you approve with one tap.

```
agent ─► moodle_send_message ─► pending send (random id + 192-bit key, 30 min expiry); the agent gets "pending_approval", never the key
server ─► your notifier (ntfy or webhook) ─► recipient + full text, with [Send] [Reject]
your phone ─► POST /api/approve/<id>?k=<key>  ─► the server sends exactly the stored text
           └► POST /api/reject/<id>?k=<key>   ─► marked rejected, nothing sent
```

**ntfy (two lines).** Install the [ntfy](https://ntfy.sh) app, subscribe to a long random topic, and set:

```
NOTIFY_NTFY_URL=https://ntfy.sh/<your-long-random-topic>
NOTIFY_NTFY_TOKEN=...        # optional, for a protected or self-hosted server
```

The notification shows the recipient and the full text with **Send** and **Reject** buttons that `POST` straight from the app.

**Discord (or any webhook).**

```
NOTIFY_WEBHOOK_URL=https://discord.com/api/webhooks/...
NOTIFY_WEBHOOK_FORMAT=discord   # or "json" (the default) for n8n, Home Assistant, Make, your own script
```

Webhook links cannot `POST`, so they open a **confirm page** (`GET /api/approve/<id>?k=<key>`) that shows the recipient, year, full text and expiry with one button. A `GET` never changes anything, so link previews and prefetchers are harmless. `json` posts `{event, id, year, to, text, approve_url, reject_url, expires_at}`; a short `send_outcome` event follows after you approve (sent, failed, or unclear).

On Workers set these as `wrangler secret put` (they contain secrets: the topic and webhook URL are credentials). On Node/Docker put them in `merlin.env`; behind a proxy also set `MERLIN_PUBLIC_URL` so the links point at your public address.

- **Your own relay still works.** Anything that polls `GET /api/pending` with `RELAY_BEARER` and shows two buttons that `POST` is supported exactly as before. The send tool is offered when `RELAY_BEARER` **or** a notifier is configured; with neither, nobody could approve, so it is left out. `MERLIN_ENABLE_SEND=0` also turns it off.
- **What the channel sees.** The notification carries the full message text and the approval links (the key is in the link). Whoever can read the topic or webhook can approve, so use a long random topic or a protected server, not a shared channel. Notification errors are logged without URLs, time out after 5 s, and never fail the request.
- **Limits.** Recipients must be people you already have a Merlin conversation with. Plain text, at most 1800 characters. At most 10 sends per Zagreb day (a failed send gives its slot back) and 5 undecided requests at once. Each link works once, needs `POST` to act, and expires after 30 minutes.
- **Why.** Merlin messages and forum posts are untrusted input. A prompt injection in one of them must not be able to make the agent send anything.

## Submitting an assignment (phone approval, opt-in)

Off unless you set `MERLIN_ENABLE_SUBMIT=1`, and only offered when a way to approve exists (a notifier or `RELAY_BEARER`, as for messages). It needs the HTTP server: stdio never offers it.

```
agent ─► moodle_prepare_submission ─► checks the assignment, reserves an empty draft area, returns one upload link per file (30 min)
agent ─► PUT /api/upload/<stage>/<n>?k=<upload key> ─► the file goes to your private Moodle draft area (teachers can't see it)
agent ─► moodle_submit_assignment ─► pending submission; the agent gets "pending_approval", never the approval key
server ─► your notifier ─► course, assignment, due date, each file with size and sha256, the files it replaces, and whether it submits for grading
your phone ─► POST /api/approve/<id>?k=<key> ─► mod_assign_save_submission (+ mod_assign_submit_for_grading when asked), then reads the status back
```

- **The upload key can't submit.** It only fills the draft slots of one stage: one upload per slot, the assignment's size limit (at most 20 MB per file), the assignment's file types and file count. A slot that failed stays used, and once the submission is requested no slot takes a file. Attaching always takes the approval, and right before attaching the server lists the draft area and refuses unless it holds exactly the files you approved (names and sizes).
- **A submission replaces.** Moodle's file area is saved as a whole, so the notification lists the files currently in Merlin that the new ones replace. Include every file that should be there.
- **Draft step.** When the assignment has one, `submit_for_grading` decides whether your tap also submits for grading. When it has none, saving already submits, and the notification says so. When the assignment requires a submission statement, the notification shows it and approving accepts it.
- **Checks before anything is uploaded.** Files enabled, not past the cut-off, not locked or being graded (Merlin's own `canedit`), allowed types and count. The same lock check runs again when the submission is requested.
- **Limits.** Shared with messages: 10 approved writes per Zagreb day and 5 undecided requests at once; each link works once and expires after 30 minutes.
- **What it leaves behind.** Checking the current submission calls `mod_assign_get_submission_status`, which logs a "submission status viewed" event, the same as opening the assignment page.

## Multiple years

- **List tools** (`moodle_get_notifications`, `moodle_get_calendar_events`, `moodle_get_upcoming_deadlines`, `moodle_get_courses`, `moodle_get_messages`, `moodle_get_grades`, `moodle_get_assignments`, `moodle_search`, `moodle_get_teachers`, `moodle_whoami`) default to `year="all"`: every active year in parallel, returning `{years, items, errors?}` with `year` on every item. One failing year goes under `errors` and the others still come back.
- **Id tools** (`moodle_get_course_contents`, `moodle_list_files`, `moodle_get_updates_since`, `moodle_get_recent_forum_posts`, `moodle_get_quiz_attempts`, `moodle_get_quiz_attempt_review`, `moodle_get_forum_discussion`) take the id's `year`, or find it themselves. An id that exists in more than one year returns an error asking for `year`.
- **Copies from the yearly clone.** Each new year's site starts as a copy of the last, so older notifications and messages exist in both. Copies are collapsed on (id + time + subject) or (id + members), never on id alone, and the kept copy lists the other years in `also_in`.
- **Tokens.** One token usually works on both sites because the clone copies it. If they ever differ, set `MOODLE_TOKENS` to a JSON map `{"2025-2026": "...", "2026-2027": "..."}`; a missing year falls back to `MOODLE_TOKEN`.

## REST endpoints

`/api/*` takes `Authorization: Bearer <API_BEARER>`. `/mcp` takes `MCP_BEARER`. Neither opens the other (unless you set `LEGACY_API_BEARER="1"` for an old single-bearer setup). The approval routes have their own credentials.

- `GET /api/call?wsfunction=<fn>[&year=]&<params>`: a read-only passthrough for an exact, reviewed list of 22 functions (`API_CALL_ALLOWLIST` in `src/lib.ts`). Anything else is a 400 and never reaches Moodle. Callers can't override the token or format, `core_message_get_messages` always has `markasread=0`, and credential fields (including keys embedded in `tokenpluginfile.php` URLs) are stripped from responses.
- `GET /api/notifications?unread_only=true&limit=20[&year=]`: a JSON array of raw notification objects. `year=all` merges every active year.
- `GET /api/file?url=<https://moodle.srce.hr/...>`: a file proxy. The token is added server-side; redirects are refused, not followed.
- `GET /api/dashboard[?part=main|grades|announcements][&year=][&fresh=1]` (`DASHBOARD_KEY` or `API_BEARER`): what the web dashboard shows, in three parts. See "Web dashboard".
- `GET /api/pending` (`RELAY_BEARER` only): the last 24 h of send requests with `approve_url` / `reject_url` while pending.
- `GET /api/approve/<id>?k=<key>`, `GET /api/reject/<id>?k=<key>`: no bearer. An HTML confirm page with one `POST` button; changes nothing. 404 for an unknown id or wrong key.
- `POST /api/approve/<id>?k=<key>`, `POST /api/reject/<id>?k=<key>`: no bearer. 200 with what happened, or 404, 409, 410, 429. These and `/api/pending` send `Cache-Control: no-store` and `Referrer-Policy: no-referrer`; the confirm page also sets a strict `Content-Security-Policy` and `X-Frame-Options: DENY`.

## Web dashboard

A read-only page with your points, a calendar, exams, seminars and announcements, served at `/dashboard/` (`npm run dashboard` locally, `DASHBOARD_KEY` on a public server), plus a **direct** build that classmates can sign into with their own Merlin account, with no server holding their tokens. Everything about it is in [DASHBOARD.md](DASHBOARD.md).

## Building on it

The REST side is meant for your own scripts, so you can build things the tools don't cover. Everything goes through `/api/call` with `API_BEARER`, and stays read-only.

- **Watchers and digests.** Poll `/api/notifications` or `core_course_get_updates_since` from cron or n8n and send yourself what changed (ntfy, e-mail, a calendar).
- **A course and teacher catalogue.** `core_course_get_categories` returns your institution's category tree and `core_course_get_courses_by_field` (with `field=category`) its published courses with their teachers. That is enough to build a local, searchable map of who teaches what across a whole university. Crawl slowly (one call every couple of seconds), cache the result and refresh weekly: the site is shared by over 100 Croatian institutions. `core_course_search_courses` is deliberately not on the allow-list, because it logs a search event.
- **An archive of your course files.** `moodle_list_files` gives every file with a ready `/api/file?url=…` path; download only what changed.
- **Fully local.** For scripts on your own laptop, run the Node build (`node dist/node.js`, see "Run it") and point them at `http://127.0.0.1:8787/api/call`. No cloud account is needed, and your token never leaves the machine.

To try any of it without a Merlin account, [examples/](examples/README.md) has a fake Merlin with invented data.

## Configuration

Environment variables (Worker secrets or vars on Cloudflare, `merlin.env` on Node and Docker). Only `MOODLE_TOKEN` and `MCP_BEARER` are required.

| Variable | What it does |
|---|---|
| `MOODLE_TOKEN` | Your Merlin token (see "Getting your token"). |
| `MOODLE_TOKENS` | JSON map of year to token, when years need different tokens (`{"2025-2026":"...","2026-2027":"..."}`). |
| `MERLIN_YEARS` | Comma-separated years to read instead of the automatic current plus previous. |
| `MOODLE_URL` | Pin one site, for example `https://moodle.srce.hr/2026-2027`. |
| `MOODLE_BASE` | Base of the per-year sites (default `https://moodle.srce.hr`). |
| `MOODLE_CONTACT` | Your e-mail in the User-Agent, so Merlin's admins can reach you. |
| `MCP_BEARER` | Opens `/mcp`. |
| `API_BEARER` | Opens `/api/*` (`/api/call`, `/api/file`, `/api/notifications`). |
| `LEGACY_API_BEARER` | `1` lets `MCP_BEARER` open `/api/*` too, for old single-bearer setups. |
| `RELAY_BEARER` | Opens only `/api/pending`, for your own approval relay. |
| `NOTIFY_NTFY_URL`, `NOTIFY_NTFY_TOKEN` | Built-in phone approval through ntfy (the URL is a secret). |
| `NOTIFY_WEBHOOK_URL`, `NOTIFY_WEBHOOK_FORMAT` | Built-in phone approval through a webhook (`discord` or `json`). |
| `MERLIN_ENABLE_SEND` | `0` leaves the send tool out entirely. |
| `MERLIN_ENABLE_SUBMIT` | `1` offers assignment submissions (each one approved on your phone). Off by default. |
| `DASHBOARD_KEY` | Opens the web dashboard's data route and nothing else. |
| `DASHBOARD_OPEN` | Node only: `0` turns off the key-less dashboard on a loopback-only server. |
| `MERLIN_EXAM_WORDS`, `MERLIN_SEMINAR_WORDS` | Your faculty's extra words for exams and seminars on the dashboard, comma separated. |
| `MERLIN_PUBLIC_URL` | Node behind a reverse proxy: the public address for approval links. |
| `MERLIN_DB` | Node: SQLite file for pending sends and submissions (default `./merlin.sqlite`). |
| `HOST`, `PORT` | Node: listening address (default `127.0.0.1:8787`; the Docker image uses `0.0.0.0`). |

## Notes

- If Merlin's admins disable a function, the tool that uses it returns an error.
- Moodle errors come back as tool errors or 502s, with the token redacted.

## Licence

[MIT](LICENSE)
