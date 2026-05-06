# MySQL Migration Plan

Status: **planning, not yet started**. Approved 2026-05-06. Work to be done on a feature branch.

## Goal

Replace the local SQLite database (`storage/tasks.db`) with a LinkedIn-hosted MySQL instance. The migration is structured around an interface-based abstraction (`StorageClient`) so the SQLite path can stay around as a local-dev convenience.

Approach: develop and validate everything locally (laptop) against a copy of prod data, then do a separate cutover step on `viagniho-ld1` once local parity is confirmed.

## Current state (as of planning)

- DB driver: `better-sqlite3` (synchronous). All call sites use `db.prepare(...).run/get/all(...)` inline.
- Schema: `tasks`, `task_assignees`, `task_updates`, `task_weekly_summaries`, `counters`. Set up idempotently in `server.js:20-117` with `CREATE TABLE IF NOT EXISTS` plus `try { ALTER TABLE … } catch {}` blocks for additive migrations.
- DB call sites:
  - `server.js` — ~30 inline DB calls across 8 route handlers.
  - `pengu.js` — receives `db` as a parameter; deprecated (require commented out at `server.js:450`).
  - `seed.js` — one-time seeding.
- Live deployment: persistent tmux session on `viagniho-ld1`, port 3737. SQLite file at `~/Managely/db/tasks.db`.

## The big constraint: sync → async

`better-sqlite3` is synchronous; any MySQL driver (`mysql2/promise`) is async. The interface must be async so MySQL doesn't block the event loop. Every route handler in `server.js` becomes `async`, every `db.prepare(...).run(...)` becomes `await storage.xxx(...)`. Mechanical but not optional.

## Architecture

Storage clients live in `storage/` (not `storage/`, which is gitignored because it holds the SQLite file).

```
storage/
  StorageClient.js          — abstract base (the "interface")
  SqliteStorageClient.js    — wraps better-sqlite3, returns Promises
  MySqlStorageClient.js     — uses mysql2/promise pool
  index.js                  — factory: picks impl from STORAGE_DRIVER env var
  schema.mysql.sql          — canonical MySQL DDL
  migrations/
    sqlite-to-mysql.js      — one-time data copy script

db/
  tasks.db                  — SQLite database file (gitignored)
```

Initial `StorageClient` contract — mirrors current call sites so Phase 1 stays a mechanical refactor:

| Group | Methods |
|---|---|
| Lifecycle | `init()`, `close()` |
| IDs | `getNextId(type)` |
| Tasks | `listTasks()`, `getTask(id)`, `createTask(record)`, `updateTask(id, patch)`, `deleteTask(id)`, `touchTaskUpdatedAt(id)` |
| Assignees | `listAllAssignees()`, `getAssignees(taskId)`, `setAssignees(taskId, list, fallbackStart, fallbackEnd)`, `updateAssigneeDates(taskId, ldap, dates)` |
| Updates | `listAllUpdates()`, `addUpdate(taskId, note, status, source?, author?)` |
| Weekly summaries | `listAllWeeklySummaries()`, `upsertWeeklySummary(taskId, weekStart, note, status)` |

`setAssignees` and `upsertWeeklySummary` stay as single methods (not exposed as delete + insert pairs) so each impl can wrap them in a transaction internally.

### Future refactor (parked)

Long-term, the StorageClient should expose only CRUD primitives (`insertTask`, `selectTaskById`, etc.). The business helpers (`hydrateTask`, `setAssignees`-with-fallbacks, status side-effects from weekly summaries) should move to a service layer above. **Not in scope for this migration** — Phase 1 keeps the current shape so the diff is mechanical.

## Decisions made

- **`pengu.js` and `seed.js`**: leave alone for this migration. Both are tangential to the storage abstraction. Cleanup belongs in a separate follow-up PR if desired. (`pengu.js` is already deprecated; `seed.js` is one-off bootstrap that's no longer needed now that we have prod data.)
- **Local MySQL during development**: Docker (`mysql:8` container), so we can blow it away and re-run the migrator cleanly.
- **Keep SQLite for local dev**: yes — default `STORAGE_DRIVER=sqlite` for `npm run dev`, `mysql` for prod. Real benefit of having the abstraction.
- **JSON columns**: `jira_link` stays as TEXT/VARCHAR holding a JSON-encoded string in both impls. Don't switch to native MySQL JSON column — keeps the contract honest across both drivers.
- **Timestamps**: ISO timestamp strings stay in `VARCHAR(32)` columns in MySQL (not `DATETIME`) to avoid round-trip surprises during cutover.
- **Status migrations on startup** (`server.js:114`): keep — idempotent, no harm.
- **Idempotent `try { ALTER }` pattern**: drop in MySQL impl. Canonical schema lives in `schema.mysql.sql`; we start fresh.

## Decisions pending

1. **Prod MySQL connection style** — plain user/password, Mint cert, D2-routed? Determines `MySqlStorageClient` constructor signature. Doesn't block Phases 1–2.

## Phased plan

### Phase 0 — Pull prod data down to laptop

- On `viagniho-ld1`: produce a clean snapshot (DB uses WAL mode per `server.js:16`, so plain `cp tasks.db` can miss recent writes in `tasks.db-wal`).
  ```bash
  sqlite3 ~/Managely/db/tasks.db ".backup /tmp/tasks.db.snapshot"
  ```
  No downtime needed.
- `scp` to laptop, place at `~/IdeaProjects/Managely/db/tasks.db.prod` (don't clobber local `tasks.db`).
- Locally validate: `DB_PATH=./db/tasks.db.prod npm start`, walk Board / Gantt / Tracker. This is our baseline before any code changes.

### Phase 1 — Introduce the interface (local, SQLite-only, no behavior change)

Self-contained PR. No risk to production.

1. Add `storage/StorageClient.js` with abstract contract (each method `throw new Error('not implemented')`).
2. Add `storage/SqliteStorageClient.js`. Move all SQLite logic out of `server.js`. Schema bootstrap (lines 20-117) lives in `init()`. Every method `async`, returns Promise (trivial wrapping since better-sqlite3 is sync).
3. Add `storage/index.js` factory keyed off `STORAGE_DRIVER` (default `sqlite`).
4. Refactor `server.js` route handlers to `async`, replace inline DB calls with `await storage.xxx(...)`. Pure-transform helpers (`hydrateTask`, `parseJiraLinks`, `serializeJiraLinks`) stay in `server.js`.
5. Add `storage/contractTests.js` (parameterizable suite) and `storage/SqliteStorageClient.test.js` (SQLite wiring). `npm test` script via Node's built-in test runner — no new dependencies.
6. Local smoke test against `tasks.db.prod`: full UI walkthrough + writes (create task, edit, weekly summary, assignee dates, delete). Verify against `tasks.db.prod` (read-only paths) and a fresh local DB (write paths).

Watch out for: missing `await` in route handlers — silently returns `[object Promise]` in JSON responses. Grep for `storage\.` without `await` after refactor.

Estimated effort: ~1 day.

### Phase 2 — MySQL implementation (local, against local Docker MySQL)

1. Spin up local MySQL:
   ```bash
   docker run --name managely-mysql \
     -e MYSQL_ROOT_PASSWORD=root \
     -e MYSQL_DATABASE=managely \
     -p 3306:3306 -d mysql:8
   ```
2. Add `mysql2` dependency.
3. Write `storage/schema.mysql.sql`. Translation notes from existing SQLite schema:
   - `INTEGER PRIMARY KEY AUTOINCREMENT` → `INT AUTO_INCREMENT PRIMARY KEY`
   - `is_primary INTEGER`, `is_auto INTEGER` → `TINYINT(1)`
   - `INSERT OR IGNORE` → `INSERT IGNORE`
   - `ON CONFLICT(task_id, week_start) DO UPDATE SET` → `ON DUPLICATE KEY UPDATE` (with `UNIQUE KEY (task_id, week_start)` index)
   - ISO timestamp `TEXT` columns → `VARCHAR(32)` (per decision above)
   - `jira_link` stays `TEXT`
   - Drop the additive `try { ALTER }` blocks — schema is canonical
4. Write `storage/MySqlStorageClient.js` mirroring SqliteStorageClient. Use a connection pool (~10 conns). Wrap multi-statement ops (`setAssignees`, `upsertWeeklySummary` with status side-effect) in `BEGIN`/`COMMIT`.
5. Counter atomicity: `UPDATE counters SET value=LAST_INSERT_ID(value+1) WHERE name=?` then read `LAST_INSERT_ID()` — atomic in one round-trip.
6. Write `storage/migrations/sqlite-to-mysql.js`:
   - Opens both DBs.
   - Validates MySQL target is empty (unless `--force`).
   - Copies in FK order: `counters` → `tasks` → `task_assignees` → `task_updates` → `task_weekly_summaries`.
   - Single MySQL transaction.
   - Prints row counts before/after for each table; fails on mismatch.
7. Add SIGTERM handler in `server.js` to call `await storage.close()` (pool.end).
8. Run migrator against `tasks.db.prod` → local MySQL.
9. Run server with `STORAGE_DRIVER=mysql MYSQL_HOST=127.0.0.1 MYSQL_USER=root MYSQL_PASSWORD=root MYSQL_DATABASE=managely npm start`.
10. Walk the UI again. Should be visually identical to the SQLite-backed run with `tasks.db.prod`. Iterate (drop + re-migrate) until parity is solid.

Estimated effort: ~1 day.

### Phase 3 — Prod cutover (only after local parity is confirmed)

Prereqs: prod MySQL provisioned, connection style locked in (decision pending #1).

1. On `viagniho-ld1`: `sqlite3 ~/Managely/db/tasks.db ".backup /tmp/tasks.db.cutover"`. scp to wherever the migrator runs.
2. Run `MySqlStorageClient.init()` against prod MySQL (creates schema from `schema.mysql.sql`).
3. Run migrator: `tasks.db.cutover` → prod MySQL. Verify counts.
4. `tmux kill-session -t managely` on `viagniho-ld1`.
5. Restart tmux session with new env:
   ```bash
   tmux new-session -d -s managely \
     'PORT=3737 STORAGE_DRIVER=mysql MYSQL_HOST=... MYSQL_USER=... MYSQL_PASSWORD=... MYSQL_DATABASE=... node server.js'
   ```
6. Smoke test: UI + `/pax:chat list all blocked tasks` + create/edit a test task.
7. Keep SQLite file in place on box for ≥1 week as rollback escape hatch (flip `STORAGE_DRIVER=sqlite DB_PATH=...` and restart).

Estimated time: ~30 min once MySQL is reachable.

### Phase 4 — Cleanup (later, separate effort)

- Keep `SqliteStorageClient` for local dev. Document `STORAGE_DRIVER` env var in README.
- Eventually do the service-layer refactor (move business helpers off the StorageClient), per "Future refactor" note above.

## Risks / gotchas

- **Async refactor blast radius**: missing `await` is the #1 risk. Mitigation: grep audit + manual UI walkthrough.
- **WAL snapshot**: don't `cp tasks.db` alone. Use `sqlite3 .backup`.
- **`setAssignees` transaction safety**: in SQLite, sync ops never partially fail. In MySQL, must be `BEGIN`/`COMMIT`-wrapped.
- **Connection lifecycle**: SQLite has none; MySQL pool needs `pool.end()` on SIGTERM.
- **Status migrations** (`server.js:114`): keep idempotent block as safety net even though prod data has already been migrated.
- **TLS / auth in prod**: pin down before Phase 3.

## Files that will change

- `server.js` — significant: route handlers become async, DB code extracted.
- `package.json` — add `npm test` script (Phase 1); add `mysql2` (Phase 2).
- `README.md` — document `STORAGE_DRIVER`, MySQL env vars, local Docker setup (Phase 2).
- New: `storage/StorageClient.js`, `storage/SqliteStorageClient.js`, `storage/contractTests.js`, `storage/SqliteStorageClient.test.js`, `storage/index.js` (Phase 1); `storage/MySqlStorageClient.js`, `storage/MySqlStorageClient.test.js`, `storage/schema.mysql.sql`, `storage/migrations/sqlite-to-mysql.js` (Phase 2).
- Out of scope: `pengu.js` and `seed.js` cleanup (separate follow-up).
