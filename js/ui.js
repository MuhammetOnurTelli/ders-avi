// UI v2:
// - Library v2 (search, tags, pin/unpin, word count & reading time, JSON/MD/CSV export)
// - Folders management
// - AI Settings Panel & Backup v2 UI (integrity preview + Merge vs Overwrite)
// (Dashboard, Sprint Timer & Diagnostics live in js/analytics.js)

import { S, $, say, el, resetView } from './state.js';
import {
  loadFolderState, updateNote, deleteNote, listNotes,
  kvSet, currentStreak,
  exportBackupV2, inspectBackup, applyBackup,
  formatDeckJSON, formatDeckMarkdown, formatDeckCSV, triggerDownload
} from './db.js';
import { GMODELS, GKEY_STORAGE, GMODEL_STORAGE, setKeyMem, resetAI, getGeminiKey, getGeminiModel, checkLocalProxy, isLocalHost, getSample, describeErr } from './ai.js';
import { dueList, validStats, resetSeenCache } from './sr.js';
import { round } from './games.js';
import { dashboard, refreshDiagnostics } from './analytics.js';
import { playSound } from './audio.js';
import { renderPlanner, exportShareDeckFile, printStudySheet } from './v3.js';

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
  addBtn('🏆 Başarımlar', 'small', () => S.nav.achievements());
  addBtn('Deste Yükle', 'small', () => $('deck-import')?.click());
  if (actions.childElementCount) box.append(actions);
  renderPlanner();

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
      mkExp('Paylaş (.dersavi.json)', () => exportShareDeckFile());
      mkExp('Deste: MD', () => triggerDownload(`ders-avi-${safeName}.md`, formatDeckMarkdown(S.folder || 'Genel', S.qs, S.pairs), 'text/markdown;charset=utf-8'));
      mkExp('Deste: CSV', () => triggerDownload(`ders-avi-${safeName}.csv`, formatDeckCSV(S.qs), 'text/csv;charset=utf-8'));
      mkExp('Yazdır', () => printStudySheet('sheet'));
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
  renderPlanner();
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
