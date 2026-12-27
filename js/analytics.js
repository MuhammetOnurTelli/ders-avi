// Analytics, Study Sprint Timer & Diagnostics (Phase 3)
// - Topic Mastery Dashboard (KPIs, clickable heatmap, SVG bar chart, session trend chart, alerts)
// - Compact Study Sprint / Pomodoro HUD Timer (persistent custom minutes, combat-minimal, aria-live)
// - Diagnostics Panel (storage backend & quota %, SW controller & cache version, update button, proxy/key status)

import { S, $, el, qid, resetView, validQuestion } from './state.js';
import { getBackend, getStorageEstimate, loadFolderState, migrateFromV1 } from './db.js';
import { getGeminiModel, getKeySource, checkLocalProxy, isLocalHost } from './ai.js';
import { dueList, validStats, estimateRetention, getForgottenItems, getTopicMastery, getSeenCache, getTopDistractors } from './sr.js';
import { round, menu, cards } from './games.js';
import { playSound } from './audio.js';

export const SW_CACHE_VERSION = 'ders-avi-v21';
const SPRINT_CFG_STORAGE = 'sprint_cfg';

function svgEl(tag, attrs, parent, text) {
  const n = document.createElementNS('http://www.w3.org/2000/svg', tag);
  for (const k in attrs) n.setAttribute(k, attrs[k]);
  if (text !== undefined && text !== '') n.textContent = text;
  if (parent) parent.append(n);
  return n;
}

function collectTopicQuestions(topic, base) {
  const pool = new Map();
  [...(S.qs || []), ...S.sr.map((x) => x?.s), ...(S.mistakes || [])].forEach((s) => {
    if (!validQuestion(s)) return;
    const sameTopic = (s.t || 'Genel') === topic;
    const sameBase = !base || !s.b || s.b === base;
    if (sameTopic && sameBase && !pool.has(qid(s))) {
      pool.set(qid(s), s);
    }
  });
  return [...pool.values()];
}

function announceDash(text) {
  const m = $('dash-msg');
  if (m) m.textContent = text;
}

// === Topic Mastery Dashboard ===
export function dashboard() {
  resetView();
  $('game').hidden = false;
  $('start').hidden = true;
  $('game').textContent = '';
  el('h2', 'Konu Ustalık Paneli');

  const rows = validStats();
  const mastery = getTopicMastery();
  const srItems = S.sr.filter((x) => x && validQuestion(x.s));
  const avgRetention = srItems.length
    ? Math.round((100 * srItems.reduce((sum, it) => sum + estimateRetention(it), 0)) / srItems.length)
    : 0;
  const totalOk = rows.reduce((sum, r) => sum + r[1], 0);
  const totalN = rows.reduce((sum, r) => sum + r[2], 0);
  const avgAccuracy = totalN > 0 ? Math.round((100 * totalOk) / totalN) : 0;
  const dueCount = dueList().length;
  const forgotten = getForgottenItems(0.5);

  // Summary KPI Cards
  const grid = el('div', '', 'stat-grid');
  [
    [String(srItems.length), 'Takip edilen soru'],
    [avgRetention ? '%' + avgRetention : '-', 'Tahmini hatırlama'],
    [totalN ? '%' + avgAccuracy : '-', 'Genel isabet'],
    [String(dueCount), 'Bugün tekrar'],
    [String(S.sessions.length), 'Oturum']
  ].forEach(([val, lbl]) => {
    const b = el('div', '', 'stat-box', grid);
    el('strong', val, '', b);
    el('span', lbl, 'hint', b);
  });

  if (mastery.length) {
    const weakest = mastery[0];
    const weakBtn = el('button', `🎯 En zayıf konuyu çalış: ${weakest.topic} (%${Math.round(weakest.ratio * 100)})`, 'weak-btn');
    weakBtn.type = 'button';
    weakBtn.onclick = () => {
      const list = collectTopicQuestions(weakest.topic, weakest.base);
      if (list.length) round(list.slice(0, 10), 4, 1.2, weakest.topic, 'golem');
      else announceDash('Bu konu için kayıtlı soru bulunamadı.');
    };
  }

  // Forgotten-concept alerts (low SR retention)
  if (forgotten.length) {
    const alertBox = el('div', '', 'telegraph');
    el('div', `⚠️ Unutulma riski yüksek ${forgotten.length} soru var (tahmini hatırlama < %50).`, '', alertBox);
    const btn = el('button', 'Hemen tekrar et', 'main', alertBox);
    btn.type = 'button';
    btn.onclick = () => round(forgotten.map((x) => x.s), 4, 1, 'Hatırlatma', 'golem');
  }

  // Hard concepts alert (seenCache state === 2)
  const seen = getSeenCache() || {};
  const hardTerms = Object.keys(seen).filter((k) => seen[k] === 2);
  if (hardTerms.length) {
    const hardBox = el('div', '', 'telegraph');
    const preview = hardTerms.slice(0, 6).join(', ') + (hardTerms.length > 6 ? '…' : '');
    el('div', `📌 Zorlandığın ${hardTerms.length} kavram: ${preview}`, '', hardBox);
    const hasMatchingPair = Array.isArray(S.pairs) && S.pairs.some((p) => Array.isArray(p) && hardTerms.includes(p[0]));
    if (hasMatchingPair) {
      const btn = el('button', 'Zorlandığın kavramları çalış', 'main', hardBox);
      btn.type = 'button';
      btn.onclick = () => cards(false, true);
    }
  }

  const topDistractors = getTopDistractors(5);
  if (topDistractors.length) {
    const dBox = el('div', '', 'distractor-list');
    el('h3', '⚠️ En sık yanıltan çeldiriciler', '', dBox);
    topDistractors.forEach((d) => {
      el('div', `“${d.distractor}” → Doğrusu: ${d.right} (${d.count}x${d.topic ? ' · ' + d.topic : ''})`, 'hint', dBox);
    });
  }

  // Interactive Topic Mastery Heatmap & SVG Bars
  el('h3', 'Konu ısı haritası');
  if (!mastery.length) {
    el('p', 'Henüz konu verisi yok. Bir tur veya sınav çözerek başla.', 'hint');
  } else {
    el('p', 'Bir konuya dokunarak o konudan hızlı pratik başlatabilirsin.', 'hint');
    const heat = el('div', '', 'heat-row');
    mastery.forEach((r) => {
      const pct = Math.round(r.ratio * 100);
      const hue = Math.round(r.ratio * 130);
      const cell = el('button', `${r.topic}\n%${pct} (${r.ok}/${r.n})`, 'heat-cell', heat);
      cell.type = 'button';
      cell.style.background = `hsl(${hue} 60% 34%)`;
      cell.setAttribute('aria-label', `${r.topic}: yüzde ${pct}, ${r.ok}/${r.n} doğru. Çalışmak için tıkla.`);
      cell.onclick = () => {
        const list = collectTopicQuestions(r.topic, r.base);
        if (list.length) round(list.slice(0, 8), 3, 1, r.topic, 'golem');
        else announceDash('Bu konu için kayıtlı soru bulunamadı.');
      };
    });

    // Horizontal SVG Mastery Bar Chart (up to 8 weakest topics)
    const chartRows = mastery.slice(0, 8);
    const W = 360;
    const rowH = 24;
    const padY = 12;
    const H = padY * 2 + chartRows.length * rowH;
    const labelW = 122;
    const barX = labelW + 6;
    const barW = W - barX - 44;

    el('h3', 'En zayıf konular (ustalık grafiği)');
    const barSvg = svgEl('svg', {
      viewBox: `0 0 ${W} ${H}`,
      class: 'chart',
      role: 'img',
      'aria-label': 'Konu ustalık çubuk grafiği'
    }, $('game'));
    svgEl('rect', { x: 0, y: 0, width: W, height: H, rx: 10, fill: 'var(--card)', stroke: 'var(--ink)', 'stroke-width': 1.5 }, barSvg);

    chartRows.forEach((r, idx) => {
      const y = padY + idx * rowH;
      const pct = Math.round(r.ratio * 100);
      const hue = Math.round(r.ratio * 130);
      const shortName = r.topic.length > 18 ? r.topic.slice(0, 17) + '…' : r.topic;
      const g = svgEl('g', {}, barSvg);
      svgEl('title', {}, g, `${r.topic}: %${pct} (${r.ok}/${r.n})`);
      svgEl('text', { x: 10, y: y + 15, 'font-size': 10, fill: 'currentColor' }, g, shortName);
      svgEl('rect', { x: barX, y: y + 5, width: barW, height: 12, rx: 6, fill: 'var(--rule)' }, g);
      svgEl('rect', { x: barX, y: y + 5, width: Math.max(4, Math.round(barW * r.ratio)), height: 12, rx: 6, fill: `hsl(${hue} 60% 40%)` }, g);
      svgEl('text', { x: W - 10, y: y + 15, 'font-size': 10, 'text-anchor': 'end', fill: 'currentColor' }, g, `%${pct}`);
    });
  }

  // Session Accuracy Trend SVG
  el('h3', 'Oturum isabet trendi');
  if (S.sessions.length < 2) {
    el('p', 'Trend grafiği için en az 2 oturum tamamla.', 'hint');
  } else {
    const recent = S.sessions.slice(-14);
    const W = 360;
    const H = 136;
    const padL = 30;
    const padR = 16;
    const padY = 18;
    const baseY = H - padY;
    const svg = svgEl('svg', {
      viewBox: `0 0 ${W} ${H}`,
      class: 'chart',
      role: 'img',
      'aria-label': 'Oturum isabet trend grafiği'
    }, $('game'));
    svgEl('rect', { x: 0, y: 0, width: W, height: H, rx: 10, fill: 'var(--card)', stroke: 'var(--ink)', 'stroke-width': 1.5 }, svg);
    [0, 50, 100].forEach((pct) => {
      const y = baseY - ((H - 2 * padY) * pct) / 100;
      svgEl('line', { x1: padL, y1: y, x2: W - padR, y2: y, stroke: 'var(--rule)', 'stroke-width': 1 }, svg);
      svgEl('text', { x: 4, y: y + 4, 'font-size': 9, fill: 'currentColor' }, svg, pct + '%');
    });
    const pts = recent.map((s, i) => {
      const x = padL + (i * (W - padL - padR)) / Math.max(1, recent.length - 1);
      const total = Math.max(1, Number(s.total) || 1);
      const ok = Math.max(0, Number(s.ok) || 0);
      const ratio = Math.min(1, ok / total);
      const y = baseY - (H - 2 * padY) * ratio;
      return { x, y, pct: Math.round(ratio * 100), mode: s.mode || 'Oturum' };
    });
    const areaPts = [
      `${pts[0].x},${baseY}`,
      ...pts.map((p) => `${p.x},${p.y}`),
      `${pts[pts.length - 1].x},${baseY}`
    ].join(' ');
    svgEl('polygon', { fill: 'var(--ok)', 'fill-opacity': '0.16', points: areaPts }, svg);
    svgEl('polyline', { fill: 'none', stroke: 'var(--ok)', 'stroke-width': 3, points: pts.map((p) => `${p.x},${p.y}`).join(' ') }, svg);
    pts.forEach((p) => {
      const c = svgEl('circle', { cx: p.x, cy: p.y, r: 4, fill: p.pct >= 70 ? 'var(--ok)' : 'var(--bad)' }, svg);
      svgEl('title', {}, c, `%${p.pct} · ${p.mode}`);
    });
  }

  // Recent Sessions Breakdown (last 5)
  if (S.sessions.length) {
    el('h3', 'Son oturumlar');
    const list = el('div', '', 'session-list');
    S.sessions.slice(-5).reverse().forEach((s) => {
      const total = Math.max(1, Number(s.total) || 1);
      const ok = Math.max(0, Number(s.ok) || 0);
      const pct = Math.round(Math.min(1, ok / total) * 100);
      const row = el('div', '', 'session-row', list);
      el('strong', s.mode || 'Oturum', '', row);
      el('span', `${ok}/${total} (%${pct})`, '', row);
      el('span', `+${Number(s.xp) || 0} XP`, 'pill ' + (pct >= 70 ? 'badge' : 'warn'), row);
    });
  }

  const dashMsg = el('p', '', 'hint');
  dashMsg.id = 'dash-msg';
  dashMsg.setAttribute('role', 'status');
  dashMsg.setAttribute('aria-live', 'polite');
  dashMsg.setAttribute('aria-atomic', 'true');

  const back = el('button', 'Geri', 'main');
  back.type = 'button';
  back.dataset.back = '1';
  back.onclick = () => {
    if (S.qs?.length) menu();
    else {
      $('game').hidden = true;
      $('start').hidden = false;
      S.nav.showLib();
    }
  };
}

// === Study Sprint / Pomodoro HUD Timer (independent of game view resets) ===
function loadSprintCfg() {
  try {
    const raw = localStorage.getItem(SPRINT_CFG_STORAGE);
    if (raw) {
      const parsed = JSON.parse(raw);
      return {
        workMin: Math.max(1, Math.min(120, Number(parsed?.workMin) || 25)),
        breakMin: Math.max(1, Math.min(60, Number(parsed?.breakMin) || 5))
      };
    }
  } catch {}
  return { workMin: 25, breakMin: 5 };
}

function saveSprintCfg(workMin, breakMin) {
  try {
    localStorage.setItem(SPRINT_CFG_STORAGE, JSON.stringify({ workMin, breakMin }));
  } catch {}
}

export function initSprintTimer() {
  const pill = $('sprint-pill');
  const cfg = $('sprint-cfg');
  if (!pill) return;

  const saved = loadSprintCfg();
  let running = false;
  let isBreak = false;
  let workMin = saved.workMin;
  let breakMin = saved.breakMin;
  let leftSec = workMin * 60;
  let iv = 0;

  if ($('sp-work')) $('sp-work').value = String(workMin);
  if ($('sp-break')) $('sp-break').value = String(breakMin);

  const fmt = (s) => String(Math.floor(s / 60)).padStart(2, '0') + ':' + String(s % 60).padStart(2, '0');
  const announce = (text) => {
    const live = $('sprint-live');
    if (live) live.textContent = text;
    const status = $('msg');
    if (status && $('start') && !$('start').hidden) status.textContent = text;
  };
  const paint = () => {
    pill.className = 'sprint-pill ' + (running ? (isBreak ? 'break' : 'work') : '');
    const lbl = $('sprint-time');
    if (lbl) lbl.textContent = (isBreak ? 'Mola ' : '') + fmt(Math.max(0, leftSec));
    const toggle = $('sprint-toggle');
    if (toggle) {
      toggle.textContent = running ? '⏸' : '▶';
      toggle.setAttribute('aria-pressed', String(running));
    }
  };
  const stop = () => {
    clearInterval(iv);
    iv = 0;
    running = false;
    paint();
  };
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
        announce(isBreak ? 'Sprint bitti! Mola zamanı.' : 'Mola bitti! Yeni sprint başladı.');
      }
      paint();
    }, 1000);
  };

  const openBtn = $('sprint-open');
  const setCfgOpen = (open) => {
    if (cfg) cfg.hidden = !open;
    if (openBtn) openBtn.setAttribute('aria-expanded', String(open));
  };

  $('sprint-toggle').onclick = () => (running ? stop() : start());
  $('sprint-reset').onclick = () => {
    stop();
    isBreak = false;
    leftSec = workMin * 60;
    paint();
  };
  if (openBtn) {
    openBtn.setAttribute('aria-expanded', 'false');
    openBtn.onclick = () => setCfgOpen(Boolean(cfg?.hidden));
  }
  if ($('sprint-apply')) {
    $('sprint-apply').onclick = () => {
      const w = Math.max(1, Math.min(120, Number($('sp-work')?.value) || 25));
      const b = Math.max(1, Math.min(60, Number($('sp-break')?.value) || 5));
      workMin = w;
      breakMin = b;
      saveSprintCfg(workMin, breakMin);
      stop();
      isBreak = false;
      leftSec = workMin * 60;
      setCfgOpen(false);
      paint();
      announce(`Sprint süresi ${workMin}/${breakMin} dakika olarak ayarlandı.`);
    };
  }
  if (cfg) {
    cfg.querySelectorAll('[data-preset]').forEach((btn) => {
      btn.onclick = () => {
        const [w, b] = btn.dataset.preset.split('/').map(Number);
        if ($('sp-work')) $('sp-work').value = String(w);
        if ($('sp-break')) $('sp-break').value = String(b);
        $('sprint-apply')?.click();
      };
    });
  }
  paint();
}

// === Diagnostics Panel ===
export async function refreshDiagnostics() {
  const grid = $('diag-grid');
  if (!grid) return;

  const est = await getStorageEstimate();
  const usageStr = est && Number.isFinite(est.usage) && Number.isFinite(est.quota)
    ? `${(est.usage / 1024).toFixed(1)} KB / ${(est.quota / (1024 * 1024)).toFixed(0)} MB (${est.quota > 0 ? ((est.usage / est.quota) * 100).toFixed(1) : '0.0'}%)`
    : 'Ölçülemedi';

  let swStatus = 'Desteklenmiyor';
  try {
    if (typeof navigator !== 'undefined' && 'serviceWorker' in navigator) {
      if (navigator.serviceWorker.controller) {
        swStatus = 'Aktif';
      } else {
        const reg = await navigator.serviceWorker.getRegistration?.();
        swStatus = reg ? 'Kayıtlı (yenileme bekleniyor)' : 'Kayıtsız';
      }
    }
  } catch {
    swStatus = 'Bilinmiyor';
  }

  let cacheKeys = SW_CACHE_VERSION;
  try {
    if (typeof caches !== 'undefined') {
      cacheKeys = (await caches.keys()).join(', ') || SW_CACHE_VERSION;
    }
  } catch {}

  const proxyInfo = isLocalHost()
    ? ((await checkLocalProxy())?.active ? 'Aktif (127.0.0.1)' : 'Kapalı')
    : 'Statik barındırma';

  const srcMap = {
    claude: 'Claude ortamı',
    localStorage: 'Tarayıcı (kayıtlı)',
    sessionStorage: 'Oturum',
    memory: 'Bellek',
    env: '.env (sunucu)',
    none: 'Yok'
  };

  grid.textContent = '';
  [
    ['Depolama', getBackend()],
    ['Kullanım', usageStr],
    ['Aktif Ders', `${S.folder || 'Genel'} (${S.lib?.length || 0} doküman · ${S.allCourseQs?.length || S.qs?.length || 0} soru)`],
    ['Service Worker', swStatus],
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
  if ($('diag-refresh')) $('diag-refresh').onclick = refreshDiagnostics;

  if ($('diag-sw-update')) {
    $('diag-sw-update').onclick = async () => {
      const dmsg = $('dmsg');
      if (typeof navigator === 'undefined' || !('serviceWorker' in navigator)) {
        if (dmsg) dmsg.textContent = 'Bu tarayıcı Service Worker desteklemiyor.';
        return;
      }
      try {
        const reg = await navigator.serviceWorker.getRegistration();
        if (!reg) {
          if (dmsg) dmsg.textContent = 'Kayıtlı Service Worker bulunamadı.';
          return;
        }
        await reg.update();
        if (dmsg) dmsg.textContent = 'Önbellek güncelleme kontrolü tamamlandı. Yeni sürüm varsa sayfayı yenile.';
      } catch {
        if (dmsg) dmsg.textContent = 'Önbellek güncellenemedi (çevrimdışı olabilirsin).';
      }
      refreshDiagnostics();
    };
  }

  if ($('diag-migrate')) {
    $('diag-migrate').onclick = async () => {
      const n = await migrateFromV1(true);
      await loadFolderState(S.folder);
      S.nav.showLib();
      S.nav.showFolders();
      if ($('dmsg')) {
        $('dmsg').textContent = n ? `${n} eski (v1) kayıt aktarıldı.` : 'Aktarılacak yeni v1 kayıt bulunamadı.';
      }
      refreshDiagnostics();
    };
  }

  if ($('diag-box')) {
    $('diag-box').ontoggle = () => {
      if ($('diag-box').open) refreshDiagnostics();
    };
  }
}
