// Main entry point for Ders Avı v2 ES-module PWA

import { S, $, el, say, registerNav, resetView } from './state.js';
import { initDB, currentStreak, saveDocument, getStorageEstimate } from './db.js';
import {
  extractPdfText, getSample, aiErrorMsg, loadDeck, resumeIncompleteBank,
  splitNote, COVERAGE_PRESETS, rebuildCoursePool, indexDocument, indexCourseDocuments, setGenProgress
} from './ai.js';
import { menu, round, report, reloadPart, exam } from './games.js';
import {
  showLib, showFolders, openFolder, initAIPanel, initBackupUI,
  initSettingsDrawer, openSettingsDrawer, closeSettingsDrawer,
  initTransferModal, openTransferModal, closeTransferModal
} from './ui.js';
import { dashboard, initSprintTimer, initDiagnostics, refreshDiagnostics } from './analytics.js';
import { isMuted, setMuted, playSound } from './audio.js';
import { getTopicMastery, getAutoExpandOE, setAutoExpandOE } from './sr.js';
import {
  feynman, blindSpotHunter, cram24h, achievementsView, renderPlanner,
  initAccentTheme, initCommandPalette, openPalette, printStudySheet, importShareDeckFile
} from './v3.js';
import { bankManager, courseMixQuiz } from './bank.js';

// Register cross-module navigation callbacks
registerNav({
  showLib,
  showFolders,
  openFolder,
  menu,
  round,
  report,
  dashboard,
  exam,
  load: loadDeck,
  feynman,
  blindSpot: blindSpotHunter,
  cram24h,
  achievements: achievementsView,
  bestiary: achievementsView,
  openPalette,
  printSheet: printStudySheet,
  renderPlanner,
  openSettings: openSettingsDrawer,
  syncFocusHud,
  resumeBank: resumeIncompleteBank,
  bankManager,
  courseMix: courseMixQuiz,
  rebuildCoursePool,
  indexDoc: indexDocument,
  indexCourse: indexCourseDocuments,
  openTransfer: openTransferModal
});

function counted() {
  const txt = $('text').value.trim();
  const n = txt.length;
  const words = n ? txt.split(/\s+/).filter(Boolean).length : 0;
  const chunks = n > 9000 ? splitNote(txt).length : (n ? 1 : 0);
  $('count').textContent = n
    ? `${n} karakter · ${words} kelime` + (n < 200 ? ' (en az 200 gerekli)' : chunks > 1 ? ` (~${chunks} bölüm)` : '')
    : '';
  // Guard localStorage draft writes against huge pasted texts
  if ($('text').value.length <= 50000) {
    try { localStorage.setItem('draft', $('text').value); } catch {}
  }
}

function setCalm(on) {
  document.documentElement.toggleAttribute('data-calm', on);
  $('calm').setAttribute('aria-pressed', on);
}

const THEME_STORAGE = 'theme_mode';
function applyTheme(mode) {
  const m = mode === 'light' ? 'light' : 'dark';
  document.documentElement.setAttribute('data-theme', m);
  const btn = $('theme-toggle');
  if (btn) {
    btn.textContent = m === 'dark' ? '☾' : '☀';
    btn.setAttribute('aria-pressed', String(m === 'dark'));
    btn.setAttribute('title', m === 'dark' ? 'Açık temaya geç' : 'Koyu temaya geç');
  }
}

function initThemeMode() {
  let saved = 'dark';
  try { saved = localStorage.getItem(THEME_STORAGE) || 'dark'; } catch {}
  applyTheme(saved);
  const btn = $('theme-toggle');
  if (btn) {
    btn.onclick = () => {
      const next = document.documentElement.getAttribute('data-theme') === 'light' ? 'dark' : 'light';
      applyTheme(next);
      try { localStorage.setItem(THEME_STORAGE, next); } catch {}
    };
  }
}

export function syncFocusHud() {
  const xpBox = $('hud-xp');
  if (xpBox) {
    xpBox.textContent = '';
    const lvl = 1 + Math.floor((S.xp || 0) / 500);
    const mod = (S.xp || 0) % 500;
    el('span', `Sv.${lvl}`, 'mono', xpBox);
    const track = el('div', '', 'xp-track', xpBox);
    const fill = document.createElement('i');
    fill.style.width = (mod / 5) + '%';
    track.append(fill);
  }
  const st = $('hud-streak');
  if (st) st.textContent = `🔥 ${currentStreak()} gün`;
  const fd = $('hud-folder');
  if (fd) fd.textContent = S.folder || 'Genel';

  const insp = $('focus-inspector');
  if (!insp) return;
  insp.textContent = '';
  el('h3', 'Konu Ustalığı', '', insp);
  const rows = getTopicMastery().slice(0, 5);
  if (!rows.length) {
    el('p', 'İstatistik için birkaç soru çöz.', 'hint', insp);
  } else {
    rows.forEach((r) => {
      const row = el('div', '', 'topic-row', insp);
      el('span', `${r.topic} · %${Math.round(r.ratio * 100)}`, 'hint', row);
      const bar = el('div', '', 'hp', row);
      const fill = document.createElement('i');
      fill.style.cssText = `width:${Math.round(r.ratio * 100)}%;background:var(--${r.ratio < 0.6 ? 'bad' : 'ok'})`;
      bar.append(fill);
    });
  }
  el('h3', 'Kısayollar', '', insp);
  const ul = el('ul', '', 'kbd-list', insp);
  [
    ['Seçenek / Puan', '1–4'],
    ['Çevir / İlerle', 'Space / Enter'],
    ['Şık açıklamaları', 'E'],
    ['Sınav güveni', 'E / K / B'],
    ['Komut paleti', 'Ctrl+K'],
    ['Geri dön', 'Esc']
  ].forEach(([lbl, key]) => {
    const li = el('li', '', '', ul);
    el('span', lbl, '', li);
    el('kbd', key, '', li);
  });
}

function bindEvents() {
  // Calm mode
  try { setCalm(localStorage.getItem('calm') === '1'); } catch {}
  $('calm').onclick = () => {
    const on = !document.documentElement.hasAttribute('data-calm');
    setCalm(on);
    try { localStorage.setItem('calm', on ? '1' : '0'); } catch {}
  };

  // Focus HUD buttons
  if ($('focus-home')) {
    $('focus-home').onclick = () => {
      resetView();
      $('game').hidden = true;
      $('start').hidden = false;
      showLib();
    };
  }
  if ($('inspector-toggle')) {
    $('inspector-toggle').onclick = () => {
      const insp = $('focus-inspector');
      if (!insp) return;
      insp.hidden = !insp.hidden;
      $('inspector-toggle').setAttribute('aria-expanded', String(!insp.hidden));
      if (!insp.hidden) syncFocusHud();
    };
  }
  if (typeof MutationObserver !== 'undefined' && $('game')) {
    const obs = new MutationObserver(() => {
      if (!$('game').hidden) syncFocusHud();
    });
    obs.observe($('game'), { attributes: true, attributeFilter: ['hidden'] });
  }

  // Dropzone drag & drop
  const dz = $('dropzone');
  const fileIn = $('file');
  if (dz && fileIn) {
    ['dragenter', 'dragover'].forEach((ev) => dz.addEventListener(ev, (e) => {
      e.preventDefault();
      dz.classList.add('drag');
    }));
    ['dragleave', 'drop'].forEach((ev) => dz.addEventListener(ev, (e) => {
      e.preventDefault();
      dz.classList.remove('drag');
    }));
    dz.addEventListener('drop', (e) => {
      const files = e.dataTransfer?.files;
      if (files?.length) handleFiles(files);
    });
  }

  // Auto-expand per-option explanations toggle (Settings Drawer + Focus HUD)
  const syncAutoOe = () => {
    const on = getAutoExpandOE();
    if ($('auto-oe')) {
      $('auto-oe').setAttribute('aria-pressed', String(on));
      $('auto-oe').textContent = on ? 'Açıklamalar: Otomatik' : 'Açıklamalar: Tıklayınca';
    }
    if ($('hud-oe-toggle')) {
      $('hud-oe-toggle').setAttribute('aria-pressed', String(on));
      $('hud-oe-toggle').textContent = on ? 'Şık: Oto' : 'Şık: Tıkla';
    }
  };
  syncAutoOe();
  const toggleAutoOe = () => {
    setAutoExpandOE(!getAutoExpandOE());
    syncAutoOe();
  };
  if ($('auto-oe')) $('auto-oe').onclick = toggleAutoOe;
  if ($('hud-oe-toggle')) $('hud-oe-toggle').onclick = toggleAutoOe;

  // Audio mute toggle
  const syncMute = () => {
    const m = isMuted();
    $('sound').setAttribute('aria-pressed', !m);
    $('sound').textContent = m ? 'Ses kapalı' : 'Ses açık';
  };
  syncMute();
  $('sound').onclick = () => {
    setMuted(!isMuted());
    syncMute();
    if (!isMuted()) playSound('flip');
  };

  // Draft & level
  $('text').oninput = counted;
  try { $('text').value = localStorage.getItem('draft') || ''; } catch {}
  counted();

  const syncIntakeSummary = () => {
    const sum = $('intake-summary');
    if (!sum) return;
    const lvMap = { kolay: 'Kolay', orta: 'Orta', sinav: 'Sınav' };
    const cvMap = { quick: 'Hızlı', comprehensive: 'Kapsamlı', full: 'Tam Tarama' };
    const lv = lvMap[$('level')?.value || 'orta'] || 'Orta';
    const cv = cvMap[$('coverage')?.value || 'comprehensive'] || 'Kapsamlı';
    const cp = $('qcap')?.value || '40';
    sum.textContent = `· ${lv} · ${cv} · ${cp}`;
  };

  try { $('level').value = localStorage.getItem('level') || 'orta'; } catch {}
  if (!$('level').value) $('level').value = 'orta';
  $('level').onchange = () => { try { localStorage.setItem('level', $('level').value); } catch {} syncIntakeSummary(); };

  if ($('coverage')) {
    try {
      const savedCov = localStorage.getItem('coverage_preset');
      if (savedCov && COVERAGE_PRESETS[savedCov]) $('coverage').value = savedCov;
    } catch {}
    $('coverage').onchange = () => {
      const cov = $('coverage').value;
      try { localStorage.setItem('coverage_preset', cov); } catch {}
      if ($('qcap') && COVERAGE_PRESETS[cov]) {
        $('qcap').value = String(COVERAGE_PRESETS[cov].defaultCap);
        try { localStorage.setItem('qcap_val', $('qcap').value); } catch {}
      }
      syncIntakeSummary();
    };
  }
  if ($('qcap')) {
    try {
      const savedCap = localStorage.getItem('qcap_val');
      if (savedCap) $('qcap').value = savedCap;
    } catch {}
    $('qcap').onchange = () => { try { localStorage.setItem('qcap_val', $('qcap').value); } catch {} syncIntakeSummary(); };
  }
  syncIntakeSummary();

  if ($('save-note-btn')) {
    $('save-note-btn').onclick = async () => {
      const txt = $('text').value.trim();
      if (txt.length < 40) { say('Kaydetmek için en az birkaç cümle yaz veya dosya yükle.'); return; }
      try {
        const { duplicate } = await saveDocument({
          text: txt,
          docType: 'note',
          folder: S.folder,
          chunks: splitNote(txt)
        });
        $('text').value = '';
        try { localStorage.removeItem('draft'); } catch {}
        counted();
        await rebuildCoursePool(S.folder);
        showLib();
        refreshDiagnostics();
        say(duplicate ? 'Bu not zaten ders kütüphanesinde kayıtlı.' : 'Not doğrudan ders kütüphanesine kaydedildi.');
      } catch (e) {
        say(e?.message || 'Not kaydedilemedi.');
      }
    };
  }

  $('go').onclick = () => {
    S.part = 0;
    loadDeck(0);
  };

  // File ingestion: save every uploaded PDF/TXT/MD/image directly into active course vault in IndexedDB
  // No 20 MB upload cap & no 300k/450k PDF extraction truncation!
  async function handleFiles(fileList) {
    say('Dosyalar ders kütüphanesine ekleniyor…');
    const bad = [];
    const addedIds = [];
    let n = 0;
    let dups = 0;
    let ocrTotal = 0;
    let pdfPagesTotal = 0;
    let strippedTotal = 0;
    let noteErr = '';
    const pageRange = $('pdf-range')?.value.trim() || '';
    const enableOcr = Boolean($('pdf-ocr')?.checked);
    $('go').disabled = $('file').disabled = true;

    for (const f of fileList) {
      try {
        let out = '';
        let docType = 'txt';
        let pageCount = 0;
        const lowerName = f.name.toLowerCase();
        if (f.type.startsWith('image/')) {
          docType = 'image';
          say(`Fotoğraf okunuyor: ${f.name}…`);
          const vision = await getSample();
          if (!vision) throw { code: 'unavailable' };
          if (!(await vision.limits?.())?.images) throw { code: 'no_images' };
          out = (await vision('Bu fotoğraftaki ders notunu olduğu gibi yazıya dök. Okuyamadığın yeri [okunamadı] diye işaretle. Yalnızca metni ver.', { images: [f], timeoutMs: 90000 })).text;
        } else if (lowerName.endsWith('.pdf')) {
          docType = 'pdf';
          const res = await extractPdfText(f, {
            pageRange,
            enableOcr,
            onStatus: (msg) => say(`${f.name} · ${msg}`),
            onProgress: ({ done, total }) => setGenProgress(done, total, true)
          });
          out = res.text;
          ocrTotal += res.ocrCount;
          pageCount = res.pageCount || 0;
          pdfPagesTotal += pageCount;
          strippedTotal += res.strippedHeaders || 0;
        } else {
          docType = lowerName.endsWith('.md') ? 'md' : 'txt';
          out = await f.text();
        }
        if (!out.trim()) throw { code: 'empty' };
        say(`IndexedDB’ye kaydediliyor: ${f.name}…`);
        const chunks = splitNote(out);
        const { note, duplicate } = await saveDocument({
          text: out,
          title: f.name,
          fileName: f.name,
          docType,
          fileSize: f.size || out.length,
          pageCount,
          folder: S.folder,
          chunks
        });
        if (duplicate) dups++;
        else if (note?.id) addedIds.push(note.id);
        n++;
      } catch (err) {
        bad.push(f.name);
        if (err?.code === 'quota_exceeded') {
          noteErr = ' ' + err.message;
        } else if (err?.code === 'unavailable' || err?.code === 'auth' || err?.code === 'referrer') {
          openSettingsDrawer('ai-box');
          noteErr = ' ' + aiErrorMsg(err, 'Fotoğraf okunamadı.');
        } else if (err?.code === 'safety' || err?.code === 'timeout' || err?.code === 'rate_limited') {
          noteErr = ' ' + aiErrorMsg(err, 'Fotoğraf okunamadı.');
        } else if (err?.code === 'pdf_missing') {
          noteErr = ' PDF okuyucu yüklenemedi (çevrimdışı olabilirsin).';
        } else if (err?.code === 'empty_range') {
          noteErr = ' Belirtilen sayfa aralığı geçersiz.';
        }
      }
    }

    setGenProgress(0, 1, false);
    await rebuildCoursePool(S.folder);
    showLib();
    refreshDiagnostics();

    let quotaWarn = '';
    try {
      const est = await getStorageEstimate();
      if (est?.quota > 0 && est.usage / est.quota >= 0.8) {
        const pct = Math.round((est.usage / est.quota) * 100);
        quotaWarn = ` ⚠️ Tarayıcı depolama kotası %${pct} doldu — gereksiz PDF’leri silebilir veya .dersavi.json yedeği alabilirsin.`;
      }
    } catch {}

    say(
      `${n} doküman "${S.folder || 'Genel'}" kütüphanesine kaydedildi` +
      (dups ? ` (${dups} zaten mevcuttu)` : '') + '.' +
      (pdfPagesTotal ? ` (${pdfPagesTotal} PDF sayfası işlendi` + (strippedTotal ? `, ${strippedTotal} tekrarlı üst/alt bilgi temizlendi` : '') + '.)' : '') +
      (ocrTotal ? ` (${ocrTotal} taranmış sayfa OCR ile okundu.)` : '') +
      (bad.length ? ' Okunamayan: ' + bad.join(', ') + ' (taranmış PDF ise OCR kutusunu işaretle)' : '') +
      noteErr + quotaWarn
    );
    const pendingCount = (S.lib || []).filter((d) => d.status !== 'indexed').length;
    if (pendingCount > 0 && $('msg')) {
      const scanBtn = document.createElement('button');
      scanBtn.className = 'main';
      scanBtn.type = 'button';
      scanBtn.textContent = `⚡ Yeni/Eksik Dokümanları Tara (${pendingCount})`;
      scanBtn.onclick = () => indexCourseDocuments({ skipTextarea: true });
      $('msg').append(' ', scanBtn);
    }
    $('file').value = '';
    $('go').disabled = $('file').disabled = false;
  }
  $('file').onchange = (e) => handleFiles(e.target.files);

  if ($('cmd-open')) $('cmd-open').onclick = openPalette;
  if ($('deck-import')) {
    $('deck-import').onchange = async (e) => {
      const f = e.target.files?.[0];
      if (f) await importShareDeckFile(f);
      e.target.value = '';
    };
  }

  // Global keyboard shortcuts: Ctrl/Cmd+K palette, 1-4 answers/ratings, Space/Enter flip/next, E/K/B confidence, Esc menu
  document.addEventListener('keydown', (e) => {
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') {
      e.preventDefault();
      closeSettingsDrawer();
      openPalette();
      return;
    }
    const drawerOpen = $('settings-drawer') && !$('settings-drawer').hidden;
    if (drawerOpen) {
      if (e.key === 'Escape') { e.preventDefault(); closeSettingsDrawer(); }
      return;
    }
    const transferOpen = $('transfer-modal') && !$('transfer-modal').hidden;
    if (transferOpen) {
      if (e.key === 'Escape') { e.preventDefault(); closeTransferModal(); }
      return;
    }
    const paletteOpen = $('cmd-palette') && !$('cmd-palette').hidden;
    if (paletteOpen) return;
    if (e.ctrlKey || e.metaKey || e.altKey || $('game').hidden || /INPUT|TEXTAREA|SELECT/.test(e.target.tagName)) return;
    if (e.key === 'Escape') {
      const back = $('game').querySelector('button[data-back="1"]:enabled');
      if (back) { e.preventDefault(); back.click(); }
      return;
    }
    const lower = e.key.toLowerCase();
    if (lower === 'e' || lower === 'k' || lower === 'b') {
      const confMap = { e: 'sure', k: 'unsure', b: 'blind' };
      const cb = $('game').querySelector('button[data-conf="' + confMap[lower] + '"]:enabled');
      if (cb) { e.preventDefault(); cb.click(); return; }
      if (lower === 'e') {
        const oeBtn = $('game').querySelector('button[data-oe-toggle="1"]:enabled');
        if (oeBtn) { e.preventDefault(); oeBtn.click(); return; }
      }
    }
    if ((e.key === ' ' || e.key === 'Enter') && e.target.tagName !== 'BUTTON') {
      const flip = $('game').querySelector('button[data-flip="1"]');
      if (flip) { e.preventDefault(); flip.click(); return; }
      if (e.key === 'Enter') {
        const next = $('game').querySelector('button[data-next="1"]:enabled');
        if (next) { e.preventDefault(); next.click(); return; }
      }
    }
    $('game').querySelector('button[data-n="' + e.key + '"]:enabled')?.click();
  });

  // Expose helper for reloadPart if needed
  window.__dersAviReload = reloadPart;
}

async function boot() {
  initThemeMode();
  bindEvents();
  initAccentTheme();
  initCommandPalette();
  initTransferModal();
  initSettingsDrawer();
  initSprintTimer();
  initAIPanel();
  initBackupUI();
  initDiagnostics();
  await initDB();
  await rebuildCoursePool(S.folder);
  showLib();
  showFolders();
  renderPlanner();
  syncFocusHud();
  refreshDiagnostics();
  if ('serviceWorker' in navigator) {
    navigator.serviceWorker.register('./sw.js').catch(() => {});
  }
}

boot();
