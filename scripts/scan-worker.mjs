// Antigravity Wrapped: scans a batch of Antigravity transcript.jsonl files
// and returns mergeable aggregates. Runs in a worker thread. Read-only.
import { parentPort, workerData } from 'node:worker_threads';
import fs from 'node:fs';
import path from 'node:path';
import {
  GAP_CAP_MS, LANGS, BUILTIN_SLASH,
  categorize, dayKey, inc, wordCount, cleanProjectName,
  extractUserPrompt, unwrapArg, newAgg, scorePrompt, scoreReply,
} from './common.mjs';

const { tasks, year } = workerData;

const A = newAgg();
const YEAR_START = new Date(year, 0, 1).getTime();
const minuteMap = new Uint8Array(367 * 1440);
const markMinutes = (from, to) => {
  const a = Math.max(0, Math.floor((from - YEAR_START) / 60000));
  const b = Math.min(minuteMap.length - 1, Math.floor((to - YEAR_START) / 60000));
  for (let i = a; i <= b; i++) minuteMap[i] = 1;
};

const fileSet = new Set();
const day = k => (A.days[k] ||= { prompts: 0, msgs: 0, minutes: 0, tokens: 0, sessions: 0 });

const SKIP_DIRS = new Set(['.gemini', '.agents', '.agent', 'brain', 'scratch', 'tmp', 'temp', 'var', 'private', 'etc', 'usr', 'bin']);

function inferProjectFromPath(fp) {
  if (!fp || typeof fp !== 'string') return null;
  if (fp.includes('/.gemini/') || fp.includes('\\.gemini\\') || fp.includes('/.agents/') || fp.includes('\\.agents\\')) return null;
  const parts = fp.split(/[\\/]/).filter(Boolean);
  // Look for typical workspace roots: /Users/<user>/<dir>/<project>/... or /Volumes/<drive>/<project>/...
  for (let i = 0; i < parts.length - 1; i++) {
    const p = parts[i].toLowerCase();
    if (p === 'volumes' && parts[i + 2]) return cleanProjectName(parts[i + 2]);
    if ((p === 'projects' || p === 'repos' || p === 'code' || p === 'dev' || p === 'workspace' || p === 'workspaces' || p === 'work' || p === 'src' || p === 'github') && parts[i + 1]) {
      return cleanProjectName(parts[i + 1]);
    }
  }
  const dir = path.dirname(fp);
  const base = path.basename(dir);
  if (SKIP_DIRS.has(base.toLowerCase())) return null;
  return cleanProjectName(dir);
}

function recordLang(fp, weight, isEdit) {
  if (!fp || typeof fp !== 'string') return;
  const base = path.basename(fp).toLowerCase();
  const ext = base === 'dockerfile' ? 'dockerfile' : base.includes('.') ? base.split('.').pop() : '';
  const lang = LANGS[ext];
  if (lang) inc(A.langs, lang, weight);
  if (isEdit && fileSet.size < 200000) fileSet.add(fp);
}

function countLines(val) {
  if (typeof val !== 'string' || !val) return 0;
  let n = 1;
  for (let i = 0; i < val.length; i++) if (val.charCodeAt(i) === 10) n++;
  return n;
}

function extractSkillFromPath(fp) {
  if (!fp || typeof fp !== 'string') return null;
  const m = fp.match(/[\\/]skills[\\/]([^\\/]+)[\\/]SKILL\.md$/i);
  return m ? m[1] : null;
}

function handleToolCall(tc, S) {
  if (!tc || typeof tc !== 'object') return;
  const name = String(tc.name || 'unknown');
  const rawArgs = tc.args && typeof tc.args === 'object' ? tc.args : {};
  const arg = (...keys) => {
    for (const k of keys) {
      if (rawArgs[k] !== undefined && rawArgs[k] !== null) return unwrapArg(rawArgs[k]);
    }
    return undefined;
  };

  if (name === 'call_mcp_tool' || name === 'list_resources' || name === 'read_resource') {
    const server = String(arg('ServerName', 'server_name') || 'mcp').trim();
    inc(A.mcp, server);
    inc(A.tools, 'MCP');
    return;
  }

  if (name === 'run_command') {
    inc(A.tools, 'Terminal');
    const cmd = arg('CommandLine', 'command');
    const cwd = arg('Cwd', 'cwd');
    if (!S.project && typeof cwd === 'string') S.inferredProject ||= cleanProjectName(cwd);
    if (typeof cmd === 'string') {
      if (/\bgit\b[^\n]*\bcommit\b/.test(cmd)) A.gitCommits++;
      if (/\bgit\b[^\n]*\bpush\b/.test(cmd)) A.gitPushes++;
    }
    return;
  }

  if (name === 'read_file' || name === 'view_file') {
    inc(A.tools, 'Read');
    const fp = arg('Path', 'AbsolutePath', 'file_path', 'path');
    if (typeof fp === 'string') {
      const skill = extractSkillFromPath(fp);
      if (skill) inc(A.skills, skill);
      else {
        recordLang(fp, 1, false);
        if (!S.project && !S.inferredProject) S.inferredProject = inferProjectFromPath(fp);
      }
    }
    return;
  }

  if (name === 'write_file' || name === 'write_to_file') {
    inc(A.tools, 'Write');
    const fp = arg('Path', 'TargetFile', 'file_path');
    const content = arg('Content', 'CodeContent', 'content');
    const art = arg('ArtifactMetadata', 'IsArtifact');
    if (art) S.artifacts++;
    if (typeof fp === 'string') {
      recordLang(fp, 3, true);
      if (!S.project && !S.inferredProject) S.inferredProject = inferProjectFromPath(fp);
    }
    if (typeof content === 'string') A.linesWritten += countLines(content);
    return;
  }

  if (name === 'edit_file' || name === 'replace_file_content' || name === 'multi_replace_file_content') {
    inc(A.tools, 'Edit');
    const fp = arg('Path', 'TargetFile', 'file_path');
    if (typeof fp === 'string') {
      recordLang(fp, 3, true);
      if (!S.project && !S.inferredProject) S.inferredProject = inferProjectFromPath(fp);
    }
    const rep = arg('Replacement', 'ReplacementContent');
    if (typeof rep === 'string') A.linesWritten += countLines(rep);
    const edits = arg('Edits', 'ReplacementChunks');
    if (Array.isArray(edits)) {
      for (const e of edits) {
        const r = e?.Replacement || e?.ReplacementContent;
        if (typeof r === 'string') A.linesWritten += countLines(r);
      }
    }
    return;
  }

  if (name === 'grep_search') { inc(A.tools, 'Grep'); return; }
  if (name === 'find_by_name' || name === 'list_dir') { inc(A.tools, 'Explore'); return; }
  if (name === 'search_web') { inc(A.tools, 'WebSearch'); A.webSearches++; return; }
  if (name === 'read_url_content') { inc(A.tools, 'WebFetch'); A.webFetches++; return; }

  if (name === 'invoke_subagent') {
    inc(A.tools, 'Subagent');
    const batch = arg('Subagents');
    if (Array.isArray(batch) && batch.length) {
      A.subagentsSpawned += batch.length;
      for (const sub of batch) inc(A.agentTypes, String(sub?.TypeName || sub?.Role || 'subagent'));
    } else {
      A.subagentsSpawned++;
      inc(A.agentTypes, String(arg('TypeName', 'Role') || 'subagent'));
    }
    return;
  }

  if (name === 'swarm') {
    inc(A.tools, 'Swarm');
    const action = arg('action');
    if (action === 'add') {
      A.swarmsCreated++;
      const tasksArg = arg('tasks');
      const nArg = Number(arg('n') || 0);
      const count = Array.isArray(tasksArg) ? tasksArg.length : (nArg > 0 ? nArg : 1);
      A.subagentsSpawned += count;
      inc(A.agentTypes, 'swarm-worker', count);
    }
    return;
  }

  if (name === 'generate_image') { inc(A.tools, 'ImageGen'); A.imagesGenerated++; return; }
  if (name === 'schedule') { inc(A.tools, 'Schedule'); A.schedulesCreated++; return; }
  if (name === 'run_workflow') { inc(A.tools, 'Workflow'); return; }
  if (name === 'update_steps') { inc(A.tools, 'Checklist'); return; }
  if (name === 'ask_question') { inc(A.tools, 'AskUser'); return; }

  inc(A.tools, name);
}

function processTask(task) {
  const { id, file, surface, project, isChild, artifacts } = task;
  let stat;
  try { stat = fs.statSync(file); } catch { return; }
  A.files++;
  A.bytes += stat.size;
  if (isChild) A.subagentFiles++;

  const S = {
    id, surface, project: project || null, inferredProject: null,
    start: 0, end: 0, activeMs: 0, prompts: 0, msgs: 0, tokens: 0, artifacts: 0,
    text: '', textPrompts: 0, last: 0, days: new Set(), inYear: false,
  };

  const touch = (ts, kind) => {
    if (!ts || Number.isNaN(ts)) return false;
    const d = new Date(ts);
    if (d.getFullYear() !== year) return false;
    S.inYear = true;
    if (!S.start || ts < S.start) S.start = ts;
    if (ts > S.end) S.end = ts;
    if (S.last && ts > S.last) {
      const gap = ts - S.last;
      const add = Math.min(gap, GAP_CAP_MS);
      S.activeMs += add;
      if (!isChild) {
        day(dayKey(d)).minutes += add / 60000;
        markMinutes(ts - add, ts);
      }
    } else if (!isChild) {
      markMinutes(ts, ts);
    }
    if (ts > S.last) S.last = ts;
    if (!isChild && kind) S.days.add(dayKey(d));
    return true;
  };

  const handleLine = buf => {
    const s = buf.toString('utf8').trim();
    if (!s || s[0] !== '{') return;
    let o;
    try { o = JSON.parse(s); } catch { return; }
    const ts = Date.parse(o.created_at || o.timestamp || '');
    if (!ts) return;

    const type = o.type;
    if (o.status === 'CANCELLED' || (type === 'ERROR_MESSAGE' && /cancel|interrupt/i.test(String(o.content || o.error || '')))) {
      if (new Date(ts).getFullYear() === year) A.interrupts++;
    }

    if (type === 'PLANNER_RESPONSE') {
      if (!touch(ts, 'msg')) return;
      const dk = dayKey(new Date(ts));
      const model = o.model;
      const inp = Number(o.input_tokens || 0);
      const out = Number(o.output_tokens || 0);
      const cr = Number(o.cache_read_tokens || 0);
      if (model && model !== '<synthetic>') {
        const mm = (A.models[model] ||= { msgs: 0, input: 0, output: 0, cacheRead: 0, cacheWrite: 0 });
        mm.msgs++;
        mm.input += inp;
        mm.output += out;
        mm.cacheRead += cr;
      }
      const tok = inp + out + cr;
      if (tok > 0) {
        S.tokens += tok;
        day(dk).tokens += tok;
      }
      if (!isChild) {
        A.assistantTurns++;
        S.msgs++;
        day(dk).msgs++;
      }
      if (typeof o.content === 'string' && o.content.trim()) scoreReply(A, o.content);
      if (typeof o.thinking === 'string' && o.thinking) A.thinkingWords += wordCount(o.thinking);
      if (Array.isArray(o.tool_calls)) {
        for (const tc of o.tool_calls) handleToolCall(tc, S);
      }
      return;
    }

    if (type === 'USER_INPUT') {
      if (isChild || (o.source && o.source !== 'USER_EXPLICIT')) return;
      if (!touch(ts, 'prompt')) return;
      const prompt = extractUserPrompt(o.content);
      if (!prompt) return;
      if (/^\[?request interrupted|^user cancelled/i.test(prompt)) {
        A.interrupts++;
        return;
      }
      const d = new Date(ts);
      const dk = dayKey(d);
      const slashMatch = prompt.match(/^(\/[a-zA-Z0-9][a-zA-Z0-9_-]*)(?:\s|$)/);
      if (slashMatch) {
        const cmd = slashMatch[1].toLowerCase();
        A.slashPrompts++;
        if (!BUILTIN_SLASH.has(cmd)) inc(A.slash, cmd.slice(1));
      }

      A.prompts++;
      S.prompts++;
      day(dk).prompts++;
      A.hours[d.getHours()]++;
      A.weekdays[d.getDay()]++;
      inc(A.surfaces, surface);
      const words = scorePrompt(A, prompt);

      if (S.textPrompts < 3) { S.text += ' ' + prompt.slice(0, 1500); S.textPrompts++; }
      const snippet = prompt.replace(/\s+/g, ' ').slice(0, 160);
      const proj = S.project || S.inferredProject || null;
      if (!A.firstPrompt || ts < A.firstPrompt.ts) A.firstPrompt = { ts, text: snippet, project: proj };
      if (!A.longestPrompt || words > A.longestPrompt.words) A.longestPrompt = { ts, words };
      return;
    }

    // Tool result / generic steps keep the active session clock ticking.
    touch(ts, null);
  };

  const fd = fs.openSync(file, 'r');
  const CHUNK = 1 << 22;
  const buf = Buffer.allocUnsafe(CHUNK);
  let carry = null;
  let pos = 0;
  try {
    for (;;) {
      const n = fs.readSync(fd, buf, 0, CHUNK, pos);
      if (n <= 0) break;
      pos += n;
      let data = buf.subarray(0, n);
      if (carry) { data = Buffer.concat([carry, data]); carry = null; }
      let start = 0;
      for (;;) {
        const nl = data.indexOf(10, start);
        if (nl === -1) { carry = Buffer.from(data.subarray(start)); break; }
        if (nl > start) handleLine(data.subarray(start, nl));
        start = nl + 1;
      }
    }
    if (carry && carry.length) handleLine(carry);
  } finally {
    fs.closeSync(fd);
  }

  if (S.inYear && !isChild) {
    A.artifactsCreated += Math.max(S.artifacts, artifacts || 0);
  }

  if (isChild || !S.start) return;
  const sd = new Date(S.start);
  for (const k of S.days) day(k).sessions++;
  const finalProject = S.project || S.inferredProject || 'General';
  // Backfill firstPrompt.project if it came from this conversation before project was inferred.
  if (A.firstPrompt && A.firstPrompt.ts >= S.start && A.firstPrompt.ts <= S.end && !A.firstPrompt.project && finalProject !== 'General') {
    A.firstPrompt.project = finalProject;
  }
  A.sessions.push({
    id,
    project: finalProject,
    start: S.start,
    end: S.end,
    activeMin: Math.round(S.activeMs / 60000),
    prompts: S.prompts,
    msgs: S.msgs,
    tokens: S.tokens,
    surface,
    cat: categorize(S.text),
    weekday: sd.getDay(),
  });
}

for (const t of tasks) {
  try { processTask(t); } catch { /* skip unreadable transcript */ }
  parentPort.postMessage({ progress: 1 });
}
A.filesTouched = fileSet.size;
parentPort.postMessage({ done: A, minuteMap });
