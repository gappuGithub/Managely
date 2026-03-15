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


// ── DEPRECATED: Pengu AI Chat ─────────────────────────────────────────────────
// Superseded by /pax (Claude Code slash command). See pengu.js to re-enable.
// require('./pengu')(app, db, { TEAM, TEAM_DISPLAY, STATUSES, REQUEST_STATUSES, PRIORITIES, getNextId, getTaskWithUpdates, setAssignees });
// ─────────────────────────────────────────────────────────────────────────────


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
