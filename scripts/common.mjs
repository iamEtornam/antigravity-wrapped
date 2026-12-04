// Antigravity Wrapped: shared helpers for transcript scanning, SQLite backfill, and history parsing.

export const GAP_CAP_MS = 10 * 60 * 1000; // idle gaps longer than 10 minutes do not count as active time

// Use-case "genres", scored from the opening prompts of each conversation.
export const CATEGORIES = [
  ['Building apps & sites', /\b(build|app|website|site|landing page|component|frontend|front-end|react|next\.?js|flutter|swiftui|compose|ui|page|feature|implement|dashboard|game|prototype|mvp|extension)\b/g],
  ['Fixing bugs', /\b(bug|bugs|error|errors|fix|fixing|broken|crash|crashing|failing|fails|doesn'?t work|not working|issue|traceback|exception|stack trace|debug)\b/g],
  ['Automation & agents', /\b(automate|automation|workflow|agent|agents|subagent|swarm|cron|schedule|scheduled|webhook|integration|mcp|pipeline|bot|scrape|scraper|skill|plugin)\b/g],
  ['Writing & content', /\b(write|writing|rewrite|script|post|linkedin|email|copy|blog|article|caption|newsletter|youtube|outline|tweet|thread|hook|title|description|proposal|docs|readme)\b/g],
  ['Data & analysis', /\b(data|analy[sz]e|analysis|csv|spreadsheet|sheet|excel|chart|report|metrics|sql|bigquery|database|numbers|stats|forecast|schema|etl)\b/g],
  ['Research & learning', /\b(research|explain|what is|how does|how do|learn|compare|summari[sz]e|understand|teach|why does|find out|explore)\b/g],
  ['Design & media', /\b(design|logo|thumbnail|image|images|video|animation|animate|color|font|style|brand|branding|figma|render|edit|photo|music|remotion|hyperframes)\b/g],
  ['DevOps & setup', /\b(deploy|deployment|install|setup|set up|config|configure|server|docker|git|github|firebase|vercel|netlify|env|ssh|vps|gcp|aws|domain|dns|ci)\b/g],
  ['Refactoring & cleanup', /\b(refactor|clean ?up|organi[sz]e|rename|simplify|restructure|reorgani[sz]e|migrate|migration|tidy|upgrade)\b/g],
  ['Testing & review', /\b(test|tests|testing|review|audit|verify|check|qa|lint|coverage)\b/g],
];

export const LANGS = {
  ts: 'TypeScript', tsx: 'TypeScript', mts: 'TypeScript', cts: 'TypeScript',
  js: 'JavaScript', jsx: 'JavaScript', mjs: 'JavaScript', cjs: 'JavaScript',
  py: 'Python', ipynb: 'Python', rb: 'Ruby', go: 'Go', rs: 'Rust',
  java: 'Java', kt: 'Kotlin', kts: 'Kotlin', swift: 'Swift', dart: 'Dart',
  c: 'C', h: 'C', cpp: 'C++', cc: 'C++', hpp: 'C++', cs: 'C#',
  php: 'PHP', scala: 'Scala', lua: 'Lua', r: 'R', jl: 'Julia',
  ex: 'Elixir', exs: 'Elixir', sol: 'Solidity', zig: 'Zig',
  vue: 'Vue', svelte: 'Svelte', astro: 'Astro',
  html: 'HTML', htm: 'HTML', css: 'CSS', scss: 'CSS', sass: 'CSS', less: 'CSS',
  md: 'Markdown', mdx: 'Markdown', txt: 'Plain text', rst: 'Plain text',
  json: 'JSON', jsonl: 'JSON', yaml: 'YAML', yml: 'YAML', toml: 'TOML',
  xml: 'XML', csv: 'CSV', tsv: 'CSV', sql: 'SQL', sqlx: 'SQL',
  sh: 'Shell', bash: 'Shell', zsh: 'Shell', ps1: 'PowerShell', bat: 'Shell',
  dockerfile: 'Docker', svg: 'SVG', tf: 'Terraform', prisma: 'Prisma',
  graphql: 'GraphQL', gql: 'GraphQL', proto: 'Protobuf', gradle: 'Gradle',
};

export const BUILTIN_SLASH = new Set([
  '/clear', '/compact', '/model', '/config', '/help', '/resume', '/login', '/logout',
  '/cost', '/status', '/exit', '/quit', '/memory', '/permissions', '/doctor', '/init',
  '/mcp', '/hooks', '/agents', '/context', '/usage', '/rewind', '/effort', '/fast',
  '/theme', '/ide', '/export', '/bug', '/feedback', '/rename', '/stats', '/sandbox',
  '/copy', '/skills', '/artifact', '/new', '/history', '/settings',
]);

export function categorize(text) {
  if (!text) return 'Everything else';
  const t = text.toLowerCase();
  let cat = null, best = 0;
  for (const [name, re] of CATEGORIES) {
    const m = t.match(re);
    if (m && m.length > best) { best = m.length; cat = name; }
  }
  return cat || 'Everything else';
}

export const pad = n => (n < 10 ? '0' + n : '' + n);
export const dayKey = d => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
export const inc = (o, k, n = 1) => { o[k] = (o[k] || 0) + n; };

export function wordCount(s) {
  if (!s) return 0;
  let n = 0, inWord = false;
  for (let i = 0; i < s.length; i++) {
    const c = s.charCodeAt(i);
    const ws = c === 32 || c === 10 || c === 9 || c === 13;
    if (!ws && !inWord) { n++; inWord = true; } else if (ws) inWord = false;
  }
  return n;
}

export function cleanProjectName(rawPath) {
  if (!rawPath) return null;
  let p = String(rawPath).trim();
  if (p.startsWith('file://')) {
    try { p = decodeURIComponent(new URL(p).pathname); } catch { p = p.replace(/^file:\/\//, ''); }
  }
  p = p.replace(/[\\/]+$/, '');
  if (!p) return null;
  // Credit the parent repo when running inside an Antigravity worktree.
  p = p.split(/[\\/]\.(?:gemini|agents|antigravity)[\\/]worktrees[\\/]/)[0];
  const parts = p.split(/[\\/]/).filter(Boolean);
  const base = parts[parts.length - 1];
  if (!base || base === 'Users' || base === 'home' || base === 'tmp') return null;
  return base.replace(/[-_][0-9a-f]{6,}$/i, '') || base;
}

export function extractUserPrompt(raw) {
  if (!raw || typeof raw !== 'string') return '';
  const m = raw.match(/<USER_REQUEST>([\s\S]*?)<\/USER_REQUEST>/);
  let text = m ? m[1] : raw;
  // Strip Antigravity metadata wrappers if no explicit <USER_REQUEST> tag was present.
  if (!m) {
    text = text
      .replace(/<ADDITIONAL_METADATA>[\s\S]*?<\/ADDITIONAL_METADATA>/g, '')
      .replace(/<USER_SETTINGS_CHANGE>[\s\S]*?<\/USER_SETTINGS_CHANGE>/g, '')
      .replace(/<SYSTEM_MESSAGE>[\s\S]*?<\/SYSTEM_MESSAGE>/g, '');
  }
  return text.trim();
}

// transcript.jsonl stores string tool args JSON-encoded inside the args object (e.g. "\"/foo\"").
// transcript_full.jsonl stores them directly. Unwrap safely for both.
export function unwrapArg(val) {
  if (typeof val !== 'string') return val;
  if (val.length >= 2 && ((val[0] === '"' && val[val.length - 1] === '"') || (val[0] === '[' && val[val.length - 1] === ']') || (val[0] === '{' && val[val.length - 1] === '}'))) {
    try { return JSON.parse(val); } catch { return val; }
  }
  return val;
}

export function newAgg() {
  return {
    files: 0, bytes: 0, subagentFiles: 0,
    models: {},               // model -> { msgs, input, output, cacheRead, cacheWrite }
    tools: {}, skills: {}, slash: {}, mcp: {}, agentTypes: {}, langs: {},
    hours: new Array(24).fill(0), weekdays: new Array(7).fill(0),
    days: {},                 // YYYY-MM-DD -> { prompts, msgs, minutes, tokens, sessions }
    sessions: [],
    prompts: 0, promptWords: 0, slashPrompts: 0,
    please: 0, thanks: 0, sorry: 0, swears: 0, pushback: 0, allCaps: 0, questions: 0, wow: 0,
    interrupts: 0, absolutelyRight: 0, greatQuestion: 0, agentWords: 0, thinkingWords: 0, assistantTurns: 0,
    gitCommits: 0, gitPushes: 0, webSearches: 0, webFetches: 0,
    subagentsSpawned: 0, swarmsCreated: 0, artifactsCreated: 0, imagesGenerated: 0, schedulesCreated: 0,
    linesWritten: 0, filesTouched: 0,
    surfaces: {},             // cli | app -> count
    firstPrompt: null, longestPrompt: null,
  };
}

// Counts one human prompt into the aggregate: words, receipts, questions, and ALL CAPS.
export function scorePrompt(A, prompt) {
  const words = wordCount(prompt);
  A.promptWords += words;
  const low = prompt.toLowerCase();
  if (/\b(please|pls|plz)\b/.test(low)) A.please++;
  if (/\b(thank you|thanks|thx|ty|appreciate it)\b/.test(low)) A.thanks++;
  if (/\b(sorry|my bad|apologies)\b/.test(low)) A.sorry++;
  if (/\b(wtf|wth|ffs|fuck\w*|shit\w*|damn\w*|goddamn|ugh+|bruh)\b/.test(low)) A.swears++;
  if (/\b(that'?s wrong|still (not|broken|doesn'?t|isn'?t)|not what i (asked|wanted)|doesn'?t work|try again|you broke|nope)\b/.test(low)) A.pushback++;
  if (/\b(wow|amazing|incredible|perfect|beautiful|love it|nailed it|awesome|insane)\b/.test(low)) A.wow++;
  if (prompt.includes('?')) A.questions++;
  const letters = prompt.replace(/[^A-Za-z]/g, '');
  if (letters.length >= 12 && letters.replace(/[^A-Z]/g, '').length / letters.length > 0.75) A.allCaps++;
  return words;
}

// Counts one assistant reply's text: words and signature catchphrases.
export function scoreReply(A, text) {
  if (!text) return;
  A.agentWords += wordCount(text);
  if (/absolutely right/i.test(text)) A.absolutelyRight++;
  if (/great question/i.test(text)) A.greatQuestion++;
}
