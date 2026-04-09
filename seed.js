// seed.js — drops and recreates the DB with the 14 spreadsheet tasks
// Run with: node seed.js
const Database = require('better-sqlite3');
const path = require('path');
const fs   = require('fs');

const DB_PATH = process.env.DB_PATH || path.join(__dirname, 'db', 'tasks.db');

fs.mkdirSync(path.dirname(DB_PATH), { recursive: true });

if (fs.existsSync(DB_PATH)) {
  fs.unlinkSync(DB_PATH);
  console.log('  Deleted old DB');
}

const db = new Database(DB_PATH);
db.pragma('journal_mode = WAL');
db.pragma('foreign_keys = ON');

db.exec(`
  CREATE TABLE counters (
    name  TEXT PRIMARY KEY,
    value INTEGER NOT NULL DEFAULT 0
  );
  INSERT INTO counters (name, value) VALUES ('task_id', 0);

  CREATE TABLE tasks (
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

  CREATE TABLE task_assignees (
    id         INTEGER PRIMARY KEY AUTOINCREMENT,
    task_id    TEXT NOT NULL,
    ldap       TEXT NOT NULL,
    start_date TEXT,
    end_date   TEXT,
    is_primary INTEGER NOT NULL DEFAULT 0,
    FOREIGN KEY (task_id) REFERENCES tasks(id) ON DELETE CASCADE,
    UNIQUE(task_id, ldap)
  );

  CREATE TABLE task_updates (
    id         INTEGER PRIMARY KEY AUTOINCREMENT,
    task_id    TEXT NOT NULL,
    note       TEXT NOT NULL,
    created_at TEXT NOT NULL,
    FOREIGN KEY (task_id) REFERENCES tasks(id) ON DELETE CASCADE
  );
`);

// ── Seed data (from spreadsheet image) ───────────────────────────────────────
// Dates are all 2026.  start_date = reasonable project start.
// due_date = Code Complete column from spreadsheet.
// Per-person dates default to task-level start/due (user refines later).
const TASKS = [
  {
    area:       'Infra',
    title:      '[CM Migration] DEPEND-85902, DEPEND-85856, DEPEND-85845, DEPEND-85843, DEPEND-85844',
    assignees:  ['zhju'],
    start_date: '2026-01-05',
    due_date:   '2026-01-16',
    status:     'Done',
    priority:   'P0',
    updates: [
      'Kicked off migration. All five DEPENDs in scope.',
      'All PRs merged. ~1 week of follow-up work remaining for Q3 cleanup.',
      'Code complete. Migration done.',
    ],
  },
  {
    area:       'Infra',
    title:      'Gaap framework: DEPEND-71126, DEPEND-71125',
    assignees:  ['viagniho', 'nwouters'],
    start_date: '2026-02-03',
    due_date:   '2026-02-27',
    status:     'Blocked',
    priority:   'P0',
    updates: [
      'Started gaap nearline migration work. Doc in progress.',
      'Gaap nearline migration doc under review.',
      'Blocked on reviewer availability. ETA slipping.',
    ],
  },
  {
    area:       'Infra',
    title:      'POC (Samza->Flink: DEPEND-76065)',
    assignees:  ['yifang', 'zhju'],
    start_date: '2026-02-16',
    due_date:   '2026-03-20',
    status:     'In Progress',
    priority:   'P1',
    updates: [
      'Initial Flink job scaffolding done.',
      'Pilot job deployed. Yiwei working on testing next week.',
      'On track for 3/20.',
    ],
  },
  {
    area:       'LMS Integrations',
    title:      'Canvas LTI 1.3 header update',
    assignees:  ['yifang'],
    start_date: '2026-01-05',
    due_date:   '2026-01-13',
    status:     'Done',
    priority:   'P1',
    updates: [
      'LTI 1.3 header changes implemented.',
      'Deployed and verified. Code complete.',
    ],
  },
  {
    area:       'LMS Integrations',
    title:      'Workday content push per license',
    assignees:  ['zhju'],
    start_date: '2026-01-26',
    due_date:   '2026-02-13',
    status:     'Done',
    priority:   'P1',
    updates: [
      'Content push logic implemented. Testing against staging.',
      'Lix ramp complete. Code complete as of 2/13.',
    ],
  },
  {
    area:       'LMS Integrations',
    title:      'LMS: SAP SAML Migration',
    assignees:  ['vbhatt'],
    start_date: '2026-02-23',
    due_date:   '2026-03-27',
    status:     'In Progress',
    priority:   'P0',
    updates: [
      '[3/1] Kicked off SAML migration planning.',
      '[3/6] SAML migration RFC submitted for review.',
    ],
  },
  {
    area:       'IM',
    title:      'Profile signal SDUI migration',
    assignees:  ['alma'],
    start_date: '2026-02-09',
    due_date:   '2026-03-06',
    status:     'Done',
    priority:   'P0',
    updates: [
      'FE integration remaining. Backend changes are ready.',
      'API call failed — investigating. FE testing using mock data.',
      'Unblocked. Code complete 3/6.',
    ],
  },
  {
    area:       'TArch',
    title:      'Localization: Generate skills and role descriptions into FR, DE, JP',
    assignees:  ['djung', 'oahmad'],
    start_date: '2026-02-02',
    due_date:   '2026-02-27',
    status:     'Done',
    priority:   'P1',
    updates: [
      'Translation pipeline set up. FR, DE, JP locales configured.',
      'Code complete and merged. Ramped to 1112 and GSBOA.',
    ],
  },
  {
    area:       'TArch',
    title:      'GPT Migration for TArch (skill/desc gen)',
    assignees:  ['djung'],
    start_date: '2026-02-09',
    due_date:   '2026-02-27',
    status:     'Done',
    priority:   'P1',
    updates: [
      'WIP — AIC migration work started.',
      'GPT migration complete. PR merged.',
    ],
  },
  {
    area:       'TArch',
    title:      'Bulk-Publish Updated Partial Role Data as Role Guides post-ingestion',
    assignees:  ['arawat', 'oahmad'],
    start_date: '2026-03-02',
    due_date:   '2026-03-31',
    status:     'In Progress',
    priority:   'P2',
    updates: [
      'PR is out for initial scaffolding.',
    ],
  },
  {
    area:       'TArch',
    title:      'Ensure updates from HCM integration always publish when auto-publish is on',
    assignees:  ['djung'],
    start_date: '2026-03-16',
    due_date:   '2026-04-10',
    status:     'Open',
    priority:   'P2',
    updates: [
      'Not started yet. Blocked behind bulk-publish task.',
    ],
  },
  {
    area:       'TArch',
    title:      'Filters: Allow admins to filter roles by metadata',
    assignees:  ['arawat', 'oahmad'],
    start_date: '2026-02-23',
    due_date:   '2026-03-25',
    status:     'In Progress',
    priority:   'P1',
    updates: [
      'Figma designs reviewed. Starting implementation.',
      'Filter components built for Status and Job Family. Made By filter WIP.',
    ],
  },
  {
    area:       'TArch',
    title:      'SAP HCM Integration - API research',
    assignees:  ['vbhatt'],
    start_date: '2026-03-16',
    due_date:   '2026-04-15',
    status:     'Open',
    priority:   'P2',
    updates: [
      'Not started. Pending kick-off meeting with SAP team.',
    ],
  },
  {
    area:       'Career Hub',
    title:      'Projects & gigs',
    assignees:  ['sibhargava', 'alma'],
    start_date: '2026-02-23',
    due_date:   '2026-03-31',
    status:     'In Progress',
    priority:   'P1',
    updates: [
      'Core matching logic implemented.',
      'Oncall this week — no progress. Will resume next week.',
    ],
  },
];

const insertTask = db.prepare(`
  INSERT INTO tasks (id, title, requestor, status, priority, due_date, start_date, area, created_at, updated_at)
  VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
`);
const insertAssignee = db.prepare(`
  INSERT INTO task_assignees (task_id, ldap, start_date, end_date, is_primary)
  VALUES (?, ?, ?, ?, ?)
`);
const insertUpdate = db.prepare(
  'INSERT INTO task_updates (task_id, note, created_at) VALUES (?, ?, ?)'
);

console.log('\nSeeding Delegation Board...\n');
console.log(`  ${'ID'.padEnd(6)} ${'Area'.padEnd(18)} ${'Assignee(s)'.padEnd(24)} Title`);
console.log(`  ${'─'.repeat(80)}`);

const seedAll = db.transaction(() => {
  TASKS.forEach((t, i) => {
    const id  = `T-${String(i + 1).padStart(3, '0')}`;
    const now = new Date().toISOString();

    insertTask.run(id, t.title, 'viagniho', t.status || 'Open', t.priority || 'P1',
      t.due_date, t.start_date, t.area, now, now);

    t.assignees.forEach((ldap, ai) => {
      insertAssignee.run(id, ldap, t.start_date, t.due_date, ai === 0 ? 1 : 0);
    });

    (t.updates || []).forEach((note, ui) => {
      // Space out update timestamps so history renders in order
      const ts = new Date(Date.now() - (t.updates.length - 1 - ui) * 86400000 * 3).toISOString();
      insertUpdate.run(id, note, ts);
    });

    const pocs = t.assignees.join('+');
    console.log(`  ${id.padEnd(6)} ${(t.area||'').padEnd(18)} ${pocs.padEnd(24)} ${t.title.slice(0, 48)}`);
  });

  db.prepare('UPDATE counters SET value = ? WHERE name = ?').run(TASKS.length, 'task_id');
});

seedAll();

const count = db.prepare('SELECT COUNT(*) as c FROM tasks').get().c;
console.log(`\n${'─'.repeat(82)}`);
console.log(`\n  Seeded ${count} tasks successfully.`);
console.log(`  Run:  npm start  →  server starts on port 3737\n`);
db.close();
