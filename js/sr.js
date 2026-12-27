// Dedicated Spaced Repetition (Leitner), topic mastery, retention estimator,
// weak-spot detection, and concept seen-state tracking.

import { S, day, hash, qid, validQuestion, estimateRetention as _estimateRetention } from './state.js';
import { kvGet, kvSet, saveMistakes, saveSRAndStats, saveConfusions } from './db.js';

export const SR_INTERVAL_DAYS = [1, 3, 7, 14, 30];
export const STATES = [
  ['#5b6475', '', 'henüz görülmedi'],
  ['#24784a', '✓', 'çalışıldı'],
  ['#c92a3e', '!', 'zorlanıldı']
];

export const estimateRetention = _estimateRetention;

export function dueList(now = Date.now()) {
  return S.sr.filter((x) => x && validQuestion(x.s) && Number.isFinite(x.due) && x.due <= now);
}

export function validStats() {
  return S.stats.filter(
    (r) =>
      Array.isArray(r) &&
      typeof r[0] === 'string' &&
      Number.isFinite(r[1]) &&
      r[1] >= 0 &&
      Number.isFinite(r[2]) &&
      r[2] > 0
  );
}

export function track(s, ok) {
  if (!validQuestion(s) || S.asked.has(qid(s))) return;
  S.asked.add(qid(s));
  const topic = s.t || 'Genel';
  let row = S.stats.find((r) => Array.isArray(r) && r[0] === topic && (r[3] || '') === (s.b || ''));
  if (!row) S.stats.push((row = s.b ? [topic, 0, 0, s.b] : [topic, 0, 0]));
  if (ok) row[1]++;
  row[2]++;
  let x = S.sr.find((y) => y && validQuestion(y.s) && qid(y.s) === qid(s));
  if (!x) S.sr.unshift((x = { s, box: 0, due: 0 }));
  if (!ok) {
    x.box = 0;
    x.due = 0;
  } else if (x.due <= Date.now()) {
    x.due = day(SR_INTERVAL_DAYS[Math.min(x.box, SR_INTERVAL_DAYS.length - 1)]);
    x.box++;
  }
  S.sr = S.sr.slice(0, 300);
  saveSRAndStats();
}

export function remember(s) {
  if (validQuestion(s) && !S.mistakes.some((x) => validQuestion(x) && qid(x) === qid(s))) {
    S.mistakes = [s, ...S.mistakes].slice(0, 50);
    saveMistakes();
  }
}

export function forget(s) {
  if (!validQuestion(s)) return;
  S.mistakes = S.mistakes.filter((x) => validQuestion(x) && qid(x) !== qid(s));
  saveMistakes();
}

export function weakSpot() {
  const bad = S.mistakes.filter(validQuestion);
  if (!bad.length) return null;
  const group = (s) => (s.b || '') + '|' + (s.t || 'Genel');
  const statsRows = validStats();
  const rate = (s) => {
    const r = statsRows.find((row) => row[0] === (s.t || 'Genel') && (row[3] || '') === (s.b || ''));
    return r ? r[1] / r[2] : 0;
  };
  const count = (s) => bad.filter((x) => group(x) === group(s)).length;
  const top = [...bad].sort((a, b) => rate(a) - rate(b) || count(b) - count(a))[0];
  const pool = new Map();
  [...bad, ...S.sr.map((x) => x?.s), ...(S.qs || [])].forEach((s) => {
    if (validQuestion(s) && group(s) === group(top) && !pool.has(qid(s))) pool.set(qid(s), s);
  });
  const list = [...pool.values()].slice(0, 5);
  const topic = top.t || 'Genel';
  if (!list.length) return null;
  return { topic, list, label: 'Mini odak turu: ' + topic + ' (' + list.length + ' soru)' };
}

export function getForgottenItems(threshold = 0.5, now = Date.now()) {
  return S.sr.filter((it) => it && validQuestion(it.s) && estimateRetention(it, now) < threshold);
}

export function getTopicMastery() {
  return [...validStats()]
    .map(([topic, ok, n, base]) => ({
      topic,
      ok,
      n,
      base: base || '',
      ratio: Math.min(1, Math.max(0, ok / n))
    }))
    .sort((a, b) => a.ratio - b.ratio);
}

// Concept seen-state cache (per active note chunk)
let seenCache = {};

export function getSeenCache() {
  return seenCache;
}

export function resetSeenCache() {
  seenCache = {};
}

export async function loadSeenMap() {
  if (!S.cur) {
    seenCache = {};
    return seenCache;
  }
  const x = await kvGet('seen:' + hash(S.cur), {});
  seenCache = x && typeof x === 'object' && !Array.isArray(x) ? { ...x } : {};
  return seenCache;
}

export function markSeen(term, v) {
  if (!S.cur) return;
  seenCache[term] = v;
  kvSet('seen:' + hash(S.cur), seenCache);
}

// === Per-Option Explanation Preference ===
const AUTO_OE_KEY = 'auto_expand_oe';

export function getAutoExpandOE() {
  try { return localStorage.getItem(AUTO_OE_KEY) === '1'; } catch { return false; }
}

export function setAutoExpandOE(on) {
  try { localStorage.setItem(AUTO_OE_KEY, on ? '1' : '0'); } catch {}
  return Boolean(on);
}

// === Confusion & Distractor Tracking (for Kör Nokta Avcısı & Zayıf Halka Paketi) ===
export function recordConfusion(termA, termB, topic = '') {
  const a = String(termA || '').trim().slice(0, 80);
  const b = String(termB || '').trim().slice(0, 80);
  const t = String(topic || '').trim().slice(0, 40);
  if (!a || !b) return;
  const la = a.toLocaleLowerCase('tr');
  const lb = b.toLocaleLowerCase('tr');
  if (la === lb) return;
  const [first, second] = la < lb ? [a, b] : [b, a];
  const key = first.toLocaleLowerCase('tr') + '||' + second.toLocaleLowerCase('tr');
  const list = Array.isArray(S.confusions) ? [...S.confusions] : [];
  const existing = list.find((c) => c.a.toLocaleLowerCase('tr') + '||' + c.b.toLocaleLowerCase('tr') === key);
  if (existing) {
    existing.count = (existing.count || 0) + 1;
    existing.wrongCount = (existing.wrongCount || 0) + 1;
    existing.right = a;
    existing.wrong = b;
    if (t) existing.topic = t;
    existing.ts = Date.now();
  } else {
    list.push({
      a: first,
      b: second,
      right: a,
      wrong: b,
      topic: t,
      count: 1,
      wrongCount: 1,
      ts: Date.now()
    });
  }
  list.sort((x, y) => (y.count || 0) - (x.count || 0) || (y.ts || 0) - (x.ts || 0));
  saveConfusions(list.slice(0, 40));
}

export function getTopConfusions(limit = 6) {
  return [...(Array.isArray(S.confusions) ? S.confusions : [])]
    .sort((x, y) => (y.count || 0) - (x.count || 0) || (y.ts || 0) - (x.ts || 0))
    .slice(0, Math.max(1, limit));
}

export function getTopDistractors(limit = 5) {
  return [...(Array.isArray(S.confusions) ? S.confusions : [])]
    .filter((c) => c && (c.wrong || c.b))
    .sort((x, y) => (y.wrongCount || y.count || 0) - (x.wrongCount || x.count || 0) || (y.ts || 0) - (x.ts || 0))
    .slice(0, Math.max(1, limit))
    .map((c) => ({
      distractor: String(c.wrong || c.b || ''),
      right: String(c.right || c.a || ''),
      topic: String(c.topic || ''),
      count: Math.max(1, Math.round(Number(c.wrongCount || c.count) || 1))
    }));
}
