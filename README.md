# Managely — Team Productivity Assistant

> A lightweight task and OKR tracker with a daily diary — built for engineering teams. Runs as a persistent server on rdev and is accessible to your whole team through Claude Code via the `/pax` slash command.

<!-- GIF placeholder: replace with actual screen recording -->
<!-- ![Managely UI](public/demo.gif) -->

---

## Live Instance

| | |
|---|---|
| **Server** | `viagniho-ld1.linkedin.biz` |
| **Port** | `3737` |
| **Browser UI** | `http://localhost:3737` (via SSH tunnel) |
| **SSH Tunnel** | `ssh -L 3737:localhost:3737 viagniho@viagniho-ld1 -N` |

The server runs persistently in a tmux session on `viagniho-ld1`. Team members access it by setting up the SSH tunnel locally — no VPN or special setup beyond that.

---

## What is this?

Managely is a team productivity tool for tracking tasks, OKRs, and daily notes — all in one place. It runs as an Express server backed by SQLite on rdev, and exposes a clean browser UI alongside a REST API.

The real power comes from `/pax` — a Claude Code slash command that lets anyone on the team query and update the task board using natural language, directly from their terminal. No need to open a browser or remember task IDs.

---

## Features

### Board
A filterable task table showing all OKRs and Requests across the team.

- Display all tasks grouped by Assignee, or flat (ungrouped)
- Filter by task type — OKRs or Requests
- Filter by Assignee via chip selectors
- Filter by Priority (P0 / P1 / P2)
- Search tasks by keyword across title
- Toggle to show active tasks only, or all including completed/deprioritized
- Top-level summary bar showing task counts by status: Total, Not Started, On Track, Blocked, Overdue, Done
- Sortable columns: ID, Title, Requestor, Area, Priority, Status, Due Date, ETA, Last Updated
- Per-row health indicator (color-coded): Overdue, Blocked, On Track, Done
- Click any row to open a full task detail panel with update history and weekly summaries

### Gantt
A scrollable timeline view showing task bars plotted against calendar dates.

- Visualize all tasks with `start_date` and `due_date` as horizontal bars
- Group by Engineer (swimlane per assignee) or by Project (swimlane per area)
- Navigate forward/backward through time with prev/next controls
- Jump to today with a single click
- Today-line indicator overlaid on the timeline
- Month boundary markers for quick orientation
- Toggle to show or hide completed tasks
- Hover any bar to see task details in a pop-up card
- Resizable sticky left panel (Pillar, Initiative, Status, Assignees columns)

### Tracker
A weekly status grid for tracking OKR progress across the team — built for 1:1s and staff meetings.

- One row per OKR, grouped by area/pillar
- Weekly columns (current week leftmost) showing the summary note for each task
- Click any cell to open an inline editor: set status and write a weekly update note
- Current week column highlighted for quick focus
- Active tasks, Completed (100% Ramped), and Deprioritized tasks separated into distinct sections
- Resizable column widths that persist across re-renders
- Click a task title to open the full detail modal

### Diary
A sticky-note style daily planner with a manuscript-paper background.

- Navigate day-by-day with prev/next controls, or jump back to today
- Notes are bucketed into three sections: **Active & Due**, **Overdue**, and **Done**
- Each note supports: title, description, priority (`low`, `medium`, `urgent`), due date, and an optional reminder datetime
- Click a note to expand it in a zoom overlay for easy reading
- Mark notes as done with a single toggle
- Undone notes from past days are automatically rolled forward to today on each visit
- Manual "Move pending to today" button for notes you want to explicitly carry forward
- Add new notes via a modal form

### `/pax` — Claude Code slash command
An AI assistant embedded in Claude Code that talks to the Managely API. Ask it anything about your tasks in plain English — it resolves task names with fuzzy matching, can create or update tasks, post weekly summaries, and pull in Jira and Slack context when a task has `jira_link` or `slack_channel` set.

---

## Using `/pax`

### Prerequisites

- You have access to the rdev machine where Managely is running, via SSH.
- Claude Code (`claude`) is installed.

### Step 1 — Install the `/pax` skill (one-time, per machine)

Clone the repo and run the setup script:

```bash
git clone https://github.com/viagniho_LinkedIn/Managely.git ~/Managely
cd ~/Managely && git pull
bash ~/Managely/setup-pax.sh
```

This copies `.claude/commands/pax.md` into `~/.claude/commands/pax.md`. You only need to do this once per machine.

### Step 2 — Start the SSH tunnel (every session)

Open a terminal and keep this running in the background:

```bash
ssh -L 3737:localhost:3737 viagniho@viagniho-ld1 -N
```

This tunnels `localhost:3737` on your machine to port `3737` on the rdev machine where the server lives. Keep this terminal open for as long as you need `/pax` or the browser UI.

> If you close the tunnel, `/pax` will tell you:
> **"Cannot reach the server. Make sure your SSH tunnel is running."**

### Step 3 — Use `/pax` from Claude Code

Open Claude Code from any directory:

```bash
claude
```

Then invoke `/pax` with a natural-language query:

```
/pax what is Alice working on?
/pax list all blocked tasks
/pax what's the latest update on the dashboard migration?
/pax create a P1 request: "Infra access setup" assigned to Bob
/pax mark the API design task as Blocked
/pax post weekly update for the migration task: "Code complete, pending rollout approval"
/pax what do I have in my diary for today?
/pax add a diary note: "Sync with PM about Q3 roadmap" for tomorrow, urgent
```

### Browser UI

With the SSH tunnel running, the full web UI is also available at:

```
http://localhost:3737
```

---

## `/pax` Command Reference

`/pax` understands natural language — you don't need to memorize syntax. The examples below show common patterns.

### Task Queries

| What you want | Example |
|---|---|
| See what someone is working on | `/pax what is Alice working on?` |
| List tasks by status | `/pax list all blocked tasks` |
| Latest update on a task | `/pax what's the latest on the dashboard migration?` |
| Full update history | `/pax show all updates for the infra task` |
| Find tasks by area | `/pax show all Platform tasks` |

> `/pax` always calls `GET /api/tasks` first to resolve task names via fuzzy matching before taking any action. "OH migration", "OpenHouse effort", and "the migration task" can all resolve to the same task.

### Creating Tasks

```
/pax create a request: "Dashboard performance investigation" assigned to Alice, P0
/pax create an OKR: "Q3 Reliability" for Bob, due 2025-09-30
```

Defaults when not specified: `priority=P1`, `status=Not Started`, `task_type=Request`.

### Updating Tasks

```
/pax mark the filter task as Blocked
/pax update the API design task ETA to 2025-06-15
/pax reassign the onboarding task to Alice
/pax change priority of the infra task to P0
```

### Weekly Summaries

```
/pax post this week's summaries
/pax post weekly update for the migration task: "Completed code review, pending staging deploy"
/pax post weekly for the reliability OKR with status On Track: "On schedule, 80% done"
```

Weekly summaries snap to the nearest Thursday. Posting a summary with a `status` field also updates the task's status. When posting all summaries at once, `/pax` will compose each from that week's updates automatically.

### Audit Log Updates

```
/pax add an update to the infra task: "Sync'd with PM, scope locked"
/pax completed team ramp for the role filter task
```

When you post an update, `/pax` will also post a comment to the linked Jira ticket (if set) and suggest a status change if the language implies one.

### Diary

```
/pax what notes do I have for today?
/pax add a diary note: "Prep for sprint review" for Friday, urgent
/pax mark today's "Prep for sprint review" note as done
```

### Task Field Reference

| Field | Values / Notes |
|---|---|
| `id` | Auto-assigned: `OKR-001` for OKRs, `REQ-001` for Requests |
| `task_type` | `OKR` or `Request` (default: `Request`) |
| `status` | See status list below |
| `priority` | `P0`, `P1`, `P2` |
| `area` | Free text (e.g. `"Infra"`, `"Platform"`) |
| `start_date` / `eta` / `due_date` | `YYYY-MM-DD`. `due_date` = stakeholder deadline; `eta` = engineer estimate |
| `assignees` | Array of `{ ldap }` objects — first entry is primary |
| `jira_link` | If set, `/pax` will post comments to Jira on updates and pull live status when summarizing |
| `slack_channel` | If set, `/pax` will pull recent Slack activity when summarizing |

**OKR statuses:** `Not Started`, `On Track`, `Started Slight Delay`, `Started Significant Delay`, `Blocked`, `Delayed`, `Ramping`, `Code Complete`, `Team Ramped`, `Company Ramped`, `100% Ramped`, `Deprioritized`, `Unfunded`

**Request statuses:** `Not Started`, `On Track`, `Started Slight Delay`, `Started Significant Delay`, `Blocked`, `Delayed`, `Deprioritized`, `Unfunded`, `Done`

> **Auto-behavior:** Removing all assignees from a task automatically sets its status to `Unfunded` (unless it's `Deprioritized`).

### Diary Field Reference

| Field | Values / Notes |
|---|---|
| `id` | Auto-assigned (`dn-xxx`) |
| `diary_date` | `YYYY-MM-DD` |
| `title` | Required |
| `priority` | `low`, `medium` (default), `urgent` |
| `description` | Optional longer body |
| `reminder` | Optional ISO datetime |
| `due_date` | Optional deadline |
| `done` | `0` or `1` |

---

## Development

### Directory Structure

```
Managely/
├── server.js              — Express API + SQLite schema + Pengu AI chat loop
├── package.json           — Node dependencies (Express, better-sqlite3, Anthropic SDK)
├── setup-pax.sh           — Script for teammates to install the /pax skill
├── seed.js                — Optional: seed the DB with sample tasks
├── public/
│   └── index.html         — Single-page UI: Board, Gantt, Tracker, Diary tabs
├── db/
│   └── tasks.db           — SQLite database (gitignored — lives on the server only)
├── backup/                — Auto-saved JSON exports from GET /api/backup
└── .claude/
    └── commands/
        └── pax.md         — The /pax slash command skill (teammates install this)
```

### Running Locally for Development

Clone the repo and install dependencies:

```bash
git clone https://github.com/viagniho_LinkedIn/Managely.git
cd Managely
npm install
```

Start the dev server (auto-restarts on file changes):

```bash
npm run dev
# → http://localhost:3000
```

Or start without nodemon:

```bash
npm start
```

The server auto-creates `db/tasks.db` and `backup/` on first run. The SQLite schema is applied idempotently in `server.js` — no separate migration step needed.

### Deploying / Running on rdev (`viagniho-ld1`)

**One-time setup:**

```bash
git clone https://github.com/viagniho_LinkedIn/Managely.git ~/Managely
cd ~/Managely && npm install
mkdir -p ~/Managely/db
```

**Start the server in a persistent tmux session:**

```bash
tmux new-session -d -s managely \
  'PORT=3737 DB_PATH=/home/viagniho/Managely/db/tasks.db node server.js'
```

**Verify it's running:**

```bash
tmux ls
curl -s http://localhost:3737/api/tasks | head -c 200
```

**Stop the server:**

```bash
tmux kill-session -t managely
```

**Deploy an update:**

```bash
cd ~/Managely && git pull
tmux kill-session -t managely
tmux new-session -d -s managely \
  'PORT=3737 DB_PATH=/home/viagniho/Managely/db/tasks.db node server.js'
```

### Environment Variables

| Variable | Default | Description |
|---|---|---|
| `PORT` | `3000` | Port the server listens on |
| `DB_PATH` | `./db/tasks.db` | Path to the SQLite database file |
| `BACKUP_PATH` | `./backup` | Directory for JSON backup exports |
| `ANTHROPIC_API_KEY` | — | Required for the Pengu AI chat feature |
| `CLAUDE_MODEL` | `claude-sonnet-4-6` | Claude model used by Pengu |

### API Reference

All endpoints are JSON. Base URL when using the SSH tunnel: `http://localhost:3737`.

#### Tasks

| Method | Endpoint | Description |
|---|---|---|
| `GET` | `/api/tasks` | List all tasks with assignees, updates, and weekly summaries |
| `GET` | `/api/tasks/:id` | Get a single task with full audit history |
| `POST` | `/api/tasks` | Create a task. Required: `title`, `requestor` |
| `PUT` | `/api/tasks/:id` | Update any task fields |
| `DELETE` | `/api/tasks/:id` | Delete a task (cascades to assignees, updates, summaries) |
| `PUT` | `/api/tasks/:id/assignees/:ldap` | Patch `start_date`/`end_date` for a single assignee |
| `POST` | `/api/tasks/:id/updates` | Append an audit log entry. Required: `note` |
| `PUT` | `/api/tasks/:id/weekly-summary` | Upsert a weekly summary. Required: `week_start`, `note`. The `week_start` date is snapped forward to the nearest Thursday. |

**Nuances:**
- `GET /api/tasks` returns every task in one call with denormalized `updates[]` and `weekly_summaries[]` — use this for list/filter operations to avoid N+1 requests.
- `GET /api/tasks/:id` returns the same shape but is the right call when you need the full update history for a single task.
- `PUT /api/tasks/:id/weekly-summary` with a `status` field will also update the task's top-level status automatically.
- Removing all assignees via `PUT /api/tasks/:id` (passing `assignees: []`) automatically sets the task status to `Unfunded`, unless the current status is `Deprioritized`.
- `task_type` determines the ID prefix: `OKR` → `OKR-xxx`, `Request` → `REQ-xxx`. Once created, the ID prefix does not change even if `task_type` is updated.

#### Diary

| Method | Endpoint | Description |
|---|---|---|
| `GET` | `/api/diary?date=YYYY-MM-DD` | Get all diary notes for a specific date |
| `POST` | `/api/diary` | Create a diary note. Required: `title`, `diary_date` |
| `PUT` | `/api/diary/:id` | Update a diary note (any field) |
| `DELETE` | `/api/diary/:id` | Delete a diary note |
| `POST` | `/api/diary/move-pending` | Move undone notes from `from_date` to `to_date` |
| `POST` | `/api/diary/auto-move-past` | Move all undone notes from any past date to `to_date` |

**Nuances:**
- `auto-move-past` is called automatically by the browser UI on every Diary tab load — undone notes from previous days are rolled forward to today without user action.
- `priority` values are strictly `low`, `medium`, or `urgent` — invalid values silently fall back to `medium`.

#### Utility

| Method | Endpoint | Description |
|---|---|---|
| `GET` | `/api/team` | List all known team members with ldap and display name |
| `GET` | `/api/backup` | Download a full JSON export of all tasks and updates. Also saves a dated copy to `backup/` |

#### Pengu AI Chat

| Method | Endpoint | Description |
|---|---|---|
| `POST` | `/api/pengu/chat` | Send a message to the Pengu AI assistant. Body: `{ message, history[] }`. Returns `{ reply, actions[], mutated }` |

**Nuances:**
- Requires `ANTHROPIC_API_KEY` to be set on the server.
- Runs a multi-turn agentic loop (up to 10 turns) using Claude tool use — Pengu calls internal tools (`list_tasks`, `get_task`, `create_task`, `update_task`, `post_weekly_update`, `add_update`) to fulfill requests.
- `mutated: true` in the response indicates that at least one write tool succeeded — the UI uses this to trigger a data refresh.
- The `history` array passes prior conversation turns so Pengu maintains context across messages.

### Team Configuration

Team members are defined in the `TEAM` and `TEAM_DISPLAY` constants in `server.js`, and mirrored in `.claude/commands/pax.md`. To add or remove a team member, update both and re-deploy.

---

## Backup & Recovery

A full JSON backup can be exported at any time:

```bash
curl -s http://localhost:3737/api/backup -o backup.json
```

Or via the browser UI using the Export button in the top-right. Backups are also auto-saved to the `backup/` directory on the server on every export.
