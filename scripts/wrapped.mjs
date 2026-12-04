#!/usr/bin/env node
// Antigravity Wrapped: reads your local Google Antigravity history (CLI, App, and IDE)
// and builds a Spotify Wrapped-style story page. Everything stays on this computer.
//
//   node wrapped.mjs [--year 2026] [--name Alex] [--dir <antigravity dir>] [--out <dir>] [--no-open]
//
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Worker } from 'node:worker_threads';
import { fileURLToPath } from 'node:url';
import { execSync, spawn } from 'node:child_process';
import { categorize, cleanProjectName, dayKey, inc, scorePrompt, scoreReply } from './common.mjs';
import { loadConversationIndex } from './db-reader.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const SKILL = path.resolve(HERE, '..');

// ---------- args ----------
const argv = process.argv.slice(2);
const arg = (name, def) => {
  const i = argv.indexOf('--' + name);
  return i === -1 ? def : (argv[i + 1] && !argv[i + 1].startsWith('--') ? argv[i + 1] : true);
};
const YEAR = Number(arg('year', new Date().getFullYear()));
const OPEN = !argv.includes('--no-open');
const CUSTOM_DIR = (v => (v && v !== true ? path.resolve(String(v)) : null))(arg('dir', null));
const OUT_DIR = path.resolve(String(arg('out', path.join(os.homedir(), 'antigravity-wrapped'))));
const log = (...a) => process.stderr.write(a.join(' ') + '\n');

// ---------- discover Antigravity data roots ----------
const geminiHome = path.join(os.homedir(), '.gemini');
const candidateRoots = [];
if (CUSTOM_DIR) {
  candidateRoots.push({ dir: CUSTOM_DIR, surface: CUSTOM_DIR.includes('cli') ? 'cli' : 'app' });
} else {
  const envDir = process.env.ANTIGRAVITY_APP_DATA_DIR;
  const defaults = [
    { dir: path.join(geminiHome, 'antigravity'), surface: 'app' },
    { dir: path.join(geminiHome, 'antigravity-cli'), surface: 'cli' },
    { dir: path.join(geminiHome, 'antigravity-ide'), surface: 'app' },
  ];
  if (envDir) {
    const resolved = path.resolve(envDir);
    if (!defaults.some(d => path.resolve(d.dir) === resolved)) {
      defaults.unshift({ dir: resolved, surface: resolved.includes('cli') ? 'cli' : 'app' });
    }
  }
  for (const r of defaults) {
    if (fs.existsSync(r.dir)) candidateRoots.push(r);
  }
}

const noHistory = () => {
  log(`\nNo Antigravity sessions from ${YEAR} were found on this computer, so there's nothing to wrap yet.`);
  log(`Use Antigravity for a few days and run this again. Older years: add --year ${YEAR - 1}. Custom path: --dir <path>.`);
  process.exit(2);
};

if (!candidateRoots.length) {
  log(`No Antigravity data directory found under ${geminiHome}. Run Antigravity first, or pass --dir <path>.`);
  process.exit(2);
}

// ---------- load SQLite conversation index (for workspace/project names, parent/child flags, and historical backfill) ----------
const { byId: indexById, ftsById } = loadConversationIndex(candidateRoots, YEAR);

// ---------- find transcripts across all roots (deduplicated by conversation ID) ----------
const transcriptMap = new Map();
for (const root of candidateRoots) {
  const brainDir = path.join(root.dir, 'brain');
  if (!fs.existsSync(brainDir)) continue;
  let dirs;
  try { dirs = fs.readdirSync(brainDir, { withFileTypes: true }); } catch { continue; }
  for (const d of dirs) {
    if (!d.isDirectory()) continue;
    const id = d.name;
    const convDir = path.join(brainDir, id);
    const logsDir = path.join(convDir, '.system_generated', 'logs');
    const compact = path.join(logsDir, 'transcript.jsonl');
    const full = path.join(logsDir, 'transcript_full.jsonl');
    const file = fs.existsSync(compact) ? compact : (fs.existsSync(full) ? full : null);
    if (!file) continue;
    let st;
    try { st = fs.statSync(file); } catch { continue; }
    if (new Date(st.mtimeMs).getFullYear() < YEAR) continue;

    // Count top-level markdown artifacts written in this conversation's brain dir.
    let artifacts = 0;
    try {
      for (const e of fs.readdirSync(convDir, { withFileTypes: true })) {
        if (e.isFile() && e.name.endsWith('.md')) artifacts++;
      }
    } catch {}

    const prev = transcriptMap.get(id);
    if (!prev || st.size > prev.size) {
      const meta = indexById.get(id);
      transcriptMap.set(id, {
        id,
        file,
        size: st.size,
        surface: meta?.surface || root.surface,
        project: meta?.project || null,
        isChild: meta?.isChild || false,
        artifacts,
      });
    }
  }
}

const tasks = [...transcriptMap.values()];
const totalFiles = tasks.length;
const totalBytes = tasks.reduce((a, t) => a + t.size, 0);
if (totalFiles) {
  log(`Antigravity Wrapped ${YEAR}: scanning ${totalFiles} transcripts (${(totalBytes / 1e6).toFixed(1)} MB) across ${candidateRoots.map(r => path.basename(r.dir)).join(', ')}`);
}

// ---------- scan transcripts in parallel ----------
const nWorkers = Math.max(1, Math.min(8, (os.cpus()?.length || 2) - 1, totalFiles || 1));
const buckets = Array.from({ length: nWorkers }, () => ({ tasks: [], size: 0 }));
tasks.sort((a, b) => b.size - a.size);
for (const t of tasks) {
  const b = buckets.reduce((m, x) => (x.size < m.size ? x : m));
  b.tasks.push(t);
  b.size += t.size;
}

const t0 = Date.now();
let doneFiles = 0, lastPct = 0;
const wall = new Uint8Array(367 * 1440);
const parts = totalFiles
  ? await Promise.all(buckets.filter(b => b.tasks.length).map(b => new Promise((resolve, reject) => {
      const w = new Worker(path.join(HERE, 'scan-worker.mjs'), { workerData: { tasks: b.tasks, year: YEAR } });
      w.on('message', m => {
        if (m.progress) {
          doneFiles++;
          const pct = Math.floor((doneFiles / totalFiles) * 10) * 10;
          if (pct > lastPct) { lastPct = pct; log(`  ${pct}%`); }
        } else if (m.done) {
          for (let i = 0; i < wall.length; i++) wall[i] |= m.minuteMap[i];
          resolve(m.done);
        }
      });
      w.on('error', reject);
    })))
  : [];
if (totalFiles) log(`  scanned in ${((Date.now() - t0) / 1000).toFixed(1)}s`);

// ---------- merge worker aggregates ----------
function mergeAgg(acc, p) {
  for (const [k, v] of Object.entries(p)) {
    if (typeof v === 'number') acc[k] = (acc[k] || 0) + v;
    else if (Array.isArray(v) && k === 'sessions') acc[k] = (acc[k] || []).concat(v);
    else if (Array.isArray(v)) acc[k] = (acc[k] || new Array(v.length).fill(0)).map((x, i) => x + v[i]);
    else if (k === 'firstPrompt') { if (v && (!acc[k] || v.ts < acc[k].ts)) acc[k] = v; }
    else if (k === 'longestPrompt') { if (v && (!acc[k] || v.words > acc[k].words)) acc[k] = v; }
    else if (v && typeof v === 'object') {
      acc[k] ||= {};
      for (const [kk, vv] of Object.entries(v)) {
        if (typeof vv === 'number') acc[k][kk] = (acc[k][kk] || 0) + vv;
        else {
          const t = (acc[k][kk] ||= {});
          for (const [a, b] of Object.entries(vv)) t[a] = (t[a] || 0) + b;
        }
      }
    }
  }
  return acc;
}
const A = parts.reduce(mergeAgg, {});
A.hours ||= new Array(24).fill(0);
A.weekdays ||= new Array(7).fill(0);
A.prompts ||= 0;
A.sessions ||= [];
A.days ||= {};
A.models ||= {};
A.surfaces ||= {};

// ---------- backfill older conversations from SQLite summaries/FTS and CLI history.jsonl ----------
const scannedIds = new Set(tasks.map(t => t.id));
const transcriptDays = new Set(Object.keys(A.days).filter(k => A.days[k].prompts || A.days[k].msgs));
let extraDays = 0, extraSessions = 0;

const YEAR_START = new Date(YEAR, 0, 1).getTime();
const markWall = (from, to) => {
  const a = Math.max(0, Math.floor((from - YEAR_START) / 60000));
  const b = Math.min(wall.length - 1, Math.floor((to - YEAR_START) / 60000));
  for (let i = a; i <= b; i++) wall[i] = 1;
};

// 1. Conversations in SQLite that don't have a transcript.jsonl (older Antigravity versions)
for (const [id, meta] of indexById.entries()) {
  if (scannedIds.has(id) || meta.isChild) continue;
  const fts = ftsById.get(id);
  const ts = fts?.ts || meta.lastUser || meta.lastMod || meta.ts;
  if (!ts) continue;
  const d = new Date(ts);
  if (d.getFullYear() !== YEAR) continue;
  const dk = dayKey(d);
  const dd = (A.days[dk] ||= { prompts: 0, msgs: 0, minutes: 0, tokens: 0, sessions: 0, history: true });
  dd.sessions++;
  extraSessions++;

  const userText = fts?.userParts?.join('\n').trim() || '';
  const agentText = fts?.agentParts?.join('\n').trim() || '';
  const estPrompts = userText
    ? Math.max(1, Math.min(15, userText.split(/\n{2,}/).filter(Boolean).length))
    : Math.max(1, Math.min(12, Math.round((meta.stepCount || 4) / 25)));
  const estMin = Math.max(2, Math.min(45, Math.round((meta.stepCount || 6) * 0.6)));

  if (!transcriptDays.has(dk)) {
    dd.prompts += estPrompts;
    dd.msgs += Math.max(1, Math.round((meta.stepCount || 2) / 3));
    dd.minutes += estMin;
    markWall(ts - estMin * 60000, ts);
  }
  A.prompts += estPrompts;
  A.hours[d.getHours()] += estPrompts;
  A.weekdays[d.getDay()] += estPrompts;
  inc(A.surfaces, meta.surface || 'app', estPrompts);
  if (userText) scorePrompt(A, userText);
  if (agentText) scoreReply(A, agentText);

  const proj = meta.project || fts?.project || 'General';
  if (userText && (!A.firstPrompt || ts < A.firstPrompt.ts)) {
    A.firstPrompt = { ts, text: userText.replace(/\s+/g, ' ').slice(0, 160), project: proj !== 'General' ? proj : null };
  }
  A.sessions.push({
    id,
    project: proj,
    start: ts - estMin * 60000,
    end: ts,
    activeMin: estMin,
    prompts: estPrompts,
    msgs: Math.max(1, Math.round((meta.stepCount || 2) / 3)),
    tokens: 0,
    surface: meta.surface || 'app',
    cat: categorize(userText || meta.title || meta.preview),
    weekday: d.getDay(),
    fromIndex: true,
  });
}

// 2. CLI history.jsonl (typed prompts on days without transcripts)
for (const root of candidateRoots) {
  const histPath = path.join(root.dir, 'history.jsonl');
  if (!fs.existsSync(histPath)) continue;
  try {
    const lines = fs.readFileSync(histPath, 'utf8').split('\n');
    for (const l of lines) {
      if (!l) continue;
      let o;
      try { o = JSON.parse(l); } catch { continue; }
      const ts = typeof o.timestamp === 'number' ? o.timestamp : Date.parse(o.timestamp || '');
      if (!ts) continue;
      const d = new Date(ts);
      if (d.getFullYear() !== YEAR) continue;
      const dk = dayKey(d);
      if (transcriptDays.has(dk)) continue;
      const t = String(o.display || '').trim();
      if (!t) continue;
      const dd = (A.days[dk] ||= { prompts: 0, msgs: 0, minutes: 0, tokens: 0, sessions: 0, history: true });
      dd.prompts++;
      A.prompts++;
      A.hours[d.getHours()]++;
      A.weekdays[d.getDay()]++;
      inc(A.surfaces, 'cli');
      scorePrompt(A, t);
      markWall(ts, ts + 60000);
      const proj = cleanProjectName(o.workspace || o.project);
      if (!A.firstPrompt || ts < A.firstPrompt.ts) {
        A.firstPrompt = { ts, text: t.replace(/\s+/g, ' ').slice(0, 160), project: proj };
      }
    }
  } catch {}
}

for (const k of Object.keys(A.days)) if (!transcriptDays.has(k)) extraDays++;
if (!A.prompts && !A.sessions.length) noHistory();

// ---------- models & API-equivalent value ----------
const cap = s => (s ? s.charAt(0).toUpperCase() + s.slice(1) : '');
function prettyModel(id) {
  const s = String(id || '').toLowerCase().trim();
  // Gemini 4 codenames / tiers: gemini-4-neon-high, gemini-4-argon-medium, gemini-4-hydrogen-tiered-high
  let m = s.match(/^gemini-(\d+(?:\.\d+)?)-(neon|argon|hydrogen|krypton|xenon|pro|flash|ultra)(?:-|$)/);
  if (m) {
    const family = m[2];
    const ver = Number(m[1]);
    return { family: 'gemini-' + family, ver, name: `Gemini ${m[1]} ${cap(family)}` };
  }
  // Gemini 2.x / 3.x standard names: gemini-3.1-pro, gemini-3-flash, gemini-2.5-pro, gemini-2.5-flash-lite
  m = s.match(/^gemini-(\d+(?:[.-]\d+)?)-(pro|flash-lite|flash|ultra)/);
  if (m) {
    const verStr = m[1].replace('-', '.');
    const tier = m[2] === 'flash-lite' ? 'Flash Lite' : cap(m[2]);
    return { family: 'gemini-' + m[2], ver: Number(verStr), name: `Gemini ${verStr} ${tier}` };
  }
  // Claude models available in Antigravity
  m = s.match(/claude-(opus|sonnet|haiku)-(\d+)(?:[.-](\d{1,2}))?/);
  if (m) {
    return { family: 'claude-' + m[1], ver: Number(m[2] + '.' + (m[3] || 0)), name: `Claude ${cap(m[1])} ${m[2]}${m[3] ? '.' + m[3] : ''}` };
  }
  // GPT / OSS models
  m = s.match(/^(gpt-[a-z0-9.-]+)/);
  if (m) return { family: 'gpt', ver: 0, name: m[1].toUpperCase() };
  return { family: 'other', ver: 0, name: id };
}

// Estimated USD per million tokens: [input, output, cacheRead]
function price(family, v) {
  switch (family) {
    case 'gemini-neon':
    case 'gemini-hydrogen':
    case 'gemini-pro':
      return v >= 3 ? [2.0, 12.0, 0.2] : [1.25, 10.0, 0.31];
    case 'gemini-argon':
    case 'gemini-flash':
      return [0.3, 2.5, 0.075];
    case 'gemini-flash-lite':
      return [0.1, 0.4, 0.025];
    case 'gemini-ultra':
      return [5.0, 25.0, 0.5];
    case 'claude-opus':
      return v >= 4.5 ? [5.0, 25.0, 0.5] : [15.0, 75.0, 1.5];
    case 'claude-sonnet':
      return [3.0, 15.0, 0.3];
    case 'claude-haiku':
      return [1.0, 5.0, 0.1];
    default:
      return [1.5, 8.0, 0.2];
  }
}

const modelRows = {};
let usd = 0, tokIn = 0, tokOut = 0, tokCR = 0, tokCW = 0;
for (const [id, m] of Object.entries(A.models)) {
  const pm = prettyModel(id);
  const [pi, po, pr] = price(pm.family, pm.ver);
  const cost = (m.input * pi + m.output * po + m.cacheRead * pr + (m.cacheWrite || 0) * pi * 1.25) / 1e6;
  usd += cost;
  tokIn += m.input;
  tokOut += m.output;
  tokCR += m.cacheRead;
  tokCW += m.cacheWrite || 0;
  const r = (modelRows[pm.name] ||= { name: pm.name, family: pm.family, msgs: 0, tokens: 0, output: 0, usd: 0 });
  r.msgs += m.msgs;
  r.tokens += m.input + m.output + m.cacheRead + (m.cacheWrite || 0);
  r.output += m.output;
  r.usd += cost;
}
const totalMsgs = Object.values(modelRows).reduce((a, r) => a + r.msgs, 0) || 1;
const models = Object.values(modelRows)
  .sort((a, b) => b.msgs - a.msgs)
  .map(r => ({ ...r, share: r.msgs / totalMsgs, usd: Math.round(r.usd) }));

// ---------- days, streaks, time ----------
const activeDayKeys = Object.keys(A.days).filter(k => A.days[k].prompts || A.days[k].msgs || A.days[k].sessions).sort();
let longest = 0, run = 0, prev = null, longestEnd = null;
for (const k of activeDayKeys) {
  const d = new Date(k + 'T12:00:00');
  run = prev && Math.round((d - prev) / 864e5) === 1 ? run + 1 : 1;
  if (run > longest) { longest = run; longestEnd = k; }
  prev = d;
}

const agentMinutes = A.sessions.reduce((a, s) => a + s.activeMin, 0);
let wallMinutes = 0;
const wallByDay = {};
const Y0 = new Date(YEAR, 0, 1).getTime();
for (let i = 0; i < wall.length; i++) {
  if (wall[i]) {
    wallMinutes++;
    const k = dayKey(new Date(Y0 + i * 60000));
    wallByDay[k] = (wallByDay[k] || 0) + 1;
  }
}
const tokenDays = activeDayKeys.filter(k => A.days[k].tokens > 0).length || 1;
const biggest = activeDayKeys.reduce((b, k) => (!b || A.days[k].prompts > A.days[b].prompts ? k : b), null);
const sessionsMain = A.sessions.filter(s => s.prompts > 0);
const longestSession = sessionsMain.reduce((b, s) => (!b || s.activeMin > b.activeMin ? s : b), null);
const sortedLens = sessionsMain.map(s => s.activeMin).sort((a, b) => a - b);
const medianSession = sortedLens.length ? sortedLens[Math.floor(sortedLens.length / 2)] : 0;

// ---------- projects, genres, tools, languages ----------
const projMap = {};
for (const s of sessionsMain) {
  const name = s.project || 'General';
  if (name === 'General' && sessionsMain.some(x => x.project && x.project !== 'General')) continue;
  const p = (projMap[name] ||= { name, minutes: 0, sessions: 0, prompts: 0 });
  p.minutes += s.activeMin;
  p.sessions++;
  p.prompts += s.prompts;
}
const projects = Object.values(projMap).sort((a, b) => b.minutes - a.minutes || b.prompts - a.prompts);

const caseMap = {};
for (const s of sessionsMain) {
  const c = (caseMap[s.cat] ||= { name: s.cat, sessions: 0, prompts: 0 });
  c.sessions++;
  c.prompts += s.prompts;
}
const caseTotal = sessionsMain.reduce((a, s) => a + s.prompts, 0) || 1;
const useCases = Object.values(caseMap).sort((a, b) => b.prompts - a.prompts).map(c => ({ ...c, share: c.prompts / caseTotal }));

const top = (o, n = 10) => Object.entries(o || {}).sort((a, b) => b[1] - a[1]).slice(0, n).map(([name, count]) => ({ name, count }));
const toolTotal = Object.values(A.tools || {}).reduce((a, b) => a + b, 0);
const langTotal = Object.values(A.langs || {}).reduce((a, b) => a + b, 0) || 1;
const langs = top(A.langs, 8).map(l => ({ ...l, share: l.count / langTotal }));

// ---------- percentile (estimate) ----------
// Log-normal benchmark model centered around $10/active-day median for agentic IDE/CLI power usage.
function phi(z) {
  const t = 1 / (1 + 0.2316419 * Math.abs(z));
  const d = 0.3989423 * Math.exp(-z * z / 2);
  const p = d * t * (0.3193815 + t * (-0.3565638 + t * (1.781478 + t * (-1.821256 + t * 1.330274))));
  return z > 0 ? 1 - p : p;
}
const perDay = usd / tokenDays;
const topRaw = perDay > 0 ? (1 - phi((Math.log(perDay) - Math.log(8.0)) / 1.0)) * 100 : 100;
const BUCKETS = [0.01, 0.1, 0.5, 1, 2, 3, 5, 10, 15, 20, 25, 30, 40, 50];
const topPct = usd > 0 ? (BUCKETS.find(b => topRaw <= b) ?? null) : null;

// ---------- personality ----------
const T = A.tools || {};
const builds = (T.Edit || 0) + (T.Write || 0);
const reads = (T.Read || 0) + (T.Grep || 0) + (T.Explore || 0) + (T.WebFetch || 0) + (T.WebSearch || 0);
const hoursTotal = A.hours.reduce((a, b) => a + b, 0) || 1;
const share = (from, to) => {
  let n = 0;
  for (let h = from; h !== to; h = (h + 1) % 24) n += A.hours[h];
  return n / hoursTotal;
};
const sessionsN = Math.max(1, sessionsMain.length);
const activeDaysN = Math.max(1, activeDayKeys.length);
const clamp = x => Math.max(0, Math.min(1, x));
const caseShare = name => (caseMap[name]?.prompts || 0) / caseTotal;
const totalSkillsUsed = Object.values(A.skills || {}).reduce((a, b) => a + b, 0);

const traits = {
  build: builds / Math.max(1, builds + reads),
  night: share(21, 4),
  early: share(5, 10),
  delegate: clamp(((A.subagentsSpawned || 0) + (A.swarmsCreated || 0) * 2) / sessionsN / 2.5),
  marathon: clamp(medianSession / 60),
  polite: clamp(((A.please || 0) + (A.thanks || 0)) / Math.max(1, A.prompts) / 0.25),
  toolsmith: clamp(((totalSkillsUsed + (T.MCP || 0)) / Math.max(1, toolTotal)) / 0.06 + (A.slashPrompts || 0) / Math.max(1, A.prompts) * 2),
  shipper: clamp((A.gitCommits || 0) / activeDaysN / 2.5),
  research: reads / Math.max(1, builds + reads),
  variety: clamp(projects.length / 20),
  speed: clamp(sessionsN / activeDaysN / 6),
};

const ARCHETYPES = [
  {
    key: 'architect', name: 'The Architect', score: traits.build * 0.6 + traits.marathon * 0.4, colors: ['#4F6BFF', '#38BDF8'],
    tagline: 'You came to build, and you built a lot.',
    desc: 'Most of your Antigravity time went into making things: new files, big edits, whole systems. You think in blueprints and let the agent lay the bricks.',
  },
  {
    key: 'owl', name: 'The Night Owl', score: traits.night * 1.6, colors: ['#5B2EFF', '#00E5FF'],
    tagline: 'Your best ideas show up after dark.',
    desc: 'A big share of your prompts landed after 9 PM. While everyone else slept, you and Antigravity were shipping.',
  },
  {
    key: 'lark', name: 'The Early Bird', score: traits.early * 1.4, colors: ['#FFB703', '#FF5D8F'],
    tagline: 'Coffee, then Antigravity.',
    desc: 'You get your best work done before most people open their laptops. Your mornings are where the magic happens.',
  },
  {
    key: 'commander', name: 'The Swarm Commander', score: traits.delegate * 1.15, colors: ['#00C2A8', '#C8F43A'],
    tagline: 'Why do it alone when you can run a fleet?',
    desc: 'You spun up subagents and swarms like a mission director with an unlimited crew. You run Antigravity like a team, not a chat.',
  },
  {
    key: 'shipper', name: 'The Shipper', score: traits.shipper, colors: ['#FF5E3A', '#FFC93C'],
    tagline: 'If it is not committed, it did not happen.',
    desc: 'Your sessions end in commits. You treat Antigravity as a teammate who has to get real code out the door.',
  },
  {
    key: 'toolsmith', name: 'The Toolsmith', score: traits.toolsmith * 0.95, colors: ['#7C4DFF', '#FF6BB5'],
    tagline: 'You built the tools that build the things.',
    desc: 'Skills, slash commands, and MCP servers power your workflow. You have tuned Antigravity into your own custom machine.',
  },
  {
    key: 'marathoner', name: 'The Marathoner', score: traits.marathon * 0.85, colors: ['#0EAD69', '#3BCEAC'],
    tagline: 'You do not start a session. You move in.',
    desc: 'Your sessions run long and deep. Once you lock onto a problem, you stay in orbit until it is solved.',
  },
  {
    key: 'speedrunner', name: 'The Speedrunner', score: (1 - traits.marathon) * 0.45 + traits.speed * 0.45, colors: ['#FF006E', '#3A86FF'],
    tagline: 'In, done, next.',
    desc: 'Lots of short, sharp conversations. You know exactly what you want, you ask for it, and you move on.',
  },
  {
    key: 'wordsmith', name: 'The Wordsmith', score: caseShare('Writing & content') * 1.8, colors: ['#E63946', '#F1FAEE'],
    tagline: 'Your keyboard has a voice.',
    desc: 'Docs, posts, scripts, and outlines. Antigravity was your writing partner just as much as your coding partner.',
  },
  {
    key: 'detective', name: 'The Detective', score: caseShare('Fixing bugs') * 1.8 + traits.research * 0.15, colors: ['#2EC4B6', '#CBF3F0'],
    tagline: 'No bug survives you.',
    desc: 'You spent the year hunting down what was broken and why. Stack traces do not scare you. They tell you where to look.',
  },
  {
    key: 'explorer', name: 'The Explorer', score: traits.variety * 0.6 + traits.research * 0.3, colors: ['#FB8500', '#8ECAE6'],
    tagline: 'A new project every time you blink.',
    desc: 'You bounced across more repos than most people touch in a career. Curiosity is your operating system.',
  },
  {
    key: 'diplomat', name: 'The Diplomat', score: traits.polite * 0.8, colors: ['#FF8FAB', '#FFE5EC'],
    tagline: 'Manners, even with machines.',
    desc: 'You said please and thank you more than almost anyone. When the AI takes over, you are on the VIP list.',
  },
];

const persona = ARCHETYPES.reduce((b, a) => (a.score > b.score ? a : b));
const runnerUp = ARCHETYPES.filter(a => a !== persona).reduce((b, a) => (a.score > b.score ? a : b));
const meanHour = A.hours.reduce((a, n, h) => a + n * h, 0) / hoursTotal;
const code = [
  traits.build >= 0.3 ? 'B' : 'R',
  (A.subagentsSpawned || 0) / sessionsN >= 0.4 ? 'D' : 'S',
  traits.night > traits.early || meanHour >= 15 ? 'O' : 'L',
  medianSession >= 20 ? 'M' : 'Q',
].join('');
const codeLegend = {
  B: ['Builder', 'You write more than you read.'],
  R: ['Reader', 'You explore before you touch anything.'],
  D: ['Delegator', 'You dispatch subagents and swarms.'],
  S: ['Solo', 'You and Antigravity, one on one.'],
  O: ['Owl', 'You peak late.'],
  L: ['Lark', 'You peak early.'],
  M: ['Marathon', 'Long, deep sessions.'],
  Q: ['Quick', 'Short, sharp sessions.'],
};

// ---------- name ----------
let name = arg('name', null);
if (!name || name === true) {
  try { name = execSync('git config --global user.name', { stdio: ['ignore', 'pipe', 'ignore'] }).toString().trim().split(/\s+/)[0]; } catch {}
  if (!name) { try { name = os.userInfo().username; } catch { name = 'You'; } }
  name = cap(String(name));
}

// ---------- assemble ----------
const heat = {};
for (const k of activeDayKeys) heat[k] = A.days[k].prompts || Math.max(1, Math.round((A.days[k].msgs || 0) / 4));
const peakHour = A.hours.indexOf(Math.max(...A.hours));
const fmtHour = h => `${h % 12 || 12} ${h < 12 ? 'AM' : 'PM'}`;
const clockLabel = peakHour >= 21 || peakHour < 4
  ? 'Night Owl'
  : peakHour < 10
    ? 'Early Bird'
    : peakHour < 13
      ? 'Morning Builder'
      : peakHour < 18
        ? 'Afternoon Grinder'
        : 'Evening Shipper';

const firstDay = activeDayKeys[0] || null;
const yearStart = `${YEAR}-01-01`;
const transcriptDayKeys = [...transcriptDays].sort();
const transcriptFirstDay = transcriptDayKeys[0] || firstDay;
const coverageGap = firstDay ? Math.round((new Date(firstDay) - new Date(yearStart)) / 864e5) : 0;

const cliSessions = sessionsMain.filter(s => s.surface === 'cli').length;
const appSessions = sessionsMain.filter(s => s.surface !== 'cli').length;

const data = {
  version: 1,
  year: YEAR,
  name,
  generatedAt: new Date().toISOString(),
  coverage: {
    firstDay,
    lastDay: activeDayKeys.at(-1) || null,
    transcriptFirstDay,
    partial: coverageGap > 30,
    fromIndexDays: extraDays,
    fromIndexSessions: extraSessions,
    files: totalFiles,
    roots: candidateRoots.map(r => path.basename(r.dir)),
  },
  totals: {
    sessions: sessionsMain.length,
    prompts: A.prompts || 0,
    replies: A.assistantTurns || 0,
    activeHours: Math.round(wallMinutes / 60),
    minutes: Math.round(wallMinutes),
    agentHours: Math.round(agentMinutes / 60),
    activeDays: activeDayKeys.length,
    longestStreak: longest,
    streakEnd: longestEnd,
    tokens: tokIn + tokOut + tokCR + tokCW,
    input: tokIn,
    output: tokOut,
    cacheRead: tokCR,
    cacheWrite: tokCW,
    agentWords: A.agentWords || 0,
    thinkingWords: A.thinkingWords || 0,
    promptWords: A.promptWords || 0,
    linesWritten: A.linesWritten || 0,
    filesTouched: A.filesTouched || 0,
    subagents: A.subagentsSpawned || 0,
    swarms: A.swarmsCreated || 0,
    artifacts: A.artifactsCreated || 0,
    images: A.imagesGenerated || 0,
    schedules: A.schedulesCreated || 0,
    commits: A.gitCommits || 0,
    pushes: A.gitPushes || 0,
    webSearches: A.webSearches || 0,
    webFetches: A.webFetches || 0,
    toolCalls: toolTotal,
    projects: projects.length,
    medianSessionMin: medianSession,
    cliSessions,
    appSessions,
  },
  value: {
    usd: Math.round(usd),
    perActiveDay: Math.round(perDay * 100) / 100,
    topPct,
    benchmark: 'Estimated from daily API-equivalent token usage across agentic coding sessions',
  },
  models: models.slice(0, 6),
  projects: projects.slice(0, 5).map(p => ({ name: p.name, hours: Math.round(p.minutes / 6) / 10, sessions: p.sessions, prompts: p.prompts })),
  skills: top(A.skills, 5),
  slash: top(A.slash, 5),
  tools: top(A.tools, 8),
  mcp: top(Object.fromEntries(Object.entries(A.mcp || {}).filter(([k]) => !/^[0-9a-f]{8}-[0-9a-f]{4}/i.test(k))), 5),
  agentTypes: top(A.agentTypes, 5),
  langs,
  useCases: useCases.slice(0, 8),
  clock: { hours: A.hours, peakHour, peakLabel: fmtHour(peakHour), label: clockLabel },
  weekdays: A.weekdays,
  heat,
  biggestDay: biggest
    ? {
        date: biggest,
        prompts: A.days[biggest].prompts,
        hours: Math.round((wallByDay[biggest] || 0) / 6) / 10,
        agentHours: Math.round(A.days[biggest].minutes / 6) / 10,
        sessions: A.days[biggest].sessions,
      }
    : null,
  longestSession: longestSession
    ? { project: longestSession.project, minutes: longestSession.activeMin, date: dayKey(new Date(longestSession.start)), prompts: longestSession.prompts }
    : null,
  receipts: {
    absolutelyRight: A.absolutelyRight || 0,
    greatQuestion: A.greatQuestion || 0,
    please: A.please || 0,
    thanks: A.thanks || 0,
    sorry: A.sorry || 0,
    swears: A.swears || 0,
    pushback: A.pushback || 0,
    interrupts: A.interrupts || 0,
    allCaps: A.allCaps || 0,
    questions: A.questions || 0,
    wow: A.wow || 0,
  },
  firstPrompt: A.firstPrompt
    ? { date: dayKey(new Date(A.firstPrompt.ts)), text: A.firstPrompt.text, project: A.firstPrompt.project }
    : null,
  surfaces: { cli: cliSessions, app: appSessions },
  personality: {
    key: persona.key,
    name: persona.name,
    tagline: persona.tagline,
    desc: persona.desc,
    colors: persona.colors,
    runnerUp: runnerUp.name,
    code,
    legend: code.split('').map(c => ({ letter: c, word: codeLegend[c][0], line: codeLegend[c][1] })),
    traits: [
      { label: 'Builder', value: traits.build },
      { label: 'Night owl', value: traits.night },
      { label: 'Delegator', value: traits.delegate },
      { label: 'Marathoner', value: traits.marathon },
    ],
  },
};

// ---------- render ----------
fs.mkdirSync(OUT_DIR, { recursive: true });
const jsonPath = path.join(OUT_DIR, `antigravity-wrapped-${YEAR}.json`);
fs.writeFileSync(jsonPath, JSON.stringify(data, null, 2));
const tpl = fs.readFileSync(path.join(SKILL, 'assets', 'template.html'), 'utf8');
const html = tpl.replace('/*__WRAPPED_DATA__*/null', JSON.stringify(data).replace(/</g, '\\u003c'));
const htmlPath = path.join(OUT_DIR, `antigravity-wrapped-${YEAR}.html`);
fs.writeFileSync(htmlPath, html);

const t = data.totals;
log('');
log(`Done. ${t.prompts.toLocaleString()} prompts, ${t.activeHours.toLocaleString()} hours, ${t.activeDays} active days, top model ${models[0]?.name || 'n/a'}, personality ${persona.name}.`);
if (t.subagents || t.artifacts) log(`Antigravity extras: ${t.subagents.toLocaleString()} subagents, ${t.artifacts.toLocaleString()} artifacts, ${t.cliSessions} CLI + ${t.appSessions} App/IDE sessions.`);
console.log(htmlPath);

if (OPEN) {
  try {
    if (process.platform === 'win32') spawn('cmd', ['/c', 'start', '', htmlPath], { detached: true, stdio: 'ignore' }).unref();
    else if (process.platform === 'darwin') spawn('open', [htmlPath], { detached: true, stdio: 'ignore' }).unref();
    else spawn('xdg-open', [htmlPath], { detached: true, stdio: 'ignore' }).unref();
  } catch {}
}
