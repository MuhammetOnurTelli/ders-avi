// Question Bank Manager & Cross-Note "Genel Ders Karması" Quiz (no AI required for edits/additions)

import { S, $, el, qid, resetView, validQuestion, mix } from './state.js';
import { listNotes, listAllSets, getSet, putSet, docSetKey, manualSetKey, saveActiveDeck, syncQuestionAcrossStores } from './db.js';
import { rebuildCoursePool } from './ai.js';
import { renderRich } from './rich.js';
import { playSound } from './audio.js';

export async function collectCourseQuestions(folder = S.folder) {
  if (Array.isArray(S.allCourseQs) && S.allCourseQs.length && folder === S.folder) {
    return [...S.allCourseQs];
  }
  const pool = new Map();
  const addQ = (q) => {
    if (validQuestion(q) && !pool.has(qid(q))) pool.set(qid(q), q);
  };
  (S.qs || []).forEach(addQ);
  (S.sr || []).forEach((x) => addQ(x?.s));
  (S.mistakes || []).forEach(addQ);
  (S.weakPack || []).forEach(addQ);

  try {
    const notes = await listNotes(folder);
    const noteHashes = new Set(notes.map((n) => n.hash).filter(Boolean));
    const sets = await listAllSets();
    const manualKey = 'set:manual:' + (folder || 'genel');
    for (const row of sets) {
      if (!row?.data?.s) continue;
      const matchesFolder =
        row.id === manualKey ||
        [...noteHashes].some((h) => row.id.includes(h));
      if (matchesFolder) {
        row.data.s.forEach(addQ);
      }
    }
  } catch {}
  return [...pool.values()];
}

export async function courseMixQuiz() {
  resetView();
  $('start').hidden = true;
  $('game').hidden = false;
  $('game').textContent = '';

  const pool = await collectCourseQuestions(S.folder);
  if (!pool.length) {
    el('h2', '🔀 Genel Ders Karması');
    el('p', 'Bu derste henüz kayıtlı soru bulunamadı. Önce bir not yükle veya Soru Bankası Yöneticisinden manuel soru ekle.', 'hint');
    const back = el('button', 'Geri', 'main');
    back.type = 'button';
    back.dataset.back = '1';
    back.onclick = () => {
      if (S.qs?.length) S.nav.menu();
      else { $('game').hidden = true; $('start').hidden = false; S.nav.showLib(); }
    };
    return;
  }
  const mixed = mix(pool).slice(0, 20);
  S.nav.round(mixed, 4, 1.2, (S.folder || 'Genel') + ' Karma', 'octopus');
}

export function bankManager(initialTab = 'questions') {
  resetView();
  $('start').hidden = true;
  $('game').hidden = false;

  let activeTab = initialTab === 'pairs' ? 'pairs' : 'questions';
  let query = '';
  let topicFilter = '__all__';
  let docFilter = '__all__';
  let editingQIdx = -1;
  let editingPIdx = -1;
  let addingQ = false;
  let addingP = false;

  const persistManualAdd = async (newQ = null, newPair = null) => {
    const mKey = manualSetKey(S.folder);
    const prev = (await getSet(mKey)) || { s: [], p: [] };
    const s = Array.isArray(prev.s) ? [...prev.s] : [];
    const p = Array.isArray(prev.p) ? [...prev.p] : [];
    if (newQ) s.unshift(newQ);
    if (newPair) p.unshift(newPair);
    await putSet(mKey, { ...prev, s, p });
    await rebuildCoursePool(S.folder);
  };

  const replaceOrDeleteQuestion = async (origQ, replacement = null) => {
    const ownerKey = origQ?.docId ? docSetKey(origQ.docId) : manualSetKey(S.folder);
    const prev = await getSet(ownerKey);
    if (prev && Array.isArray(prev.s)) {
      const targetId = qid(origQ);
      const nextS = replacement
        ? prev.s.map((item) => (qid(item) === targetId ? { ...replacement, docId: origQ.docId, docName: origQ.docName } : item))
        : prev.s.filter((item) => qid(item) !== targetId);
      await putSet(ownerKey, { ...prev, s: nextS });
    }
    await rebuildCoursePool(S.folder);
  };

  const paint = () => {
    $('game').textContent = '';
    const head = el('div', '', 'mon-head');
    el('h2', `📚 Soru Bankası (${(S.folder || 'Genel')})`, '', head);
    const back = el('button', 'Geri', 'small');
    back.type = 'button';
    back.dataset.back = '1';
    back.onclick = () => {
      if (S.qs?.length) S.nav.menu();
      else { $('game').hidden = true; $('start').hidden = false; S.nav.showLib(); }
    };
    head.append(back);

    const tabs = el('div', '', 'tabs');
    const qTab = el('button', `Sorular (${S.qs?.length || 0})`, '', tabs);
    qTab.type = 'button';
    qTab.setAttribute('aria-pressed', String(activeTab === 'questions'));
    qTab.onclick = () => { activeTab = 'questions'; query = ''; editingQIdx = -1; addingQ = false; paint(); };
    const pTab = el('button', `Kavramlar (${S.pairs?.length || 0})`, '', tabs);
    pTab.type = 'button';
    pTab.setAttribute('aria-pressed', String(activeTab === 'pairs'));
    pTab.onclick = () => { activeTab = 'pairs'; query = ''; editingPIdx = -1; addingP = false; paint(); };

    if (activeTab === 'questions') renderQuestionsTab();
    else renderPairsTab();
  };

  const renderQuestionsTab = () => {
    const qs = Array.isArray(S.qs) ? S.qs : (S.qs = []);
    const starred = qs.filter((q) => q?.starred);

    const bar = el('div', '', 'row');
    const sIn = document.createElement('input');
    sIn.type = 'search';
    sIn.placeholder = 'Sorularda ara…';
    sIn.setAttribute('aria-label', 'Sorularda ara');
    sIn.value = query;
    sIn.style.flex = '1';
    bar.append(sIn);

    const tSel = document.createElement('select');
    tSel.className = 'small-sel';
    tSel.setAttribute('aria-label', 'Konu filtresi');
    const topics = [...new Set(qs.map((q) => q.t || 'Genel'))];
    [['__all__', 'Tüm konular'], ['__star__', `⭐ Yıldızlı (${starred.length})`], ...topics.map((t) => [t, t])].forEach(([v, l]) => {
      const opt = document.createElement('option');
      opt.value = v;
      opt.textContent = l;
      opt.selected = v === topicFilter;
      tSel.append(opt);
    });
    tSel.onchange = () => { topicFilter = tSel.value; paintList(); };
    bar.append(tSel);

    const docNames = [...new Set(qs.map((q) => q.docName || '').filter(Boolean))];
    if (docNames.length) {
      const dSel = document.createElement('select');
      dSel.className = 'small-sel';
      dSel.setAttribute('aria-label', 'Doküman filtresi');
      [['__all__', 'Tüm dokümanlar'], ...docNames.map((d) => [d, d])].forEach(([v, l]) => {
        const opt = document.createElement('option');
        opt.value = v;
        opt.textContent = l;
        opt.selected = v === docFilter;
        dSel.append(opt);
      });
      dSel.onchange = () => { docFilter = dSel.value; paintList(); };
      bar.append(dSel);
    }

    const addBtn = el('button', addingQ ? 'Formu kapat' : '+ Manuel Soru', 'main', bar);
    addBtn.type = 'button';
    addBtn.onclick = () => { addingQ = !addingQ; paint(); };

    if (starred.length) {
      const stBtn = el('button', `⭐ Yıldızlıları Çalış (${starred.length})`, 'small', bar);
      stBtn.type = 'button';
      stBtn.onclick = () => S.nav.round(starred, 4, 1.2, 'Yıldızlılar', 'golem');
    }

    if (addingQ) {
      renderQuestionEditor(null, async (newQ) => {
        await persistManualAdd(newQ, null);
        playSound('hit');
        addingQ = false;
        paint();
      }, () => { addingQ = false; paint(); });
    }

    const listBox = el('div', '');
    sIn.oninput = () => { query = sIn.value; paintList(); };

    const paintList = () => {
      listBox.textContent = '';
      const ql = query.trim().toLocaleLowerCase('tr');
      const filtered = qs
        .map((q, idx) => ({ q, idx }))
        .filter(({ q }) => {
          if (topicFilter === '__star__' && !q.starred) return false;
          if (topicFilter !== '__all__' && topicFilter !== '__star__' && (q.t || 'Genel') !== topicFilter) return false;
          if (docFilter !== '__all__' && (q.docName || '') !== docFilter) return false;
          if (ql) {
            const hay = (q.q + ' ' + (q.o || []).join(' ') + ' ' + (q.t || '') + ' ' + (q.docName || '')).toLocaleLowerCase('tr');
            if (!hay.includes(ql)) return false;
          }
          return true;
        });

      if (!filtered.length) {
        el('p', 'Gösterilecek soru bulunamadı. Yapay zekâ çağırmadan "+ Manuel Soru" ile ekleyebilirsin.', 'hint', listBox);
        return;
      }

      filtered.forEach(({ q, idx }) => {
        if (editingQIdx === idx) {
          renderQuestionEditor(q, async (updated) => {
            await replaceOrDeleteQuestion(q, { ...updated, starred: Boolean(q.starred) });
            editingQIdx = -1;
            paint();
          }, () => { editingQIdx = -1; paintList(); }, listBox);
          return;
        }
        const card = el('div', '', 'bank-card', listBox);
        const meta = el('div', '', 'note-meta', card);
        el('span', q.t || 'Genel', 'pill active', meta);
        el('span', (q.type || 'mcq').toUpperCase(), 'pill', meta);
        if (q.src) el('span', '📄 ' + q.src, 'pill src-pill', meta);
        if (q.diff) el('span', q.diff === 'kolay' ? 'Kolay' : q.diff === 'sinav' ? 'Sınav' : 'Orta', 'pill diff-' + q.diff, meta);
        if (Array.isArray(q.oe) && q.oe.some(Boolean)) el('span', '✓ Şık açıklamalı', 'pill', meta);
        if (q.starred) el('span', '⭐ Yıldızlı', 'pill pin', meta);

        const qt = el('p', '', '', card);
        renderRich(qt, q.q);
        const ansP = el('p', 'Doğru cevap: ' + (q.o?.[q.a] ?? ''), 'hint', card);
        void ansP;

        const actions = el('div', '', 'row', card);
        const starBtn = el('button', q.starred ? '★ Yıldızı kaldır' : '☆ Yıldızla', 'small', actions);
        starBtn.type = 'button';
        starBtn.onclick = async () => {
          q.starred = !q.starred;
          await syncQuestionAcrossStores(q);
          paint();
        };
        const editBtn = el('button', 'Düzenle', 'small', actions);
        editBtn.type = 'button';
        editBtn.onclick = () => { editingQIdx = idx; paintList(); };
        const delBtn = el('button', 'Sil', 'small', actions);
        delBtn.type = 'button';
        delBtn.onclick = async () => {
          if (!delBtn.dataset.sure) { delBtn.dataset.sure = '1'; delBtn.textContent = 'Tekrar dokun'; return; }
          await replaceOrDeleteQuestion(q, null);
          paint();
        };
      });
    };

    paintList();
  };

  const renderQuestionEditor = (existing, onSave, onCancel, parent = $('game')) => {
    const form = el('div', '', 'bank-card', parent);
    el('strong', existing ? 'Soruyu Düzenle' : 'Yeni Manuel Soru Ekle (Yapay zekâ gerekmez)', '', form);

    const qIn = el('textarea', '', '', form);
    qIn.style.height = '72px';
    qIn.placeholder = 'Soru metni…';
    qIn.value = existing?.q || '';

    const opts = existing?.o ? [...existing.o] : ['', '', '', ''];
    while (opts.length < 2) opts.push('');
    const optRows = opts.slice(0, 4).map((val, i) => {
      const inp = document.createElement('input');
      inp.type = 'text';
      inp.placeholder = `Seçenek ${i + 1}`;
      inp.value = val;
      inp.style.width = '100%';
      inp.style.margin = '4px 0 2px';
      const oeInp = document.createElement('input');
      oeInp.type = 'text';
      oeInp.placeholder = `Seçenek ${i + 1} açıklaması (isteğe bağlı)`;
      oeInp.value = Array.isArray(existing?.oe) ? String(existing.oe[i] || '') : '';
      oeInp.style.width = '100%';
      oeInp.style.margin = '0 0 6px';
      oeInp.style.fontSize = '0.84rem';
      form.append(inp, oeInp);
      return { inp, oeInp };
    });

    const metaRow = el('div', '', 'row', form);
    const aSel = document.createElement('select');
    aSel.className = 'small-sel';
    aSel.setAttribute('aria-label', 'Doğru seçenek');
    optRows.forEach((_, i) => {
      const o = document.createElement('option');
      o.value = String(i);
      o.textContent = `Doğru: ${i + 1}. seçenek`;
      o.selected = (existing?.a || 0) === i;
      aSel.append(o);
    });
    const tIn = document.createElement('input');
    tIn.type = 'text';
    tIn.placeholder = 'Konu (ör. Ağ)';
    tIn.value = existing?.t || '';
    const typeSel = document.createElement('select');
    typeSel.className = 'small-sel';
    [['mcq', 'Çoktan Seçmeli'], ['tf', 'Doğru/Yanlış'], ['cloze', 'Boşluk'], ['compare', 'Karşılaştırma']].forEach(([v, l]) => {
      const o = document.createElement('option');
      o.value = v;
      o.textContent = l;
      o.selected = (existing?.type || 'mcq') === v;
      typeSel.append(o);
    });
    const diffSel = document.createElement('select');
    diffSel.className = 'small-sel';
    diffSel.setAttribute('aria-label', 'Zorluk');
    [['', 'Zorluk yok'], ['kolay', 'Kolay'], ['orta', 'Orta'], ['sinav', 'Sınav']].forEach(([v, l]) => {
      const o = document.createElement('option');
      o.value = v;
      o.textContent = l;
      o.selected = (existing?.diff || '') === v;
      diffSel.append(o);
    });
    metaRow.append(aSel, tIn, typeSel, diffSel);

    const eIn = document.createElement('input');
    eIn.type = 'text';
    eIn.placeholder = 'Genel açıklama (isteğe bağlı)';
    eIn.value = existing?.e || '';
    eIn.style.width = '100%';
    form.append(eIn);

    const srcIn = document.createElement('input');
    srcIn.type = 'text';
    srcIn.placeholder = 'Kaynak sayfa/bölüm (ör. Sayfa 4, isteğe bağlı)';
    srcIn.value = existing?.src || '';
    srcIn.style.width = '100%';
    srcIn.style.margin = '4px 0';
    form.append(srcIn);

    const msg = el('p', '', 'hint', form);
    const row = el('div', '', 'row', form);
    const saveBtn = el('button', 'Kaydet', 'main', row);
    saveBtn.type = 'button';
    saveBtn.onclick = () => {
      const qTxt = qIn.value.trim();
      const nonEmpty = optRows.map((r) => ({ text: r.inp.value.trim(), exp: r.oeInp.value.trim().slice(0, 220) })).filter((x) => x.text);
      const rawOpts = nonEmpty.map((x) => x.text);
      const rawOe = nonEmpty.map((x) => x.exp);
      const aIdx = Math.min(Number(aSel.value) || 0, Math.max(0, rawOpts.length - 1));
      const candidate = {
        type: typeSel.value || 'mcq',
        q: qTxt,
        o: rawOpts,
        a: aIdx,
        t: tIn.value.trim() || 'Genel',
        e: eIn.value.trim()
      };
      if (rawOe.some(Boolean)) candidate.oe = rawOe;
      if (srcIn.value.trim()) candidate.src = srcIn.value.trim().slice(0, 32);
      if (['kolay', 'orta', 'sinav'].includes(diffSel.value)) candidate.diff = diffSel.value;
      if (!validQuestion(candidate)) {
        msg.textContent = 'Geçerli soru metni ve en az 2 benzersiz seçenek gir.';
        return;
      }
      onSave(candidate);
    };
    const cancelBtn = el('button', 'Vazgeç', 'small', row);
    cancelBtn.type = 'button';
    cancelBtn.onclick = onCancel;
  };

  const renderPairsTab = () => {
    const pairs = Array.isArray(S.pairs) ? S.pairs : (S.pairs = []);
    const bar = el('div', '', 'row');
    const sIn = document.createElement('input');
    sIn.type = 'search';
    sIn.placeholder = 'Kavramlarda ara…';
    sIn.value = query;
    sIn.style.flex = '1';
    bar.append(sIn);
    const addBtn = el('button', addingP ? 'Formu kapat' : '+ Manuel Kavram', 'main', bar);
    addBtn.type = 'button';
    addBtn.onclick = () => { addingP = !addingP; paint(); };

    if (addingP) {
      const form = el('div', '', 'bank-card');
      const termIn = document.createElement('input');
      termIn.type = 'text';
      termIn.placeholder = 'Kavram';
      termIn.style.width = '100%';
      termIn.style.margin = '4px 0';
      const defIn = document.createElement('input');
      defIn.type = 'text';
      defIn.placeholder = 'Tanım';
      defIn.style.width = '100%';
      defIn.style.margin = '4px 0';
      form.append(termIn, defIn);
      const r = el('div', '', 'row', form);
      const sv = el('button', 'Kaydet', 'main', r);
      sv.type = 'button';
      sv.onclick = async () => {
        if (!termIn.value.trim() || !defIn.value.trim()) return;
        await persistManualAdd(null, [termIn.value.trim(), defIn.value.trim()]);
        playSound('hit');
        addingP = false;
        paint();
      };
    }

    const listBox = el('div', '');
    sIn.oninput = () => { query = sIn.value; paintPairs(); };

    const paintPairs = () => {
      listBox.textContent = '';
      const ql = query.trim().toLocaleLowerCase('tr');
      const filtered = pairs
        .map((p, idx) => ({ p, idx }))
        .filter(({ p }) => !ql || (String(p[0]) + ' ' + String(p[1])).toLocaleLowerCase('tr').includes(ql));
      if (!filtered.length) {
        el('p', 'Kavram bulunamadı. "+ Manuel Kavram" ile ekleyebilirsin.', 'hint', listBox);
        return;
      }
      filtered.forEach(({ p, idx }) => {
        const card = el('div', '', 'bank-card', listBox);
        if (editingPIdx === idx) {
          const ti = document.createElement('input');
          ti.value = p[0];
          ti.style.width = '100%';
          const di = document.createElement('input');
          di.value = p[1];
          di.style.width = '100%';
          di.style.margin = '4px 0';
          card.append(ti, di);
          const r = el('div', '', 'row', card);
          const sv = el('button', 'Kaydet', 'main', r);
          sv.type = 'button';
          sv.onclick = async () => {
            if (!ti.value.trim() || !di.value.trim()) return;
            S.pairs[idx] = [ti.value.trim(), di.value.trim()];
            await saveActiveDeck();
            editingPIdx = -1;
            paint();
          };
          const cn = el('button', 'Vazgeç', 'small', r);
          cn.type = 'button';
          cn.onclick = () => { editingPIdx = -1; paintPairs(); };
          return;
        }
        const tx = el('p', '', '', card);
        renderRich(tx, `**${p[0]}:** ${p[1]}`);
        const r = el('div', '', 'row', card);
        const ed = el('button', 'Düzenle', 'small', r);
        ed.type = 'button';
        ed.onclick = () => { editingPIdx = idx; paintPairs(); };
        const del = el('button', 'Sil', 'small', r);
        del.type = 'button';
        del.onclick = async () => {
          if (!del.dataset.sure) { del.dataset.sure = '1'; del.textContent = 'Tekrar dokun'; return; }
          S.pairs.splice(idx, 1);
          await saveActiveDeck();
          paint();
        };
      });
    };

    paintPairs();
  };

  paint();
}
