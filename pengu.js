/**
 * DEPRECATED — Pengu AI Chat
 *
 * This module provided an embedded AI chat assistant accessible from the browser UI.
 * It has been superseded by the /pax Claude Code slash command, which handles all
 * AI interactions through Claude Code instead of a direct Anthropic API call.
 *
 * Last active: 2026-03
 *
 * To re-enable:
 *   1. Uncomment the require line in server.js
 *   2. Set ANTHROPIC_API_KEY and optionally CLAUDE_MODEL in the server environment
 *   3. Add a chat UI entry point in public/index.html
 */

'use strict';

const Anthropic = require('@anthropic-ai/sdk');

module.exports = function registerPengu(app, db, { TEAM, TEAM_DISPLAY, STATUSES, REQUEST_STATUSES, PRIORITIES, getNextId, getTaskWithUpdates, setAssignees }) {

  let anthropicApiKey = process.env.ANTHROPIC_API_KEY || '';
  let claudeModel     = process.env.CLAUDE_MODEL || 'claude-sonnet-4-6';

  function getAnthropicClient() {
    if (!anthropicApiKey) throw new Error('ANTHROPIC_API_KEY is not set.');
    return new Anthropic({ apiKey: anthropicApiKey });
  }

  function currentThursday() {
    const d = new Date();
    const day = d.getDay();
    const diff = day >= 4 ? day - 4 : day + 3;
    d.setDate(d.getDate() - diff);
    return d.toISOString().split('T')[0];
  }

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
      description: 'Get full details for a single task including the complete audit trail (updates) and all weekly summaries.',
      input_schema: {
        type: 'object',
        properties: {
          id: { type: 'string', description: 'Task ID, e.g. OKR-007' },
        },
        required: ['id'],
      },
    },
    {
      name: 'create_task',
      description: 'Create a new task. Default task_type is "Request" unless the user explicitly calls it an OKR.',
      input_schema: {
        type: 'object',
        properties: {
          title:     { type: 'string' },
          requestor: { type: 'string' },
          area:      { type: 'string' },
          priority:  { type: 'string', description: 'P0, P1, or P2 (default P1)' },
          status:    { type: 'string', description: 'Initial status (default: Not Started)' },
          task_type: { type: 'string', description: '"OKR" or "Request"' },
          assignees: { type: 'array', items: { type: 'object', properties: { ldap: { type: 'string' } }, required: ['ldap'] } },
        },
        required: ['title', 'requestor'],
      },
    },
    {
      name: 'update_task',
      description: 'Update fields on an existing task. Resolve the task ID via list_tasks first.',
      input_schema: {
        type: 'object',
        properties: {
          id:        { type: 'string' },
          status:    { type: 'string' },
          priority:  { type: 'string' },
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
      description: 'Post or overwrite the weekly summary note for a task.',
      input_schema: {
        type: 'object',
        properties: {
          id:         { type: 'string' },
          note:       { type: 'string' },
          status:     { type: 'string' },
          week_start: { type: 'string', description: 'YYYY-MM-DD; defaults to current Thursday' },
        },
        required: ['id', 'note'],
      },
    },
    {
      name: 'add_update',
      description: 'Append a progress / audit log entry to a task.',
      input_schema: {
        type: 'object',
        properties: {
          id:     { type: 'string' },
          note:   { type: 'string' },
          status: { type: 'string' },
        },
        required: ['id', 'note'],
      },
    },
  ];

  function resolveLdap(nameOrLdap) {
    if (!nameOrLdap) return nameOrLdap;
    const n = nameOrLdap.trim().toLowerCase();
    if (TEAM.includes(n)) return n;
    for (const ldap of TEAM) {
      const full = (TEAM_DISPLAY[ldap] || ldap).toLowerCase();
      const first = full.split(' ')[0];
      if (first === n || full === n) return ldap;
    }
    for (const ldap of TEAM) {
      const full = (TEAM_DISPLAY[ldap] || ldap).toLowerCase();
      if (full.includes(n) || n.includes(ldap)) return ldap;
    }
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
        if (input.status_filter)   { const f = input.status_filter.toLowerCase();   result = result.filter(t => t.status.toLowerCase().includes(f)); }
        if (input.keyword_filter)  { const f = input.keyword_filter.toLowerCase();  result = result.filter(t => t.title.toLowerCase().includes(f)); }
        if (input.assignee_filter) { const f = input.assignee_filter.toLowerCase(); result = result.filter(t => t.assignees.some(a => a.toLowerCase() === f)); }
        return result;
      }

      if (name === 'get_task') {
        const task = getTaskWithUpdates(input.id);
        if (!task) return { error: `Task ${input.id} not found` };
        const latestWeekly  = task.weekly_summaries?.[0] || null;
        const recentUpdates = (task.updates || []).slice(-5).reverse();
        return {
          id:             task.id,
          title:          task.title,
          status:         task.status,
          priority:       task.priority,
          area:           task.area || null,
          eta:            task.eta  || null,
          requestor:      task.requestor,
          assignees:      task.assignees.map(a => a.ldap),
          latest_weekly:  latestWeekly ? { week_start: latestWeekly.week_start, note: latestWeekly.note, status: latestWeekly.status } : null,
          recent_updates: recentUpdates.map(u => ({ date: u.created_at?.split('T')[0], note: u.note, status: u.status })),
        };
      }

      if (name === 'create_task') {
        const { title, requestor, area, priority, status, assignees, task_type } = input;
        const resolvedRequestor = resolveLdap(requestor || 'viagniho');
        const safeType          = task_type === 'OKR' ? 'OKR' : 'Request';
        const safeAssignees     = (assignees || []).map(a => ({ ...a, ldap: resolveLdap(a.ldap) }));
        for (const a of safeAssignees) {
          if (!TEAM.includes(a.ldap)) return { error: `Unknown team member: ${a.ldap}` };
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
            if (!TEAM.includes(a.ldap)) return { error: `Unknown team member: ${a.ldap}` };
          }
        }
        const now = new Date().toISOString();
        db.prepare(`
          UPDATE tasks SET title=?, requestor=?, status=?, priority=?, eta=?, area=?, updated_at=? WHERE id=?
        `).run(
          (title     ?? existing.title).trim(),
          (requestor ?? existing.requestor).trim(),
          status     ?? existing.status,
          priority   ?? existing.priority,
          eta !== undefined ? (eta || null) : existing.eta,
          area !== undefined ? (area ? area.trim() : null) : existing.area,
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
          ON CONFLICT(task_id, week_start) DO UPDATE SET note=excluded.note, status=excluded.status, updated_at=excluded.updated_at
        `).run(id, weekStart, note.trim(), effectiveStatus, now);
        if (status && status !== existing.status) {
          db.prepare('UPDATE tasks SET status=?, updated_at=? WHERE id=?').run(status, now, id);
        }
        return { success: true, id, week_start: weekStart };
      }

      if (name === 'add_update') {
        const { id, note, status: noteStatus } = input;
        const existing = db.prepare('SELECT * FROM tasks WHERE id = ?').get(id);
        if (!existing) return { error: `Task ${id} not found` };
        const now = new Date().toISOString();
        db.prepare('INSERT INTO task_updates (task_id, note, status, created_at) VALUES (?, ?, ?, ?)').run(id, note.trim(), noteStatus || existing.status, now);
        db.prepare('UPDATE tasks SET updated_at=? WHERE id=?').run(now, id);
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
- "me", "I", "my" → ldap = "viagniho".
- Assignees MUST be valid ldap values from the team list above.

=== FIELD INFERENCE RULES ===
- Default requestor to "viagniho". Default priority to "P1". Default status to "Not Started".
- Default task_type to "Request" unless user says OKR.

=== DATE FIELD RULES ===
- due_date = stakeholder-facing deadline ("due by", "deadline", "by [date]").
- eta = engineer's internal estimate (only when user says "ETA" or "estimate").

=== TASK RESOLUTION ===
1. Call list_tasks first to resolve task IDs — never guess.
2. HIGH confidence (one clear match) → proceed. LOW confidence → ask.
3. For ANY write, resolve the task ID first.

Valid OKR statuses: ${STATUSES.join(', ')}
Valid Request statuses: ${REQUEST_STATUSES.join(', ')}
Valid priorities: P0, P1, P2

=== RESPONSE STYLE ===
- Concise and conversational. Bold task IDs. Bullet lists for multiple items.
- One-line confirmations. No filler closing lines.`;

    const messages = [
      ...history.map(m => ({ role: m.role, content: m.content })),
      { role: 'user', content: message },
    ];

    const executedActions = [];
    const WRITE_TOOLS = new Set(['create_task', 'update_task', 'post_weekly_update', 'add_update']);
    let mutated = false;

    try {
      for (let turn = 0; turn < 10; turn++) {
        const response = await client.messages.create({
          model:      claudeModel,
          max_tokens: 1024,
          system:     systemPrompt,
          tools:      PENGU_TOOLS,
          messages,
        });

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

        break;
      }

      res.json({ reply: 'Hit turn limit without a final answer.', actions: executedActions, mutated });
    } catch (e) {
      console.error('[pengu]', e.message);
      res.status(500).json({ error: e.message });
    }
  });
};
