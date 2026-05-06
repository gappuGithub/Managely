'use strict';

const Database = require('better-sqlite3');
const path = require('path');
const fs = require('fs');
const StorageClient = require('./StorageClient');

class SqliteStorageClient extends StorageClient {
  constructor({ dbPath } = {}) {
    super();
    this.dbPath = dbPath || path.join(__dirname, '..', 'db', 'tasks.db');
    this.db = null;
  }

  async init() {
    fs.mkdirSync(path.dirname(this.dbPath), { recursive: true });
    this.db = new Database(this.dbPath);
    this.db.pragma('journal_mode = WAL');
    this.db.pragma('foreign_keys = ON');

    const db = this.db;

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
        FOREIGN KEY (task_id) REFERENCES tasks(id) ON DELETE CASCADE
      );

      CREATE TABLE IF NOT EXISTS task_updates (
        id         INTEGER PRIMARY KEY AUTOINCREMENT,
        task_id    TEXT NOT NULL,
        note       TEXT NOT NULL,
        created_at TEXT NOT NULL,
        FOREIGN KEY (task_id) REFERENCES tasks(id) ON DELETE CASCADE
      );
    `);

    // Idempotent additive migrations on tasks
    try { db.exec("ALTER TABLE tasks ADD COLUMN task_type TEXT NOT NULL DEFAULT 'OKR'"); } catch (e) {}
    try { db.exec('ALTER TABLE tasks ADD COLUMN prd_link TEXT'); } catch (e) {}
    try { db.exec('ALTER TABLE tasks ADD COLUMN jira_link TEXT'); } catch (e) {}
    try { db.exec('ALTER TABLE tasks ADD COLUMN slack_channel TEXT'); } catch (e) {}
    try { db.exec('ALTER TABLE tasks ADD COLUMN details TEXT'); } catch (e) {}
    try { db.exec('ALTER TABLE tasks ADD COLUMN plan_link TEXT'); } catch (e) {}
    try { db.exec("INSERT OR IGNORE INTO counters (name, value) VALUES ('req_id', 0)"); } catch (e) {}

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

    // Idempotent additive migrations on task_updates
    try { db.exec('ALTER TABLE task_updates ADD COLUMN status TEXT'); } catch (e) {}
    try { db.exec('ALTER TABLE task_updates ADD COLUMN is_auto INTEGER DEFAULT 0'); } catch (e) {}
    try { db.exec("ALTER TABLE task_updates ADD COLUMN source TEXT DEFAULT 'web'"); } catch (e) {}
    try { db.exec('ALTER TABLE task_updates ADD COLUMN author TEXT'); } catch (e) {}

    // Drop UNIQUE(task_id, ldap) so the same person can have multiple date ranges
    try {
      const hasUnique = db.prepare(
        "SELECT sql FROM sqlite_master WHERE type='table' AND name='task_assignees'"
      ).get();
      if (hasUnique && hasUnique.sql.includes('UNIQUE')) {
        db.exec(`
          CREATE TABLE task_assignees_new (
            id         INTEGER PRIMARY KEY AUTOINCREMENT,
            task_id    TEXT NOT NULL,
            ldap       TEXT NOT NULL,
            start_date TEXT,
            end_date   TEXT,
            is_primary INTEGER NOT NULL DEFAULT 0,
            FOREIGN KEY (task_id) REFERENCES tasks(id) ON DELETE CASCADE
          );
          INSERT INTO task_assignees_new SELECT * FROM task_assignees;
          DROP TABLE task_assignees;
          ALTER TABLE task_assignees_new RENAME TO task_assignees;
        `);
      }
    } catch (e) {}

    // Status migration (old → new enum)
    const STATUS_MIGRATIONS = {
      'Open': 'On Track',
      'In Progress': 'On Track',
      'Deferred': 'Deprioritized',
      'Done': '100% Ramped',
      'Complete': '100% Ramped',
    };
    Object.entries(STATUS_MIGRATIONS).forEach(([oldStatus, nextStatus]) => {
      db.prepare('UPDATE tasks SET status = ? WHERE status = ?').run(nextStatus, oldStatus);
    });
  }

  async close() {
    if (this.db) {
      this.db.close();
      this.db = null;
    }
  }

  // ── IDs ────────────────────────────────────────────────────────────────────
  async getNextId(type = 'OKR') {
    const [name, prefix] = type === 'Request' ? ['req_id', 'REQ'] : ['task_id', 'OKR'];
    this.db.prepare('UPDATE counters SET value = value + 1 WHERE name = ?').run(name);
    const { value } = this.db.prepare('SELECT value FROM counters WHERE name = ?').get(name);
    return `${prefix}-${String(value).padStart(3, '0')}`;
  }

  // ── Tasks ──────────────────────────────────────────────────────────────────
  async listTasks() {
    return this.db.prepare('SELECT * FROM tasks ORDER BY created_at DESC').all();
  }

  async getTask(id) {
    return this.db.prepare('SELECT * FROM tasks WHERE id = ?').get(id) || null;
  }

  async getUpdatesForTask(taskId) {
    return this.db.prepare(
      'SELECT * FROM task_updates WHERE task_id = ? ORDER BY created_at ASC'
    ).all(taskId);
  }

  async getWeeklySummariesForTask(taskId) {
    return this.db.prepare(
      'SELECT * FROM task_weekly_summaries WHERE task_id = ? ORDER BY week_start DESC'
    ).all(taskId);
  }

  async createTask(record) {
    const {
      id, title, requestor, status, priority, eta, due_date, start_date, area,
      total_effort, task_type, prd_link, jira_link, details, slack_channel,
      plan_link, created_at, updated_at,
    } = record;
    this.db.prepare(`
      INSERT INTO tasks (id, title, requestor, status, priority, eta, due_date, start_date, area, total_effort, task_type, prd_link, jira_link, details, slack_channel, plan_link, created_at, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      id, title, requestor, status, priority, eta, due_date, start_date, area,
      total_effort, task_type, prd_link, jira_link, details, slack_channel,
      plan_link, created_at, updated_at,
    );
  }

  async updateTask(id, patch) {
    const {
      title, requestor, status, priority, eta, due_date, start_date, area,
      total_effort, task_type, prd_link, jira_link, slack_channel, details,
      plan_link, updated_at,
    } = patch;
    this.db.prepare(`
      UPDATE tasks SET
        title         = ?,
        requestor     = ?,
        status        = ?,
        priority      = ?,
        eta           = ?,
        due_date      = ?,
        start_date    = ?,
        area          = ?,
        total_effort  = ?,
        task_type     = ?,
        prd_link      = ?,
        jira_link     = ?,
        slack_channel = ?,
        details       = ?,
        plan_link     = ?,
        updated_at    = ?
      WHERE id = ?
    `).run(
      title, requestor, status, priority, eta, due_date, start_date, area,
      total_effort, task_type, prd_link, jira_link, slack_channel, details,
      plan_link, updated_at, id,
    );
  }

  async deleteTask(id) {
    this.db.prepare('DELETE FROM tasks WHERE id = ?').run(id);
  }

  async touchTaskUpdatedAt(id, updatedAt) {
    this.db.prepare('UPDATE tasks SET updated_at = ? WHERE id = ?').run(updatedAt, id);
  }

  async setTaskStatus(id, status, updatedAt) {
    this.db.prepare('UPDATE tasks SET status = ?, updated_at = ? WHERE id = ?')
      .run(status, updatedAt, id);
  }

  // ── Assignees ──────────────────────────────────────────────────────────────
  async listAllAssignees() {
    return this.db.prepare(
      'SELECT * FROM task_assignees ORDER BY is_primary DESC, id ASC'
    ).all();
  }

  async getAssignees(taskId) {
    return this.db.prepare(
      'SELECT ldap, start_date, end_date, is_primary FROM task_assignees WHERE task_id = ? ORDER BY is_primary DESC, id ASC'
    ).all(taskId);
  }

  async findAssignee(taskId, ldap) {
    return this.db.prepare(
      'SELECT id FROM task_assignees WHERE task_id = ? AND ldap = ?'
    ).get(taskId, ldap) || null;
  }

  async setAssignees(taskId, list, fallbackStart, fallbackEnd) {
    const setTx = this.db.transaction((tid, items, fStart, fEnd) => {
      this.db.prepare('DELETE FROM task_assignees WHERE task_id = ?').run(tid);
      const insert = this.db.prepare(`
        INSERT INTO task_assignees (task_id, ldap, start_date, end_date, is_primary)
        VALUES (?, ?, ?, ?, ?)
      `);
      items.forEach((a, i) => {
        insert.run(
          tid,
          a.ldap,
          a.start_date || fStart || null,
          a.end_date   || fEnd   || null,
          i === 0 ? 1 : 0,
        );
      });
    });
    setTx(taskId, list, fallbackStart, fallbackEnd);
  }

  async updateAssigneeDates(taskId, ldap, startDate, endDate) {
    this.db.prepare(
      'UPDATE task_assignees SET start_date = ?, end_date = ? WHERE task_id = ? AND ldap = ?'
    ).run(startDate, endDate, taskId, ldap);
  }

  // ── Updates ────────────────────────────────────────────────────────────────
  async listAllUpdates() {
    return this.db.prepare(
      'SELECT * FROM task_updates ORDER BY created_at ASC'
    ).all();
  }

  async addUpdate(taskId, note, status, createdAt) {
    this.db.prepare(
      'INSERT INTO task_updates (task_id, note, status, created_at) VALUES (?, ?, ?, ?)'
    ).run(taskId, note, status, createdAt);
  }

  // ── Weekly summaries ───────────────────────────────────────────────────────
  async listAllWeeklySummaries() {
    return this.db.prepare(
      'SELECT * FROM task_weekly_summaries ORDER BY week_start DESC'
    ).all();
  }

  async upsertWeeklySummary(taskId, weekStart, note, status, updatedAt) {
    this.db.prepare(`
      INSERT INTO task_weekly_summaries (task_id, week_start, note, status, updated_at)
      VALUES (?, ?, ?, ?, ?)
      ON CONFLICT(task_id, week_start) DO UPDATE SET
        note=excluded.note,
        status=excluded.status,
        updated_at=excluded.updated_at
    `).run(taskId, weekStart, note, status, updatedAt);
  }
}

module.exports = SqliteStorageClient;
