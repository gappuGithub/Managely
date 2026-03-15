const express = require('express');
const Database = require('better-sqlite3');
const path = require('path');
const fs   = require('fs');

const BACKUP_DIR = process.env.BACKUP_PATH || path.join(__dirname, 'backup');

const app = express();
const PORT = process.env.PORT || 3000;
const DB_PATH = process.env.DB_PATH || path.join(__dirname, 'db', 'tasks.db');

fs.mkdirSync(path.dirname(DB_PATH), { recursive: true });
fs.mkdirSync(BACKUP_DIR, { recursive: true });

const db = new Database(DB_PATH);
db.pragma('journal_mode = WAL');
db.pragma('foreign_keys = ON');

// ── Schema ────────────────────────────────────────────────────────────────────
db.exec(`
  CREATE TABLE IF NOT EXISTS counters (
    name  TEXT PRIMARY KEY,
    value INTEGER NOT NULL DEFAULT 0
  );

  INSERT OR IGNORE INTO counters (name, value) VALUES ('task_id', 0);

  CREATE TABLE IF NOT EXISTS tasks (
    id           TEXT PRIMARY KEY,
    title        TEXT NOT NULL,
    requestor    TEXT NOT NULL,
    status       TEXT NOT NULL DEFAULT 'Open',
    priority     TEXT NOT NULL DEFAULT 'P1',
    eta          TEXT,
    due_date     TEXT,
    start_date   TEXT,
    area         TEXT,
    total_effort TEXT,
    created_at   TEXT NOT NULL,
    updated_at   TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS task_assignees (
    id         INTEGER PRIMARY KEY AUTOINCREMENT,
    task_id    TEXT NOT NULL,
    ldap       TEXT NOT NULL,
    start_date TEXT,
    end_date   TEXT,
    is_primary INTEGER NOT NULL DEFAULT 0,
    FOREIGN KEY (task_id) REFERENCES tasks(id) ON DELETE CASCADE,
    UNIQUE(task_id, ldap)
  );

  CREATE TABLE IF NOT EXISTS task_updates (
    id         INTEGER PRIMARY KEY AUTOINCREMENT,
    task_id    TEXT NOT NULL,
    note       TEXT NOT NULL,
    created_at TEXT NOT NULL,
    FOREIGN KEY (task_id) REFERENCES tasks(id) ON DELETE CASCADE
  );
`);

try { db.exec("ALTER TABLE tasks ADD COLUMN task_type TEXT NOT NULL DEFAULT 'OKR'"); } catch(e) {}
try { db.exec("ALTER TABLE tasks ADD COLUMN prd_link TEXT"); } catch(e) {}
try { db.exec("ALTER TABLE tasks ADD COLUMN jira_link TEXT"); } catch(e) {}
try { db.exec("ALTER TABLE tasks ADD COLUMN slack_channel TEXT"); } catch(e) {}
try { db.exec("ALTER TABLE tasks ADD COLUMN details TEXT"); } catch(e) {}
try { db.exec("INSERT OR IGNORE INTO counters (name, value) VALUES ('req_id', 0)"); } catch(e) {}

db.exec(`
  CREATE TABLE IF NOT EXISTS task_weekly_summaries (
    id          INTEGER PRIMARY KEY AUTOINCREMENT,
    task_id     TEXT NOT NULL,
    week_start  TEXT NOT NULL,
    note        TEXT NOT NULL,
    status      TEXT,
    updated_at  TEXT NOT NULL,
    FOREIGN KEY (task_id) REFERENCES tasks(id) ON DELETE CASCADE,
    UNIQUE(task_id, week_start)
  );
`);

db.exec(`
  CREATE TABLE IF NOT EXISTS diary_notes (
    id          TEXT PRIMARY KEY,
    diary_date  TEXT NOT NULL,
    title       TEXT NOT NULL,
    description TEXT,
    reminder    TEXT,
    done        INTEGER NOT NULL DEFAULT 0,
    created_at  TEXT NOT NULL
  );
`);

// ── Idempotent schema migrations ─────────────────────────────────────────────
try { db.exec('ALTER TABLE task_updates ADD COLUMN status TEXT'); } catch(e) {}
try { db.exec('ALTER TABLE task_updates ADD COLUMN is_auto INTEGER DEFAULT 0'); } catch(e) {}
try { db.exec("ALTER TABLE task_updates ADD COLUMN source TEXT DEFAULT 'web'"); } catch(e) {}
try { db.exec('ALTER TABLE task_updates ADD COLUMN author TEXT'); } catch(e) {}

// ── Status migration (old → new enum) ────────────────────────────────────────
const STATUS_MIGRATIONS = { 'Open': 'On Track', 'In Progress': 'On Track', 'Deferred': 'Deprioritized', 'Done': '100% Ramped', 'Complete': '100% Ramped' };
Object.entries(STATUS_MIGRATIONS).forEach(([old, next]) => {
  db.prepare('UPDATE tasks SET status = ? WHERE status = ?').run(next, old);
});

// ── Team constants ────────────────────────────────────────────────────────────
const TEAM = ['zhju','nwouters','yifang','vbhatt','sibhargava','djung','arawat','ronaraya','viagniho','oahmad','alma'];
const TEAM_DISPLAY = {
  zhju:       'Zicheng Ju',
  nwouters:   'Nils Wouters',
  yifang:     'Yiwei Fang',
  vbhatt:     'Varun Bhatt',
  sibhargava: 'Sid Bhargava',
  djung:      'Dahin Jung',
  arawat:     'Anurag Rawat',
  ronaraya:   'Rohan Narayan',
  viagniho:   'Vishal Agnihotri',
  oahmad:     'Osama Ahmad',
  alma:       'Alexander Ma',
};

const STATUSES = [
  'Not Started', 'On Track', 'Started Slight Delay', 'Started Significant Delay',
  'Deprioritized', 'Team Ramped', 'Company Ramped', 'Ramping', '100% Ramped',
  'Blocked', 'Code Complete', 'Delayed', 'Unfunded', 'Done',
];
const REQUEST_STATUSES = [
  'Not Started', 'On Track', 'Started Slight Delay', 'Started Significant Delay',
  'Blocked', 'Delayed', 'Deprioritized', 'Unfunded', 'Done',
];
const PRIORITIES = ['P0', 'P1', 'P2'];

app.use(express.json());
app.use(express.static(path.join(__dirname, 'public')));

// ── Helpers ───────────────────────────────────────────────────────────────────

function getNextId(type = 'OKR') {
  const [name, prefix] = type === 'Request' ? ['req_id', 'REQ'] : ['task_id', 'OKR'];
  db.prepare('UPDATE counters SET value = value + 1 WHERE name = ?').run(name);
  const { value } = db.prepare('SELECT value FROM counters WHERE name = ?').get(name);
  return `${prefix}-${String(value).padStart(3, '0')}`;
}

function getAssignees(taskId) {
  return db.prepare(
    'SELECT ldap, start_date, end_date, is_primary FROM task_assignees WHERE task_id = ? ORDER BY is_primary DESC, id ASC'
  ).all(taskId);
}

function hydrateTask(task) {
  const assignees  = getAssignees(task.id);
  const primary    = assignees.find(a => a.is_primary);
  const coAssignees = assignees.filter(a => !a.is_primary);
  return {
    ...task,
    assignees,
    // Backwards-compat computed fields for board table / hover card
    assignee:     primary ? primary.ldap : null,
    co_assignees: coAssignees.length ? coAssignees.map(a => a.ldap).join(', ') : null,
  };
}

function getTaskWithUpdates(id) {
  const task = db.prepare('SELECT * FROM tasks WHERE id = ?').get(id);
  if (!task) return null;
  const updates = db.prepare(
    'SELECT * FROM task_updates WHERE task_id = ? ORDER BY created_at ASC'
  ).all(id);
  const weekly_summaries = db.prepare(
    'SELECT * FROM task_weekly_summaries WHERE task_id = ? ORDER BY week_start DESC'
  ).all(id);
  return { ...hydrateTask(task), updates, weekly_summaries };
}

function setAssignees(taskId, assignees, fallbackStart, fallbackEnd) {
  db.prepare('DELETE FROM task_assignees WHERE task_id = ?').run(taskId);
  assignees.forEach((a, i) => {
    db.prepare(`
      INSERT INTO task_assignees (task_id, ldap, start_date, end_date, is_primary)
      VALUES (?, ?, ?, ?, ?)
    `).run(
      taskId,
      a.ldap,
      a.start_date || fallbackStart || null,
      a.end_date   || fallbackEnd   || null,
      i === 0 ? 1 : 0
    );
  });
}

function validate(body, fields) {
  for (const f of fields) {
    if (!body[f] || !String(body[f]).trim()) return `${f} is required`;
  }
  return null;
}

// ── Routes ────────────────────────────────────────────────────────────────────

// GET /api/team
app.get('/api/team', (req, res) => {
  res.json(TEAM.map(ldap => ({ ldap, name: TEAM_DISPLAY[ldap] || ldap })));
});

// GET /api/tasks
app.get('/api/tasks', (req, res) => {
  const tasks           = db.prepare('SELECT * FROM tasks ORDER BY created_at DESC').all();
  const updates         = db.prepare('SELECT * FROM task_updates ORDER BY created_at ASC').all();
  const weeklySummaries = db.prepare('SELECT * FROM task_weekly_summaries ORDER BY week_start DESC').all();
  const allAssignees    = db.prepare('SELECT * FROM task_assignees ORDER BY is_primary DESC, id ASC').all();
  const assigneesByTask = new Map();
  for (const a of allAssignees) {
    if (!assigneesByTask.has(a.task_id)) assigneesByTask.set(a.task_id, []);
    assigneesByTask.get(a.task_id).push(a);
  }
  const result = tasks.map(task => {
    const assignees   = assigneesByTask.get(task.id) || [];
    const primary     = assignees.find(a => a.is_primary);
    const coAssignees = assignees.filter(a => !a.is_primary);
    return {
      ...task,
      assignees,
      assignee:     primary ? primary.ldap : null,
      co_assignees: coAssignees.length ? coAssignees.map(a => a.ldap).join(', ') : null,
      updates:          updates.filter(u => u.task_id === task.id),
      weekly_summaries: weeklySummaries.filter(w => w.task_id === task.id),
    };
  });
  res.json(result);
});

// GET /api/tasks/:id
app.get('/api/tasks/:id', (req, res) => {
  const task = getTaskWithUpdates(req.params.id);
  if (!task) return res.status(404).json({ error: 'Task not found' });
  res.json(task);
});

// POST /api/tasks
app.post('/api/tasks', (req, res) => {
  const err = validate(req.body, ['title', 'requestor']);
  if (err) return res.status(400).json({ error: err });

  const { title, requestor, status, priority, eta, due_date, start_date, area, total_effort, assignees, task_type, prd_link, jira_link, details, slack_channel } = req.body;
  const safeType = (task_type === 'Request') ? 'Request' : 'OKR';

  if (assignees !== undefined && (!Array.isArray(assignees) || assignees.some(a => !a.ldap))) {
    return res.status(400).json({ error: 'assignees must be an array of {ldap} objects' });
  }
  const safeAssignees = assignees || [];
  for (const a of safeAssignees) {
    if (!TEAM.includes(a.ldap)) return res.status(400).json({ error: `Invalid ldap: ${a.ldap}` });
  }
  if (priority && !PRIORITIES.includes(priority)) return res.status(400).json({ error: 'Invalid priority' });
  if (status   && !STATUSES.includes(status))     return res.status(400).json({ error: 'Invalid status' });

  const id  = getNextId(safeType);
  const now = new Date().toISOString();

  db.prepare(`
    INSERT INTO tasks (id, title, requestor, status, priority, eta, due_date, start_date, area, total_effort, task_type, prd_link, jira_link, details, slack_channel, created_at, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `).run(
    id, title.trim(), requestor.trim(),
    status || 'Not Started', priority || 'P1',
    eta || null, due_date || null, start_date || null,
    area ? area.trim() : null, total_effort || null,
    safeType, prd_link || null, jira_link || null, details || null, slack_channel || null,
    now, now
  );

  if (safeAssignees.length) setAssignees(id, safeAssignees, start_date, due_date);

  res.status(201).json(getTaskWithUpdates(id));
});

// PUT /api/tasks/:id
app.put('/api/tasks/:id', (req, res) => {
  const existing = db.prepare('SELECT * FROM tasks WHERE id = ?').get(req.params.id);
  if (!existing) return res.status(404).json({ error: 'Task not found' });

  const { title, requestor, status, priority, eta, due_date, start_date, area, total_effort, assignees, task_type, prd_link, jira_link, details, slack_channel } = req.body;

  if (assignees !== undefined) {
    if (!Array.isArray(assignees)) {
      return res.status(400).json({ error: 'assignees must be an array' });
    }
    for (const a of assignees) {
      if (!a.ldap || !TEAM.includes(a.ldap)) return res.status(400).json({ error: `Invalid ldap: ${a.ldap}` });
    }
  }
  if (priority && !PRIORITIES.includes(priority)) return res.status(400).json({ error: 'Invalid priority' });
  if (status   && !STATUSES.includes(status))     return res.status(400).json({ error: 'Invalid status' });
  const safeType = task_type === 'Request' ? 'Request' : task_type === 'OKR' ? 'OKR' : undefined;

  // Auto-set Unfunded when all assignees are removed, unless explicitly Deprioritized
  const intendedStatus = status ?? existing.status;
  const effectiveStatus = (assignees !== undefined && assignees.length === 0 && intendedStatus !== 'Deprioritized')
    ? 'Unfunded'
    : intendedStatus;

  const now           = new Date().toISOString();
  const newStartDate  = start_date !== undefined ? (start_date || null) : existing.start_date;
  const newDueDate    = due_date   !== undefined ? (due_date   || null) : existing.due_date;

  db.prepare(`
    UPDATE tasks SET
      title        = ?,
      requestor    = ?,
      status       = ?,
      priority     = ?,
      eta          = ?,
      due_date     = ?,
      start_date   = ?,
      area         = ?,
      total_effort = ?,
      task_type    = ?,
      prd_link     = ?,
      jira_link    = ?,
      slack_channel = ?,
      details      = ?,
      updated_at   = ?
    WHERE id = ?
  `).run(
    (title ?? existing.title).trim(),
    (requestor ?? existing.requestor).trim(),
    effectiveStatus,
    priority     ?? existing.priority,
    eta          !== undefined ? (eta          || null) : existing.eta,
    newDueDate,
    newStartDate,
    area         !== undefined ? (area ? area.trim() : null) : existing.area,
    total_effort !== undefined ? (total_effort || null) : existing.total_effort,
    safeType ?? existing.task_type ?? 'OKR',
    prd_link     !== undefined ? (prd_link  || null) : existing.prd_link,
    jira_link    !== undefined ? (jira_link || null) : existing.jira_link,
    slack_channel !== undefined ? (slack_channel || null) : existing.slack_channel,
    details      !== undefined ? (details   || null) : existing.details,
    now,
    req.params.id
  );

  if (assignees !== undefined) {
    setAssignees(req.params.id, assignees, newStartDate, newDueDate);
  }

  res.json(getTaskWithUpdates(req.params.id));
});

// PUT /api/tasks/:id/assignees/:ldap  — patch a single assignee's dates
app.put('/api/tasks/:id/assignees/:ldap', (req, res) => {
  const taskExists = db.prepare('SELECT id FROM tasks WHERE id = ?').get(req.params.id);
  if (!taskExists) return res.status(404).json({ error: 'Task not found' });

  const row = db.prepare(
    'SELECT id FROM task_assignees WHERE task_id = ? AND ldap = ?'
  ).get(req.params.id, req.params.ldap);
  if (!row) return res.status(404).json({ error: 'Assignee not found on this task' });

  const { start_date, end_date } = req.body;
  db.prepare(
    'UPDATE task_assignees SET start_date = ?, end_date = ? WHERE task_id = ? AND ldap = ?'
  ).run(start_date || null, end_date || null, req.params.id, req.params.ldap);
  db.prepare('UPDATE tasks SET updated_at = ? WHERE id = ?').run(new Date().toISOString(), req.params.id);

  res.json(getTaskWithUpdates(req.params.id));
});

// POST /api/tasks/:id/updates
app.post('/api/tasks/:id/updates', (req, res) => {
  const existing = db.prepare('SELECT * FROM tasks WHERE id = ?').get(req.params.id);
  if (!existing) return res.status(404).json({ error: 'Task not found' });

  const { note, status: noteStatus } = req.body;
  if (!note || !note.trim()) return res.status(400).json({ error: 'note is required' });

  const statusSnapshot = noteStatus || existing.status;
  const now = new Date().toISOString();
  db.prepare('INSERT INTO task_updates (task_id, note, status, created_at) VALUES (?, ?, ?, ?)').run(req.params.id, note.trim(), statusSnapshot, now);
  db.prepare('UPDATE tasks SET updated_at = ? WHERE id = ?').run(now, req.params.id);

  res.json(getTaskWithUpdates(req.params.id));
});

// PUT /api/tasks/:id/weekly-summary
// Snap a date string to the next Thursday on or after that date
function snapToThursday(dateStr) {
  const d = new Date(dateStr + 'T00:00:00Z');
  const daysUntil = (4 - d.getUTCDay() + 7) % 7;
  d.setUTCDate(d.getUTCDate() + daysUntil);
  return d.toISOString().split('T')[0];
}
app.put('/api/tasks/:id/weekly-summary', (req, res) => {
  const existing = db.prepare('SELECT * FROM tasks WHERE id = ?').get(req.params.id);
  if (!existing) return res.status(404).json({ error: 'Task not found' });

  const { week_start, note, status } = req.body;
  if (!week_start || !note?.trim()) return res.status(400).json({ error: 'week_start and note required' });
  const snappedWeekStart = snapToThursday(week_start);

  const now = new Date().toISOString();
  const effectiveStatus = status || existing.status;

  db.prepare(`
    INSERT INTO task_weekly_summaries (task_id, week_start, note, status, updated_at)
    VALUES (?, ?, ?, ?, ?)
    ON CONFLICT(task_id, week_start) DO UPDATE SET note=excluded.note, status=excluded.status, updated_at=excluded.updated_at
  `).run(req.params.id, snappedWeekStart, note.trim(), effectiveStatus, now);

  if (status && status !== existing.status) {
    db.prepare('UPDATE tasks SET status = ?, updated_at = ? WHERE id = ?').run(status, now, req.params.id);
  }

  res.json(getTaskWithUpdates(req.params.id));
});

// ── Pengu AI chat (Claude) ────────────────────────────────────────────────────

const Anthropic = require('@anthropic-ai/sdk');

let anthropicApiKey = process.env.ANTHROPIC_API_KEY || '';
let claudeModel     = process.env.CLAUDE_MODEL || 'claude-sonnet-4-6';

function getAnthropicClient() {
  if (!anthropicApiKey) throw new Error('ANTHROPIC_API_KEY is not set. Open Pengu settings (⚙) to configure it.');
  return new Anthropic({ apiKey: anthropicApiKey });
}

function currentThursday() {
  const d = new Date();
  // Week starts Thursday: find the most recent Thursday
  const day = d.getDay(); // 0=Sun,1=Mon,...4=Thu
  const diff = day >= 4 ? day - 4 : day + 3;
  d.setDate(d.getDate() - diff);
  return d.toISOString().split('T')[0];
}

// Claude tool format (input_schema instead of parameters)
const PENGU_TOOLS = [
  {
    name: 'list_tasks',
    description: 'Fetch tasks. Use filters to narrow results. Call this first before any write operation to resolve task IDs via fuzzy title matching.',
    input_schema: {
      type: 'object',
      properties: {
        status_filter:   { type: 'string', description: 'Filter tasks whose status contains this string (case-insensitive)' },
        keyword_filter:  { type: 'string', description: 'Filter tasks whose title contains this keyword (case-insensitive)' },
        assignee_filter: { type: 'string', description: 'Filter tasks assigned to this ldap' },
        active_only:     { type: 'boolean', description: 'If true, exclude terminal statuses: 100% Ramped, Code Complete, Team Ramped, Company Ramped, Deprioritized, Unfunded. Use when the user asks what someone is "working on" or "active tasks".' },
      },
    },
  },
  {
    name: 'get_task',
    description: 'Get full details for a single task including the complete audit trail (updates) and all weekly summaries. Use this when the user asks about the latest update, progress history, or weekly notes on a specific task.',
    input_schema: {
      type: 'object',
      properties: {
        id: { type: 'string', description: 'Task ID, e.g. T-007' },
      },
      required: ['id'],
    },
  },
  {
    name: 'create_task',
    description: 'Create a new task. Default task_type is "Request" (gets a REQ-xxx ID) unless the user explicitly calls it an OKR (gets a T-xxx ID).',
    input_schema: {
      type: 'object',
      properties: {
        title:     { type: 'string', description: 'Task title' },
        requestor: { type: 'string', description: 'Requestor ldap or display name' },
        area:      { type: 'string', description: 'Area / project' },
        priority:  { type: 'string', description: 'P0, P1, or P2 (default P1)' },
        status:    { type: 'string', description: 'Initial status (default: Not Started)' },
        task_type: { type: 'string', description: '"OKR" for planned work or "Request" for ad-hoc requests.' },
        assignees: { type: 'array', items: { type: 'object', properties: { ldap: { type: 'string' } }, required: ['ldap'] }, description: 'List of assignees by ldap' },
      },
      required: ['title', 'requestor'],
    },
  },
  {
    name: 'update_task',
    description: 'Update fields on an existing task (status, priority, eta, assignees, title, area). Resolve the task ID via list_tasks first.',
    input_schema: {
      type: 'object',
      properties: {
        id:        { type: 'string', description: 'Task ID, e.g. T-007' },
        status:    { type: 'string', description: 'New status' },
        priority:  { type: 'string', description: 'P0, P1, or P2' },
        eta:       { type: 'string', description: 'YYYY-MM-DD' },
        title:     { type: 'string' },
        area:      { type: 'string' },
        assignees: { type: 'array', items: { type: 'object', properties: { ldap: { type: 'string' } }, required: ['ldap'] } },
      },
      required: ['id'],
    },
  },
  {
    name: 'post_weekly_update',
    description: 'Post or overwrite the weekly summary note for a task. Resolve the task ID via list_tasks first.',
    input_schema: {
      type: 'object',
      properties: {
        id:         { type: 'string', description: 'Task ID, e.g. T-007' },
        note:       { type: 'string', description: 'Weekly update text' },
        status:     { type: 'string', description: 'Optional status to set alongside the note' },
        week_start: { type: 'string', description: 'YYYY-MM-DD; defaults to current Thursday' },
      },
      required: ['id', 'note'],
    },
  },
  {
    name: 'add_update',
    description: 'Append a progress / audit log entry to a task. Resolve the task ID via list_tasks first.',
    input_schema: {
      type: 'object',
      properties: {
        id:     { type: 'string', description: 'Task ID, e.g. T-007' },
        note:   { type: 'string', description: 'Update note' },
        status: { type: 'string', description: 'Optional status snapshot' },
      },
      required: ['id', 'note'],
    },
  },
];

// Resolve a name/ldap string to the best-matching ldap, or return the input as-is
function resolveLdap(nameOrLdap) {
  if (!nameOrLdap) return nameOrLdap;
  const n = nameOrLdap.trim().toLowerCase();
  // Exact ldap match
  if (TEAM.includes(n)) return n;
  // First-name match
  for (const ldap of TEAM) {
    const full = (TEAM_DISPLAY[ldap] || ldap).toLowerCase();
    const first = full.split(' ')[0];
    if (first === n || full === n) return ldap;
  }
  // Partial match (e.g. "vishal" → "viagniho")
  for (const ldap of TEAM) {
    const full = (TEAM_DISPLAY[ldap] || ldap).toLowerCase();
    if (full.includes(n) || n.includes(ldap)) return ldap;
  }
  // Return original if no match — requestor is free text so that's fine
  return nameOrLdap.trim();
}

function executePenguTool(name, input) {
  try {
    const TERMINAL_STATUSES = new Set(['100% Ramped','Code Complete','Team Ramped','Company Ramped','Deprioritized','Unfunded','Done']);

    if (name === 'list_tasks') {
      const tasks        = db.prepare('SELECT * FROM tasks ORDER BY created_at DESC').all();
      const allAssignees = db.prepare('SELECT task_id, ldap FROM task_assignees').all();
      const assigneeMap  = new Map();
      for (const a of allAssignees) {
        if (!assigneeMap.has(a.task_id)) assigneeMap.set(a.task_id, []);
        assigneeMap.get(a.task_id).push(a.ldap);
      }
      let result = tasks.map(t => ({
        id:        t.id,
        title:     t.title,
        status:    t.status,
        priority:  t.priority,
        area:      t.area || null,
        eta:       t.eta  || null,
        assignees: assigneeMap.get(t.id) || [],
        requestor: t.requestor,
      }));
      if (input.active_only)     result = result.filter(t => !TERMINAL_STATUSES.has(t.status));
      if (input.status_filter)   { const f = input.status_filter.toLowerCase();  result = result.filter(t => t.status.toLowerCase().includes(f)); }
      if (input.keyword_filter)  { const f = input.keyword_filter.toLowerCase(); result = result.filter(t => t.title.toLowerCase().includes(f)); }
      if (input.assignee_filter) { const f = input.assignee_filter.toLowerCase(); result = result.filter(t => t.assignees.some(a => a.toLowerCase() === f)); }
      return result;
    }

    if (name === 'get_task') {
      const task = getTaskWithUpdates(input.id);
      if (!task) return { error: `Task ${input.id} not found` };
      // Return structured data: latest weekly summary first, then recent updates
      const latestWeekly  = task.weekly_summaries?.[0] || null;
      const recentUpdates = (task.updates || []).slice(-5).reverse(); // last 5, newest first
      return {
        id:              task.id,
        title:           task.title,
        status:          task.status,
        priority:        task.priority,
        area:            task.area || null,
        eta:             task.eta  || null,
        requestor:       task.requestor,
        assignees:       task.assignees.map(a => a.ldap),
        latest_weekly:   latestWeekly  ? { week_start: latestWeekly.week_start, note: latestWeekly.note, status: latestWeekly.status } : null,
        recent_updates:  recentUpdates.map(u => ({ date: u.created_at?.split('T')[0], note: u.note, status: u.status })),
      };
    }

    if (name === 'create_task') {
      const { title, requestor, area, priority, status, assignees, task_type } = input;
      const resolvedRequestor = resolveLdap(requestor || 'viagniho');
      const safeType = task_type === 'OKR' ? 'OKR' : 'Request';
      const safeAssignees = (assignees || []).map(a => ({ ...a, ldap: resolveLdap(a.ldap) }));
      for (const a of safeAssignees) {
        if (!TEAM.includes(a.ldap)) return { error: `Unknown team member: ${a.ldap}. Valid ldaps: ${TEAM.join(', ')}` };
      }
      const safePriority = priority || 'P1';
      if (!PRIORITIES.includes(safePriority)) return { error: `Invalid priority: ${safePriority}` };
      const safeStatus = status || 'Not Started';
      if (!STATUSES.includes(safeStatus)) return { error: `Invalid status: ${safeStatus}` };

      const id  = getNextId(safeType);
      const now = new Date().toISOString();
      db.prepare(`
        INSERT INTO tasks (id, title, requestor, status, priority, eta, due_date, start_date, area, total_effort, task_type, created_at, updated_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `).run(id, title.trim(), resolvedRequestor, safeStatus, safePriority, null, null, null,
             area ? area.trim() : null, null, safeType, now, now);

      if (safeAssignees.length) setAssignees(id, safeAssignees, null, null);
      return { success: true, id, title: title.trim(), requestor: resolvedRequestor, status: safeStatus, task_type: safeType };
    }

    if (name === 'update_task') {
      const { id, title, requestor, status, priority, eta, area, assignees } = input;
      const existing = db.prepare('SELECT * FROM tasks WHERE id = ?').get(id);
      if (!existing) return { error: `Task ${id} not found` };

      if (status   && !STATUSES.includes(status))     return { error: `Invalid status: ${status}` };
      if (priority && !PRIORITIES.includes(priority)) return { error: `Invalid priority: ${priority}` };
      if (assignees !== undefined) {
        for (const a of assignees) {
          a.ldap = resolveLdap(a.ldap);
          if (!TEAM.includes(a.ldap)) return { error: `Unknown team member: ${a.ldap}. Valid ldaps: ${TEAM.join(', ')}` };
        }
      }

      const now = new Date().toISOString();
      db.prepare(`
        UPDATE tasks SET
          title      = ?,
          requestor  = ?,
          status     = ?,
          priority   = ?,
          eta        = ?,
          area       = ?,
          updated_at = ?
        WHERE id = ?
      `).run(
        (title     ?? existing.title).trim(),
        (requestor ?? existing.requestor).trim(),
        status     ?? existing.status,
        priority   ?? existing.priority,
        eta        !== undefined ? (eta || null) : existing.eta,
        area       !== undefined ? (area ? area.trim() : null) : existing.area,
        now, id
      );

      if (assignees !== undefined) setAssignees(id, assignees, null, null);
      return { success: true, id, updated: Object.keys(input).filter(k => k !== 'id') };
    }

    if (name === 'post_weekly_update') {
      const { id, note, status, week_start } = input;
      const existing = db.prepare('SELECT * FROM tasks WHERE id = ?').get(id);
      if (!existing) return { error: `Task ${id} not found` };

      const weekStart       = week_start || currentThursday();
      const now             = new Date().toISOString();
      const effectiveStatus = status || existing.status;

      db.prepare(`
        INSERT INTO task_weekly_summaries (task_id, week_start, note, status, updated_at)
        VALUES (?, ?, ?, ?, ?)
        ON CONFLICT(task_id, week_start) DO UPDATE
          SET note=excluded.note, status=excluded.status, updated_at=excluded.updated_at
      `).run(id, weekStart, note.trim(), effectiveStatus, now);

      if (status && status !== existing.status) {
        db.prepare('UPDATE tasks SET status = ?, updated_at = ? WHERE id = ?').run(status, now, id);
      }
      return { success: true, id, week_start: weekStart };
    }

    if (name === 'add_update') {
      const { id, note, status: noteStatus } = input;
      const existing = db.prepare('SELECT * FROM tasks WHERE id = ?').get(id);
      if (!existing) return { error: `Task ${id} not found` };

      const now = new Date().toISOString();
      db.prepare(
        'INSERT INTO task_updates (task_id, note, status, created_at) VALUES (?, ?, ?, ?)'
      ).run(id, note.trim(), noteStatus || existing.status, now);
      db.prepare('UPDATE tasks SET updated_at = ? WHERE id = ?').run(now, id);
      return { success: true, id };
    }

    return { error: `Unknown tool: ${name}` };
  } catch (e) {
    return { error: e.message };
  }
}

// POST /api/pengu/chat
app.post('/api/pengu/chat', async (req, res) => {
  const { message, history = [] } = req.body;
  if (!message || !String(message).trim()) {
    return res.status(400).json({ error: 'message is required' });
  }

  let client;
  try { client = getAnthropicClient(); }
  catch (e) { return res.status(400).json({ error: e.message }); }

  // Build first-name / alias lookup for the prompt
  const teamLines = TEAM.map(ldap => {
    const full  = TEAM_DISPLAY[ldap] || ldap;
    const first = full.split(' ')[0].toLowerCase();
    return `- ${ldap} → "${full}" (first name: ${first})`;
  }).join('\n');

  const systemPrompt = `You are Pengu, a helpful embedded assistant in a task delegation tracker used by an engineering manager.
Today is ${new Date().toDateString()}. Current week starts: ${currentThursday()}.

=== TEAM (ldap → display name) ===
${teamLines}

=== NAME RESOLUTION RULES ===
- When the user mentions a person by first name or partial name, match it to the correct ldap above.
- "me", "I", "my" → ldap = "viagniho" (that is the manager using this app).
- If a name doesn't match anyone on the team, use the name as-is for the requestor field (it's free text).
- Assignees MUST be valid ldap values from the team list above.

=== FIELD INFERENCE RULES ===
- Extract the task TITLE verbatim from what the user describes — do NOT paraphrase.
- Default requestor to "viagniho" when the user doesn't mention one.
- Default priority to "P1" unless stated.
- Default status to "Not Started" for new tasks.
- Default task_type to "Request" UNLESS the user explicitly says "OKR", "planned work", or similar. Most tasks people ask to create are ad-hoc requests.
- NEVER ask the user for information you can reasonably infer from their message.

=== DATE FIELD RULES (important — do not mix these up) ===
- due_date = the stakeholder-facing deadline. Use when the user says "due", "due by", "due date", "deadline", "needs to be done by", "the date is", "by [date]".
- eta = the engineer's internal estimated completion date. Use ONLY when the user explicitly says "ETA", "estimate", "expected completion", "engineer estimate".
- When a user says a date without labelling it as ETA, treat it as due_date.
- Never set both to the same value from a single date mention.
- Only ask a clarifying question if something truly ambiguous and required is missing.

=== TASK RESOLUTION (CRITICAL — follow this every time) ===
When the user refers to a task by any name or description:
1. Call list_tasks (with a keyword_filter if you have a hint, otherwise no filter to get all tasks).
2. Find the BEST matching task using fuzzy/semantic matching — "OH migration", "OH effort", "OpenHouse migration" could all refer to the same task.
- When the user asks what someone is "working on" or "active tasks", use active_only=true to exclude completed/terminal tasks.
3. Confidence rules:
   - HIGH confidence (one clear match) → proceed without asking.
   - LOW confidence (two or more plausible matches, or no good match) → stop and ask: "Did you mean one of these? T-007 'API investigation', T-012 'API design review'?" Do NOT guess.
4. For ANY write operation (update_task, post_weekly_update, add_update) you MUST resolve the task ID first. NEVER write to a task ID you are not confident about.
5. If no task matches at all, say "I couldn't find a task matching that description."
- When the user asks about "latest update" or "progress" on a task, call get_task to fetch the full history, then summarize the most recent weekly summary or audit update. Never say there are no updates without calling get_task first.

Valid statuses for OKRs: ${STATUSES.filter(s => !REQUEST_STATUSES.includes(s) || s === 'Done').concat(REQUEST_STATUSES).filter((v,i,a)=>a.indexOf(v)===i).join(', ')}
Valid statuses for Requests: ${REQUEST_STATUSES.join(', ')} — Requests use "Done" as the terminal status, NOT "100% Ramped".
Valid priorities: P0, P1, P2

=== RESPONSE STYLE ===
- Be concise and conversational — like a helpful colleague, not a status report.
- For confirmations: one short sentence, e.g. "Done! Marked **T-012** as Blocked."
- For task info: use a tight bullet list, not a full table. Skip fields that are null/empty.
- Never end with "Let me know if you'd like to make any updates!" or similar filler phrases.
- Use **bold** for task IDs and important values. Use bullet lists for multiple items.
- Keep replies under 4-5 lines unless the user explicitly asks for details.`;

  // Convert history (role/content pairs) to Claude message format
  const messages = [
    ...history.map(m => ({ role: m.role, content: m.content })),
    { role: 'user', content: message },
  ];

  const executedActions = [];
  const WRITE_TOOLS = new Set(['create_task', 'update_task', 'post_weekly_update', 'add_update']);
  let mutated = false;

  try {
    // Agentic loop
    for (let turn = 0; turn < 10; turn++) {
      const response = await client.messages.create({
        model:      claudeModel,
        max_tokens: 1024,
        system:     systemPrompt,
        tools:      PENGU_TOOLS,
        messages,
      });

      // Append assistant response to message history
      messages.push({ role: 'assistant', content: response.content });

      if (response.stop_reason === 'end_turn') {
        const text = response.content.find(b => b.type === 'text')?.text || '(no response)';
        return res.json({ reply: text, actions: executedActions, mutated });
      }

      if (response.stop_reason === 'tool_use') {
        const toolResults = [];
        for (const block of response.content.filter(b => b.type === 'tool_use')) {
          const result = executePenguTool(block.name, block.input);
          executedActions.push(block.name);
          if (WRITE_TOOLS.has(block.name) && result.success) mutated = true;
          toolResults.push({ type: 'tool_result', tool_use_id: block.id, content: JSON.stringify(result) });
        }
        messages.push({ role: 'user', content: toolResults });
        continue;
      }

      // Unexpected stop reason
      break;
    }

    res.json({ reply: 'Hit turn limit without a final answer.', actions: executedActions, mutated });
  } catch (e) {
    console.error('[pengu]', e.message);
    res.status(500).json({ error: e.message });
  }
});

// DELETE /api/tasks/:id
app.delete('/api/tasks/:id', (req, res) => {
  const existing = db.prepare('SELECT * FROM tasks WHERE id = ?').get(req.params.id);
  if (!existing) return res.status(404).json({ error: 'Task not found' });
  db.prepare('DELETE FROM tasks WHERE id = ?').run(req.params.id);
  res.json({ success: true });
});

try { db.exec("ALTER TABLE diary_notes ADD COLUMN priority TEXT NOT NULL DEFAULT 'medium'"); } catch(e) {}
try { db.exec("ALTER TABLE diary_notes ADD COLUMN due_date TEXT"); } catch(e) {}

// ── Diary Routes ──────────────────────────────────────────────────────────────

// GET /api/diary?date=YYYY-MM-DD
app.get('/api/diary', (req, res) => {
  const date = req.query.date;
  if (!date || !/^\d{4}-\d{2}-\d{2}$/.test(date)) {
    return res.status(400).json({ error: 'date query param required (YYYY-MM-DD)' });
  }
  const notes = db.prepare(
    'SELECT * FROM diary_notes WHERE diary_date = ? ORDER BY created_at ASC'
  ).all(date);
  res.json(notes);
});

// POST /api/diary
app.post('/api/diary', (req, res) => {
  const { title, description, reminder, diary_date, priority, due_date } = req.body;
  if (!title || !title.trim()) return res.status(400).json({ error: 'title is required' });
  if (!diary_date || !/^\d{4}-\d{2}-\d{2}$/.test(diary_date)) {
    return res.status(400).json({ error: 'diary_date required (YYYY-MM-DD)' });
  }
  const safePriority = ['low','medium','urgent'].includes(priority) ? priority : 'medium';
  const id  = `dn-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
  const now = new Date().toISOString();
  db.prepare(
    'INSERT INTO diary_notes (id, diary_date, title, description, reminder, due_date, done, priority, created_at) VALUES (?, ?, ?, ?, ?, ?, 0, ?, ?)'
  ).run(id, diary_date, title.trim(), description || null, reminder || null, due_date || null, safePriority, now);
  res.status(201).json(db.prepare('SELECT * FROM diary_notes WHERE id = ?').get(id));
});

// PUT /api/diary/:id
app.put('/api/diary/:id', (req, res) => {
  const existing = db.prepare('SELECT * FROM diary_notes WHERE id = ?').get(req.params.id);
  if (!existing) return res.status(404).json({ error: 'Note not found' });
  const { title, description, reminder, due_date, done, priority, diary_date } = req.body;
  const safePriority = ['low','medium','urgent'].includes(priority) ? priority : existing.priority;
  db.prepare(
    'UPDATE diary_notes SET title = ?, description = ?, reminder = ?, due_date = ?, done = ?, priority = ?, diary_date = ? WHERE id = ?'
  ).run(
    (title       !== undefined ? title.trim()          : existing.title),
    (description !== undefined ? description || null   : existing.description),
    (reminder    !== undefined ? reminder    || null   : existing.reminder),
    (due_date    !== undefined ? due_date    || null   : existing.due_date),
    (done        !== undefined ? (done ? 1 : 0)        : existing.done),
    safePriority,
    (diary_date  !== undefined ? diary_date            : existing.diary_date),
    req.params.id
  );
  res.json(db.prepare('SELECT * FROM diary_notes WHERE id = ?').get(req.params.id));
});

// POST /api/diary/move-pending — move all non-done notes from from_date to to_date
app.post('/api/diary/move-pending', (req, res) => {
  const { from_date, to_date } = req.body;
  if (!from_date || !to_date) return res.status(400).json({ error: 'from_date and to_date required' });
  const result = db.prepare(
    "UPDATE diary_notes SET diary_date = ? WHERE diary_date = ? AND done = 0"
  ).run(to_date, from_date);
  res.json({ success: true, moved: result.changes });
});

// POST /api/diary/auto-move-past — move all non-done notes from ALL past dates to today
app.post('/api/diary/auto-move-past', (req, res) => {
  const { to_date } = req.body;
  if (!to_date) return res.status(400).json({ error: 'to_date required' });
  const result = db.prepare(
    "UPDATE diary_notes SET diary_date = ? WHERE diary_date < ? AND done = 0"
  ).run(to_date, to_date);
  res.json({ success: true, moved: result.changes });
});

// DELETE /api/diary/:id
app.delete('/api/diary/:id', (req, res) => {
  const existing = db.prepare('SELECT * FROM diary_notes WHERE id = ?').get(req.params.id);
  if (!existing) return res.status(404).json({ error: 'Note not found' });
  db.prepare('DELETE FROM diary_notes WHERE id = ?').run(req.params.id);
  res.json({ success: true });
});

// GET /api/backup
app.get('/api/backup', (req, res) => {
  const tasks        = db.prepare('SELECT * FROM tasks ORDER BY created_at DESC').all();
  const updates      = db.prepare('SELECT * FROM task_updates ORDER BY created_at ASC').all();
  const allAssignees = db.prepare('SELECT * FROM task_assignees ORDER BY is_primary DESC, id ASC').all();
  const assigneesByTask = new Map();
  for (const a of allAssignees) {
    if (!assigneesByTask.has(a.task_id)) assigneesByTask.set(a.task_id, []);
    assigneesByTask.get(a.task_id).push(a);
  }

  const data = {
    exported_at: new Date().toISOString(),
    version: '2.0',
    tasks: tasks.map(task => {
      const assignees   = assigneesByTask.get(task.id) || [];
      const primary     = assignees.find(a => a.is_primary);
      const coAssignees = assignees.filter(a => !a.is_primary);
      return {
        ...task,
        assignees,
        assignee:     primary ? primary.ldap : null,
        co_assignees: coAssignees.length ? coAssignees.map(a => a.ldap).join(', ') : null,
        updates: updates.filter(u => u.task_id === task.id),
      };
    }),
  };

  const filename = `delegation-backup-${new Date().toISOString().split('T')[0]}.json`;
  const json = JSON.stringify(data, null, 2);
  fs.writeFile(path.join(BACKUP_DIR, filename), json, () => {});

  res.setHeader('Content-Disposition', `attachment; filename="${filename}"`);
  res.setHeader('Content-Type', 'application/json');
  res.end(json);
});

// ── Start ─────────────────────────────────────────────────────────────────────
app.listen(PORT, () => {
  console.log(`\n  Manager Assistant running at http://localhost:${PORT}`);
  console.log(`  Database: ${DB_PATH}\n`);
});
