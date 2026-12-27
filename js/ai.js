// Smarter Ingestion (layout-aware PDF + page range + optional canvas OCR),
// Gemini/Claude client with AbortController, exponential backoff,
// structured JSON schema enforcement + repair/salvage, and strict tidy() validation.

import { S, $, say, hash, validQuestion, beginAbort, endAbort, abortInFlight } from './state.js';
import { getSet, putSet, putChunks, saveNote, kvSet, listNotes } from './db.js';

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
const Q_TYPES = new Set(['mcq', 'tf', 'cloze', 'order']);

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

// === Note Splitting, Validation & Salvage ===
export function splitNote(t) {
  const out = [];
  let s = String(t || '');
  while (s.length > 12000) {
    let i = s.lastIndexOf('\n', 12000);
    if (i < 8000) i = s.lastIndexOf(' ', 12000);
    if (i < 8000) i = 12000;
    out.push(s.slice(0, i));
    s = s.slice(i).trim();
  }
  if (s.length < 600 && out.length) out[out.length - 1] += '\n' + s;
  else out.push(s);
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

export function tidy(data) {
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
      return {
        q,
        o,
        a,
        e,
        t,
        type: type === 'order' && (!items || items.length < 3) ? 'mcq' : type,
        ...(items && items.length >= 3 ? { items } : {})
      };
    })
    .filter((x) => {
      if (!validQuestion(x)) return false;
      const qk = x.q.toLocaleLowerCase('tr');
      if (seenQ.has(qk)) return false;
      seenQ.add(qk);
      return true;
    });

  // Cap distinct non-'Genel' topics at 4
  const counts = new Map();
  s.forEach((x) => { if (x.t !== 'Genel') counts.set(x.t, (counts.get(x.t) || 0) + 1); });
  if (counts.size > 4) {
    const keepTopics = new Set([...counts.entries()].sort((a, b) => b[1] - a[1]).slice(0, 4).map((e) => e[0]));
    s.forEach((x) => { if (x.t !== 'Genel' && !keepTopics.has(x.t)) x.t = 'Genel'; });
  }

  const seenT = new Set();
  const seenD = new Set();
  const p = list(data?.p)
    .filter((pair) => Array.isArray(pair) && pair.length >= 2)
    .map((pair) => [String(pair[0] ?? '').trim(), String(pair[1] ?? '').trim()])
    .filter(([t, d]) => {
      if (!t || !d) return false;
      const tk = t.toLocaleLowerCase('tr');
      const dk = d.toLocaleLowerCase('tr');
      if (seenT.has(tk) || seenD.has(dk)) return false;
      seenT.add(tk);
      seenD.add(dk);
      return true;
    })
    .slice(0, 12);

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

export async function extractPdfText(file, { pageRange = '', enableOcr = false, onStatus = () => {} } = {}) {
  if (typeof pdfjsLib === 'undefined') throw { code: 'pdf_missing' };
  const pdf = await pdfjsLib.getDocument({ data: await file.arrayBuffer() }).promise;
  let out = '';
  let cut = false;
  let ocrCount = 0;
  try {
    const pages = parsePageRange(pageRange, pdf.numPages);
    if (!pages.length) throw { code: 'empty_range' };
    let vision = null;
    for (let idx = 0; idx < pages.length && out.length < 300000; idx++) {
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

      if (pageText) out += (out ? '\n\n' : '') + pageText;
      if (out.length >= 300000 && idx < pages.length - 1) cut = true;
    }
  } finally {
    await pdf.destroy();
  }
  return { text: out, cut, ocrCount };
}

// === Load & Generate Question Deck ===
export async function loadDeck(target = S.part) {
  if (S.full.length < 200) { say('En az birkaç paragraf not ekle.'); return; }
  const chunks = splitNote(S.full);
  const all = S.full;
  const n = Math.min(target, chunks.length - 1);
  const note = chunks[n];
  const ac = beginAbort();
  $('go').disabled = true;
  $('folders').inert = $('lib').inert = $('text').disabled = $('file').disabled = true;
  say('Oyunlar hazırlanıyor…');
  $('msg').classList.add('wait');
  if (ac) {
    const cancelBtn = document.createElement('button');
    cancelBtn.className = 'small';
    cancelBtn.type = 'button';
    cancelBtn.textContent = 'İptal et';
    cancelBtn.onclick = () => { try { ac.abort(); } catch {} };
    $('msg').append(' ', cancelBtn);
  }

  try {
    const level = $('level').value;
    const base = hash(note);
    const id = level === 'orta' ? base : base + ':' + level;
    const saved = await getSet(id);
    let data = saved && Array.isArray(saved.s) && saved.s.length ? saved : null;
    let partial = false;
    const sample = await getSample();
    if (sample) S.ai = sample;
    if (!data && !sample) throw { code: 'unavailable' };

    const { note: savedNote } = await saveNote({ text: all, folder: S.folder });
    await putChunks(hash(all), chunks);
    await kvSet('last_note_id:' + S.folder, savedNote?.id || '');
    S.lib = await listNotes(S.folder);
    S.nav.showLib();

    const prompt =
      LEVELS[level] +
      'Aşağıdaki ders notundan, notun dilinde 10 soru ve 6 kavram-tanım çifti üret. ' +
      'Soru çeşitliliği kullan: 5 çoktan seçmeli ("type":"mcq", 4 seçenek), 2 doğru/yanlış ("type":"tf", "o":["Doğru","Yanlış"]), ' +
      '2 boşluk doldurma ("type":"cloze", soruda ___ boşluğu ve 4 seçenek) ve 1 sıralama ("type":"order", "items":["adım1","adım2","adım3"] doğru sırada, "o":["adım1 → adım2 → adım3", 3 karışık sıra]). ' +
      'Sadece nottaki bilgiyi kullan; kavramlar 1-3 kelime, tanımlar en çok 10 kelime olsun. ' +
      'Yalnızca şu JSON: {"s":[{"type":"mcq|tf|cloze|order","q":"soru","o":["seçenekler"],"a":0,"items":[],"e":"kısa açıklama","t":"konu başlığı, en çok 4 farklı başlık"}],"p":[["kavram","tanım"]]}\n\nNOT:\n' +
      note;

    if (!data) {
      try {
        data = await sample.json(prompt, {
          cache: false,
          signal: ac?.signal,
          timeoutMs: 75000,
          schema: DECK_RESPONSE_SCHEMA,
          repair: true
        });
      } catch (e) {
        if (!e?.text) throw e;
        data = salvage(e.text);
        partial = true;
        if (!tidy(data).s.length) throw e;
      }
    }

    const { s: good, p: found } = tidy(data);
    if (!good.length) throw { code: 'empty', message: 'Geçerli soru üretilemedi.' };

    S.parts = chunks.length;
    S.part = n;
    S.qs = good.map((x) => ({ ...x, b: base }));
    S.pairs = found;
    S.cur = note;
    S.key = id;
    if (!partial) await putSet(id, { s: good, p: found });
    S.shown = { full: S.full, part: S.part, parts: S.parts };

    $('start').hidden = true;
    $('game').hidden = false;
    say('');
    S.nav.menu();
    if (partial) {
      const m = document.createElement('p');
      m.setAttribute('role', 'status');
      m.textContent = 'Yanıt eksik geldi; ' + good.length + ' soru kurtarıldı.';
      $('game').prepend(m);
    }
  } catch (e) {
    if (S.shown) ({ full: S.full, part: S.part, parts: S.parts } = S.shown);
    if (e?.code === 'auth' || e?.code === 'referrer' || e?.code === 'unavailable') {
      if ($('ai-box')) $('ai-box').open = true;
      S.nav.openSettings?.('ai-box');
    }
    say(e?.code === 'aborted' ? 'Hazırlama iptal edildi.' : aiErrorMsg(e, 'Soru üretilemedi. Bağlantını ve yapay zekâ ayarını kontrol edip tekrar dene.'));
    if (e?.code !== 'unavailable' && e?.code !== 'auth' && e?.code !== 'referrer') {
      const retry = document.createElement('button');
      retry.className = 'small';
      retry.type = 'button';
      retry.textContent = 'Tekrar dene';
      retry.onclick = () => loadDeck(n);
      $('msg').append(' ', retry);
    }
    if (S.qs?.length) {
      const b = document.createElement('button');
      b.className = 'small';
      b.type = 'button';
      b.textContent = 'Önceki sorulara dön';
      b.onclick = () => { say(''); $('start').hidden = true; $('game').hidden = false; S.nav.menu(); };
      $('msg').append(' ', b);
    }
  } finally {
    endAbort(ac);
    $('msg').classList.remove('wait');
    $('go').disabled = false;
    $('folders').inert = $('lib').inert = $('text').disabled = $('file').disabled = false;
  }
}
