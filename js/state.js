// Shared application state, DOM helpers, safe lifecycle timers, and abort coordination

export const $ = (id) => document.getElementById(id);

export const say = (t) => {
  const m = $('msg');
  if (m) m.textContent = t;
};

export const mix = (a) => {
  const out = [...a];
  for (let i = out.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [out[i], out[j]] = [out[j], out[i]];
  }
  return out;
};

export const day = (n = 0) => {
  const d = new Date();
  d.setHours(0, 0, 0, 0);
  d.setDate(d.getDate() + n);
  return +d;
};

export const hash = (t) =>
  'set:' + t.length + ':' + [...String(t)].reduce((h, c) => (h * 31 + c.charCodeAt(0)) | 0, 0);

export const qid = (s) => {
  if (!s || !Array.isArray(s.o)) return '';
  return (s.b || '') + '|' + s.q + '|' + String(s.o[s.a]);
};

export const el = (tag, text = '', cls = '', parent = $('game')) => {
  const n = document.createElement(tag);
  if (text !== '') n.textContent = text;
  if (cls) n.className = cls;
  if (parent) parent.append(n);
  return n;
};

export const validQuestion = (x) => {
  if (!x || typeof x !== 'object' || typeof x.q !== 'string' || !x.q.trim()) return false;
  if (!Array.isArray(x.o) || x.o.length < 2) return false;
  const opts = x.o.map((v) => (typeof v === 'string' ? v.trim() : String(v ?? '').trim()));
  if (opts.some((o) => !o)) return false;
  const lowered = new Set(opts.map((o) => o.toLocaleLowerCase('tr')));
  if (lowered.size !== opts.length) return false;
  return Number.isInteger(x.a) && x.a >= 0 && x.a < opts.length;
};

// Mutable shared runtime state
export const S = {
  folder: '',
  folders: [],
  xp: 0,
  streak: { d: 0, n: 0 },
  lib: [],
  mistakes: [],
  sr: [],
  stats: [],
  sessions: [],
  weakPack: [],
  badges: {},
  qs: [],
  pairs: [],
  allCourseQs: [],
  allCoursePairs: [],
  pairDocMap: {},
  filterDocId: '',
  filterTopic: '',
  libStatusFilter: '',
  part: 0,
  parts: 1,
  cur: '',
  key: '',
  full: '',
  shown: null,
  ai: null,
  tab: 1,
  focusName: '',
  lastOpen: '',
  asked: new Set(),
  // Round state
  queue: [],
  total: 0,
  done: 0,
  lives: 0,
  score: 0,
  mult: 1,
  combo: 0,
  best: 0,
  missed: new Set(),
  jokers: { hint: 1, skip: 1 },
  // Filter/UI state
  libQuery: '',
  libTag: '',
  storageBackend: 'init',
  migratedCount: 0,
  // v3 state
  achievements: {},
  bestiary: {
    defeated: { golem: 0, imp: 0, octopus: 0, dragon: 0 },
    bestStreak: 0,
    bestBlitz: 0,
    bestSudden: 0,
    fastestBlitzMs: 0,
    totalVictories: 0
  },
  examPlan: null,
  confusions: [],
  bankMeta: null,
  courseMeta: { icon: '📘', accent: '', dailyGoal: 20 },
  // Navigation callbacks (registered by app.js)
  nav: {
    showLib: () => {},
    showFolders: () => {},
    openFolder: () => {},
    menu: () => {},
    round: () => {},
    report: () => {},
    dashboard: () => {},
    exam: () => {},
    load: () => {},
    feynman: () => {},
    blindSpot: () => {},
    cram24h: () => {},
    achievements: () => {},
    bestiary: () => {},
    openPalette: () => {},
    printSheet: () => {},
    renderPlanner: () => {},
    openSettings: () => {},
    syncFocusHud: () => {},
    resumeBank: () => {},
    bankManager: () => {},
    courseMix: () => {},
    rebuildCoursePool: async () => {},
    indexDoc: async () => {},
    indexCourse: async () => {}
  }
};

export function registerNav(map) {
  Object.assign(S.nav, map);
}

// === View Lifecycle, Timers & Abort ===
let viewSeq = 0;
let activeAbort = null;
export const activeIntervals = new Set();
export const activeTimeouts = new Set();
const viewCleanups = new Set();

export function registerViewCleanup(fn) {
  if (typeof fn === 'function') viewCleanups.add(fn);
}

export function abortInFlight() {
  if (activeAbort) {
    try { activeAbort.abort(); } catch {}
    activeAbort = null;
  }
}

export function resetView() {
  viewSeq++;
  for (const id of activeIntervals) clearInterval(id);
  activeIntervals.clear();
  for (const id of activeTimeouts) clearTimeout(id);
  activeTimeouts.clear();
  abortInFlight();
  for (const fn of viewCleanups) {
    try { fn(); } catch {}
  }
  try {
    document.querySelectorAll('.conf').forEach((n) => n.remove());
  } catch {}
}

export function setSafeInterval(fn, ms, guardEl) {
  const seq = viewSeq;
  const id = setInterval(() => {
    if (seq !== viewSeq || (guardEl && !guardEl.isConnected)) {
      clearInterval(id);
      activeIntervals.delete(id);
      return;
    }
    fn();
  }, ms);
  activeIntervals.add(id);
  return id;
}

export function setSafeTimeout(fn, ms, guardEl) {
  const seq = viewSeq;
  const id = setTimeout(() => {
    activeTimeouts.delete(id);
    if (seq !== viewSeq || (guardEl && !guardEl.isConnected)) return;
    fn();
  }, ms);
  activeTimeouts.add(id);
  return id;
}

export function beginAbort() {
  abortInFlight();
  if (typeof AbortController === 'undefined') return null;
  const ac = new AbortController();
  activeAbort = ac;
  return ac;
}

export function endAbort(ac) {
  if (ac && activeAbort === ac) activeAbort = null;
}

// Helper for Ebbinghaus-inspired estimated retention %
export function estimateRetention(item, now = Date.now()) {
  if (!item || !Number.isFinite(item.box) || item.box <= 0) return 0.25;
  const stabilityDays = [0.5, 1.5, 4, 10, 24, 50][Math.min(Math.max(0, item.box), 5)];
  const dueMs = Number.isFinite(item.due) ? item.due : now;
  const overdueDays = Math.max(0, (now - dueMs) / 86400000);
  const r = Math.exp(-(overdueDays + 0.25) / stabilityDays);
  return Math.max(0.05, Math.min(1, r));
}
