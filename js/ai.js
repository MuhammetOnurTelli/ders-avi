// Smarter Ingestion (layout-aware PDF + page range + optional canvas OCR),
// Gemini/Claude client with AbortController, exponential backoff,
// structured JSON schema enforcement + repair/salvage, and strict tidy() validation.

import { S, $, say, hash, qid, validQuestion, beginAbort, endAbort, abortInFlight } from './state.js';
import { getSet, putSet, putChunks, getChunks, saveNote, kvSet, listNotes, saveBankMeta, saveActiveDeck, syncQuestionAcrossStores } from './db.js';

export const GKEY_STORAGE = 'gemini_api_key';
export const GMODEL_STORAGE = 'gemini_model';
export const GMODELS = ['gemini-3.5-flash-lite', 'gemini-3-flash-preview', 'gemini-2.5-flash-lite'];
export const LEVELS = {
  kolay: 'Zorluk: kolay. Temel kavram ve doğrudan hatırlama soruları sor, çeldiriciler belirgin olsun. ',
  orta: '',
  sinav: 'Zorluk: sınav. Uygulama, karşılaştırma ve çıkarım soruları sor, çeldiriciler birbirine yakın olsun. '
};

const REDACT_RE_1 = new RegExp('AI' + 'za[0-9A-Za-z_\\-]{10,}', 'g');
const REDACT_RE_2 = new RegExp('\\bA' + 'Q\\.[0-9A-Za-z_\\-.]{10,}', 'g');
const Q_TYPES = new Set(['mcq', 'tf', 'cloze', 'order', 'compare']);
export const COVERAGE_PRESETS = {
  quick: { label: 'Hızlı', maxChunks: 2, defaultCap: 15, perChunk: 8 },
  comprehensive: { label: 'Kapsamlı', maxChunks: 8, defaultCap: 40, perChunk: 8 },
  full: { label: 'Tam Tarama (Tüm PDF)', maxChunks: 24, defaultCap: 80, perChunk: 8 }
};
const TR_DEDUPE_STOP = new Set([
  've', 'ile', 'bir', 'bu', 'şu', 'için', 'gibi', 'olan', 'olarak', 'hangisi',
  'hangisidir', 'aşağıdakilerden', 'nedir', 'nasıl', 'neden', 'göre', 'ilgili',
  'doğru', 'yanlış', 'olur', 'edilir', 'yapılır', 'verilen', 'yukarıdaki'
]);

const DECK_RESPONSE_SCHEMA = {
  type: 'OBJECT',
  properties: {
    s: {
      type: 'ARRAY',
      items: {
        type: 'OBJECT',
        properties: {
          type: { type: 'STRING' },
          q: { type: 'STRING' },
          o: { type: 'ARRAY', items: { type: 'STRING' } },
          a: { type: 'INTEGER' },
          items: { type: 'ARRAY', items: { type: 'STRING' } },
          e: { type: 'STRING' },
          oe: { type: 'ARRAY', items: { type: 'STRING' } },
          src: { type: 'STRING' },
          t: { type: 'STRING' }
        },
        required: ['q', 'o', 'a']
      }
    },
    p: {
      type: 'ARRAY',
      items: { type: 'ARRAY', items: { type: 'STRING' } }
    }
  },
  required: ['s', 'p']
};

export let gKeyMem = '';
export function setKeyMem(v) { gKeyMem = String(v || ''); }

export function resetAI() {
  abortInFlight();
  S.ai = null;
}

export function computeCanvasViewport(baseWidth, baseHeight, maxW = 1800, maxH = 2400, targetScale = 1.5) {
  const bw = Math.max(1, Number(baseWidth) || 1);
  const bh = Math.max(1, Number(baseHeight) || 1);
  const fitScale = Math.min(targetScale, maxW / bw, maxH / bh);
  return {
    scale: Math.max(0.25, fitScale),
    width: Math.max(1, Math.round(bw * Math.max(0.25, fitScale))),
    height: Math.max(1, Math.round(bh * Math.max(0.25, fitScale)))
  };
}

export let localProxy = null;
let localProxyPromise = null;

export const isLocalHost = () => {
  try { return location.hostname === '127.0.0.1' || location.hostname === 'localhost'; } catch { return false; }
};

export function checkLocalProxy() {
  if (localProxy?.active) return Promise.resolve(localProxy);
  if (localProxyPromise) return localProxyPromise;
  localProxyPromise = (async () => {
    if (!isLocalHost()) return null;
    try {
      const res = await fetch('./api/status', { cache: 'no-store' });
      if (res.ok) {
        const d = await res.json();
        if (d?.ok && d.mode === 'local-pc') localProxy = { active: true, hasEnvKey: Boolean(d.hasEnvKey) };
      }
    } catch {}
    return localProxy;
  })().finally(() => { if (!localProxy?.active) localProxyPromise = null; });
  return localProxyPromise;
}

export function getGeminiKey() {
  const typed = $('gkey')?.value.trim();
  if (typed) return typed;
  if (gKeyMem) return gKeyMem.trim();
  try { const s = sessionStorage.getItem(GKEY_STORAGE); if (s && s.trim()) return s.trim(); } catch {}
  try { const l = localStorage.getItem(GKEY_STORAGE); if (l && l.trim()) return l.trim(); } catch {}
  return '';
}

export function getGeminiModel() {
  const picked = $('gmodel')?.value;
  if (picked && GMODELS.includes(picked)) return picked;
  try { const saved = localStorage.getItem(GMODEL_STORAGE); if (saved && GMODELS.includes(saved)) return saved; } catch {}
  return GMODELS[0];
}

export function getKeySource() {
  if (typeof window !== 'undefined' && typeof window.claude?.use === 'function') return 'claude';
  if (getGeminiKey()) {
    try { if (localStorage.getItem(GKEY_STORAGE)?.trim()) return 'localStorage'; } catch {}
    try { if (sessionStorage.getItem(GKEY_STORAGE)?.trim()) return 'sessionStorage'; } catch {}
    return 'memory';
  }
  if (localProxy?.hasEnvKey) return 'env';
  return 'none';
}

export function describeErr(e) {
  if (!e) return '';
  const gk = getGeminiKey();
  const clean = (s) => {
    let t = String(s || '').trim();
    if (gk) t = t.split(gk).join('[REDACTED]');
    t = t.replace(REDACT_RE_1, '[REDACTED]').replace(REDACT_RE_2, '[REDACTED]');
    return t.slice(0, 180);
  };
  if (e.code === 'timeout') return '(Zaman aşımı)';
  if (e.code === 'safety') return '(Güvenlik filtresi' + (e.message ? ': ' + clean(e.message) : '') + ')';
  if (e.code === 'empty') return '(Yanıt boş' + (e.message ? ': ' + clean(e.message) : '') + ')';
  if (e.code === 'bad_json') return '(JSON bozuk)';
  if (e.status) return '(HTTP ' + e.status + (e.message ? ': ' + clean(e.message) : '') + ')';
  if (e.message) return '(Ağ hatası: ' + clean(e.message) + ')';
  return '';
}

export function aiErrorMsg(e, fallback) {
  if (e?.code === 'aborted') return 'İstek iptal edildi.';
  if (e?.code === 'rate_limited') return 'Çok sık istek gönderildi. Biraz bekleyip tekrar dene.';
  if (e?.code === 'timeout') return 'Yapay zekâ zamanında yanıt vermedi. Tekrar dene.';
  if (e?.code === 'safety') return 'İçerik güvenlik filtresine takıldı. Notun başka bir bölümünü dene. ' + describeErr(e);
  if (e?.code === 'referrer') return 'Bu adres Gemini API anahtarının HTTP referrer kısıtlamasına uymuyor. Google Cloud Console\'da https://muhammetonurtelli.github.io/* iznini kontrol et.';
  if (e?.code === 'unavailable') return 'Yapay zekâ bağlı değil. Sayfayı claude.ai üzerinde aç ya da "Yapay zekâ ayarı (Gemini API)" bölümüne kendi anahtarını gir.';
  const detail = describeErr(e);
  if (e?.code === 'auth') return 'Gemini API anahtarı geçersiz veya yetkisiz. "Yapay zekâ ayarı" bölümünden kontrol et.' + (detail ? ' ' + detail : '');
  return fallback + (detail ? ' ' + detail : '');
}

const fileToBase64 = (file) =>
  new Promise((resolve, reject) => {
    const r = new FileReader();
    r.onload = () => {
      const s = String(r.result || '');
      const i = s.indexOf(',');
      resolve(i >= 0 ? s.slice(i + 1) : s);
    };
    r.onerror = () => reject(r.error || new Error('read_error'));
    r.readAsDataURL(file);
  });

function sleepAbortable(ms, signal) {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) return reject({ code: 'aborted' });
    const t = setTimeout(() => {
      if (signal) signal.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(t);
      reject({ code: 'aborted' });
    };
    if (signal) signal.addEventListener('abort', onAbort, { once: true });
  });
}

function parseJsonLoose(text) {
  const clean = String(text || '').trim().replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/, '');
  try { return JSON.parse(clean); } catch {}
  const a = clean.indexOf('{');
  const b = clean.lastIndexOf('}');
  if (a >= 0 && b > a) {
    try { return JSON.parse(clean.slice(a, b + 1)); } catch {}
  }
  return null;
}

export function makeGeminiSample(apiKey, model) {
  const singleFetch = async (body, opts = {}) => {
    const timeoutMs = Number.isFinite(opts.timeoutMs) ? opts.timeoutMs : 60000;
    const ac = typeof AbortController !== 'undefined' ? new AbortController() : null;
    let timedOut = false;
    let onParentAbort = null;
    const tId = ac ? setTimeout(() => { timedOut = true; ac.abort(); }, timeoutMs) : 0;
    if (ac && opts.signal) {
      if (opts.signal.aborted) { clearTimeout(tId); throw { code: 'aborted' }; }
      onParentAbort = () => ac.abort();
      opts.signal.addEventListener('abort', onParentAbort, { once: true });
    }
    try {
      const fetchOpts = { method: 'POST', cache: 'no-store', signal: ac?.signal };
      let res;
      if (localProxy?.active) {
        const headers = { 'Content-Type': 'application/json' };
        if (apiKey) headers['x-gemini-key'] = apiKey;
        fetchOpts.headers = headers;
        fetchOpts.body = JSON.stringify({ model, body });
        res = await fetch('./api/gemini', fetchOpts);
      } else {
        const url = 'https://generativelanguage.googleapis.com/v1beta/models/' + encodeURIComponent(model) + ':generateContent?key=' + encodeURIComponent(apiKey);
        fetchOpts.referrerPolicy = 'strict-origin-when-cross-origin';
        fetchOpts.headers = { 'Content-Type': 'application/json' };
        fetchOpts.body = JSON.stringify(body);
        res = await fetch(url, fetchOpts);
      }
      if (!res.ok) {
        let msg = '';
        try {
          const ej = await res.json();
          msg = String(ej?.error?.message || '');
        } catch {
          try { msg = (await res.text()).slice(0, 180); } catch {}
        }
        if (res.status === 429) throw { code: 'rate_limited', status: 429, message: msg };
        if (res.status === 403 && /referer|referrer/i.test(msg)) throw { code: 'referrer', status: 403, message: msg };
        if (res.status === 401 || res.status === 403 || (res.status === 400 && /api[\s_]?key|API_KEY_INVALID/i.test(msg))) {
          throw { code: 'auth', status: res.status, message: msg };
        }
        throw { code: 'api_error', status: res.status, message: msg };
      }
      const resJson = await res.json();
      const blockReason = String(resJson?.promptFeedback?.blockReason || '');
      const finishReason = String(resJson?.candidates?.[0]?.finishReason || '');
      if (/SAFETY|BLOCKLIST|PROHIBITED_CONTENT/i.test(blockReason) || /SAFETY|BLOCKLIST|PROHIBITED_CONTENT/i.test(finishReason)) {
        throw { code: 'safety', message: blockReason || finishReason };
      }
      const text = (resJson?.candidates?.[0]?.content?.parts || []).filter((p) => !p?.thought).map((p) => p?.text || '').join('');
      if (!text.trim()) throw { code: 'empty', message: finishReason || blockReason };
      return { text };
    } catch (e) {
      if (e?.name === 'AbortError' || e?.code === 'aborted') {
        if (timedOut) throw { code: 'timeout', message: 'İstek zaman aşımına uğradı.' };
        throw { code: 'aborted' };
      }
      throw e;
    } finally {
      if (tId) clearTimeout(tId);
      if (opts.signal && onParentAbort) opts.signal.removeEventListener('abort', onParentAbort);
    }
  };

  const call = async (input, opts = {}) => {
    const contents =
      typeof input === 'string'
        ? [{ role: 'user', parts: [{ text: input }] }]
        : Array.isArray(input)
          ? input.map((m) => ({ role: m?.role === 'assistant' ? 'model' : 'user', parts: [{ text: String(m?.content || '') }] }))
          : [{ role: 'user', parts: [{ text: String(input || '') }] }];

    if (opts.images?.length) {
      let target = null;
      for (let i = contents.length - 1; i >= 0; i--) {
        if (contents[i].role === 'user') { target = contents[i]; break; }
      }
      if (!target) { target = { role: 'user', parts: [] }; contents.push(target); }
      for (const img of opts.images) {
        if (img && typeof img === 'object' && img.inlineBase64) {
          target.parts.push({ inline_data: { mime_type: img.type || 'image/jpeg', data: img.inlineBase64 } });
        } else {
          target.parts.push({ inline_data: { mime_type: img?.type || 'image/jpeg', data: await fileToBase64(img) } });
        }
      }
    }

    const body = { contents };
    if (opts.json) {
      body.generationConfig = { responseMimeType: 'application/json' };
      if (opts.schema) body.generationConfig.responseSchema = opts.schema;
    }

    const maxRetries = Number.isFinite(opts.retries) ? opts.retries : 2;
    let useSchema = Boolean(opts.schema);
    let lastErr = null;
    for (let attempt = 0; attempt <= maxRetries; attempt++) {
      try {
        if (!useSchema && body.generationConfig?.responseSchema) {
          delete body.generationConfig.responseSchema;
        }
        const out = await singleFetch(body, opts);
        opts.onText?.({ text: out.text });
        return out;
      } catch (e) {
        lastErr = e;
        // Fallback without responseSchema if the model rejects schema syntax with 400
        if (useSchema && e?.status === 400 && /schema/i.test(e.message || '')) {
          useSchema = false;
          continue;
        }
        const transient = e?.code === 'rate_limited' || (e?.code === 'api_error' && [500, 502, 503, 504].includes(e.status));
        if (!transient || attempt === maxRetries) throw e;
        const backoff = (e?.code === 'rate_limited' ? 1200 : 700) * Math.pow(2, attempt);
        await sleepAbortable(backoff, opts.signal);
      }
    }
    throw lastErr;
  };

  call.json = async (prompt, opts = {}) => {
    const { text } = await call(prompt, { ...opts, json: true });
    const parsed = parseJsonLoose(text);
    if (parsed) return parsed;
    if (opts.repair) {
      try {
        const repaired = await call(
          'Aşağıdaki bozuk JSON çıktısını yalnızca geçerli JSON olarak düzelt, hiçbir ek açıklama yazma:\n\n' + text.slice(0, 12000),
          { ...opts, json: true, repair: false, retries: 0, schema: null }
        );
        const fixed = parseJsonLoose(repaired.text);
        if (fixed) return fixed;
      } catch {}
    }
    throw { code: 'bad_json', text };
  };

  call.limits = async () => ({ images: true });
  return call;
}

export async function getSample() {
  if (typeof window !== 'undefined' && typeof window.claude?.use === 'function') {
    try { const s = await window.claude.use('sample'); if (s) return s; } catch {}
  }
  await checkLocalProxy();
  const gk = getGeminiKey();
  if (gk || localProxy?.hasEnvKey) return makeGeminiSample(gk, getGeminiModel());
  return null;
}

// === Note Splitting, Sampling, Deduplication, Topic Balancing & Salvage ===
export function splitNote(t, maxChars = 9000) {
  const limit = Math.max(2000, Math.round(maxChars) || 9000);
  const minSplit = Math.floor(limit * 0.55);
  const out = [];
  let s = String(t || '').trim();
  while (s.length > limit) {
    let i = s.lastIndexOf('\n[Sayfa ', limit);
    if (i < minSplit) i = s.lastIndexOf('\n\n', limit);
    if (i < minSplit) i = s.lastIndexOf('\n', limit);
    if (i < minSplit) i = s.lastIndexOf(' ', limit);
    if (i < minSplit) i = limit;
    const part = s.slice(0, i).trim();
    if (part) out.push(part);
    s = s.slice(i).trim();
  }
  if (s.length < 600 && out.length) out[out.length - 1] += '\n\n' + s;
  else if (s) out.push(s);
  return out;
}

export function selectChunksForCoverage(chunks, coverage = 'comprehensive') {
  const arr = Array.isArray(chunks) ? chunks : [];
  const preset = COVERAGE_PRESETS[coverage] || COVERAGE_PRESETS.comprehensive;
  const max = preset.maxChunks;
  if (!arr.length) return { selected: [], indices: [], capped: false };
  if (arr.length <= max) {
    return {
      selected: [...arr],
      indices: arr.map((_, i) => i),
      capped: false
    };
  }
  const indices = [];
  if (coverage === 'quick') {
    indices.push(0);
    if (arr.length > 1) indices.push(Math.floor(arr.length / 2));
  } else {
    for (let i = 0; i < max; i++) {
      const idx = Math.round((i * (arr.length - 1)) / Math.max(1, max - 1));
      if (!indices.includes(idx)) indices.push(idx);
    }
  }
  return {
    selected: indices.map((i) => arr[i]),
    indices,
    capped: true
  };
}

function normTokensTr(text) {
  return new Set(
    String(text || '')
      .toLocaleLowerCase('tr')
      .replace(/[^\p{L}\p{N}\s]/gu, ' ')
      .split(/\s+/)
      .filter((w) => w.length >= 3 && !TR_DEDUPE_STOP.has(w))
  );
}

function jaccard(setA, setB) {
  if (!setA.size && !setB.size) return 1;
  if (!setA.size || !setB.size) return 0;
  let inter = 0;
  for (const x of setA) if (setB.has(x)) inter++;
  return inter / (setA.size + setB.size - inter);
}

export function dedupeQuestions(list) {
  const out = [];
  const meta = [];
  for (const q of Array.isArray(list) ? list : []) {
    if (!validQuestion(q)) continue;
    const normQ = q.q.toLocaleLowerCase('tr').replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
    const normAns = String(q.o[q.a] ?? '').toLocaleLowerCase('tr').replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
    const tokens = normTokensTr(q.q);
    let dup = false;
    for (const prev of meta) {
      if (prev.normQ === normQ) { dup = true; break; }
      const sim = jaccard(tokens, prev.tokens);
      if (sim >= 0.72) { dup = true; break; }
      if (normAns && normAns === prev.normAns && sim >= 0.45) { dup = true; break; }
    }
    if (!dup) {
      meta.push({ normQ, normAns, tokens });
      out.push(q);
    }
  }
  return out;
}

export function balanceAndCapQuestions(list, cap = 80, maxTopics = 12) {
  const arr = (Array.isArray(list) ? list : []).filter(validQuestion);
  const limit = Math.max(1, Math.round(Number(cap) || 80));
  if (!arr.length) return [];

  // Normalize topics case-insensitively and cap distinct non-Genel topics
  const canon = new Map();
  const counts = new Map();
  const mapped = arr.map((q) => {
    const raw = (q.t && q.t.trim() ? q.t.trim() : 'Genel').slice(0, 40);
    const key = raw.toLocaleLowerCase('tr');
    if (!canon.has(key)) canon.set(key, raw);
    const t = canon.get(key);
    if (key !== 'genel') counts.set(t, (counts.get(t) || 0) + 1);
    return { ...q, t };
  });

  if (counts.size > maxTopics) {
    const keep = new Set([...counts.entries()].sort((a, b) => b[1] - a[1]).slice(0, maxTopics).map((e) => e[0]));
    mapped.forEach((q) => { if (q.t !== 'Genel' && !keep.has(q.t)) q.t = 'Genel'; });
  }

  if (mapped.length <= limit) return mapped;

  // Round-robin interleave across topics so the whole PDF stays balanced
  const buckets = new Map();
  for (const q of mapped) {
    if (!buckets.has(q.t)) buckets.set(q.t, []);
    buckets.get(q.t).push(q);
  }
  const topicLists = [...buckets.values()];
  const balanced = [];
  let cursor = 0;
  while (balanced.length < limit) {
    let added = false;
    for (const bucket of topicLists) {
      if (cursor < bucket.length && balanced.length < limit) {
        balanced.push(bucket[cursor]);
        added = true;
      }
    }
    if (!added) break;
    cursor++;
  }
  return balanced;
}

export function mergeConceptPairs(pairLists, maxPairs = 40) {
  const seenT = new Set();
  const seenD = new Set();
  const out = [];
  for (const list of Array.isArray(pairLists) ? pairLists : []) {
    for (const pair of Array.isArray(list) ? list : []) {
      if (!Array.isArray(pair) || pair.length < 2) continue;
      const t = String(pair[0] ?? '').trim();
      const d = String(pair[1] ?? '').trim();
      if (!t || !d) continue;
      const tk = t.toLocaleLowerCase('tr');
      const dk = d.toLocaleLowerCase('tr');
      if (seenT.has(tk) || seenD.has(dk)) continue;
      seenT.add(tk);
      seenD.add(dk);
      out.push([t, d]);
      if (out.length >= maxPairs) return out;
    }
  }
  return out;
}

export function salvage(text) {
  const s = [];
  const open = [];
  let str = false;
  let esc = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (str) {
      if (esc) esc = false;
      else if (c === '\\') esc = true;
      else if (c === '"') str = false;
      continue;
    }
    if (c === '"') str = open.length > 0;
    else if (c === '{') open.push(i);
    else if (c === '}' && open.length) {
      try {
        const x = JSON.parse(text.slice(open.pop(), i + 1));
        if (x.q && x.o) s.push(x);
      } catch {}
    }
  }
  const at = text.indexOf('"p":');
  const p = [];
  if (at >= 0) {
    for (const m of text.slice(at).match(/\[\s*"(?:[^"\\]|\\.)*"\s*,\s*"(?:[^"\\]|\\.)*"\s*\]/g) || []) {
      try { p.push(JSON.parse(m)); } catch {}
    }
  }
  return { s, p };
}

export function sanitizeOptionExplanations(rawOe, optLen) {
  if (!Array.isArray(rawOe) || !Number.isInteger(optLen) || optLen < 2) return undefined;
  const aligned = Array.from({ length: optLen }, (_, i) => String(rawOe[i] ?? '').trim().slice(0, 220));
  return aligned.some(Boolean) ? aligned : undefined;
}

export function extractChunkPageTag(chunkText) {
  const matches = [...String(chunkText || '').matchAll(/\[Sayfa\s+(\d+)\]/g)].map((m) => Number(m[1])).filter((n) => n > 0);
  if (!matches.length) return '';
  const min = Math.min(...matches);
  const max = Math.max(...matches);
  return min === max ? `Sayfa ${min}` : `Sayfa ${min}-${max}`;
}

export function tidy(data, { maxTopics = 4, maxPairs = 12 } = {}) {
  const list = (v) => (Array.isArray(v) ? v : []);
  const seenQ = new Set();
  const s = list(data?.s)
    .map((x) => {
      if (!x || typeof x !== 'object') return null;
      const a = typeof x.a === 'string' && /^\d+$/.test(x.a.trim()) ? +x.a.trim() : x.a;
      const o = Array.isArray(x.o) ? x.o.map((v) => String(v ?? '').trim()) : x.o;
      const q = typeof x.q === 'string' ? x.q.trim() : x.q;
      const e = typeof x.e === 'string' ? x.e.trim().slice(0, 400) : '';
      const t = typeof x.t === 'string' && x.t.trim() ? x.t.trim().slice(0, 40) : 'Genel';
      const rawType = typeof x.type === 'string' ? x.type.trim().toLowerCase() : 'mcq';
      const type = Q_TYPES.has(rawType) ? rawType : 'mcq';
      const items =
        type === 'order' && Array.isArray(x.items)
          ? x.items.map((it) => String(it ?? '').trim()).filter(Boolean).slice(0, 5)
          : null;
      const oe = sanitizeOptionExplanations(x.oe, Array.isArray(o) ? o.length : 0);
      const src = typeof x.src === 'string' && x.src.trim() ? x.src.trim().slice(0, 32) : '';
      const diff = ['kolay', 'orta', 'sinav'].includes(x.diff) ? x.diff : '';
      const out = {
        q,
        o,
        a,
        e,
        t,
        type: type === 'order' && (!items || items.length < 3) ? 'mcq' : type,
        ...(items && items.length >= 3 ? { items } : {})
      };
      if (oe) out.oe = oe;
      if (src) out.src = src;
      if (diff) out.diff = diff;
      if (x.starred === true) out.starred = true;
      return out;
    })
    .filter((x) => {
      if (!validQuestion(x)) return false;
      const qk = x.q.toLocaleLowerCase('tr');
      if (seenQ.has(qk)) return false;
      seenQ.add(qk);
      return true;
    });

  // Cap distinct non-'Genel' topics
  const counts = new Map();
  s.forEach((x) => { if (x.t !== 'Genel') counts.set(x.t, (counts.get(x.t) || 0) + 1); });
  if (counts.size > maxTopics) {
    const keepTopics = new Set([...counts.entries()].sort((a, b) => b[1] - a[1]).slice(0, maxTopics).map((e) => e[0]));
    s.forEach((x) => { if (x.t !== 'Genel' && !keepTopics.has(x.t)) x.t = 'Genel'; });
  }

  const p = mergeConceptPairs([list(data?.p)], maxPairs);
  return { s, p };
}

// === Smarter PDF Extraction ===
export function parsePageRange(spec, maxPages) {
  const max = Math.max(0, Math.floor(maxPages || 0));
  if (!max) return [];
  const raw = String(spec || '').trim();
  if (!raw) return Array.from({ length: max }, (_, i) => i + 1);
  const pages = new Set();
  for (const part of raw.split(',')) {
    const seg = part.trim();
    if (!seg) continue;
    const range = seg.match(/^(\d+)\s*-\s*(\d+)$/);
    if (range) {
      let a = Number(range[1]);
      let b = Number(range[2]);
      if (a > b) [a, b] = [b, a];
      for (let i = Math.max(1, a); i <= Math.min(max, b); i++) pages.add(i);
    } else if (/^\d+$/.test(seg)) {
      const p = Number(seg);
      if (p >= 1 && p <= max) pages.add(p);
    }
  }
  return [...pages].sort((a, b) => a - b);
}

export function mergePdfItemsToParagraphs(items) {
  if (!Array.isArray(items) || !items.length) return '';
  const lines = [];
  let curLine = '';
  let lastY = null;
  let pendingGap = 0;
  let lineGap = 14;
  const gaps = [];

  for (const item of items) {
    const str = String(item?.str || '');
    if (!str) continue;
    const y = Array.isArray(item?.transform) ? item.transform[5] : null;
    if (lastY !== null && y !== null) {
      const dy = Math.abs(lastY - y);
      if (dy > 2.5) {
        if (curLine.trim()) {
          lines.push({ text: curLine.trim(), gap: pendingGap });
        }
        pendingGap = dy;
        gaps.push(dy);
        curLine = str;
      } else {
        curLine += (curLine && !curLine.endsWith(' ') && !str.startsWith(' ') ? ' ' : '') + str;
      }
    } else {
      curLine += (curLine && !curLine.endsWith(' ') && !str.startsWith(' ') ? ' ' : '') + str;
    }
    if (y !== null) lastY = y;
  }
  if (curLine.trim()) lines.push({ text: curLine.trim(), gap: pendingGap });
  if (gaps.length) {
    gaps.sort((a, b) => a - b);
    lineGap = gaps[Math.floor((gaps.length - 1) / 2)] || 14;
  }

  let out = '';
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i].text;
    if (i === 0) { out = line; continue; }
    const isPara = lines[i].gap > lineGap * 1.45;
    if (isPara) {
      out += '\n\n' + line;
    } else if (out.endsWith('-') && !out.endsWith(' -')) {
      out = out.slice(0, -1) + line;
    } else {
      out += ' ' + line;
    }
  }
  return out.replace(/[ \t]{2,}/g, ' ').trim();
}

export function stripRepeatedHeadersFooters(pages) {
  const arr = (Array.isArray(pages) ? pages : []).map((p) => ({
    pageNum: p.pageNum,
    text: String(p.text || '').trim()
  }));
  if (arr.length < 3) {
    // Still remove standalone page-number-only lines on short PDFs
    let stripped = 0;
    const cleaned = arr.map((p) => {
      const paras = p.text.split(/\n{2,}/).filter((seg) => {
        const s = seg.trim();
        if (/^(\d{1,4}|sayfa\s+\d+(\s*[/\-]\s*\d+)?)$/i.test(s)) { stripped++; return false; }
        return Boolean(s);
      });
      return { pageNum: p.pageNum, text: paras.join('\n\n') };
    });
    return { pages: cleaned, strippedCount: stripped };
  }

  const normEdge = (line) =>
    String(line || '').toLocaleLowerCase('tr').replace(/\d+/g, '#').replace(/\s+/g, ' ').trim();
  const headCounts = new Map();
  const footCounts = new Map();

  for (const p of arr) {
    const blocks = p.text.split(/\n+/).map((x) => x.trim()).filter(Boolean);
    if (!blocks.length) continue;
    if (blocks[0].length <= 120) {
      const k = normEdge(blocks[0]);
      headCounts.set(k, (headCounts.get(k) || 0) + 1);
    }
    if (blocks.length > 1 && blocks[blocks.length - 1].length <= 120) {
      const k = normEdge(blocks[blocks.length - 1]);
      footCounts.set(k, (footCounts.get(k) || 0) + 1);
    }
  }

  const threshold = Math.max(3, Math.ceil(arr.length * 0.5));
  let strippedCount = 0;
  const cleaned = arr.map((p) => {
    const blocks = p.text.split(/\n{2,}/).map((x) => x.trim()).filter(Boolean);
    if (blocks.length && blocks[0].length <= 120 && (headCounts.get(normEdge(blocks[0])) || 0) >= threshold) {
      blocks.shift();
      strippedCount++;
    }
    if (blocks.length && blocks[blocks.length - 1].length <= 120 && (footCounts.get(normEdge(blocks[blocks.length - 1])) || 0) >= threshold) {
      blocks.pop();
      strippedCount++;
    }
    const filtered = blocks.filter((b) => {
      if (/^(\d{1,4}|sayfa\s+\d+(\s*[/\-]\s*\d+)?)$/i.test(b.trim())) {
        strippedCount++;
        return false;
      }
      return true;
    });
    return { pageNum: p.pageNum, text: filtered.join('\n\n').trim() };
  });

  return { pages: cleaned, strippedCount };
}

export async function extractPdfText(file, { pageRange = '', enableOcr = false, onStatus = () => {} } = {}) {
  if (typeof pdfjsLib === 'undefined') throw { code: 'pdf_missing' };
  const pdf = await pdfjsLib.getDocument({ data: await file.arrayBuffer() }).promise;
  const pageEntries = [];
  let totalChars = 0;
  let cut = false;
  let ocrCount = 0;
  try {
    const pages = parsePageRange(pageRange, pdf.numPages);
    if (!pages.length) throw { code: 'empty_range' };
    let vision = null;
    for (let idx = 0; idx < pages.length && totalChars < 450000; idx++) {
      const pNum = pages[idx];
      onStatus(`PDF okunuyor: sayfa ${pNum} (${idx + 1}/${pages.length})`);
      await new Promise((r) => setTimeout(r, 0));
      const page = await pdf.getPage(pNum);
      const tc = await page.getTextContent();
      let pageText = mergePdfItemsToParagraphs(tc.items);

      // Optional canvas-rendered OCR fallback for scanned pages (capped at 8 pages per upload)
      if (pageText.length < 30 && enableOcr && ocrCount < 8 && typeof document !== 'undefined') {
        if (!vision) {
          const s = await getSample();
          if (s && (await s.limits?.())?.images) vision = s;
        }
        if (vision) {
          onStatus(`Taranmış sayfa OCR: ${pNum} (${idx + 1}/${pages.length})`);
          const rawVp = page.getViewport({ scale: 1 });
          const { scale, width, height } = computeCanvasViewport(rawVp.width, rawVp.height, 1800, 2400, 1.5);
          const canvas = document.createElement('canvas');
          canvas.width = width;
          canvas.height = height;
          const cctx = canvas.getContext('2d');
          await page.render({ canvasContext: cctx, viewport: page.getViewport({ scale }) }).promise;
          const dataUrl = canvas.toDataURL('image/jpeg', 0.8);
          const b64 = dataUrl.slice(dataUrl.indexOf(',') + 1);
          try {
            const ocrRes = await vision(
              'Bu ders notu sayfasındaki metni olduğu gibi yazıya dök. Okuyamadığın yeri [okunamadı] yaz. Yalnızca metni ver.',
              { images: [{ inlineBase64: b64, type: 'image/jpeg' }], timeoutMs: 90000 }
            );
            if (ocrRes?.text?.trim()) {
              pageText = ocrRes.text.trim();
              ocrCount++;
            }
          } catch {}
        }
      }

      if (pageText) {
        pageEntries.push({ pageNum: pNum, text: pageText });
        totalChars += pageText.length;
      }
      if (totalChars >= 450000 && idx < pages.length - 1) cut = true;
    }
  } finally {
    await pdf.destroy();
  }
  const { pages: cleanedPages, strippedCount } = stripRepeatedHeadersFooters(pageEntries);
  const text = cleanedPages
    .filter((p) => p.text)
    .map((p) => `[Sayfa ${p.pageNum}]\n${p.text}`)
    .join('\n\n');
  return { text, cut, ocrCount, pageCount: cleanedPages.length, strippedHeaders: strippedCount };
}

// === Multi-Pass Comprehensive Question Bank Generator ===
export function getCoverageConfig() {
  const rawCov = $('coverage')?.value || 'comprehensive';
  const coverage = COVERAGE_PRESETS[rawCov] ? rawCov : 'comprehensive';
  const rawCap = Number($('qcap')?.value) || COVERAGE_PRESETS[coverage].defaultCap;
  const qcap = Math.max(10, Math.min(120, Math.round(rawCap)));
  return { coverage, qcap };
}

function setGenProgress(done, total, visible = true) {
  const bar = $('gen-prog');
  if (!bar) return;
  bar.hidden = !visible;
  const fill = bar.querySelector?.('i');
  if (fill) {
    const pct = total > 0 ? Math.max(4, Math.min(100, Math.round((100 * done) / total))) : 0;
    fill.style.width = pct + '%';
  }
}

function buildChunkPrompt(chunkText, level, countPerChunk, chunkIdx, totalChunks) {
  const hasPages = /\[Sayfa\s+\d+\]/.test(String(chunkText || ''));
  return (
    (LEVELS[level] || '') +
    `Bölüm ${chunkIdx + 1}/${totalChunks}: Aşağıdaki ders notu bölümünden, notun dilinde ve SADECE metindeki bilgiye dayalı ${countPerChunk} soru ve en fazla 6 kavram-tanım çifti üret. ` +
    'Soru çeşitliliği kullan: çoktan seçmeli ("type":"mcq", 4 seçenek), doğru/yanlış ("type":"tf", "o":["Doğru","Yanlış"]), ' +
    'boşluk doldurma ("type":"cloze", soruda ___ boşluğu ve 4 seçenek), karşılaştırma / neden-sonuç ("type":"compare", 4 seçenek) ve sıralama ("type":"order", "items":["adım1","adım2","adım3"] doğru sırada, "o":["adım1 → adım2 → adım3", 3 karışık sıra]). ' +
    'HER soru için "o" dizisiyle birebir aynı uzunlukta ve aynı sırada "oe" dizisi ekle: doğru şık için kısa "Doğru çünkü ...", her yanlış şık için kısa "Yanlış çünkü ... (doğrusu: ...)" yaz. ' +
    (hasPages ? '[Sayfa N] işaretleri varsa sorunun bilgisinin geçtiği sayfayı "src":"Sayfa N" olarak ekle. ' : '') +
    'Tekrarlı veya yüzeysel sorular yazma. Konu başlığını ("t") bölümün gerçek konusuna göre kısa adlandır (en çok 4 kelime). ' +
    'Kavramlar 1-3 kelime, tanımlar en çok 10 kelime olsun. ' +
    'Yalnızca şu JSON: {"s":[{"type":"mcq|tf|cloze|compare|order","q":"soru","o":["seçenekler"],"a":0,"items":[],"e":"kısa açıklama","oe":["her şık için açıklama"],"src":"Sayfa N","t":"konu başlığı"}],"p":[["kavram","tanım"]]}\n\nNOT:\n' +
    chunkText
  );
}

export async function loadDeck(target = S.part, opts = {}) {
  const resumeMeta = opts.resumeMeta || null;
  const all = resumeMeta ? (S.full || '') : (S.full || $('text')?.value?.trim() || '');
  if (all.length < 200) { say('En az birkaç paragraf not ekle.'); return; }
  S.full = all;

  const level = opts.level || resumeMeta?.level || $('level')?.value || 'orta';
  const cfg = getCoverageConfig();
  const coverage = opts.coverage || resumeMeta?.coverage || cfg.coverage;
  const qcap = opts.qcap || resumeMeta?.qcap || cfg.qcap;
  const allChunks = splitNote(all);
  const { selected, indices, capped } = selectChunksForCoverage(allChunks, coverage);
  const noteHash = resumeMeta?.noteHash || hash(all);
  const bankId = resumeMeta?.id || `set:bank:${noteHash}:${level}:${coverage}:${qcap}`;
  const totalChunks = selected.length;
  const perChunk = Math.max(4, Math.min(10, Math.ceil(qcap / Math.max(1, totalChunks)) + 1));

  const ac = beginAbort();
  if ($('go')) $('go').disabled = true;
  if ($('folders')) $('folders').inert = true;
  if ($('lib')) $('lib').inert = true;
  if ($('text')) $('text').disabled = true;
  if ($('file')) $('file').disabled = true;

  const showProgress = (text, done) => {
    say(text);
    setGenProgress(done, totalChunks, true);
    if ($('msg')) $('msg').classList.add('wait');
    if (ac && $('msg')) {
      const cancelBtn = document.createElement('button');
      cancelBtn.className = 'small';
      cancelBtn.type = 'button';
      cancelBtn.textContent = 'İptal et';
      cancelBtn.onclick = () => { try { ac.abort(); } catch {} };
      $('msg').append(' ', cancelBtn);
    }
  };

  try {
    // Restore any existing bank record for instant offline reuse or partial resume
    const saved = await getSet(bankId);
    const chunkResults = (saved && typeof saved.chunkResults === 'object' && saved.chunkResults) ? { ...saved.chunkResults } : {};
    const completedSet = new Set(Array.isArray(saved?.completedChunks) ? saved.completedChunks : Object.keys(chunkResults).map(Number));

    // Legacy single-set reuse when entire PDF fits in 1 chunk and matches exact cache
    if (!totalChunks) throw { code: 'empty', message: 'Not bölünemedi.' };

    const missing = indices.filter((origIdx) => !completedSet.has(origIdx));

    // If all selected chunks are already completed and cached -> instant offline reuse (0 API calls!)
    if (!missing.length && Array.isArray(saved?.s) && saved.s.length) {
      S.parts = totalChunks;
      S.part = 0;
      S.qs = saved.s.map((x) => ({ ...x, b: noteHash }));
      S.pairs = Array.isArray(saved.p) ? saved.p : [];
      S.cur = all;
      S.key = bankId;
      S.shown = { full: S.full, part: 0, parts: totalChunks };
      await saveBankMeta({ id: bankId, noteHash, totalChunks, completedCount: totalChunks, missingCount: 0, qCount: S.qs.length, pCount: S.pairs.length, coverage, level, qcap });
      setGenProgress(totalChunks, totalChunks, false);
      $('start').hidden = true;
      $('game').hidden = false;
      say('');
      S.nav.menu();
      return;
    }

    const sample = opts.sample || (await getSample());
    if (sample) S.ai = sample;
    if (!sample) throw { code: 'unavailable' };

    const { note: savedNote } = await saveNote({ text: all, folder: S.folder });
    await putChunks(noteHash, allChunks);
    await kvSet('last_note_id:' + S.folder, savedNote?.id || '');
    S.lib = await listNotes(S.folder);
    S.nav.showLib();

    const assembleBank = () => {
      const allQs = [];
      const allPs = [];
      for (const idx of indices) {
        const res = chunkResults[idx];
        if (!res) continue;
        if (Array.isArray(res.s)) allQs.push(...res.s);
        if (Array.isArray(res.p)) allPs.push(res.p);
      }
      const deduped = dedupeQuestions(allQs);
      const balanced = balanceAndCapQuestions(deduped, qcap, totalChunks > 1 ? 12 : 6);
      const mergedPairs = mergeConceptPairs(allPs, totalChunks > 1 ? 40 : 12);
      return { s: balanced, p: mergedPairs, rawCount: deduped.length };
    };

    const persistBankState = async () => {
      const assembled = assembleBank();
      const compArr = [...completedSet].sort((a, b) => a - b);
      const missingCount = indices.filter((idx) => !completedSet.has(idx)).length;
      const bankRecord = {
        s: assembled.s,
        p: assembled.p,
        completedChunks: compArr,
        chunkResults,
        totalChunks,
        coverage,
        level,
        qcap,
        noteHash
      };
      await putSet(bankId, bankRecord);
      await saveBankMeta({
        id: bankId,
        noteHash,
        totalChunks,
        completedCount: totalChunks - missingCount,
        missingCount,
        qCount: assembled.s.length,
        pCount: assembled.p.length,
        coverage,
        level,
        qcap
      });
      return { ...assembled, missingCount };
    };

    let concurrency = totalChunks > 1 ? 2 : 1;
    let hadRateLimit = false;
    let firstErr = null;
    let cursor = 0;

    const initialQ = assembleBank().rawCount;
    showProgress(`Bölüm ${totalChunks - missing.length}/${totalChunks} taranıyor — ${initialQ} soru üretildi`, totalChunks - missing.length);

    const runChunk = async (origIdx) => {
      const pos = indices.indexOf(origIdx);
      const chunkText = selected[pos];
      const prompt = buildChunkPrompt(chunkText, level, perChunk, pos, totalChunks);
      let data = null;
      try {
        data = await sample.json(prompt, {
          cache: false,
          signal: ac?.signal,
          timeoutMs: 75000,
          schema: DECK_RESPONSE_SCHEMA,
          repair: true,
          retries: 3
        });
      } catch (e) {
        if (e?.code === 'rate_limited') {
          hadRateLimit = true;
          concurrency = 1;
        }
        if (e?.text) {
          const salvaged = salvage(e.text);
          if (tidy(salvaged, { maxTopics: 6, maxPairs: 12 }).s.length) {
            data = salvaged;
          } else {
            throw e;
          }
        } else {
          throw e;
        }
      }
      const tidied = tidy(data, { maxTopics: 6, maxPairs: 12 });
      if (!tidied.s.length) throw { code: 'empty', message: 'Bölümden geçerli soru çıkarılamadı.' };
      const fallbackPageTag = extractChunkPageTag(chunkText);
      tidied.s = tidied.s.map((item) => ({
        ...item,
        diff: item.diff || level,
        ...(item.src || fallbackPageTag ? { src: item.src || fallbackPageTag } : {})
      }));
      chunkResults[origIdx] = tidied;
      completedSet.add(origIdx);
      const snap = await persistBankState();
      const doneNow = totalChunks - snap.missingCount;
      showProgress(`Bölüm ${doneNow}/${totalChunks} taranıyor — ${snap.rawCount} soru üretildi`, doneNow);
    };

    // Bounded worker pool (dynamically drops to concurrency=1 if 429 occurs)
    const worker = async (workerId) => {
      while (cursor < missing.length && !firstErr) {
        if (workerId > 0 && concurrency < 2) return;
        if (ac?.signal?.aborted) { firstErr = { code: 'aborted' }; return; }
        const origIdx = missing[cursor++];
        try {
          await runChunk(origIdx);
          if (cursor < missing.length && totalChunks > 1) {
            await sleepAbortable(hadRateLimit ? 900 : 250, ac?.signal);
          }
        } catch (e) {
          if (e?.code === 'aborted' || e?.code === 'auth' || e?.code === 'referrer' || e?.code === 'unavailable' || e?.code === 'rate_limited') {
            firstErr = e;
            return;
          }
          if (!firstErr) firstErr = e;
          return;
        }
      }
    };

    const workers = Array.from({ length: concurrency }, (_, i) => worker(i));
    await Promise.all(workers);

    const finalSnap = await persistBankState();
    if (!finalSnap.s.length) {
      throw firstErr || { code: 'empty', message: 'Geçerli soru üretilemedi.' };
    }

    S.parts = totalChunks;
    S.part = 0;
    S.qs = finalSnap.s.map((x) => ({ ...x, b: noteHash }));
    S.pairs = finalSnap.p;
    S.cur = all;
    S.key = bankId;
    S.shown = { full: S.full, part: 0, parts: totalChunks };
    setGenProgress(totalChunks - finalSnap.missingCount, totalChunks, false);

    if (finalSnap.missingCount === 0) {
      $('start').hidden = true;
      $('game').hidden = false;
      say(capped ? `Havuz hazır (${finalSnap.s.length} soru; büyük PDF dengeli örneklendi).` : '');
      S.nav.menu();
    } else {
      // Partial / interrupted run: preserve progress & offer instant start OR resume!
      const errNote = firstErr ? ' ' + aiErrorMsg(firstErr, 'Tarama durduruldu.') : '';
      say(`Kısmi havuz kaydedildi (${totalChunks - finalSnap.missingCount}/${totalChunks} bölüm · ${finalSnap.s.length} soru).${errNote}`);
      if ($('msg')) {
        const useBtn = document.createElement('button');
        useBtn.className = 'main';
        useBtn.type = 'button';
        useBtn.textContent = `Mevcut havuzla başla (${finalSnap.s.length} soru)`;
        useBtn.onclick = () => { $('start').hidden = true; $('game').hidden = false; S.nav.menu(); };
        const resBtn = document.createElement('button');
        resBtn.className = 'small';
        resBtn.type = 'button';
        resBtn.textContent = `Kapsamlı Havuzu Bitir (${totalChunks - finalSnap.missingCount}/${totalChunks})`;
        resBtn.onclick = () => resumeIncompleteBank();
        $('msg').append(' ', useBtn, ' ', resBtn);
      }
      S.nav.showLib();
    }
  } catch (e) {
    setGenProgress(0, 1, false);
    if (S.shown) ({ full: S.full, part: S.part, parts: S.parts } = S.shown);
    if (e?.code === 'auth' || e?.code === 'referrer' || e?.code === 'unavailable') {
      if ($('ai-box')) $('ai-box').open = true;
      S.nav.openSettings?.('ai-box');
    }
    say(e?.code === 'aborted' ? 'Hazırlama iptal edildi.' : aiErrorMsg(e, 'Soru üretilemedi. Bağlantını ve yapay zekâ ayarını kontrol edip tekrar dene.'));
    if (e?.code !== 'unavailable' && e?.code !== 'auth' && e?.code !== 'referrer' && $('msg')) {
      const retry = document.createElement('button');
      retry.className = 'small';
      retry.type = 'button';
      retry.textContent = 'Tekrar dene';
      retry.onclick = () => loadDeck(0, opts);
      $('msg').append(' ', retry);
    }
    if (S.qs?.length && $('msg')) {
      const b = document.createElement('button');
      b.className = 'small';
      b.type = 'button';
      b.textContent = 'Önceki sorulara dön';
      b.onclick = () => { say(''); $('start').hidden = true; $('game').hidden = false; S.nav.menu(); };
      $('msg').append(' ', b);
    }
  } finally {
    endAbort(ac);
    if ($('msg')) $('msg').classList.remove('wait');
    if ($('go')) $('go').disabled = false;
    if ($('folders')) $('folders').inert = false;
    if ($('lib')) $('lib').inert = false;
    if ($('text')) $('text').disabled = false;
    if ($('file')) $('file').disabled = false;
  }
}

export async function resumeIncompleteBank() {
  const meta = S.bankMeta;
  if (!meta) return loadDeck(0);
  if (!S.full || S.full.length < 200) {
    const chunks = await getChunks(meta.noteHash);
    if (Array.isArray(chunks) && chunks.length) {
      S.full = chunks.join('\n\n');
    } else if (S.lib?.[0]?.text) {
      S.full = S.lib[0].text;
    }
  }
  return loadDeck(0, { resumeMeta: meta });
}

// === On-Demand Per-Option Explanations & Similar Question Helpers ===
const OE_ONLY_SCHEMA = {
  type: 'OBJECT',
  properties: {
    oe: { type: 'ARRAY', items: { type: 'STRING' } }
  },
  required: ['oe']
};

export async function explainQuestionOptions(q, opts = {}) {
  if (!validQuestion(q)) throw { code: 'invalid_question', message: 'Geçersiz soru.' };
  const sample = opts.sample || S.ai || (await getSample());
  if (!sample) throw { code: 'unavailable' };
  S.ai = sample;

  const numberedOpts = q.o.map((opt, i) => `${i + 1}. ${opt}${i === q.a ? ' [DOĞRU]' : ''}`).join('\n');
  const noteCtx = S.cur ? '\nNOT BAĞLAMI (kısa):\n' + String(S.cur).slice(0, 1800) : '';
  const prompt =
    'Aşağıdaki çoktan seçmeli sorunun HER şıkkı için Türkçe, kısa ve öğretici bir açıklama yaz (her biri en fazla 180 karakter). ' +
    `"oe" dizisi tam olarak ${q.o.length} elemanlı ve aşağıdaki şık sırasıyla birebir aynı olsun. ` +
    'Doğru şık için "Doğru çünkü ...", yanlış şıklar için "Yanlış çünkü ... (doğrusu: ...)" biçimini kullan. ' +
    'Yalnızca şu JSON: {"oe":["..."]}\n\n' +
    `SORU: ${q.q}\n` +
    `ŞIKLAR:\n${numberedOpts}\n` +
    (q.e ? `GENEL AÇIKLAMA: ${q.e}\n` : '') +
    noteCtx;

  const res = await sample.json(prompt, {
    cache: false,
    signal: opts.signal,
    timeoutMs: 45000,
    schema: OE_ONLY_SCHEMA,
    repair: true,
    retries: 2
  });
  const cleanOe = sanitizeOptionExplanations(res?.oe, q.o.length);
  if (!cleanOe) throw { code: 'empty', message: 'Şık açıklamaları alınamadı.' };
  q.oe = cleanOe;
  await syncQuestionAcrossStores(q);
  return cleanOe;
}

export async function generateSimilarQuestion(q, opts = {}) {
  if (!validQuestion(q)) throw { code: 'invalid_question', message: 'Geçersiz soru.' };
  const sample = opts.sample || S.ai || (await getSample());
  if (!sample) throw { code: 'unavailable' };
  S.ai = sample;

  const noteCtx = S.cur ? '\nNOT BAĞLAMI (kısa):\n' + String(S.cur).slice(0, 2200) : '';
  const prompt =
    'Aşağıdaki sorunun ölçtüğü AYNI kavramı farklı bir açıdan ve farklı bir ifadeyle test eden TEK bir yeni Türkçe soru üret. ' +
    '4 şıklı ("type":"mcq") olsun, "oe" dizisi şıklarla birebir aynı uzunlukta ve her şıkkın neden doğru/yanlış olduğunu açıklasın. ' +
    'Yalnızca şu JSON: {"s":[{"type":"mcq","q":"...","o":["...","...","...","..."],"a":0,"e":"...","oe":["...","...","...","..."],"t":"' +
    String(q.t || 'Genel').replace(/"/g, '') + '"}],"p":[]}\n\n' +
    `ÖRNEK SORU: ${q.q}\nDOĞRU CEVAP: ${q.o[q.a]}\n` +
    (q.e ? `AÇIKLAMA: ${q.e}\n` : '') +
    noteCtx;

  const res = await sample.json(prompt, {
    cache: false,
    signal: opts.signal,
    timeoutMs: 45000,
    schema: DECK_RESPONSE_SCHEMA,
    repair: true,
    retries: 2
  });
  const tidied = tidy(res, { maxTopics: 4, maxPairs: 2 });
  const fresh = tidied.s[0];
  if (!fresh) throw { code: 'empty', message: 'Benzer soru üretilemedi.' };
  if (q.diff && !fresh.diff) fresh.diff = q.diff;
  if (q.src && !fresh.src) fresh.src = q.src;
  if (q.b) fresh.b = q.b;
  if (!Array.isArray(S.qs)) S.qs = [];
  if (!S.qs.some((x) => validQuestion(x) && qid(x) === qid(fresh))) {
    S.qs.unshift(fresh);
    await saveActiveDeck();
  }
  return fresh;
}
