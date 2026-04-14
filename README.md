# Managely — Team Productivity Assistant

> A lightweight task and OKR tracker — built for engineering teams. Runs as a persistent server on rdev and is accessible to your whole team through Claude Code via the `/pax:chat` slash command.

<!-- GIF placeholder: replace with actual screen recording -->
<!-- ![Managely UI](public/demo.gif) -->

---

## Live Instance

| | |
|---|---|
| **Server** | `viagniho-ld1.linkedin.biz` |
| **Port** | `3737` |
| **Browser UI** | `http://viagniho-ld1.linkedin.biz:3737` |

The server runs persistently in a tmux session on `viagniho-ld1`. Team members access it directly — no SSH tunnel or VPN needed.

---

## What is this?

Managely is a team productivity tool for tracking tasks, OKRs, and daily notes — all in one place. It runs as an Express server backed by SQLite on rdev, and exposes a clean browser UI alongside a REST API.

The real power comes from `/pax:chat` — a Claude Code slash command that lets anyone on the team query and update the task board using natural language, directly from their terminal. No need to open a browser or remember task IDs.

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

### `/pax:chat` — Claude Code slash command
An AI assistant embedded in Claude Code that talks to the Managely API. Ask it anything about your tasks in plain English — it resolves task names with fuzzy matching, can create or update tasks, post weekly summaries, and pull in Jira and Slack context when a task has `jira_link` or `slack_channel` set. Use `/pax:summarize-tracker` to auto-generate weekly summaries for all active OKRs.

---

## Using `/pax:chat`

### Prerequisites

- You can reach `viagniho-ld1.linkedin.biz` on the corp network.
- Claude Code (`claude`) is installed.

### Step 1 — Install the Pax plugin (one-time, per machine)

Add the `linkedin-plugin-sandbox` marketplace and install the plugin:

```bash
# In Claude Code, run:
/plugin marketplace add linkedin-multiproduct/linkedin-plugin-sandbox
claude plugin install pax@linkedin-plugin-sandbox
/reload-plugins
```

> **Workaround:** If the marketplace add fails, clone the repo manually and then register it:
> ```bash
> rm -rf ~/.claude/plugins/marketplaces/linkedin-multiproduct-linkedin-plugin-sandbox
> git clone git@github.com:linkedin-multiproduct/linkedin-plugin-sandbox.git \
>   ~/.claude/plugins/marketplaces/linkedin-multiproduct-linkedin-plugin-sandbox
> claude plugin marketplace add linkedin-multiproduct/linkedin-plugin-sandbox
> claude plugin install pax@linkedin-plugin-sandbox
> /reload-plugins
> ```

### Step 2 — Use `/pax:chat` from Claude Code

Open Claude Code from any directory:

```bash
claude
```

Then invoke `/pax:chat` with a natural-language query:

```
/pax:chat what is Alice working on?
/pax:chat list all blocked tasks
/pax:chat what's the latest update on the dashboard migration?
/pax:chat create a P1 request: "Infra access setup" assigned to Bob
/pax:chat mark the API design task as Blocked
/pax:chat post weekly update for the migration task: "Code complete, pending rollout approval"
```

To auto-generate weekly tracker summaries for all active OKRs:

```
/pax:summarize-tracker
```

### Browser UI

The full web UI is available at:

```
http://viagniho-ld1.linkedin.biz:3737
```

---

## `/pax:chat` Command Reference

`/pax:chat` understands natural language — you don't need to memorize syntax. The examples below show common patterns.

### Task Queries

| What you want | Example |
|---|---|
| See what someone is working on | `/pax:chat what is Alice working on?` |
| List tasks by status | `/pax:chat list all blocked tasks` |
| Latest update on a task | `/pax:chat what's the latest on the dashboard migration?` |
| Full update history | `/pax:chat show all updates for the infra task` |
| Find tasks by area | `/pax:chat show all Platform tasks` |

> `/pax:chat` always calls `GET /api/tasks` first to resolve task names via fuzzy matching before taking any action. "OH migration", "OpenHouse effort", and "the migration task" can all resolve to the same task.

### Creating Tasks

```
/pax:chat create a request: "Dashboard performance investigation" assigned to Alice, P0
/pax:chat create an OKR: "Q3 Reliability" for Bob, due 2025-09-30
```

Defaults when not specified: `priority=P1`, `status=Not Started`, `task_type=Request`.

### Updating Tasks

```
/pax:chat mark the filter task as Blocked
/pax:chat update the API design task ETA to 2025-06-15
/pax:chat reassign the onboarding task to Alice
/pax:chat change priority of the infra task to P0
```

### Weekly Summaries

```
/pax:summarize-tracker
/pax:chat post weekly update for the migration task: "Completed code review, pending staging deploy"
/pax:chat post weekly for the reliability OKR with status On Track: "On schedule, 80% done"
```

Weekly summaries snap to the nearest Thursday. Posting a summary with a `status` field also updates the task's status. Use `/pax:summarize-tracker` to auto-generate summaries for all active OKRs at once.

### Audit Log Updates

```
/pax:chat add an update to the infra task: "Sync'd with PM, scope locked"
/pax:chat completed team ramp for the role filter task
```

When you post an update, `/pax:chat` will also post a comment to the linked Jira ticket (if set) and suggest a status change if the language implies one.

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
| `jira_link` | If set, `/pax:chat` will post comments to Jira on updates and pull live status when summarizing |
| `slack_channel` | If set, `/pax:chat` will pull recent Slack activity when summarizing |

**OKR statuses:** `Not Started`, `On Track`, `Started Slight Delay`, `Started Significant Delay`, `Blocked`, `Delayed`, `Ramping`, `Code Complete`, `Team Ramped`, `Company Ramped`, `100% Ramped`, `Deprioritized`, `Unfunded`

**Request statuses:** `Not Started`, `On Track`, `Started Slight Delay`, `Started Significant Delay`, `Blocked`, `Delayed`, `Deprioritized`, `Unfunded`, `Done`

> **Auto-behavior:** Removing all assignees from a task automatically sets its status to `Unfunded` (unless it's `Deprioritized`).

---

## Development

### Directory Structure

```
Managely/
├── server.js              — Express API + SQLite schema
├── pengu.js               — DEPRECATED: Pengu AI Chat (see file for re-enable instructions)
├── package.json           — Node dependencies (Express, better-sqlite3)
├── seed.js                — Optional: seed the DB with sample tasks
├── public/
│   └── index.html         — Single-page UI: Board, Gantt, Tracker tabs
├── db/
│   └── tasks.db           — SQLite database (gitignored — lives on the server only)
└── backup/                — Auto-saved JSON exports from GET /api/backup
```

> **Note:** The `/pax:chat` and `/pax:summarize-tracker` Claude Code skills live in the [`linkedin-plugin-sandbox`](https://github.com/linkedin-multiproduct/linkedin-plugin-sandbox) repo under `crew-423/pax/`, not in this repo. See [Plugin vs App Architecture](#plugin-vs-app-architecture) below for why.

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
# → http://<your-hostname>:3737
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
curl -s http://viagniho-ld1.linkedin.biz:3737/api/tasks | head -c 200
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
| `PORT` | `3737` | Port the server listens on |
| `DB_PATH` | `./db/tasks.db` | Path to the SQLite database file |
| `BACKUP_PATH` | `./backup` | Directory for JSON backup exports |

### API Reference

All endpoints are JSON. Base URL: `http://viagniho-ld1.linkedin.biz:3737`.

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

#### Utility

| Method | Endpoint | Description |
|---|---|---|
| `GET` | `/api/team` | List all known team members with ldap and display name |
| `GET` | `/api/backup` | Download a full JSON export of all tasks and updates. Also saves a dated copy to `backup/` |


### Plugin vs App Architecture

Managely has two parts that live in separate repos:

| | **Managely** (this repo) | **Pax plugin** ([linkedin-plugin-sandbox](https://github.com/linkedin-multiproduct/linkedin-plugin-sandbox)/crew-423/pax) |
|---|---|---|
| **What** | Express server + SQLite DB + browser UI | Claude Code skills (`/pax:chat`, `/pax:summarize-tracker`) |
| **Runs where** | Persistently on `viagniho-ld1` rdev | Locally inside each user's Claude Code session |
| **Contains** | API endpoints, database schema, frontend HTML/JS | Skill markdown files that tell Claude how to call the API |

They are separated because:
- **Managely** is a shared server — one instance serves the whole team. Only the server admin needs to clone this repo.
- **The Pax plugin** is the Claude Code interface — team members install it via the plugin marketplace without needing to clone Managely or manage any files. Plugin updates are distributed automatically through `linkedin-plugin-sandbox`.

When updating skills, edit the plugin in `linkedin-plugin-sandbox` and bump the version in `crew-423/pax/.claude-plugin/plugin.json`. Team members pick up changes via `claude plugin update pax@linkedin-plugin-sandbox`.

### Team Configuration

Team members are defined in the `TEAM` and `TEAM_DISPLAY` constants in `server.js`, and mirrored in the Pax plugin skill files in `linkedin-plugin-sandbox`. To add or remove a team member, update both places and re-deploy/bump the plugin version.

---

## Backup & Recovery

A full JSON backup can be exported at any time:

```bash
curl -s http://viagniho-ld1.linkedin.biz:3737/api/backup -o backup.json
```

Or via the browser UI using the Export button in the top-right. Backups are also auto-saved to the `backup/` directory on the server on every export.
