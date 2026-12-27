// Optional Web Audio API tactile sound synthesizer
// Respects mute preference, Okuma modu (data-calm), and prefers-reduced-motion.
// Automatically stops/disconnects active nodes on view transitions via registerViewCleanup.

import { registerViewCleanup } from './state.js';

const MUTE_KEY = 'mute';
const activeNodes = new Set();
let ctx = null;
let muted = false;

try {
  muted = localStorage.getItem(MUTE_KEY) === '1';
} catch {}

export function isMuted() {
  return muted;
}

export function setMuted(val) {
  muted = Boolean(val);
  try { localStorage.setItem(MUTE_KEY, muted ? '1' : '0'); } catch {}
  return muted;
}

function canPlay() {
  if (muted) return false;
  try {
    if (document.documentElement.hasAttribute('data-calm')) return false;
    if (window.matchMedia?.('(prefers-reduced-motion: reduce)').matches) return false;
  } catch {}
  return typeof AudioContext !== 'undefined' || typeof webkitAudioContext !== 'undefined';
}

function ensureCtx() {
  if (!canPlay()) return null;
  if (!ctx) {
    try {
      const AC = typeof AudioContext !== 'undefined' ? AudioContext : webkitAudioContext;
      ctx = new AC();
    } catch {
      return null;
    }
  }
  if (ctx.state === 'suspended') {
    ctx.resume().catch(() => {});
  }
  return ctx;
}

function tone(c, freq, dur, type = 'triangle', gainPeak = 0.08, delay = 0, freqEnd = null) {
  const t0 = c.currentTime + delay;
  const osc = c.createOscillator();
  const gain = c.createGain();
  osc.type = type;
  osc.frequency.setValueAtTime(freq, t0);
  if (freqEnd !== null) osc.frequency.exponentialRampToValueAtTime(Math.max(40, freqEnd), t0 + dur);
  gain.gain.setValueAtTime(0.0001, t0);
  gain.gain.linearRampToValueAtTime(gainPeak, t0 + 0.01);
  gain.gain.exponentialRampToValueAtTime(0.0001, t0 + dur);
  osc.connect(gain);
  gain.connect(c.destination);
  const entry = { osc, gain };
  activeNodes.add(entry);
  osc.onended = () => {
    activeNodes.delete(entry);
    try { osc.disconnect(); } catch {}
    try { gain.disconnect(); } catch {}
  };
  osc.start(t0);
  osc.stop(t0 + dur + 0.02);
}

export function stopAllSounds() {
  for (const entry of activeNodes) {
    try { entry.osc.stop(); } catch {}
    try { entry.osc.disconnect(); } catch {}
    try { entry.gain.disconnect(); } catch {}
  }
  activeNodes.clear();
}

registerViewCleanup(stopAllSounds);

export function playSound(kind) {
  const c = ensureCtx();
  if (!c) return;
  try {
    switch (kind) {
      case 'hit':
        tone(c, 520, 0.09, 'triangle', 0.08, 0, 740);
        break;
      case 'shield':
        tone(c, 340, 0.14, 'sine', 0.09, 0, 620);
        tone(c, 680, 0.1, 'triangle', 0.06, 0.06, 920);
        break;
      case 'crit':
        tone(c, 587, 0.1, 'square', 0.055, 0, 880);
        tone(c, 880, 0.14, 'triangle', 0.085, 0.06, 1175);
        tone(c, 1175, 0.16, 'sine', 0.07, 0.12);
        break;
      case 'miss':
        tone(c, 240, 0.18, 'sawtooth', 0.045, 0, 120);
        break;
      case 'flip':
        tone(c, 420, 0.06, 'sine', 0.05, 0, 600);
        break;
      case 'levelUp':
      case 'victory':
        tone(c, 523, 0.12, 'triangle', 0.08, 0);
        tone(c, 659, 0.12, 'triangle', 0.08, 0.1);
        tone(c, 784, 0.16, 'triangle', 0.08, 0.2);
        tone(c, 1047, 0.26, 'sine', 0.09, 0.32);
        break;
      case 'tick':
        tone(c, 880, 0.04, 'sine', 0.03);
        break;
      default:
        break;
    }
  } catch {}
}
