'use strict';

/**
 * Abstract storage contract for Managely.
 *
 * All methods are async. Concrete drivers (SqliteStorageClient, MySqlStorageClient)
 * must override every method below. Route handlers in server.js should never
 * touch a database driver directly — they go through this interface.
 *
 * Timestamps (created_at, updated_at) are passed in by callers as ISO strings,
 * not generated inside the storage layer. This keeps storage pure (no clock
 * dependency) and lets route handlers reuse a single `now` across multiple calls.
 */
class StorageClient {
  // ── Lifecycle ──────────────────────────────────────────────────────────────
  async init() { throw new Error('not implemented'); }
  async close() { throw new Error('not implemented'); }

  // ── IDs ────────────────────────────────────────────────────────────────────
  async getNextId(type) { throw new Error('not implemented'); }

  // ── Tasks ──────────────────────────────────────────────────────────────────
  async listTasks() { throw new Error('not implemented'); }
  async getTask(id) { throw new Error('not implemented'); }
  async getUpdatesForTask(taskId) { throw new Error('not implemented'); }
  async getWeeklySummariesForTask(taskId) { throw new Error('not implemented'); }
  async createTask(record) { throw new Error('not implemented'); }
  async updateTask(id, patch) { throw new Error('not implemented'); }
  async deleteTask(id) { throw new Error('not implemented'); }
  async touchTaskUpdatedAt(id, updatedAt) { throw new Error('not implemented'); }
  async setTaskStatus(id, status, updatedAt) { throw new Error('not implemented'); }

  // ── Assignees ──────────────────────────────────────────────────────────────
  async listAllAssignees() { throw new Error('not implemented'); }
  async getAssignees(taskId) { throw new Error('not implemented'); }
  async findAssignee(taskId, ldap) { throw new Error('not implemented'); }
  async setAssignees(taskId, list, fallbackStart, fallbackEnd) { throw new Error('not implemented'); }
  async updateAssigneeDates(taskId, ldap, startDate, endDate) { throw new Error('not implemented'); }

  // ── Updates ────────────────────────────────────────────────────────────────
  async listAllUpdates() { throw new Error('not implemented'); }
  async addUpdate(taskId, note, status, createdAt) { throw new Error('not implemented'); }

  // ── Weekly summaries ───────────────────────────────────────────────────────
  async listAllWeeklySummaries() { throw new Error('not implemented'); }
  async upsertWeeklySummary(taskId, weekStart, note, status, updatedAt) { throw new Error('not implemented'); }
}

module.exports = StorageClient;
