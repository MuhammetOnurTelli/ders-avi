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

export function formatBytes(bytes) {
  const n = Math.max(0, Number(bytes) || 0);
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  if (n < 1024 * 1024 * 1024) return `${(n / (1024 * 1024)).toFixed(1)} MB`;
  return `${(n / (1024 * 1024 * 1024)).toFixed(2)} GB`;
}

function isQuotaError(e) {
  return e?.name === 'QuotaExceededError' || e?.code === 22 || /quota/i.test(String(e?.message || ''));
}

function quotaErr() {
  return {
    code: 'quota_exceeded',
    message: 'Tarayıcı depolama kotası doldu. Kullanılmayan PDF’leri silebilir veya dersi .dersavi.json olarak dışa aktarabilirsin.'
  };
}

export const docSetKey = (docId) => 'set:doc:' + docId;
export const manualSetKey = (folder = S.folder) => 'set:manual:' + (folder || 'genel');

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
    try { await idbOp('sets', 'readwrite', (s) => s.put(row)); }
    catch (e) { if (isQuotaError(e)) throw quotaErr(); }
  } else {
    try { lsSet(id, JSON.stringify(data)); } catch {}
  }
  const prev = await kvGet('sets', []);
  const order = [id, ...(Array.isArray(prev) ? prev : []).filter((x) => x !== id)].slice(0, 200);
  await kvSet('sets', order);
}

export async function delSet(id) {
  memStore.sets.delete(id);
  if (idb) {
    try { await idbOp('sets', 'readwrite', (s) => s.delete(id)); } catch {}
  }
  lsDel(id);
}

// === Note Chunks Store (no 40-chunk cap for full large PDFs) ===
export async function putChunks(chunkKey, chunks) {
  if (!chunkKey || !Array.isArray(chunks)) return;
  const row = { id: chunkKey, chunks: [...chunks], updatedAt: Date.now() };
  memStore.chunks.set(chunkKey, row);
  if (idb) {
    try { await idbOp('chunks', 'readwrite', (s) => s.put(row)); }
    catch (e) { if (isQuotaError(e)) throw quotaErr(); }
  }
}

export async function getChunks(chunkKey) {
  if (!chunkKey) return null;
  if (idb) {
    try {
      const row = await idbOp('chunks', 'readonly', (s) => s.get(chunkKey));
      if (row?.chunks) return row.chunks;
    } catch {}
  }
  return memStore.chunks.get(chunkKey)?.chunks || null;
}

export async function delChunks(chunkKey) {
  if (!chunkKey) return;
  memStore.chunks.delete(chunkKey);
  if (idb) {
    try { await idbOp('chunks', 'readwrite', (s) => s.delete(chunkKey)); } catch {}
  }
}

export async function listAllChunks() {
  if (idb) {
    try { return await idbGetAll('chunks'); } catch {}
  }
  return [...memStore.chunks.values()];
}

// === Notes Library v2 ===
export function isBareNumericTitle(str) {
  const s = String(str || '').trim();
  if (!s) return true;
  return /^[\s\[\(]*(sayfa\s*)?\d+([.\-–—)\]]*\s*)$/i.test(s);
}

function firstMeaningfulHeading(raw) {
  const lines = String(raw || '').split(/\r?\n/);
  for (const line of lines) {
    const cleaned = line
      .replace(/\[sayfa\s*\d+\]/gi, ' ')
      .replace(/^[\s•\-*#\d.)]+/, '')
      .replace(/\s+/g, ' ')
      .trim();
    if (cleaned.length >= 4 && /\p{L}{3,}/u.test(cleaned)) {
      return cleaned.slice(0, 64);
    }
  }
  return '';
}

const NUMERIC_STEM_FILE_RE = /^\d+\.(pdf|txt|md|png|jpe?g|webp)$/i;

export function deriveDocTitle({
  title = '',
  fileName = '',
  text = '',
  preview = '',
  docType = 'note'
} = {}) {
  const t = String(title || '').trim();
  const f = String(fileName || '').trim();
  const heading = firstMeaningfulHeading(text || preview);
  const pickWithHeading = (name) => {
    if (NUMERIC_STEM_FILE_RE.test(name) && heading) {
      return `${name} — ${heading}`.slice(0, 80);
    }
    return name.slice(0, 80);
  };
  if (!isBareNumericTitle(t)) return pickWithHeading(t);
  if (!isBareNumericTitle(f)) return pickWithHeading(f);
  if (heading) return heading.slice(0, 80);
  if (f) return f.slice(0, 80);
  if (docType === 'pdf') return 'PDF Dokümanı';
  if (docType === 'image') return 'Fotoğraf Notu';
  return 'Ders Notu';
}

function normalizeDocRecord(row) {
  if (!row || typeof row !== 'object') return row;
  if (!isBareNumericTitle(row.title)) return row;
  return { ...row, title: deriveDocTitle(row) };
}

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
  rows = rows.map(normalizeDocRecord);
  rows.sort((a, b) => (b.pinned ? 1 : 0) - (a.pinned ? 1 : 0) || (b.updatedAt || 0) - (a.updatedAt || 0));
  return rows;
}

export async function listAllNotes() {
  let rows = [];
  if (idb) {
    try { rows = await idbGetAll('notes'); } catch { rows = [...memStore.notes.values()]; }
  } else {
    rows = [...memStore.notes.values()];
  }
  return rows.map(normalizeDocRecord);
}

export async function getNoteById(id) {
  if (!id) return null;
  if (idb) {
    try {
      const n = await idbOp('notes', 'readonly', (s) => s.get(id));
      if (n) return normalizeDocRecord(n);
    } catch {}
  }
  const mem = memStore.notes.get(id);
  return mem ? normalizeDocRecord(mem) : null;
}

export async function ensureCourseExists(rawName) {
  const clean = String(rawName || '').trim().slice(0, 30);
  if (!clean || clean === 'Genel') return '';
  if (!Array.isArray(S.folders)) S.folders = [];
  if (!S.folders.includes(clean)) {
    S.folders = [...S.folders, clean];
    await kvSet('folders', S.folders);
  }
  return clean;
}

export async function saveDocument({
  text,
  title = '',
  fileName = '',
  docType = 'note',
  fileSize = 0,
  pageCount = 0,
  folder = S.folder,
  tags = [],
  pinned = false,
  id = null,
  chunks = null,
  status = 'stored',
  qCount = 0,
  pCount = 0,
  indexedChunks = 0,
  totalChunks = 0,
  sourceCourseId = undefined,
  sourceCourseName = undefined,
  sourceDocId = undefined
}) {
  const cleanText = String(text || '').trim();
  if (!cleanText) return { note: null, duplicate: false };
  const h = hash(cleanText);
  const existing = (await listNotes(folder)).find((n) => (id ? n.id === id : n.hash === h));
  const stats = noteStats(cleanText);
  const now = Date.now();
  const safeType = ['pdf', 'txt', 'md', 'image', 'note'].includes(docType) ? docType : 'note';
  const cleanTitle = deriveDocTitle({
    title: !isBareNumericTitle(title) ? title : (!isBareNumericTitle(existing?.title) ? existing.title : title),
    fileName: fileName || existing?.fileName || '',
    text: cleanText,
    docType: safeType
  });
  const chunkArr = Array.isArray(chunks) ? chunks : null;
  const note = existing
    ? {
        ...existing,
        title: cleanTitle,
        fileName: !isBareNumericTitle(fileName) ? fileName : (existing.fileName || cleanTitle),
        docType: safeType !== 'note' ? safeType : (existing.docType || 'note'),
        fileSize: fileSize || existing.fileSize || cleanText.length,
        pageCount: pageCount || existing.pageCount || 0,
        text: cleanText,
        preview: cleanText.slice(0, 400),
        hash: h,
        words: stats.words,
        readMin: stats.readMin,
        chars: stats.chars,
        chunkCount: chunkArr ? chunkArr.length : (existing.chunkCount || 0),
        tags: Array.isArray(tags) && tags.length ? normalizeTags(tags) : existing.tags || [],
        pinned: typeof pinned === 'boolean' ? pinned : existing.pinned,
        updatedAt: now
      }
    : {
        id: 'n:' + now + ':' + Math.random().toString(36).slice(2, 7),
        folder: folder || '',
        title: cleanTitle,
        fileName: fileName || cleanTitle,
        docType: safeType,
        fileSize: fileSize || cleanText.length,
        pageCount: pageCount || 0,
        text: cleanText,
        preview: cleanText.slice(0, 400),
        hash: h,
        words: stats.words,
        readMin: stats.readMin,
        chars: stats.chars,
        chunkCount: chunkArr ? chunkArr.length : 0,
        status: status || 'stored',
        qCount: qCount || 0,
        pCount: pCount || 0,
        indexedChunks: indexedChunks || 0,
        totalChunks: totalChunks || (chunkArr ? chunkArr.length : 0),
        tags: normalizeTags(tags),
        pinned: Boolean(pinned),
        ...(sourceCourseId !== undefined ? { sourceCourseId: String(sourceCourseId || '') } : {}),
        ...(sourceCourseName !== undefined ? { sourceCourseName: String(sourceCourseName || '') } : {}),
        ...(sourceDocId !== undefined ? { sourceDocId: String(sourceDocId || '') } : {}),
        createdAt: now,
        updatedAt: now
      };
  memStore.notes.set(note.id, note);
  if (idb) {
    try { await idbOp('notes', 'readwrite', (s) => s.put(note)); }
    catch (e) { if (isQuotaError(e)) throw quotaErr(); }
  }
  if (chunkArr) {
    await putChunks(note.id, chunkArr);
  }
  await syncLegacyLib(folder);
  return { note, duplicate: Boolean(existing && !id) };
}

export async function saveNote(opts) {
  return saveDocument(opts);
}

export async function updateNote(id, patch) {
  const note = await getNoteById(id);
  if (!note) return null;
  const updated = {
    ...note,
    ...patch,
    tags: patch.tags !== undefined ? normalizeTags(patch.tags) : note.tags || [],
    updatedAt: Date.now()
  };
  memStore.notes.set(id, updated);
  if (idb) {
    try { await idbOp('notes', 'readwrite', (s) => s.put(updated)); }
    catch (e) { if (isQuotaError(e)) throw quotaErr(); }
  }
  return updated;
}

export async function renameDocument(id, newTitle) {
  const clean = String(newTitle || '').trim().slice(0, 80);
  if (!clean) return null;
  const note = await updateNote(id, { title: clean });
  if (!note) return null;
  const sKey = docSetKey(id);
  const existingSet = await getSet(sKey);
  if (existingSet && Array.isArray(existingSet.s)) {
    const shortName = clean.slice(0, 38);
    const updatedQs = existingSet.s.map((q) => {
      if (!q || typeof q !== 'object') return q;
      const rawSrc = String(q.src || '');
      const sep = rawSrc.indexOf(' · ');
      const pagePart = sep >= 0 ? rawSrc.slice(sep + 3) : (/^Sayfa\s/i.test(rawSrc) ? rawSrc : '');
      return {
        ...q,
        docId: id,
        docName: clean,
        src: pagePart ? `${shortName} · ${pagePart}` : shortName
      };
    });
    await putSet(sKey, { ...existingSet, s: updatedQs });
  }
  return note;
}

export async function copyDocumentsToCourse(docIds, targetFolderRaw) {
  const target = await ensureCourseExists(targetFolderRaw);
  const ids = [...new Set((Array.isArray(docIds) ? docIds : []).filter(Boolean))];
  const existingInTarget = await listNotes(target);
  const existingHashes = new Set(existingInTarget.map((d) => d.hash).filter(Boolean));
  const existingSourceIds = new Set(existingInTarget.map((d) => d.sourceDocId || d.id).filter(Boolean));
  const copied = [];
  const skipped = [];

  for (const docId of ids) {
    const orig = await getNoteById(docId);
    if (!orig) { skipped.push({ id: docId, reason: 'missing' }); continue; }
    const originId = orig.sourceDocId || orig.id;
    const originCourseId = orig.sourceCourseId !== undefined ? orig.sourceCourseId : (orig.folder || '');
    const originCourseName = orig.sourceCourseName || (orig.folder || 'Genel');
    if ((orig.folder || '') === target || existingSourceIds.has(originId) || (orig.hash && existingHashes.has(orig.hash))) {
      skipped.push({ id: docId, title: orig.title, reason: 'duplicate' });
      continue;
    }

    const now = Date.now();
    const cloneId = 'n:' + now + ':' + Math.random().toString(36).slice(2, 7) + copied.length;
    const clone = {
      ...orig,
      id: cloneId,
      folder: target,
      pinned: false,
      sourceCourseId: originCourseId,
      sourceCourseName: originCourseName,
      sourceDocId: originId,
      createdAt: now,
      updatedAt: now
    };
    memStore.notes.set(clone.id, clone);
    if (idb) {
      try { await idbOp('notes', 'readwrite', (s) => s.put(clone)); }
      catch (e) { if (isQuotaError(e)) throw quotaErr(); }
    }

    const origChunks = await getChunks(orig.id);
    if (Array.isArray(origChunks) && origChunks.length) {
      await putChunks(clone.id, origChunks);
    }

    const origSet = await getSet(docSetKey(orig.id));
    if (origSet && typeof origSet === 'object') {
      const clonedQs = Array.isArray(origSet.s)
        ? origSet.s.map((q) => (q && typeof q === 'object'
            ? {
                ...q,
                docId: clone.id,
                docName: clone.title,
                sourceCourseId: originCourseId,
                sourceCourseName: originCourseName,
                sourceDocId: originId
              }
            : q))
        : [];
      await putSet(docSetKey(clone.id), {
        ...origSet,
        s: clonedQs,
        docId: clone.id,
        folder: target,
        sourceCourseId: originCourseId,
        sourceCourseName: originCourseName,
        sourceDocId: originId
      });
    }

    existingSourceIds.add(originId);
    if (clone.hash) existingHashes.add(clone.hash);
    copied.push(clone);
  }

  await syncLegacyLib(target);
  return { targetFolder: target, copied, skipped };
}

export async function moveDocumentsToCourse(docIds, targetFolderRaw) {
  const target = await ensureCourseExists(targetFolderRaw);
  const ids = [...new Set((Array.isArray(docIds) ? docIds : []).filter(Boolean))];
  const existingInTarget = await listNotes(target);
  const existingHashes = new Set(existingInTarget.map((d) => d.hash).filter(Boolean));
  const touchedFolders = new Set([target]);
  const moved = [];
  const skipped = [];

  for (const docId of ids) {
    const orig = await getNoteById(docId);
    if (!orig) { skipped.push({ id: docId, reason: 'missing' }); continue; }
    const oldFolder = orig.folder || '';
    if (oldFolder === target) {
      skipped.push({ id: docId, title: orig.title, reason: 'same_course' });
      continue;
    }
    if (orig.hash && existingHashes.has(orig.hash)) {
      skipped.push({ id: docId, title: orig.title, reason: 'duplicate' });
      continue;
    }
    const originCourseId = orig.sourceCourseId !== undefined ? orig.sourceCourseId : oldFolder;
    const originCourseName = orig.sourceCourseName || (oldFolder || 'Genel');
    const updated = await updateNote(orig.id, {
      folder: target,
      sourceCourseId: originCourseId,
      sourceCourseName: originCourseName,
      sourceDocId: orig.sourceDocId || orig.id
    });
    const sKey = docSetKey(orig.id);
    const existingSet = await getSet(sKey);
    if (existingSet && typeof existingSet === 'object') {
      await putSet(sKey, {
        ...existingSet,
        folder: target,
        sourceCourseId: originCourseId,
        sourceCourseName: originCourseName
      });
    }
    touchedFolders.add(oldFolder);
    if (orig.hash) existingHashes.add(orig.hash);
    moved.push(updated);
  }

  await Promise.all([...touchedFolders].map((f) => syncLegacyLib(f)));
  return { targetFolder: target, moved, skipped };
}

export async function moveDocumentToCourse(id, targetFolder) {
  const res = await moveDocumentsToCourse([id], targetFolder);
  return res.moved[0] || null;
}

export async function deleteNote(id, folder = S.folder) {
  memStore.notes.delete(id);
  if (idb) {
    try { await idbOp('notes', 'readwrite', (s) => s.delete(id)); } catch {}
  }
  await Promise.all([
    delChunks(id),
    delSet(docSetKey(id)),
    syncLegacyLib(folder)
  ]);
}

export async function loadCourseVaultData(folder = S.folder) {
  const [docs, allSets] = await Promise.all([
    listNotes(folder),
    listAllSets()
  ]);
  const docIds = new Set(docs.map((d) => d.id));
  const docHashes = new Set(docs.map((d) => d.hash).filter(Boolean));
  const docSets = new Map();
  const legacyByHash = new Map();
  let manualSet = null;
  const mKey = manualSetKey(folder);

  for (const row of allSets) {
    if (!row?.id || !row?.data) continue;
    if (row.id === mKey) {
      manualSet = row.data;
    } else if (row.id.startsWith('set:doc:')) {
      const id = row.id.slice(8);
      if (docIds.has(id)) docSets.set(id, row.data);
    } else if (row.id.startsWith('set:bank:')) {
      const h = row.data.noteHash;
      if (h && docHashes.has(h) && Array.isArray(row.data.s) && row.data.s.length) {
        const prev = legacyByHash.get(h);
        if (!prev || (row.data.s.length > (prev.s?.length || 0))) {
          legacyByHash.set(h, row.data);
        }
      }
    }
  }
  return { docs, docSets, manualSet, legacyByHash };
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
  // Mirror only lightweight previews to localStorage so large PDFs never blow quota
  const notes = await listNotes(folder);
  const libArr = notes.slice(0, 5).map((n) => ({ n: String(n.title || '').slice(0, 40), t: String(n.preview || n.text || '').slice(0, 1500) }));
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
  const id = S.key || manualSetKey(S.folder);
  S.key = id;
  if (id.startsWith('course:')) {
    // Never overwrite individual document sets when saving from a unified course view
    const mKey = manualSetKey(S.folder);
    const prev = await getSet(mKey);
    const manualQs = (Array.isArray(S.allCourseQs) && S.allCourseQs.length ? S.allCourseQs : (S.qs || []))
      .filter((q) => validQuestion(q) && !q.docId);
    const manualPairs = (Array.isArray(S.allCoursePairs) && S.allCoursePairs.length ? S.allCoursePairs : (S.pairs || []))
      .filter((p) => {
        if (!Array.isArray(p) || p.length < 2) return false;
        const owner = S.pairDocMap?.[String(p[0]).toLocaleLowerCase('tr')];
        return !owner?.docId;
      });
    const merged = prev && typeof prev === 'object' && !Array.isArray(prev)
      ? { ...prev, s: manualQs, p: manualPairs }
      : { s: manualQs, p: manualPairs };
    await putSet(mKey, merged);
    return mKey;
  }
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
  let docSetOwner = updatedQ.docId || '';

  const patchList = (arr) => {
    let hit = false;
    if (!Array.isArray(arr)) return false;
    for (let i = 0; i < arr.length; i++) {
      if (validQuestion(arr[i]) && qid(arr[i]) === targetId) {
        if (!docSetOwner && arr[i].docId) docSetOwner = arr[i].docId;
        arr[i] = patch(arr[i]);
        hit = true;
      }
    }
    return hit;
  };

  if (patchList(S.qs)) touchedDeck = true;
  if (patchList(S.allCourseQs)) touchedDeck = true;
  if (patchList(S.mistakes)) touchedMistakes = true;
  if (Array.isArray(S.sr)) {
    for (let i = 0; i < S.sr.length; i++) {
      if (S.sr[i] && validQuestion(S.sr[i].s) && qid(S.sr[i].s) === targetId) {
        if (!docSetOwner && S.sr[i].s.docId) docSetOwner = S.sr[i].s.docId;
        S.sr[i] = { ...S.sr[i], s: patch(S.sr[i].s) };
        touchedSr = true;
      }
    }
  }
  if (patchList(S.weakPack)) touchedWeak = true;

  const jobs = [];
  if (docSetOwner) {
    jobs.push((async () => {
      const sk = docSetKey(docSetOwner);
      const dSet = await getSet(sk);
      if (dSet && Array.isArray(dSet.s) && patchList(dSet.s)) {
        await putSet(sk, dSet);
      }
    })());
  } else if (touchedDeck) {
    jobs.push(saveActiveDeck());
  }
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

export async function exportBackupV2({ lite = false } = {}) {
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
  const sessions = await listAllSessions();
  if (lite) {
    const notes = await listAllNotes();
    const notesMeta = notes.map((n) => ({
      id: n.id,
      folder: n.folder || '',
      title: n.title || '',
      docType: n.docType || 'note',
      pageCount: n.pageCount || 0,
      words: n.words || 0,
      tags: n.tags || [],
      pinned: Boolean(n.pinned),
      status: n.status || 'stored',
      qCount: n.qCount || 0,
      pCount: n.pCount || 0
    }));
    return {
      dersAvi: 2,
      backupKind: 'lite',
      exportedAt: new Date().toISOString(),
      kv,
      notesMeta,
      sessions: sessions.slice(-200)
    };
  }
  const [notes, sets, chunks] = await Promise.all([
    listAllNotes(),
    listAllSets(),
    listAllChunks()
  ]);
  return {
    dersAvi: 2,
    backupKind: 'full',
    exportedAt: new Date().toISOString(),
    kv,
    notes,
    sets: sets.slice(0, 100),
    chunks: chunks.slice(0, 100),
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
    const isLite = obj.backupKind === 'lite';
    const notesCount = Array.isArray(obj.notes) ? obj.notes.filter((n) => n && typeof n.text === 'string').length : 0;
    const metaCount = Array.isArray(obj.notesMeta) ? obj.notesMeta.length : 0;
    const setsCount = Array.isArray(obj.sets) ? obj.sets.filter((s) => s && s.id && s.data?.s).length : 0;
    const chunksCount = Array.isArray(obj.chunks) ? obj.chunks.filter((c) => c && c.id && Array.isArray(c.chunks)).length : 0;
    const sessCount = Array.isArray(obj.sessions) ? obj.sessions.filter((s) => s && s.id && s.total > 0).length : 0;
    return {
      ok: true,
      version: 2,
      backupKind: isLite ? 'lite' : 'full',
      skipped,
      summary: isLite
        ? `v2 hafif yedeği (ilerleme & ayarlar) · ${kvCount} ayar/SR · ${metaCount} doküman bilgisi · ${sessCount} oturum · API anahtarı yok`
        : `v2 tam yedeği · ${kvCount} ayar/SR · ${notesCount} doküman · ${setsCount} set · ${chunksCount} bölüm · ${sessCount} oturum${skipped ? ` (${skipped} hariç)` : ''} · API anahtarı yok`,
      parsed: obj
    };
  }
  return { ok: false, error: 'Bu geçerli bir Ders Avı yedeği değil (v1 veya v2 bekleniyor).' };
}

export async function applyBackup(inspected, mode = 'merge') {
  if (!inspected?.ok || !inspected.parsed) throw new Error('Invalid backup');
  const overwrite = mode === 'overwrite';

  if (overwrite) {
    const isLite = inspected.backupKind === 'lite';
    const stores = isLite ? ['sessions', 'kv'] : ['notes', 'sets', 'chunks', 'sessions', 'kv'];
    if (idb) {
      for (const storeName of stores) {
        try { await idbOp(storeName, 'readwrite', (s) => s.clear()); } catch {}
      }
    }
    if (!isLite) {
      memStore.notes.clear();
      memStore.sets.clear();
      memStore.chunks.clear();
    }
    memStore.sessions.clear();
    memStore.kv.clear();
    // Also clear legacy backupable keys in localStorage while NEVER touching API keys/prefs
    for (const k of lsKeys()) {
      if ((isLite ? false : k.startsWith('set:')) || isSafeKvKey(k)) lsDel(k);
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
        await saveDocument({
          text: n.text,
          title: n.title || '',
          fileName: n.fileName || n.title || '',
          docType: n.docType || 'note',
          fileSize: n.fileSize || n.text.length,
          pageCount: n.pageCount || 0,
          folder: n.folder || '',
          tags: n.tags || [],
          pinned: Boolean(n.pinned),
          sourceCourseId: n.sourceCourseId,
          sourceCourseName: n.sourceCourseName,
          sourceDocId: n.sourceDocId
        });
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
