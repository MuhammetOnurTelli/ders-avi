// Main entry point for Ders Avı v2 ES-module PWA

import { S, $, say, registerNav } from './state.js';
import { initDB } from './db.js';
import { extractPdfText, getSample, aiErrorMsg, loadDeck } from './ai.js';
import { menu, round, report, reloadPart, exam } from './games.js';
import { showLib, showFolders, openFolder, initAIPanel, initBackupUI } from './ui.js';
import { dashboard, initSprintTimer, initDiagnostics, refreshDiagnostics } from './analytics.js';
import { isMuted, setMuted, playSound } from './audio.js';
import {
  feynman, blindSpotHunter, cram24h, achievementsView, renderPlanner,
  initAccentTheme, initCommandPalette, openPalette, printStudySheet, importShareDeckFile
} from './v3.js';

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
  renderPlanner
});

function counted() {
  const n = $('text').value.trim().length;
  const words = n ? $('text').value.trim().split(/\s+/).filter(Boolean).length : 0;
  $('count').textContent = n
    ? `${n} karakter · ${words} kelime` + (n < 200 ? ' (en az 200 gerekli)' : n > 12000 ? ' (bölümlere ayrılacak)' : '')
    : '';
  try { localStorage.setItem('draft', $('text').value); } catch {}
}

function setCalm(on) {
  document.documentElement.toggleAttribute('data-calm', on);
  $('calm').setAttribute('aria-pressed', on);
}

function bindEvents() {
  // Calm mode
  try { setCalm(localStorage.getItem('calm') === '1'); } catch {}
  $('calm').onclick = () => {
    const on = !document.documentElement.hasAttribute('data-calm');
    setCalm(on);
    try { localStorage.setItem('calm', on ? '1' : '0'); } catch {}
  };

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

  $('go').onclick = () => {
    S.part = 0;
    S.full = $('text').value.trim();
    loadDeck(0);
  };

  // File ingestion (PDF layout-aware + page range + optional canvas OCR + images + TXT/MD)
  $('file').onchange = async (e) => {
    say('Dosyalar okunuyor…');
    const bad = [];
    const big = [];
    const cut = [];
    let n = 0;
    let ocrTotal = 0;
    let noteErr = '';
    const pageRange = $('pdf-range')?.value.trim() || '';
    const enableOcr = Boolean($('pdf-ocr')?.checked);
    $('go').disabled = $('file').disabled = true;

    for (const f of e.target.files) {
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
          if ($('ai-box')) $('ai-box').open = true;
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
      (ocrTotal ? ` (${ocrTotal} taranmış sayfa OCR ile okundu.)` : '') +
      (bad.length ? ' Okunamayan: ' + bad.join(', ') + ' (taranmış PDF ise OCR kutusunu işaretle ya da fotoğraf yükle)' : '') +
      (cut.length ? ' Çok uzun olduğu için yalnızca başı alındı: ' + cut.join(', ') : '') +
      (big.length ? ' 20 MB sınırını aştığı için açılmadı: ' + big.join(', ') : '') +
      noteErr
    );
    e.target.value = '';
    $('go').disabled = $('file').disabled = false;
  };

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
      openPalette();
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
  bindEvents();
  initAccentTheme();
  initCommandPalette();
  initSprintTimer();
  initAIPanel();
  initBackupUI();
  initDiagnostics();
  await initDB();
  showLib();
  showFolders();
  renderPlanner();
  refreshDiagnostics();
  if ('serviceWorker' in navigator) {
    navigator.serviceWorker.register('./sw.js').catch(() => {});
  }
}

boot();
