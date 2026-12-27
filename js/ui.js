// UI v2:
// - Library v2 (search, tags, pin/unpin, word count & reading time, JSON/MD/CSV export)
// - Topic Mastery Dashboard (SVG heatmap/bars, session accuracy trend chart, retention, alerts)
// - Study Sprint / Pomodoro HUD Timer (independent of game view resets)
// - Backup v2 UI (integrity preview + Merge vs Overwrite)
// - Diagnostics Panel (storage backend & estimate, SW/cache version, proxy/key status, v1 migrate)

import { S, $, say, el, resetView, validQuestion } from './state.js';
import {
  getBackend, getStorageEstimate, loadFolderState, updateNote, deleteNote, listNotes,
  migrateFromV1, kvSet, currentStreak,
  exportBackupV2, inspectBackup, applyBackup,
  formatDeckJSON, formatDeckMarkdown, formatDeckCSV, triggerDownload
} from './db.js';
import { GMODELS, GKEY_STORAGE, GMODEL_STORAGE, setKeyMem, resetAI, getGeminiKey, getGeminiModel, getKeySource, checkLocalProxy, isLocalHost, getSample, describeErr } from './ai.js';
import { dueList, validStats, estimateRetention, getForgottenItems, resetSeenCache } from './sr.js';
import { round, menu } from './games.js';
import { playSound } from './audio.js';

export const SW_CACHE_VERSION = 'ders-avi-v10';

// === Library v2 ===
export function showLib() {
  const box = $('lib');
  if (!box) return;
  box.textContent = '';

  const topStats = document.createElement('div');
  topStats.className = 'note-meta';
  if (currentStreak()) el('span', '🔥 Günlük seri: ' + currentStreak() + ' gün', 'pill active', topStats);
  if (S.xp > 0) el('span', 'Seviye ' + (1 + Math.floor(S.xp / 500)) + ' · ' + S.xp + ' XP', 'pill', topStats);
  if (topStats.childElementCount) box.append(topStats);

  const actions = document.createElement('div');
  actions.className = 'row';
  const addBtn = (text, cls, go) => {
    const b = document.createElement('button');
    b.textContent = text;
    b.className = cls;
    b.type = 'button';
    b.onclick = go;
    actions.append(b);
  };
  const due = dueList();
  if (due.length) addBtn('Bugünkü tekrar: ' + due.length, 'main', () => round(due.map((x) => x.s), 4, 1, 'Tekrar', 'golem'));
  if (S.weakPack?.length) addBtn('Zayıf Halka: ' + S.weakPack.length, 'main', () => round(S.weakPack, 4, 1.5, 'Zayıf Halka', 'golem'));
  if (validStats().length || S.sessions.length) {
    addBtn('Ustalık Paneli', 'main', () => { $('start').hidden = true; $('game').hidden = false; dashboard(); });
  }
  if (actions.childElementCount) box.append(actions);

  if (!S.lib.length) return;

  const h = document.createElement('h2');
  h.textContent = 'Kayıtlı notların (' + S.lib.length + ')';
  box.append(h);

  // Search bar
  const search = document.createElement('input');
  search.type = 'search';
  search.placeholder = 'Notlarda ara…';
  search.setAttribute('aria-label', 'Notlarda ara');
  search.value = S.libQuery || '';
  search.style.width = '100%';
  search.oninput = () => {
    S.libQuery = search.value;
    renderNoteList(listWrap);
  };
  box.append(search);

  // Tag filter pills
  const allTags = [...new Set(S.lib.flatMap((n) => Array.isArray(n.tags) ? n.tags : []))];
  if (allTags.length) {
    const tagBar = document.createElement('div');
    tagBar.className = 'tag-bar';
    const mkPill = (label, val) => {
      const b = document.createElement('button');
      b.type = 'button';
      b.className = 'pill' + (S.libTag === val ? ' active' : '');
      b.textContent = label;
      b.onclick = () => { S.libTag = val; showLib(); };
      tagBar.append(b);
    };
    mkPill('Tümü', '');
    allTags.forEach((t) => mkPill('#' + t, t));
    box.append(tagBar);
  }

  const listWrap = document.createElement('div');
  box.append(listWrap);
  renderNoteList(listWrap);

  // Export deck / mistakes bar
  if (S.qs?.length || S.mistakes?.length) {
    const expRow = document.createElement('div');
    expRow.className = 'row';
    const mkExp = (label, fn) => {
      const b = document.createElement('button');
      b.type = 'button';
      b.className = 'small';
      b.textContent = label;
      b.onclick = fn;
      expRow.append(b);
    };
    const safeName = (S.folder || 'genel').toLowerCase().replace(/[^a-z0-9]+/g, '-');
    if (S.qs?.length) {
      mkExp('Deste: JSON', () => triggerDownload(`ders-avi-${safeName}.json`, formatDeckJSON(S.folder || 'Genel', S.qs, S.pairs), 'application/json'));
      mkExp('Deste: MD', () => triggerDownload(`ders-avi-${safeName}.md`, formatDeckMarkdown(S.folder || 'Genel', S.qs, S.pairs), 'text/markdown;charset=utf-8'));
      mkExp('Deste: CSV', () => triggerDownload(`ders-avi-${safeName}.csv`, formatDeckCSV(S.qs), 'text/csv;charset=utf-8'));
    }
    if (S.mistakes?.length) {
      mkExp('Yanlışlar: CSV', () => triggerDownload(`ders-avi-${safeName}-yanlislar.csv`, formatDeckCSV(S.mistakes), 'text/csv;charset=utf-8'));
    }
    box.append(expRow);
  }
}

function renderNoteList(container) {
  container.textContent = '';
  const q = (S.libQuery || '').trim().toLocaleLowerCase('tr');
  const tag = S.libTag || '';
  const filtered = S.lib.filter((n) => {
    if (tag && !(Array.isArray(n.tags) && n.tags.includes(tag))) return false;
    if (q) {
      const hay = (n.title + ' ' + n.text + ' ' + (n.tags || []).join(' ')).toLocaleLowerCase('tr');
      if (!hay.includes(q)) return false;
    }
    return true;
  });

  if (!filtered.length) {
    const empty = document.createElement('p');
    empty.className = 'hint';
    empty.textContent = 'Filtreye uygun not bulunamadı.';
    container.append(empty);
    return;
  }

  filtered.forEach((n) => {
    const card = document.createElement('div');
    card.className = 'note-card' + (n.pinned ? ' pinned' : '');
    const open = document.createElement('button');
    open.className = 'note-title';
    open.type = 'button';
    open.textContent = (n.pinned ? '📌 ' : '') + (n.title || 'Not') + '…';
    open.onclick = () => {
      $('text').value = n.text;
      $('text').dispatchEvent(new Event('input'));
      say('Not yüklendi. Oyunları hazırlayabilirsin.');
      $('go').scrollIntoView({ block: 'center', behavior: 'smooth' });
    };

    const meta = document.createElement('div');
    meta.className = 'note-meta';
    el('span', (n.words || 0) + ' kelime', 'pill', meta);
    el('span', '~' + (n.readMin || 1) + ' dk okuma', 'pill', meta);
    if (n.pinned) el('span', 'Sabitlendi', 'pill pin', meta);
    (n.tags || []).forEach((t) => el('span', '#' + t, 'pill', meta));

    const btns = document.createElement('div');
    btns.className = 'row';
    const pin = document.createElement('button');
    pin.type = 'button';
    pin.className = 'small';
    pin.textContent = n.pinned ? 'Sabitlemeyi kaldır' : 'Sabitle';
    pin.onclick = async () => {
      await updateNote(n.id, { pinned: !n.pinned });
      S.lib = await listNotes(S.folder);
      showLib();
    };

    const tagBtn = document.createElement('button');
    tagBtn.type = 'button';
    tagBtn.className = 'small';
    tagBtn.textContent = 'Etiketle';
    tagBtn.onclick = async () => {
      const val = prompt('Etiketler (virgülle ayır):', (n.tags || []).join(', '));
      if (val === null) return;
      await updateNote(n.id, { tags: val });
      S.lib = await listNotes(S.folder);
      showLib();
    };

    const del = document.createElement('button');
    del.type = 'button';
    del.className = 'small';
    del.textContent = 'Sil';
    del.onclick = async () => {
      if (!del.dataset.sure) { del.dataset.sure = '1'; del.textContent = 'Tekrar dokun'; return; }
      await deleteNote(n.id, S.folder);
      S.lib = await listNotes(S.folder);
      showLib();
    };

    btns.append(pin, tagBtn, del);
    card.append(open, meta, btns);
    container.append(card);
  });
}

// === Folders ===
export async function openFolder(name) {
  resetView();
  resetAI();
  resetSeenCache();
  S.qs = [];
  S.pairs = [];
  S.part = 0;
  S.parts = 1;
  S.cur = '';
  S.key = '';
  S.full = '';
  S.shown = null;
  S.focusName = '';
  S.lastOpen = '';
  S.asked = new Set();
  S.libQuery = '';
  S.libTag = '';
  await loadFolderState(name);
  $('game').hidden = true;
  $('start').hidden = false;
  $('text').value = '';
  $('text').dispatchEvent(new Event('input'));
  say('');
  showLib();
  showFolders();
}

export function showFolders() {
  const box = $('folders');
  if (!box) return;
  box.textContent = '';
  const label = document.createElement('label');
  const select = document.createElement('select');
  ['', ...(S.folders || [])].forEach((n) => select.add(new Option(n || 'Genel', n, false, n === S.folder)));
  select.onchange = () => openFolder(select.value);
  label.append('Ders: ', select);

  const input = document.createElement('input');
  input.placeholder = 'Yeni ders adı';
  input.maxLength = 30;
  input.setAttribute('aria-label', input.placeholder);

  const add = document.createElement('button');
  add.textContent = 'Ders ekle';
  add.className = 'main';
  add.type = 'button';
  add.onclick = async () => {
    const name = input.value.trim();
    if (!name) return;
    if (name === 'Genel') return openFolder('');
    if (!S.folders.includes(name)) {
      S.folders = [...S.folders, name];
      await kvSet('folders', S.folders);
    }
    openFolder(name);
  };
  box.append(label, document.createElement('br'), input, add);
}

// === Topic Mastery Dashboard (SVG heatmap/bars, trend chart, retention, alerts) ===
export function dashboard() {
  resetView();
  $('game').hidden = false;
  $('start').hidden = true;
  $('game').textContent = '';
  el('h2', 'Konu Ustalık Paneli');

  const rows = validStats();
  const srItems = S.sr.filter((x) => x && validQuestion(x.s));
  const avgRetention = srItems.length
    ? Math.round((100 * srItems.reduce((sum, it) => sum + estimateRetention(it), 0)) / srItems.length)
    : 0;
  const dueCount = dueList().length;
  const forgotten = getForgottenItems(0.5);

  const grid = el('div', '', 'stat-grid');
  [
    [String(srItems.length), 'Takip edilen soru'],
    [avgRetention ? '%' + avgRetention : '-', 'Tahmini hatırlama'],
    [String(dueCount), 'Bugün tekrar'],
    [String(S.sessions.length), 'Oturum']
  ].forEach(([val, lbl]) => {
    const b = el('div', '', 'stat-box', grid);
    el('strong', val, '', b);
    el('span', lbl, 'hint', b);
  });

  if (forgotten.length) {
    const alertBox = el('div', '', 'telegraph');
    alertBox.textContent = `⚠️ Unutulma riski yüksek ${forgotten.length} kavram/soru var.`;
    const btn = el('button', 'Hemen tekrar et', 'main');
    btn.onclick = () => round(forgotten.map((x) => x.s), 4, 1, 'Hatırlatma', 'golem');
  }

  // SVG Heatmap by topic
  el('h3', 'Konu ısı haritası');
  if (!rows.length) {
    el('p', 'Henüz konu verisi yok. Bir tur veya sınav çözerek başla.', 'hint');
  } else {
    const heat = el('div', '', 'heat-row');
    [...rows].sort((a, b) => a[1] / a[2] - b[1] / b[2]).forEach(([topic, ok, n]) => {
      const ratio = Math.min(1, Math.max(0, ok / n));
      const hue = Math.round(ratio * 130);
      const cell = el('div', '', 'heat-cell', heat);
      cell.style.background = `hsl(${hue} 60% 34%)`;
      cell.textContent = `${topic}\n%${Math.round(ratio * 100)} (${ok}/${n})`;
      cell.style.whiteSpace = 'pre-line';
    });
  }

  // Session Accuracy Trend SVG
  el('h3', 'Oturum isabet trendi');
  if (S.sessions.length < 2) {
    el('p', 'Trend grafiği için en az 2 oturum tamamla.', 'hint');
  } else {
    const make = (tag, attrs, parent, text) => {
      const n = document.createElementNS('http://www.w3.org/2000/svg', tag);
      for (const k in attrs) n.setAttribute(k, attrs[k]);
      if (text) n.textContent = text;
      parent.append(n);
      return n;
    };
    const recent = S.sessions.slice(-14);
    const W = 360;
    const H = 130;
    const pad = 22;
    const svg = make('svg', { viewBox: `0 0 ${W} ${H}`, class: 'chart', role: 'img', 'aria-label': 'Oturum isabet trend grafiği' }, $('game'));
    make('rect', { x: 0, y: 0, width: W, height: H, rx: 10, fill: 'var(--card)', stroke: 'var(--ink)', 'stroke-width': 1.5 }, svg);
    [0, 50, 100].forEach((pct) => {
      const y = H - pad - ((H - 2 * pad) * pct) / 100;
      make('line', { x1: pad, y1: y, x2: W - pad, y2: y, stroke: 'var(--rule)', 'stroke-width': 1 }, svg);
      make('text', { x: 4, y: y + 4, 'font-size': 9, fill: 'currentColor' }, svg, pct + '%');
    });
    const pts = recent.map((s, i) => {
      const x = pad + (i * (W - 2 * pad)) / Math.max(1, recent.length - 1);
      const ratio = Math.min(1, Math.max(0, s.ok / Math.max(1, s.total)));
      const y = H - pad - (H - 2 * pad) * ratio;
      return [x, y, Math.round(ratio * 100)];
    });
    make('polyline', { fill: 'none', stroke: 'var(--ok)', 'stroke-width': 3, points: pts.map((p) => p[0] + ',' + p[1]).join(' ') }, svg);
    pts.forEach(([x, y, pct]) => {
      const c = make('circle', { cx: x, cy: y, r: 4, fill: pct >= 70 ? 'var(--ok)' : 'var(--bad)' }, svg);
      make('title', {}, c, '%' + pct);
    });
  }

  el('button', 'Geri', 'main').onclick = () => {
    if (S.qs?.length) menu();
    else { $('game').hidden = true; $('start').hidden = false; showLib(); }
  };
}

// === Study Sprint / Pomodoro HUD (independent of game view reset) ===
export function initSprintTimer() {
  const pill = $('sprint-pill');
  const cfg = $('sprint-cfg');
  if (!pill) return;
  let running = false;
  let isBreak = false;
  let workMin = 25;
  let breakMin = 5;
  let leftSec = workMin * 60;
  let iv = 0;

  const fmt = (s) => String(Math.floor(s / 60)).padStart(2, '0') + ':' + String(s % 60).padStart(2, '0');
  const paint = () => {
    pill.className = 'sprint-pill ' + (running ? (isBreak ? 'break' : 'work') : '');
    const lbl = $('sprint-time');
    if (lbl) lbl.textContent = (isBreak ? 'Mola ' : '') + fmt(Math.max(0, leftSec));
    const toggle = $('sprint-toggle');
    if (toggle) toggle.textContent = running ? '⏸' : '▶';
  };
  const stop = () => { clearInterval(iv); iv = 0; running = false; paint(); };
  const start = () => {
    if (running) return;
    running = true;
    paint();
    iv = setInterval(() => {
      leftSec--;
      if (leftSec <= 0) {
        playSound('levelUp');
        isBreak = !isBreak;
        leftSec = (isBreak ? breakMin : workMin) * 60;
        const status = $('msg');
        if (status && !$('start').hidden) status.textContent = isBreak ? 'Sprint bitti! Mola zamanı.' : 'Mola bitti! Yeni sprint başladı.';
      }
      paint();
    }, 1000);
  };

  $('sprint-toggle').onclick = () => (running ? stop() : start());
  $('sprint-reset').onclick = () => { stop(); isBreak = false; leftSec = workMin * 60; paint(); };
  $('sprint-open').onclick = () => { cfg.hidden = !cfg.hidden; };
  $('sprint-apply').onclick = () => {
    const w = Math.max(1, Math.min(120, Number($('sp-work').value) || 25));
    const b = Math.max(1, Math.min(60, Number($('sp-break').value) || 5));
    workMin = w;
    breakMin = b;
    stop();
    isBreak = false;
    leftSec = workMin * 60;
    cfg.hidden = true;
    paint();
  };
  pill.querySelectorAll?.('[data-preset]').forEach(() => {});
  cfg.querySelectorAll('[data-preset]').forEach((btn) => {
    btn.onclick = () => {
      const [w, b] = btn.dataset.preset.split('/').map(Number);
      $('sp-work').value = w;
      $('sp-break').value = b;
      $('sprint-apply').click();
    };
  });
  paint();
}

// === AI Panel & Diagnostics ===
export function initAIPanel() {
  if (!$('gkey')) return;
  const gtell = (t) => { if ($('gmsg')) $('gmsg').textContent = t; };
  try { const m = localStorage.getItem(GMODEL_STORAGE); if (m && GMODELS.includes(m)) $('gmodel').value = m; } catch {}
  let lsKey = '';
  let ssKey = '';
  try { lsKey = (localStorage.getItem(GKEY_STORAGE) || '').trim(); } catch {}
  try { ssKey = (sessionStorage.getItem(GKEY_STORAGE) || '').trim(); } catch {}
  if (lsKey) { $('gremember').checked = true; $('gkey').value = lsKey; gtell('Gemini API anahtarı bu tarayıcıda kayıtlı.'); }
  else if (ssKey) { $('gremember').checked = false; $('gkey').value = ssKey; gtell('Gemini API anahtarı yalnızca bu oturum için aktif.'); }
  else if (typeof window.claude?.use === 'function') gtell('Claude ortamı algılandı (Gemini anahtarı gerekmiyor).');
  else gtell('Anahtar kayıtlı değil.');

  $('gsave').onclick = () => {
    const val = $('gkey').value.trim();
    if (!val) return gtell('Lütfen önce bir Gemini API anahtarı yapıştır.');
    setKeyMem(val);
    try { localStorage.setItem(GMODEL_STORAGE, getGeminiModel()); } catch {}
    if ($('gremember').checked) {
      try { sessionStorage.removeItem(GKEY_STORAGE); } catch {}
      try { localStorage.setItem(GKEY_STORAGE, val); gtell('Anahtar bu tarayıcıda kaydedildi.'); }
      catch { gtell('Anahtar yalnızca bu sayfa açıkken geçerli.'); }
    } else {
      try { localStorage.removeItem(GKEY_STORAGE); } catch {}
      try { sessionStorage.setItem(GKEY_STORAGE, val); gtell('Anahtar yalnızca bu oturum için kaydedildi.'); }
      catch { gtell('Anahtar yalnızca bu sayfa açıkken geçerli.'); }
    }
    resetAI();
    refreshDiagnostics();
  };
  $('gtest').onclick = async () => {
    const btn = $('gtest');
    btn.disabled = true;
    resetAI();
    gtell('Bağlantı test ediliyor…');
    try {
      const s = await getSample();
      if (!s) { gtell('Önce Gemini API anahtarını gir.'); return; }
      await s('Sadece OK yaz.', { timeoutMs: 30000, retries: 1 });
      gtell('Bağlantı başarılı! (' + getGeminiModel() + ')');
      playSound('hit');
    } catch (e) {
      const detail = describeErr(e);
      gtell(e?.code === 'aborted' ? 'Test iptal edildi.' : 'Test başarısız' + (detail ? ': ' + detail : '.'));
    } finally {
      btn.disabled = false;
      refreshDiagnostics();
    }
  };
  $('gclear').onclick = () => {
    setKeyMem('');
    try { localStorage.removeItem(GKEY_STORAGE); } catch {}
    try { sessionStorage.removeItem(GKEY_STORAGE); } catch {}
    $('gkey').value = '';
    resetAI();
    gtell('Gemini API anahtarı silindi.');
    refreshDiagnostics();
  };
  $('gmodel').onchange = () => {
    try { localStorage.setItem(GMODEL_STORAGE, getGeminiModel()); } catch {}
    resetAI();
    refreshDiagnostics();
  };
  $('gkey').oninput = () => { resetAI(); };
  if (isLocalHost()) {
    checkLocalProxy().then((p) => {
      if (p?.active && !getGeminiKey()) {
        gtell(p.hasEnvKey ? 'Yerel PC modu aktif (.env anahtarı hazır).' : 'Yerel PC modu aktif — anahtarını buraya yapıştırıp kaydet (CORS olmadan çalışır).');
      }
      refreshDiagnostics();
    });
  }
}

export async function refreshDiagnostics() {
  const grid = $('diag-grid');
  if (!grid) return;
  const est = await getStorageEstimate();
  const usageStr = est ? `${(est.usage / 1024).toFixed(1)} KB / ${(est.quota / (1024 * 1024)).toFixed(0)} MB` : 'Ölçülemedi';
  const proxyInfo = isLocalHost() ? (await checkLocalProxy())?.active ? 'Aktif (127.0.0.1)' : 'Kapalı' : 'Statik barındırma';
  const srcMap = { claude: 'Claude ortamı', localStorage: 'Tarayıcı (kayıtlı)', sessionStorage: 'Oturum', memory: 'Bellek', env: '.env (sunucu)', none: 'Yok' };
  let cacheKeys = SW_CACHE_VERSION;
  try { if (typeof caches !== 'undefined') cacheKeys = (await caches.keys()).join(', ') || SW_CACHE_VERSION; } catch {}

  grid.textContent = '';
  [
    ['Depolama', getBackend()],
    ['Kullanım', usageStr],
    ['Önbellek', cacheKeys],
    ['Yerel Proxy', proxyInfo],
    ['Anahtar Kaynağı', srcMap[getKeySource()] || 'Yok'],
    ['Aktif Model', getGeminiModel()]
  ].forEach(([lbl, val]) => {
    const it = el('div', '', 'diag-item', grid);
    el('div', lbl, 'hint', it);
    el('strong', val, '', it);
  });
}

export function initDiagnostics() {
  $('diag-refresh').onclick = refreshDiagnostics;
  $('diag-migrate').onclick = async () => {
    const n = await migrateFromV1(true);
    await loadFolderState(S.folder);
    showLib();
    showFolders();
    $('dmsg').textContent = n ? `${n} eski (v1) kayıt aktarıldı.` : 'Aktarılacak yeni v1 kayıt bulunamadı.';
    refreshDiagnostics();
  };
  $('diag-box').ontoggle = () => { if ($('diag-box').open) refreshDiagnostics(); };
}

// === Backup v2 UI ===
export function initBackupUI() {
  const tell = (t) => { if ($('bmsg')) $('bmsg').textContent = t; };
  const preview = $('bpreview');
  let lastInspected = null;

  const updatePreview = () => {
    if (!preview) return;
    const raw = $('data').value.trim();
    if (!raw) { preview.hidden = true; lastInspected = null; return; }
    const res = inspectBackup(raw);
    lastInspected = res;
    preview.hidden = false;
    preview.textContent = res.ok ? '✅ ' + res.summary : '⚠️ ' + res.error;
  };

  $('data').oninput = () => {
    delete $('import').dataset.sure;
    $('import').textContent = 'Geri yükle';
    updatePreview();
  };
  $('export').onclick = async () => {
    const obj = await exportBackupV2();
    const json = JSON.stringify(obj);
    $('data').value = json;
    updatePreview();
    try { await navigator.clipboard.writeText(json); tell('v2 yedek panoya kopyalandı (API anahtarı dahil edilmedi).'); }
    catch { $('data').select(); tell('v2 yedek seçildi, kopyalayıp sakla.'); }
  };
  $('export-dl').onclick = async () => {
    const obj = await exportBackupV2();
    triggerDownload('ders-avi-yedek-v2.json', JSON.stringify(obj, null, 2), 'application/json');
    tell('v2 yedek JSON dosyası indirildi.');
  };
  $('import').onclick = async () => {
    const b = $('import');
    updatePreview();
    if (!lastInspected?.ok) return tell(lastInspected?.error || 'Geçerli bir Ders Avı yedeği yapıştır.');
    const mode = document.querySelector('input[name=bmode]:checked')?.value || 'merge';
    if (!b.dataset.sure) {
      b.dataset.sure = '1';
      b.textContent = mode === 'overwrite' ? 'Mevcut veriler silinsin ve yüklensin' : 'Onayla: mevcut verilerle birleştir';
      return;
    }
    delete b.dataset.sure;
    b.textContent = 'Geri yükle';
    try {
      await applyBackup(lastInspected, mode);
      showLib();
      showFolders();
      refreshDiagnostics();
      tell(mode === 'overwrite' ? 'Yedek üzerine yazılarak geri yüklendi.' : 'Yedek mevcut verilerle birleştirildi.');
    } catch {
      tell('Geri yükleme başarısız oldu.');
    }
  };
}
