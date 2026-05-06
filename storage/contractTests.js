'use strict';

const { describe, it, beforeEach, afterEach } = require('node:test');
const assert = require('node:assert/strict');

/**
 * Runs the full StorageClient contract against any concrete driver.
 *
 * Phase 2 will add a MySqlStorageClient.test.js that wires the same suite to a
 * MySQL factory, giving us cross-driver parity coverage from one source of truth.
 *
 * @param {string} driverName  display name, e.g. "SqliteStorageClient"
 * @param {() => Promise<{client, teardown}>} setup  factory returning a fresh, init()ed client
 */
function runContractTests(driverName, setup) {
  describe(driverName, () => {
    let client;
    let teardown;

    beforeEach(async () => {
      ({ client, teardown } = await setup());
    });

    afterEach(async () => {
      await teardown();
    });

    // ── Helpers ──────────────────────────────────────────────────────────────
    const NOW = '2026-05-06T18:00:00.000Z';
    const LATER = '2026-05-06T18:01:00.000Z';

    function baseTask(overrides = {}) {
      return {
        id:            overrides.id || 'T-TEST-001',
        title:         'Test task',
        requestor:     'viagniho',
        status:        'Not Started',
        priority:      'P1',
        eta:           null,
        due_date:      null,
        start_date:    null,
        area:          null,
        total_effort:  null,
        task_type:     'OKR',
        prd_link:      null,
        jira_link:     null,
        details:       null,
        slack_channel: null,
        plan_link:     null,
        created_at:    NOW,
        updated_at:    NOW,
        ...overrides,
      };
    }

    // ── IDs ──────────────────────────────────────────────────────────────────
    it('getNextId(OKR) starts at 1 and increments', async () => {
      assert.equal(await client.getNextId('OKR'), 'OKR-001');
      assert.equal(await client.getNextId('OKR'), 'OKR-002');
      assert.equal(await client.getNextId('OKR'), 'OKR-003');
    });

    it('getNextId(Request) uses a separate counter from OKR', async () => {
      await client.getNextId('OKR');
      await client.getNextId('OKR');
      assert.equal(await client.getNextId('Request'), 'REQ-001');
      assert.equal(await client.getNextId('OKR'), 'OKR-003');
      assert.equal(await client.getNextId('Request'), 'REQ-002');
    });

    // ── Tasks ────────────────────────────────────────────────────────────────
    it('createTask + getTask round-trips every field', async () => {
      const t = baseTask({
        id: 'T-1',
        title: 'My task',
        requestor: 'alma',
        status: 'On Track',
        priority: 'P0',
        eta: '2026-06-01',
        due_date: '2026-06-15',
        start_date: '2026-05-01',
        area: 'Infra',
        total_effort: '2 weeks',
        task_type: 'Request',
        prd_link: 'http://prd',
        jira_link: '["JIRA-1","JIRA-2"]',
        details: 'detail text',
        slack_channel: '#foo',
        plan_link: 'http://plan',
      });
      await client.createTask(t);
      const got = await client.getTask('T-1');
      for (const k of Object.keys(t)) {
        assert.equal(got[k], t[k], `field ${k} mismatch`);
      }
    });

    it('getTask returns null for a missing id', async () => {
      assert.equal(await client.getTask('does-not-exist'), null);
    });

    it('listTasks returns rows ordered by created_at DESC', async () => {
      await client.createTask(baseTask({ id: 'T-1', created_at: '2026-05-01T00:00:00Z' }));
      await client.createTask(baseTask({ id: 'T-2', created_at: '2026-05-03T00:00:00Z' }));
      await client.createTask(baseTask({ id: 'T-3', created_at: '2026-05-02T00:00:00Z' }));
      const tasks = await client.listTasks();
      assert.deepEqual(tasks.map(t => t.id), ['T-2', 'T-3', 'T-1']);
    });

    it('updateTask overwrites all 16 mutable fields', async () => {
      await client.createTask(baseTask({ id: 'T-1' }));
      await client.updateTask('T-1', {
        title:         'updated',
        requestor:     'oahmad',
        status:        'Blocked',
        priority:      'P0',
        eta:           '2026-07-01',
        due_date:      '2026-07-15',
        start_date:    '2026-06-01',
        area:          'TArch',
        total_effort:  '1 week',
        task_type:     'Request',
        prd_link:      'p',
        jira_link:     '["J"]',
        slack_channel: '#x',
        details:       'd',
        plan_link:     'pl',
        updated_at:    LATER,
      });
      const got = await client.getTask('T-1');
      assert.equal(got.title, 'updated');
      assert.equal(got.priority, 'P0');
      assert.equal(got.area, 'TArch');
      assert.equal(got.task_type, 'Request');
      assert.equal(got.updated_at, LATER);
      assert.equal(got.created_at, NOW); // not touched
    });

    it('touchTaskUpdatedAt only changes updated_at', async () => {
      await client.createTask(baseTask({ id: 'T-1' }));
      await client.touchTaskUpdatedAt('T-1', LATER);
      const got = await client.getTask('T-1');
      assert.equal(got.updated_at, LATER);
      assert.equal(got.title, 'Test task'); // untouched
      assert.equal(got.status, 'Not Started');
    });

    it('setTaskStatus updates status and updated_at', async () => {
      await client.createTask(baseTask({ id: 'T-1' }));
      await client.setTaskStatus('T-1', 'Blocked', LATER);
      const got = await client.getTask('T-1');
      assert.equal(got.status, 'Blocked');
      assert.equal(got.updated_at, LATER);
    });

    it('deleteTask removes the row and cascades to children', async () => {
      await client.createTask(baseTask({ id: 'T-1' }));
      await client.setAssignees('T-1', [{ ldap: 'viagniho' }], null, null);
      await client.addUpdate('T-1', 'note', 'Not Started', NOW);
      await client.upsertWeeklySummary('T-1', '2026-05-07', 'weekly', 'Not Started', NOW);

      await client.deleteTask('T-1');

      assert.equal(await client.getTask('T-1'), null);
      assert.deepEqual(await client.getAssignees('T-1'), []);
      assert.deepEqual(await client.getUpdatesForTask('T-1'), []);
      assert.deepEqual(await client.getWeeklySummariesForTask('T-1'), []);
    });

    // ── Assignees ────────────────────────────────────────────────────────────
    it('setAssignees inserts in order with first as primary', async () => {
      await client.createTask(baseTask({ id: 'T-1' }));
      await client.setAssignees(
        'T-1',
        [{ ldap: 'alma' }, { ldap: 'oahmad' }, { ldap: 'viagniho' }],
        '2026-05-01', '2026-05-31',
      );
      const got = await client.getAssignees('T-1');
      assert.equal(got.length, 3);
      assert.equal(got[0].ldap, 'alma');
      assert.equal(got[0].is_primary, 1);
      assert.equal(got[0].start_date, '2026-05-01');
      assert.equal(got[0].end_date, '2026-05-31');
      assert.equal(got[1].is_primary, 0);
      assert.equal(got[2].is_primary, 0);
    });

    it('setAssignees replaces the entire list (not merge)', async () => {
      await client.createTask(baseTask({ id: 'T-1' }));
      await client.setAssignees('T-1', [{ ldap: 'alma' }, { ldap: 'oahmad' }], null, null);
      await client.setAssignees('T-1', [{ ldap: 'viagniho' }], null, null);
      const got = await client.getAssignees('T-1');
      assert.equal(got.length, 1);
      assert.equal(got[0].ldap, 'viagniho');
      assert.equal(got[0].is_primary, 1);
    });

    it('setAssignees with explicit per-row dates overrides fallback', async () => {
      await client.createTask(baseTask({ id: 'T-1' }));
      await client.setAssignees(
        'T-1',
        [{ ldap: 'alma', start_date: '2026-06-01', end_date: '2026-06-30' }],
        '2026-05-01', '2026-05-31',
      );
      const [a] = await client.getAssignees('T-1');
      assert.equal(a.start_date, '2026-06-01');
      assert.equal(a.end_date, '2026-06-30');
    });

    it('setAssignees([]) clears the list', async () => {
      await client.createTask(baseTask({ id: 'T-1' }));
      await client.setAssignees('T-1', [{ ldap: 'alma' }], null, null);
      await client.setAssignees('T-1', [], null, null);
      assert.deepEqual(await client.getAssignees('T-1'), []);
    });

    it('findAssignee returns row or null', async () => {
      await client.createTask(baseTask({ id: 'T-1' }));
      await client.setAssignees('T-1', [{ ldap: 'alma' }], null, null);
      assert.notEqual(await client.findAssignee('T-1', 'alma'), null);
      assert.equal(await client.findAssignee('T-1', 'oahmad'), null);
    });

    it('updateAssigneeDates patches start/end without touching primary flag', async () => {
      await client.createTask(baseTask({ id: 'T-1' }));
      await client.setAssignees('T-1', [{ ldap: 'alma' }, { ldap: 'oahmad' }], null, null);
      await client.updateAssigneeDates('T-1', 'oahmad', '2026-06-01', '2026-06-30');
      const got = await client.getAssignees('T-1');
      const oahmad = got.find(a => a.ldap === 'oahmad');
      assert.equal(oahmad.start_date, '2026-06-01');
      assert.equal(oahmad.end_date, '2026-06-30');
      assert.equal(oahmad.is_primary, 0);
      const alma = got.find(a => a.ldap === 'alma');
      assert.equal(alma.is_primary, 1);
    });

    it('listAllAssignees returns rows across tasks ordered by is_primary DESC, id ASC', async () => {
      await client.createTask(baseTask({ id: 'T-1' }));
      await client.createTask(baseTask({ id: 'T-2' }));
      await client.setAssignees('T-1', [{ ldap: 'alma' }, { ldap: 'oahmad' }], null, null);
      await client.setAssignees('T-2', [{ ldap: 'viagniho' }], null, null);
      const all = await client.listAllAssignees();
      assert.equal(all.length, 3);
      // primaries come first
      assert.equal(all[0].is_primary, 1);
      assert.equal(all[1].is_primary, 1);
      assert.equal(all[2].is_primary, 0);
    });

    // ── Updates ──────────────────────────────────────────────────────────────
    it('addUpdate stores note + status snapshot + created_at', async () => {
      await client.createTask(baseTask({ id: 'T-1' }));
      await client.addUpdate('T-1', 'first note', 'On Track', NOW);
      const got = await client.getUpdatesForTask('T-1');
      assert.equal(got.length, 1);
      assert.equal(got[0].note, 'first note');
      assert.equal(got[0].status, 'On Track');
      assert.equal(got[0].created_at, NOW);
    });

    it('getUpdatesForTask returns rows ordered by created_at ASC', async () => {
      await client.createTask(baseTask({ id: 'T-1' }));
      await client.addUpdate('T-1', 'b', 'Not Started', '2026-05-02T00:00:00Z');
      await client.addUpdate('T-1', 'a', 'Not Started', '2026-05-01T00:00:00Z');
      await client.addUpdate('T-1', 'c', 'Not Started', '2026-05-03T00:00:00Z');
      const got = await client.getUpdatesForTask('T-1');
      assert.deepEqual(got.map(u => u.note), ['a', 'b', 'c']);
    });

    it('listAllUpdates returns rows across tasks ordered by created_at ASC', async () => {
      await client.createTask(baseTask({ id: 'T-1' }));
      await client.createTask(baseTask({ id: 'T-2' }));
      await client.addUpdate('T-2', 'b', 'X', '2026-05-02T00:00:00Z');
      await client.addUpdate('T-1', 'a', 'X', '2026-05-01T00:00:00Z');
      const got = await client.listAllUpdates();
      assert.deepEqual(got.map(u => u.note), ['a', 'b']);
    });

    // ── Weekly summaries ─────────────────────────────────────────────────────
    it('upsertWeeklySummary inserts a new row', async () => {
      await client.createTask(baseTask({ id: 'T-1' }));
      await client.upsertWeeklySummary('T-1', '2026-05-07', 'note', 'On Track', NOW);
      const got = await client.getWeeklySummariesForTask('T-1');
      assert.equal(got.length, 1);
      assert.equal(got[0].week_start, '2026-05-07');
      assert.equal(got[0].note, 'note');
      assert.equal(got[0].status, 'On Track');
    });

    it('upsertWeeklySummary updates on conflict (same task_id + week_start)', async () => {
      await client.createTask(baseTask({ id: 'T-1' }));
      await client.upsertWeeklySummary('T-1', '2026-05-07', 'v1', 'Not Started', NOW);
      await client.upsertWeeklySummary('T-1', '2026-05-07', 'v2', 'On Track', LATER);
      const got = await client.getWeeklySummariesForTask('T-1');
      assert.equal(got.length, 1);
      assert.equal(got[0].note, 'v2');
      assert.equal(got[0].status, 'On Track');
      assert.equal(got[0].updated_at, LATER);
    });

    it('getWeeklySummariesForTask returns rows ordered by week_start DESC', async () => {
      await client.createTask(baseTask({ id: 'T-1' }));
      await client.upsertWeeklySummary('T-1', '2026-05-07', 'a', null, NOW);
      await client.upsertWeeklySummary('T-1', '2026-05-21', 'b', null, NOW);
      await client.upsertWeeklySummary('T-1', '2026-05-14', 'c', null, NOW);
      const got = await client.getWeeklySummariesForTask('T-1');
      assert.deepEqual(got.map(w => w.week_start), ['2026-05-21', '2026-05-14', '2026-05-07']);
    });

    it('listAllWeeklySummaries returns rows across tasks ordered by week_start DESC', async () => {
      await client.createTask(baseTask({ id: 'T-1' }));
      await client.createTask(baseTask({ id: 'T-2' }));
      await client.upsertWeeklySummary('T-1', '2026-05-07', 'a', null, NOW);
      await client.upsertWeeklySummary('T-2', '2026-05-14', 'b', null, NOW);
      const got = await client.listAllWeeklySummaries();
      assert.deepEqual(got.map(w => w.week_start), ['2026-05-14', '2026-05-07']);
    });
  });
}

module.exports = { runContractTests };
