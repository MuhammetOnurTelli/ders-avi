// Storage Engine & Library v2:
// IndexedDB ('ders-avi-v2') with automatic localStorage/memory fallback,
// legacy v1 migration, per-folder notes (tags, pinning, stats, dedup),
// sessions, weak packs, badges, Backup v2 (merge/overwrite + preview),
// and JSON / Markdown / CSV (UTF-8 BOM) export helpers.

import { S, day, hash, qid, validQuestion } from './state.js';

export const DB_NAME = 'ders-avi-v2';
export const DB_VERSION = 2;
export const BACKUP_V1_RE = /^(xp|streak|folder|folders|(lib|wrong|sr|stats)(:.*)?)$/;

const memStore = {
  kv: new Map(),
  notes: new Map(),
  sets: new Map(),
  chunks: new Map(),
  sessions: new Map()
};

let idb = null;
let backend = 'memory';

function hasIDB() {
  try { return typeof indexedDB !== 'undefined' && indexedDB !== null; } catch { return false; }
}

function lsGet(k) {
  try { return localStorage.getItem(k); } catch { return null; }
}
function lsSet(k, v) {
  try { localStorage.setItem(k, v); return true; } catch { return false; }
}
function lsDel(k) {
  try { localStorage.removeItem(k); } catch {}
}
function lsKeys() {
  try { return Object.keys(localStorage); } catch { return []; }
}

function openIDB() {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains('kv')) db.createObjectStore('kv');
      if (!db.objectStoreNames.contains('notes')) {
        const ns = db.createObjectStore('notes', { keyPath: 'id' });
        ns.createIndex('folder', 'folder', { unique: false });
      }
      if (!db.objectStoreNames.contains('sets')) db.createObjectStore('sets', { keyPath: 'id' });
      if (!db.objectStoreNames.contains('chunks')) db.createObjectStore('chunks', { keyPath: 'id' });
      if (!db.objectStoreNames.contains('sessions')) {
        const ss = db.createObjectStore('sessions', { keyPath: 'id' });
        ss.createIndex('folder', 'folder', { unique: false });
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

function idbOp(storeName, mode, fn) {
  return new Promise((resolve, reject) => {
    try {
      const tx = idb.transaction(storeName, mode);
      const store = tx.objectStore(storeName);
      const req = fn(store);
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    } catch (e) {
      reject(e);
    }
  });
}

function idbGetAll(storeName) {
  return idbOp(storeName, 'readonly', (s) => s.getAll());
}

export function getBackend() {
  return backend;
}

export function noteStats(text) {
  const clean = String(text || '').trim();
  const words = clean ? clean.split(/\s+/).filter(Boolean).length : 0;
  const readMin = Math.max(1, Math.round(words / 180));
  return { words, readMin, chars: clean.length };
}

export const folderKey = (prefix, f = S.folder) => (f ? `${prefix}:${f}` : prefix);

// Low-level KV helpers (mirrored to localStorage for fast startup & v1 safety)
export async function kvGet(key, fallback = null) {
  if (idb) {
    try {
      const v = await idbOp('kv', 'readonly', (s) => s.get(key));
      if (v !== undefined) return v;
    } catch {}
  }
  if (memStore.kv.has(key)) return memStore.kv.get(key);
  const raw = lsGet(key);
  if (raw === null) return fallback;
  try { return JSON.parse(raw); } catch { return raw; }
}

export async function kvSet(key, val) {
  memStore.kv.set(key, val);
  if (idb) {
    try { await idbOp('kv', 'readwrite', (s) => s.put(val, key)); } catch {}
  }
  try { lsSet(key, JSON.stringify(val)); } catch {}
}

export async function kvDel(key) {
  memStore.kv.delete(key);
  if (idb) {
    try { await idbOp('kv', 'readwrite', (s) => s.delete(key)); } catch {}
  }
  lsDel(key);
}

// === Sets Cache (keeps exact set:<len>:<hash>[:level] schema) ===
export async function getSet(id) {
  if (idb) {
    try {
      const row = await idbOp('sets', 'readonly', (s) => s.get(id));
      if (row?.data) return row.data;
    } catch {}
  }
  if (memStore.sets.has(id)) return memStore.sets.get(id).data;
  const raw = lsGet(id);
  if (!raw) return null;
  try { return JSON.parse(raw); } catch { return null; }
}

export async function putSet(id, data) {
  const row = { id, data, updatedAt: Date.now() };
  memStore.sets.set(id, row);
  if (idb) {
    try { await idbOp('sets', 'readwrite', (s) => s.put(row)); } catch {}
  } else {
    try { lsSet(id, JSON.stringify(data)); } catch {}
  }
  const prev = await kvGet('sets', []);
  const order = [id, ...(Array.isArray(prev) ? prev : []).filter((x) => x !== id)].slice(0, 40);
  await kvSet('sets', order);
}

export async function delSet(id) {
  memStore.sets.delete(id);
  if (idb) {
    try { await idbOp('sets', 'readwrite', (s) => s.delete(id)); } catch {}
  }
  lsDel(id);
}

// === Note Chunks Store ===
export async function putChunks(noteHash, chunks) {
  if (!noteHash || !Array.isArray(chunks)) return;
  const row = { id: noteHash, chunks: chunks.slice(0, 40), updatedAt: Date.now() };
  memStore.chunks.set(noteHash, row);
  if (idb) {
    try { await idbOp('chunks', 'readwrite', (s) => s.put(row)); } catch {}
  }
}

export async function getChunks(noteHash) {
  if (!noteHash) return null;
  if (idb) {
    try {
      const row = await idbOp('chunks', 'readonly', (s) => s.get(noteHash));
      if (row?.chunks) return row.chunks;
    } catch {}
  }
  return memStore.chunks.get(noteHash)?.chunks || null;
}

export async function listAllChunks() {
  if (idb) {
    try { return await idbGetAll('chunks'); } catch {}
  }
  return [...memStore.chunks.values()];
}

// === Notes Library v2 ===
export async function listNotes(folder = S.folder) {
  let rows = [];
  if (idb) {
    try {
      const all = await idbGetAll('notes');
      rows = all.filter((n) => (n.folder || '') === (folder || ''));
    } catch {}
  } else {
    rows = [...memStore.notes.values()].filter((n) => (n.folder || '') === (folder || ''));
  }
  rows.sort((a, b) => (b.pinned ? 1 : 0) - (a.pinned ? 1 : 0) || (b.updatedAt || 0) - (a.updatedAt || 0));
  return rows;
}

export async function listAllNotes() {
  if (idb) {
    try { return await idbGetAll('notes'); } catch {}
  }
  return [...memStore.notes.values()];
}

export async function saveNote({ text, title = '', folder = S.folder, tags = [], pinned = false, id = null }) {
  const cleanText = String(text || '').trim();
  if (!cleanText) return { note: null, duplicate: false };
  const h = hash(cleanText);
  const existing = (await listNotes(folder)).find((n) => (id ? n.id === id : n.hash === h));
  const stats = noteStats(cleanText);
  const now = Date.now();
  const note = existing
    ? {
        ...existing,
        title: title ? title.trim().slice(0, 60) : existing.title,
        text: cleanText,
        hash: h,
        words: stats.words,
        readMin: stats.readMin,
        tags: Array.isArray(tags) && tags.length ? normalizeTags(tags) : existing.tags || [],
        pinned: typeof pinned === 'boolean' ? pinned : existing.pinned,
        updatedAt: now
      }
    : {
        id: 'n:' + now + ':' + Math.random().toString(36).slice(2, 7),
        folder: folder || '',
        title: (title || cleanText.replace(/\s+/g, ' ').slice(0, 48)).trim(),
        text: cleanText,
        hash: h,
        words: stats.words,
        readMin: stats.readMin,
        tags: normalizeTags(tags),
        pinned: Boolean(pinned),
        createdAt: now,
        updatedAt: now
      };
  memStore.notes.set(note.id, note);
  if (idb) {
    try { await idbOp('notes', 'readwrite', (s) => s.put(note)); } catch {}
  }
  await syncLegacyLib(folder);
  return { note, duplicate: Boolean(existing && !id) };
}

export async function updateNote(id, patch) {
  let note = memStore.notes.get(id) || null;
  if (!note && idb) {
    try { note = await idbOp('notes', 'readonly', (s) => s.get(id)); } catch {}
  }
  if (!note) return null;
  const updated = {
    ...note,
    ...patch,
    tags: patch.tags !== undefined ? normalizeTags(patch.tags) : note.tags || [],
    updatedAt: Date.now()
  };
  memStore.notes.set(id, updated);
  if (idb) {
    try { await idbOp('notes', 'readwrite', (s) => s.put(updated)); } catch {}
  }
  return updated;
}

export async function deleteNote(id, folder = S.folder) {
  memStore.notes.delete(id);
  if (idb) {
    try { await idbOp('notes', 'readwrite', (s) => s.delete(id)); } catch {}
  }
  await syncLegacyLib(folder);
}

export function normalizeTags(tags) {
  const arr = typeof tags === 'string' ? tags.split(',') : Array.isArray(tags) ? tags : [];
  const seen = new Set();
  const out = [];
  for (const raw of arr) {
    const t = String(raw || '').trim().slice(0, 24);
    if (!t) continue;
    const k = t.toLocaleLowerCase('tr');
    if (seen.has(k)) continue;
    seen.add(k);
    out.push(t);
    if (out.length >= 8) break;
  }
  return out;
}

async function syncLegacyLib(folder = S.folder) {
  const notes = await listNotes(folder);
  const libArr = notes.slice(0, 5).map((n) => ({ n: n.title.slice(0, 40), t: n.text }));
  try { lsSet(folderKey('lib', folder), JSON.stringify(libArr)); } catch {}
}

// === Sessions ===
export async function logSession({ folder = S.folder, mode, ok, total, score = 0, xp = 0, topics = {} }) {
  if (!Number.isFinite(total) || total <= 0) return null;
  const row = {
    id: 's:' + Date.now() + ':' + Math.random().toString(36).slice(2, 6),
    folder: folder || '',
    mode: String(mode || 'battle'),
    ok: Math.max(0, Math.round(ok || 0)),
    total: Math.max(1, Math.round(total)),
    score: Math.round(score || 0),
    xp: Math.round(xp || 0),
    topics,
    ts: Date.now()
  };
  memStore.sessions.set(row.id, row);
  if (idb) {
    try { await idbOp('sessions', 'readwrite', (s) => s.put(row)); } catch {}
  }
  S.sessions = await listSessions(folder);
  return row;
}

export async function listSessions(folder = S.folder) {
  let rows = [];
  if (idb) {
    try {
      const all = await idbGetAll('sessions');
      rows = all.filter((r) => (r.folder || '') === (folder || ''));
    } catch {}
  } else {
    rows = [...memStore.sessions.values()].filter((r) => (r.folder || '') === (folder || ''));
  }
  rows.sort((a, b) => (a.ts || 0) - (b.ts || 0));
  return rows.slice(-60);
}

export async function listAllSessions() {
  if (idb) {
    try { return await idbGetAll('sessions'); } catch {}
  }
  return [...memStore.sessions.values()];
}

export async function listAllSets() {
  if (idb) {
    try { return await idbGetAll('sets'); } catch {}
  }
  return [...memStore.sets.values()];
}

// === Folder State Load / Save ===
export async function loadFolderState(folderName = S.folder) {
  S.folder = folderName || '';
  await kvSet('folder', [S.folder]);
  const [wrong, sr, stats, libNotes, sessions, weakPack, examPlan, confusions, bankMeta, courseMeta] = await Promise.all([
    kvGet(folderKey('wrong', S.folder), []),
    kvGet(folderKey('sr', S.folder), []),
    kvGet(folderKey('stats', S.folder), []),
    listNotes(S.folder),
    listSessions(S.folder),
    kvGet(folderKey('weak', S.folder), []),
    kvGet(folderKey('exam', S.folder), null),
    kvGet(folderKey('confuse', S.folder), []),
    kvGet(folderKey('bank_meta', S.folder), null),
    kvGet(folderKey('course_meta', S.folder), null)
  ]);
  S.mistakes = Array.isArray(wrong) ? wrong.filter(validQuestion) : [];
  S.sr = Array.isArray(sr) ? sr.filter((x) => x && validQuestion(x.s) && Number.isFinite(x.due)) : [];
  S.stats = Array.isArray(stats)
    ? stats.filter((r) => Array.isArray(r) && typeof r[0] === 'string' && Number.isFinite(r[1]) && r[1] >= 0 && Number.isFinite(r[2]) && r[2] > 0)
    : [];
  S.lib = libNotes;
  S.sessions = sessions;
  S.weakPack = Array.isArray(weakPack) ? weakPack.filter(validQuestion) : [];
  S.examPlan = examPlan && typeof examPlan === 'object' && typeof examPlan.date === 'string' && examPlan.date ? examPlan : null;
  S.confusions = Array.isArray(confusions)
    ? confusions.filter((c) => c && typeof c.a === 'string' && typeof c.b === 'string' && Number.isFinite(c.count) && c.count > 0)
    : [];
  S.bankMeta = bankMeta && typeof bankMeta === 'object' && typeof bankMeta.id === 'string' ? bankMeta : null;
  S.courseMeta = {
    icon: typeof courseMeta?.icon === 'string' && courseMeta.icon ? courseMeta.icon : '📘',
    accent: typeof courseMeta?.accent === 'string' ? courseMeta.accent : '',
    dailyGoal: Math.max(5, Math.min(100, Math.round(Number(courseMeta?.dailyGoal) || 20)))
  };
}

export async function saveXPAndStreak(addAmount = 0) {
  const today = day(0);
  const prevStreak = S.streak && Number.isFinite(S.streak.d) && Number.isFinite(S.streak.n) ? S.streak : { d: 0, n: 0 };
  if (prevStreak.d !== today) {
    const base = prevStreak.d >= day(-1) ? prevStreak.n : 0;
    S.streak = { d: today, n: base + 1 };
    await kvSet('streak', S.streak);
  }
  S.xp = Math.max(0, Math.round((S.xp || 0) + addAmount));
  await kvSet('xp', S.xp);
}

export function currentStreak() {
  const x = S.streak;
  return x && Number.isFinite(x.d) && Number.isFinite(x.n) && x.d >= day(-1) ? x.n : 0;
}

export async function saveMistakes() {
  await kvSet(folderKey('wrong'), S.mistakes);
}
export async function saveSRAndStats() {
  await Promise.all([
    kvSet(folderKey('sr'), S.sr),
    kvSet(folderKey('stats'), S.stats)
  ]);
}
export async function saveWeakPack(list) {
  const seen = new Set();
  const clean = (Array.isArray(list) ? list : []).filter((q) => {
    if (!validQuestion(q)) return false;
    const id = qid(q);
    if (seen.has(id)) return false;
    seen.add(id);
    return true;
  }).slice(0, 30);
  S.weakPack = clean;
  await kvSet(folderKey('weak'), clean);
  return clean;
}
export async function saveBadge(routeKey) {
  S.badges = { ...(S.badges || {}), [routeKey]: Date.now() };
  await kvSet('badges', S.badges);
}

export function defaultBestiary() {
  return {
    defeated: { golem: 0, imp: 0, octopus: 0, dragon: 0 },
    bestStreak: 0,
    bestBlitz: 0,
    bestSudden: 0,
    fastestBlitzMs: 0,
    totalVictories: 0
  };
}

function normalizeBestiary(raw) {
  const base = defaultBestiary();
  if (!raw || typeof raw !== 'object') return base;
  const def = raw.defeated && typeof raw.defeated === 'object' ? raw.defeated : {};
  base.defeated.golem = Math.max(0, Math.round(+def.golem || 0));
  base.defeated.imp = Math.max(0, Math.round(+def.imp || 0));
  base.defeated.octopus = Math.max(0, Math.round(+def.octopus || 0));
  base.defeated.dragon = Math.max(0, Math.round(+def.dragon || 0));
  base.bestStreak = Math.max(0, Math.round(+raw.bestStreak || 0));
  base.bestBlitz = Math.max(0, Math.round(+raw.bestBlitz || 0));
  base.bestSudden = Math.max(0, Math.round(+raw.bestSudden || 0));
  base.fastestBlitzMs = Math.max(0, Math.round(+raw.fastestBlitzMs || 0));
  base.totalVictories = Math.max(0, Math.round(+raw.totalVictories || 0));
  return base;
}

export async function saveExamPlan(plan, folder = S.folder) {
  if (!plan || !plan.date) {
    S.examPlan = null;
    await kvDel(folderKey('exam', folder));
    return null;
  }
  const clean = {
    date: String(plan.date).slice(0, 10),
    target: Math.max(50, Math.min(100, Math.round(Number(plan.target) || 85))),
    title: String(plan.title || '').trim().slice(0, 60)
  };
  S.examPlan = clean;
  await kvSet(folderKey('exam', folder), clean);
  return clean;
}

export async function saveConfusions(list, folder = S.folder) {
  const clean = (Array.isArray(list) ? list : [])
    .filter((c) => c && typeof c.a === 'string' && typeof c.b === 'string' && c.count > 0)
    .slice(0, 40);
  S.confusions = clean;
  await kvSet(folderKey('confuse', folder), clean);
  return clean;
}

export async function saveAchievements() {
  await kvSet('achievements', S.achievements || {});
}

export async function saveBestiary() {
  await kvSet('bestiary', normalizeBestiary(S.bestiary));
}

export async function saveBankMeta(meta, folder = S.folder) {
  if (!meta) {
    S.bankMeta = null;
    await kvDel(folderKey('bank_meta', folder));
    return null;
  }
  const clean = {
    id: String(meta.id || ''),
    noteHash: String(meta.noteHash || ''),
    totalChunks: Math.max(0, Math.round(Number(meta.totalChunks) || 0)),
    completedCount: Math.max(0, Math.round(Number(meta.completedCount) || 0)),
    missingCount: Math.max(0, Math.round(Number(meta.missingCount) || 0)),
    qCount: Math.max(0, Math.round(Number(meta.qCount) || 0)),
    pCount: Math.max(0, Math.round(Number(meta.pCount) || 0)),
    coverage: String(meta.coverage || 'comprehensive'),
    level: String(meta.level || 'orta'),
    qcap: Math.max(10, Math.min(120, Math.round(Number(meta.qcap) || 40))),
    updatedAt: Date.now()
  };
  S.bankMeta = clean;
  await kvSet(folderKey('bank_meta', folder), clean);
  return clean;
}

export async function saveCourseMeta(meta, folder = S.folder) {
  const clean = {
    icon: typeof meta?.icon === 'string' && meta.icon ? meta.icon.slice(0, 8) : '📘',
    accent: typeof meta?.accent === 'string' ? meta.accent.slice(0, 16) : '',
    dailyGoal: Math.max(5, Math.min(100, Math.round(Number(meta?.dailyGoal) || 20)))
  };
  S.courseMeta = clean;
  await kvSet(folderKey('course_meta', folder), clean);
  return clean;
}

export async function saveActiveDeck() {
  const id = S.key || ('set:manual:' + (S.folder || 'genel'));
  S.key = id;
  const prev = await getSet(id);
  const merged = prev && typeof prev === 'object' && !Array.isArray(prev)
    ? { ...prev, s: S.qs || [], p: S.pairs || [] }
    : { s: S.qs || [], p: S.pairs || [] };
  await putSet(id, merged);
  return id;
}

export async function syncQuestionAcrossStores(updatedQ) {
  if (!validQuestion(updatedQ)) return false;
  const targetId = qid(updatedQ);
  if (!targetId) return false;
  const patch = (q) => {
    if (!q || typeof q !== 'object') return q;
    const next = { ...q };
    if (Array.isArray(updatedQ.oe) && updatedQ.oe.some(Boolean)) next.oe = updatedQ.oe.map((x) => String(x || ''));
    if (typeof updatedQ.starred === 'boolean') next.starred = updatedQ.starred;
    if (typeof updatedQ.src === 'string' && updatedQ.src) next.src = updatedQ.src;
    if (typeof updatedQ.diff === 'string' && updatedQ.diff) next.diff = updatedQ.diff;
    return next;
  };
  let touchedDeck = false;
  let touchedMistakes = false;
  let touchedSr = false;
  let touchedWeak = false;

  if (Array.isArray(S.qs)) {
    for (let i = 0; i < S.qs.length; i++) {
      if (validQuestion(S.qs[i]) && qid(S.qs[i]) === targetId) {
        S.qs[i] = patch(S.qs[i]);
        touchedDeck = true;
      }
    }
  }
  if (Array.isArray(S.mistakes)) {
    for (let i = 0; i < S.mistakes.length; i++) {
      if (validQuestion(S.mistakes[i]) && qid(S.mistakes[i]) === targetId) {
        S.mistakes[i] = patch(S.mistakes[i]);
        touchedMistakes = true;
      }
    }
  }
  if (Array.isArray(S.sr)) {
    for (let i = 0; i < S.sr.length; i++) {
      if (S.sr[i] && validQuestion(S.sr[i].s) && qid(S.sr[i].s) === targetId) {
        S.sr[i] = { ...S.sr[i], s: patch(S.sr[i].s) };
        touchedSr = true;
      }
    }
  }
  if (Array.isArray(S.weakPack)) {
    for (let i = 0; i < S.weakPack.length; i++) {
      if (validQuestion(S.weakPack[i]) && qid(S.weakPack[i]) === targetId) {
        S.weakPack[i] = patch(S.weakPack[i]);
        touchedWeak = true;
      }
    }
  }

  const jobs = [];
  if (touchedDeck) jobs.push(saveActiveDeck());
  if (touchedMistakes) jobs.push(saveMistakes());
  if (touchedSr) jobs.push(saveSRAndStats());
  if (touchedWeak) jobs.push(saveWeakPack(S.weakPack));
  if (jobs.length) await Promise.all(jobs);
  return jobs.length > 0;
}

// === Migration from v1 localStorage ===
export async function migrateFromV1(force = false) {
  const already = await kvGet('migrated_v2', false);
  if (already && !force) return 0;
  let count = 0;
  const keys = lsKeys();
  for (const key of keys) {
    // Strictly never migrate API key/model into DB or backupable stores
    if (key === 'gemini_api_key' || key === 'gemini_model') continue;
    const raw = lsGet(key);
    if (raw === null) continue;
    if (key.startsWith('set:')) {
      try {
        const data = JSON.parse(raw);
        if (data && Array.isArray(data.s)) {
          const row = { id: key, data, updatedAt: Date.now() };
          memStore.sets.set(key, row);
          if (idb) await idbOp('sets', 'readwrite', (s) => s.put(row));
          count++;
        }
      } catch {}
    } else if (key === 'lib' || key.startsWith('lib:')) {
      const f = key === 'lib' ? '' : key.slice(4);
      try {
        const arr = JSON.parse(raw);
        if (Array.isArray(arr)) {
          for (const item of arr) {
            if (item && typeof item.t === 'string' && item.t.trim()) {
              const { duplicate } = await saveNote({ text: item.t, title: item.n || '', folder: f });
              if (!duplicate) count++;
            }
          }
        }
      } catch {}
    } else if (BACKUP_V1_RE.test(key) || key === 'badges' || key === 'sets' || key.startsWith('seen:')) {
      try {
        const val = JSON.parse(raw);
        memStore.kv.set(key, val);
        if (idb) await idbOp('kv', 'readwrite', (s) => s.put(val, key));
        count++;
      } catch {}
    }
  }
  await kvSet('migrated_v2', true);
  S.migratedCount = count;
  return count;
}

export async function initDB() {
  if (hasIDB()) {
    try {
      idb = await openIDB();
      backend = 'IndexedDB';
    } catch {
      idb = null;
      backend = typeof localStorage !== 'undefined' ? 'localStorage' : 'memory';
    }
  } else {
    backend = typeof localStorage !== 'undefined' ? 'localStorage' : 'memory';
  }
  S.storageBackend = backend;

  // Hydrate memory fallback from localStorage when IndexedDB is unavailable
  if (!idb) {
    for (const key of lsKeys()) {
      if (key === 'gemini_api_key' || key === 'gemini_model') continue;
      if (key.startsWith('set:')) {
        try {
          const data = JSON.parse(lsGet(key));
          if (data?.s) memStore.sets.set(key, { id: key, data, updatedAt: Date.now() });
        } catch {}
      } else if (key === 'lib' || key.startsWith('lib:')) {
        const f = key === 'lib' ? '' : key.slice(4);
        try {
          const arr = JSON.parse(lsGet(key));
          if (Array.isArray(arr)) {
            for (const item of arr) {
              if (item?.t) {
                const st = noteStats(item.t);
                const nid = 'n:' + f + ':' + hash(item.t);
                memStore.notes.set(nid, {
                  id: nid, folder: f, title: (item.n || item.t.slice(0, 48)).trim(),
                  text: item.t, hash: hash(item.t), words: st.words, readMin: st.readMin,
                  tags: [], pinned: false, createdAt: Date.now(), updatedAt: Date.now()
                });
              }
            }
          }
        } catch {}
      }
    }
  }

  await migrateFromV1(false);

  const [xp, streak, folders, savedFolder, badges, achievements, bestiary] = await Promise.all([
    kvGet('xp', 0),
    kvGet('streak', { d: 0, n: 0 }),
    kvGet('folders', []),
    kvGet('folder', ['']),
    kvGet('badges', {}),
    kvGet('achievements', {}),
    kvGet('bestiary', null)
  ]);
  S.xp = Number.isFinite(+xp) ? +xp : 0;
  S.streak = streak && Number.isFinite(streak.d) && Number.isFinite(streak.n) ? streak : { d: 0, n: 0 };
  S.folders = Array.isArray(folders) ? folders.filter((x) => typeof x === 'string' && x) : [];
  S.badges = badges && typeof badges === 'object' && !Array.isArray(badges) ? badges : {};
  S.achievements = achievements && typeof achievements === 'object' && !Array.isArray(achievements) ? achievements : {};
  S.bestiary = normalizeBestiary(bestiary);
  const initFolder = Array.isArray(savedFolder) && typeof savedFolder[0] === 'string' ? savedFolder[0] : '';
  await loadFolderState(initFolder);
  return backend;
}

// === Backup v2 (and v1 backward-compatibility) ===
function isSafeKvKey(key) {
  if (key === 'gemini_api_key' || key === 'gemini_model') return false;
  return (
    BACKUP_V1_RE.test(key) ||
    key === 'badges' ||
    key === 'achievements' ||
    key === 'bestiary' ||
    key === 'sets' ||
    key === 'weak' || key.startsWith('weak:') ||
    key === 'exam' || key.startsWith('exam:') ||
    key === 'confuse' || key.startsWith('confuse:') ||
    key === 'plan_done' || key.startsWith('plan_done:') ||
    key === 'bank_meta' || key.startsWith('bank_meta:') ||
    key === 'course_meta' || key.startsWith('course_meta:') ||
    key.startsWith('card_sr:') ||
    key.startsWith('seen:')
  );
}

export async function exportBackupV2() {
  const kv = {};
  if (idb) {
    try {
      const tx = idb.transaction('kv', 'readonly');
      const store = tx.objectStore('kv');
      await new Promise((resolve) => {
        const req = store.openCursor();
        req.onsuccess = () => {
          const cur = req.result;
          if (!cur) return resolve();
          const key = String(cur.key);
          if (isSafeKvKey(key)) kv[key] = cur.value;
          cur.continue();
        };
        req.onerror = () => resolve();
      });
    } catch {}
  } else {
    for (const [key, val] of memStore.kv.entries()) {
      if (isSafeKvKey(key)) kv[key] = val;
    }
    for (const key of lsKeys()) {
      if (isSafeKvKey(key) && !(key in kv)) {
        try { kv[key] = JSON.parse(lsGet(key)); } catch {}
      }
    }
  }
  const [notes, sets, chunks, sessions] = await Promise.all([
    listAllNotes(),
    listAllSets(),
    listAllChunks(),
    listAllSessions()
  ]);
  return {
    dersAvi: 2,
    exportedAt: new Date().toISOString(),
    kv,
    notes,
    sets: sets.slice(0, 40),
    chunks: chunks.slice(0, 30),
    sessions: sessions.slice(-200)
  };
}

export function inspectBackup(rawText) {
  let obj;
  try { obj = JSON.parse(rawText); } catch { return { ok: false, error: 'Geçerli JSON değil. Metnin tamamını yapıştır.' }; }
  if (obj?.dersAvi === 1 && obj.data && typeof obj.data === 'object') {
    const rawKeys = Object.keys(obj.data);
    const entries = rawKeys.filter((k) => isSafeKvKey(k));
    const skipped = rawKeys.length - entries.length;
    if (!entries.length) return { ok: false, error: 'Yedek içinde geçerli kayıt bulunamadı.' };
    return {
      ok: true,
      version: 1,
      skipped,
      summary: `v1 yedeği · ${entries.length} anahtar${skipped ? ` (${skipped} hariç tutuldu)` : ''} · API anahtarı yok`,
      parsed: obj
    };
  }
  if (obj?.dersAvi === 2 && obj.kv && typeof obj.kv === 'object') {
    const rawKv = Object.keys(obj.kv);
    const kvCount = rawKv.filter(isSafeKvKey).length;
    const skipped = rawKv.length - kvCount;
    const notesCount = Array.isArray(obj.notes) ? obj.notes.filter((n) => n && typeof n.text === 'string').length : 0;
    const setsCount = Array.isArray(obj.sets) ? obj.sets.filter((s) => s && s.id && s.data?.s).length : 0;
    const chunksCount = Array.isArray(obj.chunks) ? obj.chunks.filter((c) => c && c.id && Array.isArray(c.chunks)).length : 0;
    const sessCount = Array.isArray(obj.sessions) ? obj.sessions.filter((s) => s && s.id && s.total > 0).length : 0;
    return {
      ok: true,
      version: 2,
      skipped,
      summary: `v2 yedeği · ${kvCount} ayar/SR · ${notesCount} not · ${setsCount} set · ${chunksCount} bölüm · ${sessCount} oturum${skipped ? ` (${skipped} hariç)` : ''} · API anahtarı yok`,
      parsed: obj
    };
  }
  return { ok: false, error: 'Bu geçerli bir Ders Avı yedeği değil (v1 veya v2 bekleniyor).' };
}

export async function applyBackup(inspected, mode = 'merge') {
  if (!inspected?.ok || !inspected.parsed) throw new Error('Invalid backup');
  const overwrite = mode === 'overwrite';

  if (overwrite) {
    if (idb) {
      for (const storeName of ['notes', 'sets', 'chunks', 'sessions', 'kv']) {
        try { await idbOp(storeName, 'readwrite', (s) => s.clear()); } catch {}
      }
    }
    memStore.notes.clear();
    memStore.sets.clear();
    memStore.chunks.clear();
    memStore.sessions.clear();
    memStore.kv.clear();
    // Also clear legacy backupable keys in localStorage while NEVER touching API keys/prefs
    for (const k of lsKeys()) {
      if (k.startsWith('set:') || isSafeKvKey(k)) lsDel(k);
    }
  }

  const mergeKvEntry = async (key, val) => {
    if (overwrite || !(await kvGet(key))) {
      await kvSet(key, val);
    } else if (key === 'xp' && Number.isFinite(val)) {
      await kvSet('xp', Math.max(S.xp, val));
    } else if (key === 'folders' && Array.isArray(val)) {
      const curF = await kvGet('folders', []);
      await kvSet('folders', [...new Set([...(Array.isArray(curF) ? curF : []), ...val])]);
    } else if ((key === 'wrong' || key.startsWith('wrong:')) && Array.isArray(val)) {
      const curW = await kvGet(key, []);
      const map = new Map([...(Array.isArray(curW) ? curW : []), ...val].filter(validQuestion).map((q) => [qid(q), q]));
      await kvSet(key, [...map.values()].slice(0, 50));
    } else if ((key === 'sr' || key.startsWith('sr:')) && Array.isArray(val)) {
      const curS = await kvGet(key, []);
      const map = new Map([...(Array.isArray(curS) ? curS : []), ...val].filter((x) => x && validQuestion(x.s)).map((x) => [qid(x.s), x]));
      await kvSet(key, [...map.values()].slice(0, 300));
    } else {
      await kvSet(key, val);
    }
  };

  if (inspected.version === 1) {
    for (const [key, val] of Object.entries(inspected.parsed.data)) {
      if (!isSafeKvKey(key) || typeof val !== 'string') continue;
      let parsed;
      try { parsed = JSON.parse(val); } catch { continue; }
      if (key === 'lib' || key.startsWith('lib:')) {
        const f = key === 'lib' ? '' : key.slice(4);
        if (Array.isArray(parsed)) {
          for (const item of parsed) {
            if (item?.t) await saveNote({ text: item.t, title: item.n || '', folder: f });
          }
        }
      } else {
        await mergeKvEntry(key, parsed);
      }
    }
  } else {
    const obj = inspected.parsed;
    for (const [key, val] of Object.entries(obj.kv || {})) {
      if (!isSafeKvKey(key)) continue;
      await mergeKvEntry(key, val);
    }
    for (const n of Array.isArray(obj.notes) ? obj.notes : []) {
      if (n && typeof n.text === 'string') {
        await saveNote({ text: n.text, title: n.title || '', folder: n.folder || '', tags: n.tags || [], pinned: Boolean(n.pinned) });
      }
    }
    for (const s of Array.isArray(obj.sets) ? obj.sets : []) {
      if (s && typeof s.id === 'string' && s.id.startsWith('set:') && s.data?.s) {
        await putSet(s.id, s.data);
      }
    }
    for (const c of Array.isArray(obj.chunks) ? obj.chunks : []) {
      if (c && typeof c.id === 'string' && Array.isArray(c.chunks)) {
        await putChunks(c.id, c.chunks);
      }
    }
    for (const r of Array.isArray(obj.sessions) ? obj.sessions : []) {
      if (r && r.id && r.total > 0) {
        memStore.sessions.set(r.id, r);
        if (idb) {
          try { await idbOp('sessions', 'readwrite', (st) => st.put(r)); } catch {}
        }
      }
    }
  }

  S.xp = +(await kvGet('xp', 0)) || 0;
  S.streak = await kvGet('streak', { d: 0, n: 0 });
  S.folders = await kvGet('folders', []);
  S.badges = await kvGet('badges', {});
  const ach = await kvGet('achievements', {});
  S.achievements = ach && typeof ach === 'object' && !Array.isArray(ach) ? ach : {};
  S.bestiary = normalizeBestiary(await kvGet('bestiary', null));
  await loadFolderState(S.folder);
}

// === Deck & Mistakes Export (JSON / Markdown / UTF-8 BOM CSV) ===
export function formatDeckMarkdown(title, questions, pairs = []) {
  const lines = [`# ${title}`, ''];
  if (questions.length) {
    lines.push('## Sorular', '');
    questions.forEach((q, i) => {
      const srcTag = q.src ? `, Kaynak: ${q.src}` : '';
      lines.push(`${i + 1}. **${q.q}** *(Konu: ${q.t || 'Genel'}, Tür: ${q.type || 'mcq'}${srcTag})*`);
      const hasOe = Array.isArray(q.oe) && q.oe.some(Boolean);
      q.o.forEach((opt, j) => {
        const mark = j === q.a ? ' ✓' : '';
        const exp = hasOe && q.oe[j] ? ` — _${String(q.oe[j]).trim()}_` : '';
        lines.push(`   - ${opt}${mark}${exp}`);
      });
      if (q.e) lines.push(`   > ${q.e}`);
      lines.push('');
    });
  }
  if (pairs.length) {
    lines.push('## Kavram - Tanım', '', '| Kavram | Tanım |', '| --- | --- |');
    pairs.forEach(([t, d]) => lines.push(`| ${String(t).replace(/\|/g, '\\|')} | ${String(d).replace(/\|/g, '\\|')} |`));
  }
  return lines.join('\n');
}

function csvCell(v) {
  return `"${String(v ?? '').replace(/"/g, '""')}"`;
}

export function formatDeckCSV(questions) {
  const header = ['Tur', 'Konu', 'Kaynak', 'Zorluk', 'Soru', 'Dogru Cevap', 'Secenekler', 'Aciklama', 'Sik Aciklamalari'].map(csvCell).join(',');
  const rows = questions.map((q) =>
    [
      q.type || 'mcq',
      q.t || 'Genel',
      q.src || '',
      q.diff || '',
      q.q,
      q.o[q.a] ?? '',
      q.o.join(' | '),
      q.e || '',
      Array.isArray(q.oe) ? q.oe.join(' | ') : ''
    ].map(csvCell).join(',')
  );
  // UTF-8 BOM for clean Excel Turkish character support
  return '\uFEFF' + [header, ...rows].join('\r\n');
}

export function formatDeckJSON(title, questions, pairs = []) {
  return JSON.stringify({ app: 'Ders Avı', title, exportedAt: new Date().toISOString(), questions, pairs }, null, 2);
}

export function triggerDownload(filename, content, mime = 'text/plain;charset=utf-8') {
  try {
    const blob = new Blob([content], { type: mime });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    document.body.append(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
    return true;
  } catch {
    return false;
  }
}

export async function getStorageEstimate() {
  try {
    if (navigator.storage?.estimate) {
      const est = await navigator.storage.estimate();
      return { usage: est.usage || 0, quota: est.quota || 0 };
    }
  } catch {}
  return null;
}
