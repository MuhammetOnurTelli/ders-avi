// Rich Media, Code & Math Renderer + Web Speech API (TTS & Turkish STT)
// Strictly safe DOM construction (never innerHTML) and automatic view-switch cleanup.

import { registerViewCleanup } from './state.js';

const TTS_RATE_KEY = 'tts_rate';
const MATH_SYMBOLS = [
  [/\\Rightarrow/g, '⇒'],
  [/\\rightarrow|\\to\b/g, '→'],
  [/\\leftarrow/g, '←'],
  [/\\leftrightarrow/g, '↔'],
  [/\\leq|\\le\b/g, '≤'],
  [/\\geq|\\ge\b/g, '≥'],
  [/\\neq|\\ne\b/g, '≠'],
  [/\\approx/g, '≈'],
  [/\\equiv/g, '≡'],
  [/\\times/g, '×'],
  [/\\cdot/g, '·'],
  [/\\pm/g, '±'],
  [/\\div/g, '÷'],
  [/\\infty/g, '∞'],
  [/\\alpha/g, 'α'],
  [/\\beta/g, 'β'],
  [/\\gamma/g, 'γ'],
  [/\\delta/g, 'δ'],
  [/\\Delta/g, 'Δ'],
  [/\\theta/g, 'θ'],
  [/\\lambda/g, 'λ'],
  [/\\mu/g, 'μ'],
  [/\\pi/g, 'π'],
  [/\\sigma/g, 'σ'],
  [/\\Sigma/g, 'Σ'],
  [/\\omega/g, 'ω'],
  [/\\Omega/g, 'Ω'],
  [/\\sum/g, '∑'],
  [/\\prod/g, '∏'],
  [/\\int/g, '∫'],
  [/\\in\b/g, '∈'],
  [/\\notin/g, '∉'],
  [/\\subset/g, '⊂'],
  [/\\cup/g, '∪'],
  [/\\cap/g, '∩']
];

export function formatMathText(raw) {
  let s = String(raw || '');
  s = s.replace(/\\frac\{([^{}]+)\}\{([^{}]+)\}/g, '($1)/($2)');
  s = s.replace(/\\sqrt\{([^{}]+)\}/g, '√($1)');
  for (const [re, rep] of MATH_SYMBOLS) s = s.replace(re, rep);
  return s;
}

function appendMathNode(parent, rawExpr) {
  const span = document.createElement('span');
  span.className = 'math-expr';
  const expr = formatMathText(rawExpr);
  const re = /(\^\{[^{}]+\}|_\{[^{}]+\}|\^[A-Za-z0-9+\-]|_[A-Za-z0-9+\-])/g;
  let last = 0;
  let m;
  while ((m = re.exec(expr)) !== null) {
    if (m.index > last) span.append(document.createTextNode(expr.slice(last, m.index)));
    const tok = m[0];
    const isSup = tok[0] === '^';
    const el = document.createElement(isSup ? 'sup' : 'sub');
    el.textContent = tok[1] === '{' ? tok.slice(2, -1) : tok.slice(1);
    span.append(el);
    last = re.lastIndex;
  }
  if (last < expr.length) span.append(document.createTextNode(expr.slice(last)));
  parent.append(span);
}

function appendInline(parent, text) {
  const s = String(text || '');
  // Priority: inline code -> $math$ -> \(math\) -> ==highlight== -> **bold**
  const re = /(`[^`\n]+`|\$[^$\n]+\$|\\\([^\n]+?\\\)|==[^=\n]+==|\*\*[^*\n]+\*\*)/g;
  let last = 0;
  let m;
  while ((m = re.exec(s)) !== null) {
    if (m.index > last) appendPlainWithBreaks(parent, s.slice(last, m.index));
    const tok = m[0];
    if (tok.startsWith('`')) {
      const code = document.createElement('code');
      code.className = 'ic';
      code.textContent = tok.slice(1, -1);
      parent.append(code);
    } else if (tok.startsWith('$')) {
      appendMathNode(parent, tok.slice(1, -1));
    } else if (tok.startsWith('\\(')) {
      appendMathNode(parent, tok.slice(2, -2));
    } else if (tok.startsWith('==')) {
      const mark = document.createElement('mark');
      mark.className = 'hl-def';
      mark.textContent = tok.slice(2, -2);
      parent.append(mark);
    } else if (tok.startsWith('**')) {
      const strong = document.createElement('strong');
      strong.textContent = tok.slice(2, -2);
      parent.append(strong);
    }
    last = re.lastIndex;
  }
  if (last < s.length) appendPlainWithBreaks(parent, s.slice(last));
}

function appendPlainWithBreaks(parent, chunk) {
  const parts = String(chunk).split('\n');
  parts.forEach((p, idx) => {
    if (idx > 0) parent.append(document.createElement('br'));
    if (p) parent.append(document.createTextNode(p));
  });
}

export function renderRich(container, text) {
  if (!container) return container;
  container.textContent = '';
  const src = String(text || '');
  const fenceRe = /```[a-zA-Z0-9_-]*\n?([\s\S]*?)```/g;
  let last = 0;
  let m;
  while ((m = fenceRe.exec(src)) !== null) {
    if (m.index > last) appendInline(container, src.slice(last, m.index));
    const pre = document.createElement('pre');
    pre.className = 'code-blk';
    const code = document.createElement('code');
    code.textContent = m[1].replace(/\n$/, '');
    pre.append(code);
    container.append(pre);
    last = fenceRe.lastIndex;
  }
  if (last < src.length) appendInline(container, src.slice(last));
  return container;
}

// === Web Speech API Text-to-Speech (TTS) ===
export function isTtsSupported() {
  try {
    return typeof window !== 'undefined' && 'speechSynthesis' in window && typeof SpeechSynthesisUtterance !== 'undefined';
  } catch {
    return false;
  }
}

export function getSpeechRate() {
  try {
    const v = Number(localStorage.getItem(TTS_RATE_KEY));
    if (Number.isFinite(v) && v >= 0.8 && v <= 1.5) return v;
  } catch {}
  return 1.0;
}

export function setSpeechRate(rate) {
  const clean = Math.max(0.8, Math.min(1.5, Number(rate) || 1.0));
  try { localStorage.setItem(TTS_RATE_KEY, String(clean)); } catch {}
  return clean;
}

let activeSpeakBtn = null;

function cleanForSpeech(text) {
  return String(text || '')
    .replace(/```[a-zA-Z0-9_-]*\n?/g, ' ')
    .replace(/```/g, ' ')
    .replace(/[`*$]/g, '')
    .replace(/==/g, '')
    .replace(/\\\(|\\\)/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

export function stopSpeech() {
  try {
    if (typeof window !== 'undefined' && window.speechSynthesis) {
      window.speechSynthesis.cancel();
    }
  } catch {}
  if (activeSpeakBtn) {
    activeSpeakBtn.textContent = '🔊 Sesli Oku';
    activeSpeakBtn.setAttribute('aria-pressed', 'false');
    activeSpeakBtn = null;
  }
}

export function speakText(text, { rate, onStart, onEnd, btn } = {}) {
  if (!isTtsSupported()) return false;
  const cleaned = cleanForSpeech(text);
  if (!cleaned) return false;
  stopSpeech();
  try {
    const u = new SpeechSynthesisUtterance(cleaned);
    u.lang = 'tr-TR';
    u.rate = Math.max(0.8, Math.min(1.5, Number(rate ?? getSpeechRate()) || 1.0));
    const voices = window.speechSynthesis.getVoices?.() || [];
    const trVoice = voices.find((v) => /^tr(-|_)/i.test(v.lang));
    if (trVoice) u.voice = trVoice;
    if (btn) {
      activeSpeakBtn = btn;
      btn.textContent = '⏹ Durdur';
      btn.setAttribute('aria-pressed', 'true');
    }
    u.onstart = () => { if (onStart) onStart(); };
    u.onend = () => {
      if (activeSpeakBtn === btn) {
        activeSpeakBtn = null;
        if (btn) {
          btn.textContent = '🔊 Sesli Oku';
          btn.setAttribute('aria-pressed', 'false');
        }
      }
      if (onEnd) onEnd();
    };
    u.onerror = () => {
      if (activeSpeakBtn === btn) {
        activeSpeakBtn = null;
        if (btn) {
          btn.textContent = '🔊 Sesli Oku';
          btn.setAttribute('aria-pressed', 'false');
        }
      }
      if (onEnd) onEnd();
    };
    window.speechSynthesis.speak(u);
    return true;
  } catch {
    return false;
  }
}

export function makeSpeakControls(getTextFn) {
  const wrap = document.createElement('div');
  wrap.className = 'tts-bar';
  if (!isTtsSupported()) return wrap;

  const btn = document.createElement('button');
  btn.type = 'button';
  btn.className = 'small';
  btn.textContent = '🔊 Sesli Oku';
  btn.setAttribute('aria-pressed', 'false');

  const sel = document.createElement('select');
  sel.className = 'small-sel';
  sel.setAttribute('aria-label', 'Okuma hızı');
  const curRate = getSpeechRate();
  [0.8, 1.0, 1.25, 1.5].forEach((r) => {
    const opt = document.createElement('option');
    opt.value = String(r);
    opt.textContent = `${r}x`;
    opt.selected = Math.abs(r - curRate) < 0.05;
    sel.append(opt);
  });
  sel.onchange = () => setSpeechRate(Number(sel.value));

  btn.onclick = (e) => {
    e.stopPropagation();
    if (activeSpeakBtn === btn) {
      stopSpeech();
      return;
    }
    const text = typeof getTextFn === 'function' ? getTextFn() : '';
    speakText(text, { rate: Number(sel.value), btn });
  };

  wrap.append(btn, sel);
  return wrap;
}

// === Web Speech API Turkish Speech-to-Text (STT) ===
let activeRec = null;

export function isSttSupported() {
  try {
    return typeof window !== 'undefined' && Boolean(window.SpeechRecognition || window.webkitSpeechRecognition);
  } catch {
    return false;
  }
}

export function stopRecognition() {
  if (activeRec) {
    try { activeRec.abort(); } catch {}
    activeRec = null;
  }
}

export function bindVoiceInput(btn, textarea, statusEl, onUsed) {
  if (!btn) return;
  if (!isSttSupported()) {
    btn.disabled = true;
    btn.title = 'Bu tarayıcı Türkçe sesle yazmayı desteklemiyor.';
    btn.textContent = '🎤 Desteklenmiyor';
    return;
  }
  let listening = false;
  btn.setAttribute('aria-pressed', 'false');
  btn.onclick = () => {
    if (listening) {
      stopRecognition();
      listening = false;
      btn.textContent = '🎤 Sesle Anlat (tr-TR)';
      btn.setAttribute('aria-pressed', 'false');
      if (statusEl) statusEl.textContent = 'Mikrofon kapatıldı.';
      return;
    }
    try {
      const SR = window.SpeechRecognition || window.webkitSpeechRecognition;
      const rec = new SR();
      rec.lang = 'tr-TR';
      rec.continuous = true;
      rec.interimResults = false;
      activeRec = rec;
      listening = true;
      btn.textContent = '⏹ Dinleniyor…';
      btn.setAttribute('aria-pressed', 'true');
      if (statusEl) statusEl.textContent = 'Türkçe konuşabilirsin…';

      rec.onresult = (ev) => {
        let chunk = '';
        for (let i = ev.resultIndex; i < ev.results.length; i++) {
          if (ev.results[i].isFinal) chunk += ev.results[i][0].transcript + ' ';
        }
        if (chunk.trim() && textarea) {
          textarea.value = (textarea.value ? textarea.value.trim() + ' ' : '') + chunk.trim();
          if (onUsed) onUsed();
        }
      };
      rec.onerror = () => {
        listening = false;
        activeRec = null;
        btn.textContent = '🎤 Sesle Anlat (tr-TR)';
        btn.setAttribute('aria-pressed', 'false');
        if (statusEl) statusEl.textContent = 'Ses tanıma başlatılamadı (mikrofon iznini kontrol et).';
      };
      rec.onend = () => {
        listening = false;
        if (activeRec === rec) activeRec = null;
        btn.textContent = '🎤 Sesle Anlat (tr-TR)';
        btn.setAttribute('aria-pressed', 'false');
      };
      rec.start();
    } catch {
      listening = false;
      activeRec = null;
      if (statusEl) statusEl.textContent = 'Ses tanıma açılamadı.';
    }
  };
}

// Cancel TTS & STT cleanly on every view switch
registerViewCleanup(() => {
  stopSpeech();
  stopRecognition();
});
