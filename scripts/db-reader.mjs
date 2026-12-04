// Antigravity Wrapped: reads conversation metadata and historical FTS records
// from Antigravity's local SQLite index (conversation_summaries.db) plus CLI history.jsonl.
// Uses Node's built-in node:sqlite when available (Node 22.5+), falling back to the sqlite3 CLI.
// Read-only; never modifies any database or file.
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { cleanProjectName } from './common.mjs';

let nodeSqlite = null;
try {
  nodeSqlite = await import('node:sqlite');
} catch {
  nodeSqlite = null;
}

function querySqlite(dbPath, sql) {
  if (!fs.existsSync(dbPath)) return [];
  if (nodeSqlite?.DatabaseSync) {
    let db;
    try {
      db = new nodeSqlite.DatabaseSync(dbPath, { readOnly: true });
      return db.prepare(sql).all();
    } catch {
      return [];
    } finally {
      try { db?.close(); } catch {}
    }
  }
  try {
    const out = execFileSync('sqlite3', ['-readonly', '-json', dbPath, sql], {
      encoding: 'utf8',
      maxBuffer: 64 * 1024 * 1024,
      stdio: ['ignore', 'pipe', 'ignore'],
    }).trim();
    return out ? JSON.parse(out) : [];
  } catch {
    return [];
  }
}

export function parseWorkspaceUri(raw) {
  if (!raw) return null;
  const s = String(raw).trim();
  if (!s) return null;
  if (s.startsWith('[')) {
    try {
      const arr = JSON.parse(s);
      if (Array.isArray(arr) && arr.length) return cleanProjectName(arr[0]);
    } catch {}
  }
  return cleanProjectName(s);
}

// Loads a deduplicated map of conversation_id -> metadata across all Antigravity data dirs.
export function loadConversationIndex(roots, year) {
  const byId = new Map();
  const ftsById = new Map();

  for (const root of roots) {
    const dbPath = path.join(root.dir, 'conversation_summaries.db');
    if (!fs.existsSync(dbPath)) continue;

    const rows = querySqlite(dbPath, `
      SELECT conversation_id, title, preview, step_count, last_modified_time,
             workspace_uris, status, source, project_id, agent_name,
             parent_conversation_id, nesting_depth, last_user_input_time
      FROM conversation_summaries
    `);
    for (const r of rows) {
      if (!r?.conversation_id) continue;
      const surface = String(r.source || '').includes('CLI') || root.surface === 'cli' ? 'cli' : 'app';
      const isChild = Boolean(r.parent_conversation_id) || Number(r.nesting_depth || 0) > 0;
      const project = parseWorkspaceUri(r.workspace_uris);
      const lastMod = Date.parse(r.last_modified_time || '') || 0;
      const lastUser = Date.parse(r.last_user_input_time || '') || 0;
      const ts = Math.max(lastMod, lastUser);
      const existing = byId.get(r.conversation_id);
      if (!existing || ts > existing.ts || (!existing.project && project) || (!existing.title && r.title)) {
        byId.set(r.conversation_id, {
          id: r.conversation_id,
          title: (r.title || existing?.title || '').trim(),
          preview: (r.preview || existing?.preview || '').trim(),
          stepCount: Math.max(Number(r.step_count || 0), existing?.stepCount || 0),
          ts: Math.max(ts, existing?.ts || 0),
          lastMod: Math.max(lastMod, existing?.lastMod || 0),
          lastUser: Math.max(lastUser, existing?.lastUser || 0),
          project: project || existing?.project || null,
          surface: existing?.surface === 'cli' ? 'cli' : surface,
          isChild: existing?.isChild || isChild,
          parentId: r.parent_conversation_id || existing?.parentId || null,
          agentName: r.agent_name || existing?.agentName || null,
        });
      }
    }

    // Also inspect conversation_parents so we reliably identify subagent trajectories.
    const parents = querySqlite(dbPath, `SELECT conversation_id, parent_id FROM conversation_parents`);
    for (const p of parents) {
      if (!p?.conversation_id) continue;
      const cur = byId.get(p.conversation_id);
      if (cur) { cur.isChild = true; cur.parentId = cur.parentId || p.parent_id; }
      else byId.set(p.conversation_id, { id: p.conversation_id, isChild: true, parentId: p.parent_id, ts: 0, stepCount: 0, surface: root.surface });
    }

    // Load FTS text chunks (useful to backfill older conversations that predate transcript.jsonl).
    const yearStr = String(year);
    const fts = querySqlite(dbPath, `
      SELECT conversation_id, last_modified_time, last_step_created_at, step_count,
             title, workspace, project, user_body, agent_body
      FROM conversations_fts
      WHERE last_modified_time LIKE '${yearStr}-%' OR last_step_created_at LIKE '${yearStr}-%'
    `);
    for (const row of fts) {
      if (!row?.conversation_id) continue;
      let cur = ftsById.get(row.conversation_id);
      if (!cur) {
        cur = {
          id: row.conversation_id,
          title: row.title || '',
          project: cleanProjectName(row.workspace) || cleanProjectName(row.project) || null,
          stepCount: Number(row.step_count || 0),
          ts: Date.parse(row.last_step_created_at || row.last_modified_time || '') || 0,
          userParts: [],
          agentParts: [],
        };
        ftsById.set(row.conversation_id, cur);
      }
      if (row.user_body) cur.userParts.push(String(row.user_body));
      if (row.agent_body) cur.agentParts.push(String(row.agent_body));
      const t = Date.parse(row.last_step_created_at || row.last_modified_time || '') || 0;
      if (t > cur.ts) cur.ts = t;
    }
  }

  return { byId, ftsById };
}
