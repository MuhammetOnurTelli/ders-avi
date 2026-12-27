// UI v2:
// - Library v2 (search, tags, pin/unpin, word count & reading time, JSON/MD/CSV export)
// - Folders management
// - AI Settings Panel & Backup v2 UI (integrity preview + Merge vs Overwrite)
// (Dashboard, Sprint Timer & Diagnostics live in js/analytics.js)

import { S, $, say, el, resetView } from './state.js';
import {
  loadFolderState, updateNote, deleteNote, listNotes,
  kvSet, currentStreak, saveCourseMeta,
  exportBackupV2, inspectBackup, applyBackup,
  formatDeckJSON, formatDeckMarkdown, formatDeckCSV, triggerDownload
} from './db.js';
import { day } from './state.js';
import { GMODELS, GKEY_STORAGE, GMODEL_STORAGE, setKeyMem, resetAI, getGeminiKey, getGeminiModel, checkLocalProxy, isLocalHost, getSample, describeErr } from './ai.js';
import { dueList, resetSeenCache } from './sr.js';
import { round } from './games.js';
import { dashboard, refreshDiagnostics } from './analytics.js';
import { playSound } from './audio.js';
import { renderPlanner, exportShareDeckFile, printStudySheet } from './v3.js';

let courseEditOpen = false;
const COURSE_ICONS = ['📘', '💻', '🧪', '⚖️', '📐', '🩺', '🏛️', '🎨'];

// === Studio Side Deck Summary & Library v2 ===
export function renderStudioSide() {
  const deck = $('studio-deck');
  if (!deck) return;
  deck.textContent = '';

  const lvl = 1 + Math.floor((S.xp || 0) / 500);
  const xpMod = (S.xp || 0) % 500;
  const streak = currentStreak();
  const cMeta = S.courseMeta || { icon: '📘', accent: '', dailyGoal: 20 };

  const head = el('div', '', 'deck-head', deck);
  const titleWrap = el('div', '', 'row', head);
  titleWrap.style.margin = '0';
  el('h2', `${cMeta.icon} ${S.folder || 'Genel'}`, '', titleWrap);
  const editCourseBtn = el('button', '✎', 'small', titleWrap);
  editCourseBtn.type = 'button';
  editCourseBtn.setAttribute('aria-label', 'Ders simgesi ve günlük hedefi düzenle');
  editCourseBtn.onclick = () => { courseEditOpen = !courseEditOpen; renderStudioSide(); };
  if (streak) el('span', '🔥 ' + streak + ' gün', 'pill active', head);
  else el('span', 'Seviye ' + lvl, 'pill', head);

  if (courseEditOpen) {
    const cForm = el('div', '', 'bank-card', deck);
    const iRow = el('div', '', 'row', cForm);
    COURSE_ICONS.forEach((ic) => {
      const b = el('button', ic, 'small', iRow);
      b.type = 'button';
      b.setAttribute('aria-pressed', String(ic === cMeta.icon));
      b.onclick = async () => { await saveCourseMeta({ ...cMeta, icon: ic }); renderStudioSide(); };
    });
    const gRow = el('div', '', 'row', cForm);
    const gLbl = el('label', 'Günlük hedef (soru): ', 'hint', gRow);
    const gIn = document.createElement('input');
    gIn.type = 'number';
    gIn.min = '5';
    gIn.max = '100';
    gIn.value = String(cMeta.dailyGoal || 20);
    gIn.style.width = '70px';
    gLbl.append(gIn);
    const sv = el('button', 'Kaydet', 'main', gRow);
    sv.type = 'button';
    sv.onclick = async () => {
      await saveCourseMeta({ ...cMeta, dailyGoal: Number(gIn.value) || 20 });
      courseEditOpen = false;
      renderStudioSide();
    };
  }

  // Daily Goal Ring SVG + XP progress
  const todayStart = day(0);
  const todayDone = (S.sessions || []).filter((s) => (s.ts || 0) >= todayStart).reduce((sum, s) => sum + (Number(s.total) || 0), 0);
  const goal = Math.max(5, Number(cMeta.dailyGoal) || 20);
  const ratio = Math.min(1, todayDone / goal);
  const ringR = 20;
  const circ = 2 * Math.PI * ringR;
  const goalRow = el('div', '', 'goal-ring-row', deck);
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  svg.setAttribute('viewBox', '0 0 48 48');
  svg.setAttribute('class', 'goal-ring');
  svg.setAttribute('role', 'img');
  svg.setAttribute('aria-label', `Günlük hedef: ${todayDone}/${goal} soru`);
  const bgC = document.createElementNS('http://www.w3.org/2000/svg', 'circle');
  bgC.setAttribute('cx', '24'); bgC.setAttribute('cy', '24'); bgC.setAttribute('r', String(ringR));
  bgC.setAttribute('fill', 'none'); bgC.setAttribute('stroke', 'var(--border)'); bgC.setAttribute('stroke-width', '5');
  const fgC = document.createElementNS('http://www.w3.org/2000/svg', 'circle');
  fgC.setAttribute('cx', '24'); fgC.setAttribute('cy', '24'); fgC.setAttribute('r', String(ringR));
  fgC.setAttribute('fill', 'none'); fgC.setAttribute('stroke', ratio >= 1 ? 'var(--ok)' : 'var(--accent)');
  fgC.setAttribute('stroke-width', '5'); fgC.setAttribute('stroke-linecap', 'round');
  fgC.setAttribute('stroke-dasharray', String(circ));
  fgC.setAttribute('stroke-dashoffset', String(circ * (1 - ratio)));
  fgC.setAttribute('transform', 'rotate(-90 24 24)');
  svg.append(bgC, fgC);
  const ringTxt = document.createElement('div');
  el('strong', `Günlük hedef: ${todayDone}/${goal}`, '', ringTxt);
  el('div', `Seviye ${lvl} · ${xpMod} / 500 XP`, 'hint mono', ringTxt);
  goalRow.append(svg, ringTxt);

  const bar = el('div', '', 'xp-track', deck);
  const fill = document.createElement('i');
  fill.style.width = (xpMod / 5) + '%';
  bar.append(fill);

  const kpis = el('div', '', 'deck-kpis', deck);
  [
    [String(S.qs?.length || 0), 'Soru'],
    [String(S.pairs?.length || 0), 'Kavram'],
    [String(S.lib?.length || 0), 'Not']
  ].forEach(([v, l]) => {
    const k = el('div', '', 'deck-kpi', kpis);
    el('strong', v, '', k);
    el('span', l, '', k);
  });

  if (S.bankMeta && S.bankMeta.missingCount > 0) {
    const b = el('button', `⚡ Kapsamlı Havuzu Bitir (${S.bankMeta.completedCount}/${S.bankMeta.totalChunks} bölüm)`, 'due side-cta', deck);
    b.type = 'button';
    b.onclick = () => S.nav.resumeBank();
  }
  const due = dueList();
  if (due.length) {
    const b = el('button', 'Bugünkü tekrar (' + due.length + ' soru)', 'due side-cta', deck);
    b.type = 'button';
    b.onclick = () => round(due.map((x) => x.s), 4, 1, 'Tekrar', 'golem');
  }
  if (S.weakPack?.length) {
    const b = el('button', 'Zayıf Halka Paketi (' + S.weakPack.length + ')', 'weak-btn side-cta', deck);
    b.type = 'button';
    b.onclick = () => round(S.weakPack, 4, 1.5, 'Zayıf Halka', 'golem');
  }
  if (S.qs?.length) {
    const b = el('button', '🎮 Oyun Menüsünü Aç', 'main side-cta', deck);
    b.type = 'button';
    b.onclick = () => { $('start').hidden = true; $('game').hidden = false; S.nav.menu(); };
  }

  el('h3', 'Hızlı başlat', '', deck);
  const grid = el('div', '', 'mode-grid', deck);
  const addMode = (label, go) => {
    const b = el('button', label, '', grid);
    b.type = 'button';
    b.onclick = go;
  };
  addMode('📊 Ustalık Paneli', () => { $('start').hidden = true; $('game').hidden = false; dashboard(); });
  addMode('📚 Soru Bankası', () => S.nav.bankManager());
  addMode('🔀 Ders Karması', () => S.nav.courseMix());
  addMode('🏆 Başarımlar', () => S.nav.achievements());
  addMode('⚡ Son 24 Saat', () => S.nav.cram24h());
  addMode('🗣️ Feynman', () => S.nav.feynman());
  addMode('🎯 Kör Nokta', () => S.nav.blindSpot());
  addMode('📥 Deste Yükle', () => $('deck-import')?.click());

  if (S.qs?.length || S.mistakes?.length) {
    const expRow = el('div', '', 'row', deck);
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
      mkExp('Paylaş (.dersavi.json)', () => exportShareDeckFile());
      mkExp('Yazdır', () => printStudySheet('sheet'));
      mkExp('JSON', () => triggerDownload(`ders-avi-${safeName}.json`, formatDeckJSON(S.folder || 'Genel', S.qs, S.pairs), 'application/json'));
      mkExp('MD', () => triggerDownload(`ders-avi-${safeName}.md`, formatDeckMarkdown(S.folder || 'Genel', S.qs, S.pairs), 'text/markdown;charset=utf-8'));
      mkExp('CSV', () => triggerDownload(`ders-avi-${safeName}.csv`, formatDeckCSV(S.qs), 'text/csv;charset=utf-8'));
    }
    if (S.mistakes?.length) {
      mkExp('Yanlışlar CSV', () => triggerDownload(`ders-avi-${safeName}-yanlislar.csv`, formatDeckCSV(S.mistakes), 'text/csv;charset=utf-8'));
    }
  }
}

export function showLib() {
  const box = $('lib');
  if (!box) return;
  box.textContent = '';

  renderStudioSide();
  renderPlanner();

  const h = document.createElement('h2');
  h.textContent = S.lib.length ? 'Kayıtlı notların (' + S.lib.length + ')' : 'Kayıtlı notlar';
  box.append(h);

  if (!S.lib.length) {
    el('p', 'Henüz kayıtlı not yok. Yukarıdan PDF/TXT yükleyip soruları hazırladığında notların burada saklanır.', 'hint', box);
    return;
  }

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
  renderPlanner();
}

export function showFolders() {
  const topSel = $('top-folder');
  if (topSel) {
    topSel.textContent = '';
    ['', ...(S.folders || [])].forEach((n) => {
      const opt = document.createElement('option');
      opt.value = n;
      opt.textContent = n || 'Genel';
      opt.selected = n === S.folder;
      topSel.append(opt);
    });
    topSel.onchange = () => openFolder(topSel.value);
  }

  const box = $('folders');
  if (!box) return;
  box.textContent = '';

  const input = document.createElement('input');
  input.placeholder = 'Yeni ders adı';
  input.maxLength = 30;
  input.setAttribute('aria-label', input.placeholder);

  const add = document.createElement('button');
  add.textContent = '+ Ekle';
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
    input.value = '';
    openFolder(name);
  };
  box.append(input, add);
}

// === Settings Slide-Over Drawer ===
let settingsPrevFocus = null;

function syncAiDot() {
  const dot = $('ai-dot');
  if (!dot) return;
  const ready = Boolean(getGeminiKey() || typeof window.claude?.use === 'function');
  dot.classList.toggle('ok', ready);
  if (isLocalHost() && !ready) {
    checkLocalProxy().then((p) => {
      if (p?.active && p?.hasEnvKey) dot.classList.add('ok');
    });
  }
}

export function openSettingsDrawer(sectionId = '') {
  const dlg = $('settings-drawer');
  if (!dlg) return;
  settingsPrevFocus = document.activeElement;
  dlg.hidden = false;
  if (sectionId && $(sectionId) && 'open' in $(sectionId)) {
    $(sectionId).open = true;
  }
  refreshDiagnostics();
  syncAiDot();
  $('settings-close')?.focus();
}

export function closeSettingsDrawer() {
  const dlg = $('settings-drawer');
  if (!dlg || dlg.hidden) return;
  dlg.hidden = true;
  if (settingsPrevFocus?.focus) {
    try { settingsPrevFocus.focus(); } catch {}
  }
  settingsPrevFocus = null;
}

export function initSettingsDrawer() {
  const openBtn = $('settings-open');
  const closeBtn = $('settings-close');
  const dlg = $('settings-drawer');
  if (openBtn) openBtn.onclick = () => openSettingsDrawer('');
  if (closeBtn) closeBtn.onclick = closeSettingsDrawer;
  if (dlg) dlg.onclick = (e) => { if (e.target === dlg) closeSettingsDrawer(); };
  syncAiDot();
}

// === AI Panel ===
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
    syncAiDot();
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
    syncAiDot();
    refreshDiagnostics();
  };
  $('gmodel').onchange = () => {
    try { localStorage.setItem(GMODEL_STORAGE, getGeminiModel()); } catch {}
    resetAI();
    syncAiDot();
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
