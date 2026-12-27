// UI v2:
// - Library v2 (search, tags, pin/unpin, word count & reading time, JSON/MD/CSV export)
// - Folders management
// - AI Settings Panel & Backup v2 UI (integrity preview + Merge vs Overwrite)
// (Dashboard, Sprint Timer & Diagnostics live in js/analytics.js)

import { S, $, say, el, resetView } from './state.js';
import {
  loadFolderState, updateNote, renameDocument, moveDocumentToCourse, deleteNote, listNotes,
  kvSet, currentStreak, saveCourseMeta, getStorageEstimate, formatBytes,
  exportBackupV2, inspectBackup, applyBackup,
  formatDeckJSON, formatDeckMarkdown, formatDeckCSV, triggerDownload
} from './db.js';
import { day } from './state.js';
import {
  GMODELS, GKEY_STORAGE, GMODEL_STORAGE, setKeyMem, resetAI, getGeminiKey, getGeminiModel,
  checkLocalProxy, isLocalHost, getSample, describeErr,
  rebuildCoursePool, applyCourseFilter, indexDocument, indexCourseDocuments
} from './ai.js';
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

  const allQs = Array.isArray(S.allCourseQs) ? S.allCourseQs : (S.qs || []);
  const allPairs = Array.isArray(S.allCoursePairs) ? S.allCoursePairs : (S.pairs || []);
  const kpis = el('div', '', 'deck-kpis', deck);
  [
    [String(allQs.length), 'Soru'],
    [String(allPairs.length), 'Kavram'],
    [String(S.lib?.length || 0), 'Doküman']
  ].forEach(([v, l]) => {
    const k = el('div', '', 'deck-kpi', kpis);
    el('strong', v, '', k);
    el('span', l, '', k);
  });

  // Compact Scope Filter (default: Tüm Ders Dokümanları)
  if (S.lib?.length > 1 || allQs.length > 0) {
    const scopeBox = el('div', '', 'scope-bar', deck);
    const docSel = document.createElement('select');
    docSel.className = 'small-sel';
    docSel.setAttribute('aria-label', 'Çalışma kaynağı doküman');
    const allOpt = document.createElement('option');
    allOpt.value = '';
    allOpt.textContent = `Tüm Ders Dokümanları (${allQs.length} soru)`;
    allOpt.selected = !S.filterDocId;
    docSel.append(allOpt);
    (S.lib || []).forEach((d) => {
      const opt = document.createElement('option');
      opt.value = d.id;
      opt.textContent = `${d.title} (${d.qCount || 0} soru)`;
      opt.selected = d.id === S.filterDocId;
      docSel.append(opt);
    });
    docSel.onchange = () => {
      applyCourseFilter({ docId: docSel.value, topic: '' });
      renderStudioSide();
    };
    scopeBox.append(docSel);

    const topics = [...new Set(allQs.filter((q) => !S.filterDocId || q.docId === S.filterDocId).map((q) => q.t || 'Genel'))];
    if (topics.length > 1) {
      const tSel = document.createElement('select');
      tSel.className = 'small-sel';
      tSel.setAttribute('aria-label', 'Konu filtresi');
      const ta = document.createElement('option');
      ta.value = '';
      ta.textContent = 'Tüm konular';
      ta.selected = !S.filterTopic;
      tSel.append(ta);
      topics.forEach((t) => {
        const o = document.createElement('option');
        o.value = t;
        o.textContent = t;
        o.selected = t === S.filterTopic;
        tSel.append(o);
      });
      tSel.onchange = () => {
        applyCourseFilter({ topic: tSel.value });
        renderStudioSide();
      };
      scopeBox.append(tSel);
    }
  }

  const pendingDocs = (S.lib || []).filter((d) => d.status !== 'indexed');
  if (pendingDocs.length) {
    const b = el('button', `⚡ Yeni/Eksik Dokümanları Tara (${pendingDocs.length})`, 'due side-cta', deck);
    b.type = 'button';
    b.onclick = () => indexCourseDocuments({ skipTextarea: true });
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
  if (S.qs?.length || allQs.length) {
    const scopeLbl = S.filterDocId ? (S.lib.find((d) => d.id === S.filterDocId)?.title?.slice(0, 18) || 'Seçili') : 'Tüm Ders';
    const b = el('button', `🎮 Oyun Menüsünü Aç (${scopeLbl} · ${S.qs?.length || 0} soru)`, 'main side-cta', deck);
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

function renderQuotaBadge(parent) {
  const pill = el('span', 'Depolama ölçülüyor…', 'pill quota-pill', parent);
  getStorageEstimate().then((est) => {
    if (!pill.isConnected) return;
    if (!est || !est.quota) { pill.textContent = 'IndexedDB hazır'; return; }
    const pct = est.quota > 0 ? (est.usage / est.quota) * 100 : 0;
    pill.textContent = `Depolama: ${formatBytes(est.usage)} / ${formatBytes(est.quota)} (%${pct.toFixed(1)})`;
    if (pct >= 80) pill.classList.add('warn');
  }).catch(() => {});
}

export function showLib() {
  const box = $('lib');
  if (!box) return;
  box.textContent = '';

  renderStudioSide();
  renderPlanner();

  const head = el('div', '', 'mon-head', box);
  el('h2', S.lib.length ? `Ders Kütüphanesi (${S.lib.length} doküman)` : 'Ders Kütüphanesi', '', head);
  renderQuotaBadge(head);

  if (!S.lib.length) {
    el('p', 'Bu derste henüz kayıtlı doküman yok. Yukarıdan PDF, TXT, MD, fotoğraf yükle veya not yapıştırıp kaydet — her doküman kalıcı olarak bu derste saklanır.', 'hint', box);
    return;
  }

  // Search bar
  const search = document.createElement('input');
  search.type = 'search';
  search.placeholder = 'Dokümanlarda ara (ad, içerik, etiket)…';
  search.setAttribute('aria-label', 'Dokümanlarda ara');
  search.value = S.libQuery || '';
  search.style.width = '100%';
  search.oninput = () => {
    S.libQuery = search.value;
    renderNoteList(listWrap);
  };
  box.append(search);

  // Status filter pills + Tag filter pills
  const filterRow = document.createElement('div');
  filterRow.className = 'tag-bar';
  const mkStatus = (label, val) => {
    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'pill' + ((S.libStatusFilter || '') === val ? ' active' : '');
    b.textContent = label;
    b.onclick = () => { S.libStatusFilter = val; showLib(); };
    filterRow.append(b);
  };
  mkStatus('Tümü', '');
  mkStatus('✓ Hazır', 'indexed');
  mkStatus('○ Bekliyor', 'pending');

  const allTags = [...new Set(S.lib.flatMap((n) => Array.isArray(n.tags) ? n.tags : []))];
  allTags.forEach((t) => {
    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'pill' + (S.libTag === t ? ' active' : '');
    b.textContent = '#' + t;
    b.onclick = () => { S.libTag = S.libTag === t ? '' : t; showLib(); };
    filterRow.append(b);
  });
  box.append(filterRow);

  const listWrap = document.createElement('div');
  box.append(listWrap);
  renderNoteList(listWrap);
}

const DOC_TYPE_LABEL = { pdf: 'PDF', txt: 'TXT', md: 'MD', image: 'OCR', note: 'NOT' };
const previewOpenIds = new Set();
const moveOpenIds = new Set();

function renderNoteList(container) {
  container.textContent = '';
  const q = (S.libQuery || '').trim().toLocaleLowerCase('tr');
  const tag = S.libTag || '';
  const stFilter = S.libStatusFilter || '';
  const filtered = S.lib.filter((n) => {
    if (stFilter === 'indexed' && n.status !== 'indexed') return false;
    if (stFilter === 'pending' && n.status === 'indexed') return false;
    if (tag && !(Array.isArray(n.tags) && n.tags.includes(tag))) return false;
    if (q) {
      const hay = ((n.title || '') + ' ' + (n.fileName || '') + ' ' + (n.preview || n.text || '') + ' ' + (n.tags || []).join(' ')).toLocaleLowerCase('tr');
      if (!hay.includes(q)) return false;
    }
    return true;
  });

  if (!filtered.length) {
    el('p', 'Filtreye uygun doküman bulunamadı.', 'hint', container);
    return;
  }

  filtered.forEach((n) => {
    const card = document.createElement('div');
    card.className = 'note-card' + (n.pinned ? ' pinned' : '');
    const titleRow = el('div', '', 'doc-title-row', card);
    const tBtn = el('button', (n.pinned ? '📌 ' : '') + (n.title || 'Doküman'), 'note-title', titleRow);
    tBtn.type = 'button';
    tBtn.onclick = () => {
      if (previewOpenIds.has(n.id)) previewOpenIds.delete(n.id);
      else previewOpenIds.add(n.id);
      renderNoteList(container);
    };

    const stCls = n.status === 'indexed' ? 'doc-status-ok' : n.status === 'partial' ? 'doc-status-partial' : 'doc-status-pending';
    const stTxt = n.status === 'indexed'
      ? `✓ ${n.qCount || 0} soru · ${n.pCount || 0} kavram`
      : n.status === 'partial'
        ? `◐ Kısmi (${n.indexedChunks || 0}/${n.totalChunks || 1} blm · ${n.qCount || 0} soru)`
        : '○ İndekslenmedi';
    el('span', stTxt, 'pill ' + stCls, titleRow);

    const meta = document.createElement('div');
    meta.className = 'note-meta';
    el('span', DOC_TYPE_LABEL[n.docType] || 'NOT', 'pill active', meta);
    if (n.pageCount) el('span', `${n.pageCount} sayfa`, 'pill', meta);
    el('span', (n.words || 0) + ' kelime', 'pill', meta);
    if (n.fileSize) el('span', formatBytes(n.fileSize), 'pill', meta);
    el('span', new Date(n.updatedAt || n.createdAt || Date.now()).toLocaleDateString('tr-TR'), 'pill', meta);
    (n.tags || []).forEach((t) => el('span', '#' + t, 'pill', meta));
    card.append(meta);

    if (previewOpenIds.has(n.id)) {
      const prev = el('div', '', 'doc-preview', card);
      el('p', (n.text || n.preview || '').slice(0, 1800) + ((n.text || '').length > 1800 ? '…' : ''), 'hint', prev);
    }

    const btns = document.createElement('div');
    btns.className = 'row';

    const scanBtn = el('button', n.status === 'indexed' ? '↻ Yeniden tara' : n.status === 'partial' ? '⚡ Devam et' : '⚡ Tara', n.status === 'indexed' ? 'small' : 'main', btns);
    scanBtn.type = 'button';
    scanBtn.onclick = async () => {
      try {
        await indexCourseDocuments({ docIds: [n.id], forceReindex: n.status === 'indexed', skipTextarea: true, stayInStudio: true });
      } catch {}
    };

    const prevBtn = el('button', previewOpenIds.has(n.id) ? 'Önizlemeyi kapat' : 'Önizle', 'small', btns);
    prevBtn.type = 'button';
    prevBtn.onclick = () => {
      if (previewOpenIds.has(n.id)) previewOpenIds.delete(n.id);
      else previewOpenIds.add(n.id);
      renderNoteList(container);
    };

    const renBtn = el('button', 'Adlandır', 'small', btns);
    renBtn.type = 'button';
    renBtn.onclick = async () => {
      const val = prompt('Yeni doküman adı:', n.title || '');
      if (val === null || !val.trim()) return;
      await renameDocument(n.id, val.trim());
      await rebuildCoursePool(S.folder);
      showLib();
    };

    const pin = el('button', n.pinned ? 'Sabit kaldır' : 'Sabitle', 'small', btns);
    pin.type = 'button';
    pin.onclick = async () => {
      await updateNote(n.id, { pinned: !n.pinned });
      await rebuildCoursePool(S.folder);
      showLib();
    };

    const tagBtn = el('button', 'Etiketle', 'small', btns);
    tagBtn.type = 'button';
    tagBtn.onclick = async () => {
      const val = prompt('Etiketler (virgülle ayır):', (n.tags || []).join(', '));
      if (val === null) return;
      await updateNote(n.id, { tags: val });
      await rebuildCoursePool(S.folder);
      showLib();
    };

    const mvBtn = el('button', 'Taşı', 'small', btns);
    mvBtn.type = 'button';
    mvBtn.onclick = () => {
      if (moveOpenIds.has(n.id)) moveOpenIds.delete(n.id);
      else moveOpenIds.add(n.id);
      renderNoteList(container);
    };

    const del = el('button', 'Sil', 'small', btns);
    del.type = 'button';
    del.onclick = async () => {
      if (!del.dataset.sure) { del.dataset.sure = '1'; del.textContent = 'Tekrar dokun'; return; }
      previewOpenIds.delete(n.id);
      moveOpenIds.delete(n.id);
      await deleteNote(n.id, S.folder);
      await rebuildCoursePool(S.folder);
      showLib();
      refreshDiagnostics();
    };

    card.append(btns);

    if (moveOpenIds.has(n.id)) {
      const mvRow = el('div', '', 'doc-move-row', card);
      const sel = document.createElement('select');
      sel.className = 'small-sel';
      sel.setAttribute('aria-label', 'Hedef ders');
      ['', ...(S.folders || [])].forEach((f) => {
        if (f === S.folder) return;
        const o = document.createElement('option');
        o.value = f;
        o.textContent = f || 'Genel';
        sel.append(o);
      });
      if (!sel.children.length) {
        el('span', 'Taşımak için önce yeni bir ders oluştur.', 'hint', mvRow);
      } else {
        const goMv = el('button', 'Bu derse taşı', 'main', mvRow);
        goMv.type = 'button';
        goMv.onclick = async () => {
          await moveDocumentToCourse(n.id, sel.value);
          moveOpenIds.delete(n.id);
          await rebuildCoursePool(S.folder);
          showLib();
          say(`"${n.title}" → "${sel.value || 'Genel'}" dersine taşındı.`);
        };
        mvRow.prepend(sel);
      }
    }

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
  S.allCourseQs = [];
  S.allCoursePairs = [];
  S.pairDocMap = {};
  S.filterDocId = '';
  S.filterTopic = '';
  S.libStatusFilter = '';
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
  await rebuildCoursePool(name);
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
    const obj = await exportBackupV2({ lite: false });
    const json = JSON.stringify(obj, null, 2);
    triggerDownload('ders-avi-yedek-v2-tam.json', json, 'application/json');
    const mb = json.length / (1024 * 1024);
    tell(mb > 5 ? `v2 tam yedek indirildi (${mb.toFixed(1)} MB — büyük kütüphanelerde Hafif yedek veya .dersavi.json önerilir).` : 'v2 tam yedek JSON dosyası indirildi (API anahtarı dahil edilmedi).');
  };
  if ($('export-lite-dl')) {
    $('export-lite-dl').onclick = async () => {
      const obj = await exportBackupV2({ lite: true });
      triggerDownload('ders-avi-yedek-v2-hafif.json', JSON.stringify(obj, null, 2), 'application/json');
      tell('v2 hafif yedek (ilerleme, SR, ayarlar — API anahtarı yok) indirildi.');
    };
  }
  if ($('export-course-dl')) {
    $('export-course-dl').onclick = () => {
      exportShareDeckFile();
      tell('Aktif ders destesi (.dersavi.json) indirildi.');
    };
  }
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
