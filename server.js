'use strict';

const express = require('express');
const path = require('path');
const fs   = require('fs');

const { createStorageClient } = require('./storage');

const BACKUP_DIR = process.env.BACKUP_PATH || path.join(__dirname, 'backup');

const app = express();
const PORT = process.env.PORT || 3737;

fs.mkdirSync(BACKUP_DIR, { recursive: true });

const storage = createStorageClient();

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

// jira_link is stored as JSON array string; legacy single strings are normalized
function parseJiraLinks(raw) {
  if (!raw) return [];
  try { const arr = JSON.parse(raw); if (Array.isArray(arr)) return arr; } catch(e) {}
  return [raw]; // legacy single string
}
function serializeJiraLinks(input) {
  if (!input) return null;
  const arr = Array.isArray(input) ? input.filter(Boolean) : [input].filter(Boolean);
  return arr.length ? JSON.stringify(arr) : null;
}

function hydrateTask(task, assignees) {
  const primary    = assignees.find(a => a.is_primary);
  const coAssignees = assignees.filter(a => !a.is_primary);
  return {
    ...task,
    jira_links: parseJiraLinks(task.jira_link),
    assignees,
    assignee:     primary ? primary.ldap : null,
    co_assignees: coAssignees.length ? coAssignees.map(a => a.ldap).join(', ') : null,
  };
}

async function getTaskWithUpdates(id) {
  const task = await storage.getTask(id);
  if (!task) return null;
  const [assignees, updates, weekly_summaries] = await Promise.all([
    storage.getAssignees(id),
    storage.getUpdatesForTask(id),
    storage.getWeeklySummariesForTask(id),
  ]);
  return { ...hydrateTask(task, assignees), updates, weekly_summaries };
}

function validate(body, fields) {
  for (const f of fields) {
    if (!body[f] || !String(body[f]).trim()) return `${f} is required`;
  }
  return null;
}

// Wrap async route handlers so promise rejections flow into the error middleware
const asyncRoute = (fn) => (req, res, next) => Promise.resolve(fn(req, res, next)).catch(next);

// ── Routes ────────────────────────────────────────────────────────────────────

// GET /api/team
app.get('/api/team', (req, res) => {
  res.json(TEAM.map(ldap => ({ ldap, name: TEAM_DISPLAY[ldap] || ldap })));
});

// GET /api/tasks
app.get('/api/tasks', asyncRoute(async (req, res) => {
  const [tasks, updates, weeklySummaries, allAssignees] = await Promise.all([
    storage.listTasks(),
    storage.listAllUpdates(),
    storage.listAllWeeklySummaries(),
    storage.listAllAssignees(),
  ]);

  const assigneesByTask = new Map();
  for (const a of allAssignees) {
    if (!assigneesByTask.has(a.task_id)) assigneesByTask.set(a.task_id, []);
    assigneesByTask.get(a.task_id).push(a);
  }

  const result = tasks.map(task => {
    const assignees = assigneesByTask.get(task.id) || [];
    return {
      ...hydrateTask(task, assignees),
      updates:          updates.filter(u => u.task_id === task.id),
      weekly_summaries: weeklySummaries.filter(w => w.task_id === task.id),
    };
  });
  res.json(result);
}));

// GET /api/tasks/:id
app.get('/api/tasks/:id', asyncRoute(async (req, res) => {
  const task = await getTaskWithUpdates(req.params.id);
  if (!task) return res.status(404).json({ error: 'Task not found' });
  res.json(task);
}));

// POST /api/tasks
app.post('/api/tasks', asyncRoute(async (req, res) => {
  const err = validate(req.body, ['title', 'requestor']);
  if (err) return res.status(400).json({ error: err });

  const { title, requestor, status, priority, eta, due_date, start_date, area, total_effort, assignees, task_type, prd_link, jira_link, details, slack_channel, plan_link } = req.body;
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

  const id  = await storage.getNextId(safeType);
  const now = new Date().toISOString();

  await storage.createTask({
    id,
    title:         title.trim(),
    requestor:     requestor.trim(),
    status:        status || 'Not Started',
    priority:      priority || 'P1',
    eta:           eta || null,
    due_date:      due_date || null,
    start_date:    start_date || null,
    area:          area ? area.trim() : null,
    total_effort:  total_effort || null,
    task_type:     safeType,
    prd_link:      prd_link || null,
    jira_link:     serializeJiraLinks(jira_link),
    details:       details || null,
    slack_channel: slack_channel || null,
    plan_link:     plan_link || null,
    created_at:    now,
    updated_at:    now,
  });

  if (safeAssignees.length) {
    await storage.setAssignees(id, safeAssignees, start_date, due_date);
  }

  res.status(201).json(await getTaskWithUpdates(id));
}));

// PUT /api/tasks/:id
app.put('/api/tasks/:id', asyncRoute(async (req, res) => {
  const existing = await storage.getTask(req.params.id);
  if (!existing) return res.status(404).json({ error: 'Task not found' });

  const { title, requestor, status, priority, eta, due_date, start_date, area, total_effort, assignees, task_type, prd_link, jira_link, details, slack_channel, plan_link } = req.body;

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

  await storage.updateTask(req.params.id, {
    title:         (title ?? existing.title).trim(),
    requestor:     (requestor ?? existing.requestor).trim(),
    status:        effectiveStatus,
    priority:      priority     ?? existing.priority,
    eta:           eta          !== undefined ? (eta          || null) : existing.eta,
    due_date:      newDueDate,
    start_date:    newStartDate,
    area:          area         !== undefined ? (area ? area.trim() : null) : existing.area,
    total_effort:  total_effort !== undefined ? (total_effort || null) : existing.total_effort,
    task_type:     safeType ?? existing.task_type ?? 'OKR',
    prd_link:      prd_link     !== undefined ? (prd_link  || null) : existing.prd_link,
    jira_link:     jira_link    !== undefined ? serializeJiraLinks(jira_link) : existing.jira_link,
    slack_channel: slack_channel !== undefined ? (slack_channel || null) : existing.slack_channel,
    details:       details      !== undefined ? (details   || null) : existing.details,
    plan_link:     plan_link    !== undefined ? (plan_link || null) : existing.plan_link,
    updated_at:    now,
  });

  if (assignees !== undefined) {
    await storage.setAssignees(req.params.id, assignees, newStartDate, newDueDate);
  }

  res.json(await getTaskWithUpdates(req.params.id));
}));

// PUT /api/tasks/:id/assignees/:ldap  — patch a single assignee's dates
app.put('/api/tasks/:id/assignees/:ldap', asyncRoute(async (req, res) => {
  const taskExists = await storage.getTask(req.params.id);
  if (!taskExists) return res.status(404).json({ error: 'Task not found' });

  const row = await storage.findAssignee(req.params.id, req.params.ldap);
  if (!row) return res.status(404).json({ error: 'Assignee not found on this task' });

  const { start_date, end_date } = req.body;
  await storage.updateAssigneeDates(
    req.params.id, req.params.ldap,
    start_date || null, end_date || null,
  );
  await storage.touchTaskUpdatedAt(req.params.id, new Date().toISOString());

  res.json(await getTaskWithUpdates(req.params.id));
}));

// POST /api/tasks/:id/updates
app.post('/api/tasks/:id/updates', asyncRoute(async (req, res) => {
  const existing = await storage.getTask(req.params.id);
  if (!existing) return res.status(404).json({ error: 'Task not found' });

  const { note, status: noteStatus } = req.body;
  if (!note || !note.trim()) return res.status(400).json({ error: 'note is required' });

  const statusSnapshot = noteStatus || existing.status;
  const now = new Date().toISOString();
  await storage.addUpdate(req.params.id, note.trim(), statusSnapshot, now);
  await storage.touchTaskUpdatedAt(req.params.id, now);

  res.json(await getTaskWithUpdates(req.params.id));
}));

// PUT /api/tasks/:id/weekly-summary
// Snap a date string to the next Thursday on or after that date
function snapToThursday(dateStr) {
  const d = new Date(dateStr + 'T00:00:00Z');
  const daysUntil = (4 - d.getUTCDay() + 7) % 7;
  d.setUTCDate(d.getUTCDate() + daysUntil);
  return d.toISOString().split('T')[0];
}
app.put('/api/tasks/:id/weekly-summary', asyncRoute(async (req, res) => {
  const existing = await storage.getTask(req.params.id);
  if (!existing) return res.status(404).json({ error: 'Task not found' });

  const { week_start, note, status } = req.body;
  if (!week_start || !note?.trim()) return res.status(400).json({ error: 'week_start and note required' });
  const snappedWeekStart = snapToThursday(week_start);

  const now = new Date().toISOString();
  const effectiveStatus = status || existing.status;

  await storage.upsertWeeklySummary(req.params.id, snappedWeekStart, note.trim(), effectiveStatus, now);

  if (status && status !== existing.status) {
    await storage.setTaskStatus(req.params.id, status, now);
  }

  res.json(await getTaskWithUpdates(req.params.id));
}));

// ── DEPRECATED: Pengu AI Chat ─────────────────────────────────────────────────
// Superseded by /pax (Claude Code slash command). See pengu.js to re-enable.
// Note: pengu.js still references the old `db` handle directly; reviving it
// will require porting it to the storage interface.
// require('./pengu')(app, db, { TEAM, TEAM_DISPLAY, STATUSES, REQUEST_STATUSES, PRIORITIES, getNextId, getTaskWithUpdates, setAssignees });
// ─────────────────────────────────────────────────────────────────────────────


// DELETE /api/tasks/:id
app.delete('/api/tasks/:id', asyncRoute(async (req, res) => {
  const existing = await storage.getTask(req.params.id);
  if (!existing) return res.status(404).json({ error: 'Task not found' });
  await storage.deleteTask(req.params.id);
  res.json({ success: true });
}));

// GET /api/backup
app.get('/api/backup', asyncRoute(async (req, res) => {
  const [tasks, updates, allAssignees] = await Promise.all([
    storage.listTasks(),
    storage.listAllUpdates(),
    storage.listAllAssignees(),
  ]);
  const assigneesByTask = new Map();
  for (const a of allAssignees) {
    if (!assigneesByTask.has(a.task_id)) assigneesByTask.set(a.task_id, []);
    assigneesByTask.get(a.task_id).push(a);
  }

  const data = {
    exported_at: new Date().toISOString(),
    version: '2.0',
    tasks: tasks.map(task => {
      const assignees = assigneesByTask.get(task.id) || [];
      return {
        ...hydrateTask(task, assignees),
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
}));

// ── Error handler ─────────────────────────────────────────────────────────────
app.use((err, req, res, next) => {
  console.error(err);
  res.status(500).json({ error: err.message || 'internal error' });
});

// ── Start ─────────────────────────────────────────────────────────────────────
(async () => {
  await storage.init();
  app.listen(PORT, () => {
    console.log(`\n  Manager Assistant running on port ${PORT}`);
    console.log(`  Storage: ${(process.env.STORAGE_DRIVER || 'sqlite').toLowerCase()}\n`);
  });
})().catch((err) => {
  console.error('Failed to start:', err);
  process.exit(1);
});
