'use strict';

const SqliteStorageClient = require('./SqliteStorageClient');

/**
 * Factory that returns a StorageClient instance based on STORAGE_DRIVER.
 *
 * Supported drivers:
 *   - "sqlite" (default) — uses better-sqlite3, DB file at DB_PATH
 *   - "mysql"            — not yet implemented (Phase 2)
 */
function createStorageClient() {
  const driver = (process.env.STORAGE_DRIVER || 'sqlite').toLowerCase();

  if (driver === 'sqlite') {
    return new SqliteStorageClient({ dbPath: process.env.DB_PATH });
  }

  if (driver === 'mysql') {
    throw new Error('STORAGE_DRIVER=mysql is not yet implemented (Phase 2)');
  }

  throw new Error(`Unknown STORAGE_DRIVER: ${driver}`);
}

module.exports = { createStorageClient };
