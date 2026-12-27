// Main entry point for Ders Avı v2 ES-module PWA

import { S, $, el, say, registerNav, resetView } from './state.js';
import { initDB, currentStreak } from './db.js';
import { extractPdfText, getSample, aiErrorMsg, loadDeck, resumeIncompleteBank, splitNote, COVERAGE_PRESETS } from './ai.js';
import { menu, round, report, reloadPart, exam } from './games.js';
import { showLib, showFolders, openFolder, initAIPanel, initBackupUI, initSettingsDrawer, openSettingsDrawer, closeSettingsDrawer } from './ui.js';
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
  courseMix: courseMixQuiz
});

function counted() {
  const txt = $('text').value.trim();
  const n = txt.length;
  const words = n ? txt.split(/\s+/).filter(Boolean).length : 0;
  const chunks = n > 9000 ? splitNote(txt).length : (n ? 1 : 0);
  $('count').textContent = n
    ? `${n} karakter · ${words} kelime` + (n < 200 ? ' (en az 200 gerekli)' : chunks > 1 ? ` (~${chunks} bölüm, otomatik taranacak)` : '')
    : '';
  try { localStorage.setItem('draft', $('text').value); } catch {}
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

  try { $('level').value = localStorage.getItem('level') || 'orta'; } catch {}
  if (!$('level').value) $('level').value = 'orta';
  $('level').onchange = () => { try { localStorage.setItem('level', $('level').value); } catch {} };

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
    };
  }
  if ($('qcap')) {
    try {
      const savedCap = localStorage.getItem('qcap_val');
      if (savedCap) $('qcap').value = savedCap;
    } catch {}
    $('qcap').onchange = () => { try { localStorage.setItem('qcap_val', $('qcap').value); } catch {} };
  }

  $('go').onclick = () => {
    S.part = 0;
    S.full = $('text').value.trim();
    loadDeck(0);
  };

  // File ingestion (PDF layout-aware + page range + optional canvas OCR + images + TXT/MD)
  async function handleFiles(fileList) {
    say('Dosyalar okunuyor…');
    const bad = [];
    const big = [];
    const cut = [];
    let n = 0;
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
        if (f.size > 20e6) { big.push(f.name); continue; }
        if (f.type.startsWith('image/')) {
          say('Fotoğraf okunuyor…');
          const vision = await getSample();
          if (!vision) throw { code: 'unavailable' };
          if (!(await vision.limits?.())?.images) throw { code: 'no_images' };
          out = (await vision('Bu fotoğraftaki ders notunu olduğu gibi yazıya dök. Okuyamadığın yeri [okunamadı] diye işaretle. Yalnızca metni ver.', { images: [f], timeoutMs: 90000 })).text;
        } else if (f.name.toLowerCase().endsWith('.pdf')) {
          const res = await extractPdfText(f, { pageRange, enableOcr, onStatus: say });
          out = res.text;
          ocrTotal += res.ocrCount;
          pdfPagesTotal += res.pageCount || 0;
          strippedTotal += res.strippedHeaders || 0;
          if (res.cut) cut.push(f.name);
        } else {
          out = await f.text();
        }
        if (!out.trim()) throw { code: 'empty' };
        $('text').value += ($('text').value ? '\n\n' : '') + out;
        n++;
        counted();
      } catch (err) {
        bad.push(f.name);
        if (err?.code === 'unavailable' || err?.code === 'auth' || err?.code === 'referrer') {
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
    say(
      `${n} dosya eklendi.` +
      (pdfPagesTotal ? ` (${pdfPagesTotal} PDF sayfası okundu` + (strippedTotal ? `, ${strippedTotal} tekrarlı üst/alt bilgi temizlendi` : '') + '.)' : '') +
      (ocrTotal ? ` (${ocrTotal} taranmış sayfa OCR ile okundu.)` : '') +
      (bad.length ? ' Okunamayan: ' + bad.join(', ') + ' (taranmış PDF ise OCR kutusunu işaretle ya da fotoğraf yükle)' : '') +
      (cut.length ? ' Çok uzun olduğu için yalnızca başı alındı: ' + cut.join(', ') : '') +
      (big.length ? ' 20 MB sınırını aştığı için açılmadı: ' + big.join(', ') : '') +
      noteErr
    );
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
  initSettingsDrawer();
  initSprintTimer();
  initAIPanel();
  initBackupUI();
  initDiagnostics();
  await initDB();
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
