// Lia — app controller.
import { D, loadData, tetHeads, search, examplesFor, engEntry } from './dict.js';
import { translate, settings as tSettings } from './translate.js';
import { listen, speechSettings, MODELS, loadModel, modelState, onModelProgress, isDownloaded, pickEngine, correctTetun } from './speech.js';
import * as tts from './tts.js';
import { loadVoice } from './piper.js';
import * as store from './store.js';
import { escapeHtml as esc, fkey, words } from './text.js';
import { loadLearning } from './learn.js';
import { initVoices, renderVoices, collectingFor, saveConversationClip, confirmLastClip, learnTranslation, learnWord, updateChips, V } from './voices.js';
import { loadImage, readLines, guessLanguage, drawOverlay } from './ocr.js';
import { initListen, renderListen, isRecording } from './listen.js';
import { checkReadiness, selfTest } from './readiness.js';
import { GUIDE_HTML } from './guide.js';

const $ = (s, el = document) => el.querySelector(s);
const $$ = (s, el = document) => [...el.querySelectorAll(s)];
const LANG = { en: 'English', tet: 'Tetun' };

const state = {
  view: 'translate',
  dir: store.get('dir', 'en-tet'),
  result: null,
  rec: null,       // active recogniser controller
  recTarget: null, // 'main' | 'talk-en-tet' | 'talk-tet-en'
  talkFlip: store.get('talkFlip', true),
  autoSpeak: store.get('autoSpeak', false),
  talkLog: [],
  histFilter: 'all',
};

// ------------------------------------------------------------------ settings
function applySettings() {
  const s = store.get('settings', {});
  tSettings.gender = s.gender || 'm';
  tSettings.youForm = s.youForm || 'ita';
  speechSettings.engine = s.engine || 'auto';
  speechSettings.tetProxy = s.tetProxy || 'indonesian';
  tts.ttsSettings.tetVoice = s.tetVoice || 'system';
  const root = document.documentElement;
  if (s.theme && s.theme !== 'auto') root.dataset.theme = s.theme; else delete root.dataset.theme;
  if (s.size === 'large') root.dataset.size = 'large'; else delete root.dataset.size;
}
function setSetting(k, v) { const s = store.get('settings', {}); s[k] = v; store.set('settings', s); applySettings(); }

// ------------------------------------------------------------------ helpers
let toastTimer;
function toast(msg, ms = 2600) {
  const t = $('#toast'); t.textContent = msg; t.hidden = false;
  clearTimeout(toastTimer); toastTimer = setTimeout(() => (t.hidden = true), ms);
}
function srcLang(dir = state.dir) { return dir === 'en-tet' ? 'en' : 'tet'; }
function outLang(dir = state.dir) { return dir === 'en-tet' ? 'tet' : 'en'; }
const icon = (id, cls = 'ic') => `<svg class="${cls}"><use href="#i-${id}"/></svg>`;

function updateNet() {
  const b = $('#netBadge');
  b.textContent = navigator.onLine ? 'Online' : 'Offline';
  b.classList.toggle('offline', !navigator.onLine);
}

// ------------------------------------------------------------------ navigation
function showView(v) {
  stopListening();
  state.view = v;
  document.body.dataset.view = v;
  for (const sec of $$('.view')) sec.hidden = sec.id !== 'view-' + v;
  for (const b of $$('.tabs button')) b.toggleAttribute('aria-current', b.dataset.view === v), b.dataset.view === v && b.setAttribute('aria-current', 'page');
  if (v === 'history') renderHistory();
  if (v === 'voices') renderVoices();
  if (v === 'listen') renderListen();
  if (v === 'translate' || v === 'talk') updateChips();
  if (v === 'phrases') renderTopics();
  if (v === 'talk') { $('#view-talk').classList.toggle('flip', state.talkFlip); renderQuick(); }
  if (v === 'dict') { renderDict(); setTimeout(() => $('#dictSearch').focus(), 50); }
}

// ------------------------------------------------------------------ translate view
function setDir(dir) {
  state.dir = dir; store.set('dir', dir);
  for (const b of $$('#view-translate .seg button')) b.setAttribute('aria-selected', String(b.dataset.dir === dir));
  $('#srcLabel').textContent = LANG[srcLang()];
  $('#outLabel').textContent = LANG[outLang()];
  $('#srcText').placeholder = dir === 'en-tet' ? 'Tap the microphone, or type English' : "Tap the microphone, or type Tetun (e.g. Ha'u hakarak hemu bee)";
  $('#srcText').lang = srcLang() === 'tet' ? 'tet' : 'en';
  $('#outText').lang = outLang() === 'tet' ? 'tet' : 'en';
  $('#micBtn').setAttribute('aria-label', `Start speaking ${LANG[srcLang()]}`);
  setMicIdle();
  runTranslate();
}

let tTimer;
function scheduleTranslate() { clearTimeout(tTimer); tTimer = setTimeout(runTranslate, 220); }

function runTranslate(save = false) {
  const text = $('#srcText').value.trim();
  autoGrow($('#srcText'));
  if (!text || !D.ready) {
    $('#dirHint').hidden = true;
    $('#outCard').hidden = true; $('#emptyHint').hidden = false; $('#srcWords').hidden = true; state.result = null; return;
  }
  const r = translate(text, state.dir);
  state.result = r;
  // typed or pasted in the other language? offer to switch direction
  const hint = $('#dirHint');
  const lang = text.split(/\s+/).length >= 2 ? guessLanguage(text) : srcLang();
  if (lang !== srcLang() && !r.verified) {
    hint.hidden = false;
    hint.textContent = lang === 'tet' ? 'This looks like Tetun. Tap to translate Tetun → English.' : 'This looks like English. Tap to translate English → Tetun.';
    hint.onclick = () => { setDir(lang === 'tet' ? 'tet-en' : 'en-tet'); $('#srcText').value = text; runTranslate(true); };
  } else hint.hidden = true;
  $('#emptyHint').hidden = true;
  $('#outCard').hidden = false;
  renderOutput(r);
  if (save) store.addHistory({ src: text, out: r.text, dir: state.dir });
}

function renderOutput(r) {
  const outEl = $('#outText');
  if (r.from === 'en') {
    // Tetun output: every word is tappable for meanings
    outEl.innerHTML = r.text.split(/(\s+)/).map(tok => {
      if (!tok.trim()) return tok;
      const clean = tok.replace(/[.,!?;:]+$/, '');
      const punct = tok.slice(clean.length);
      const known = tetHeads(clean).length > 0;
      return `<span class="w${known ? '' : ' unknown'}" tabindex="0" role="button" data-tet="${esc(clean)}">${esc(clean)}</span>${esc(punct)}`;
    }).join('');
  } else {
    outEl.textContent = r.text;
  }
  // source word chips (Tetun source words, so the user can verify each)
  const sw = $('#srcWords');
  if (r.from === 'tet') {
    sw.innerHTML = r.chunks.filter(c => c.src).map(c => `<button class="word-chip${c.status === 'unknown' ? ' unknown' : ''}" data-tet="${esc(c.src)}">${esc(c.src)}<small>${esc(c.en || (c.status === 'unknown' ? '?' : '—'))}</small></button>`).join('');
    sw.hidden = false;
  } else sw.hidden = true;
  // trust line
  const pills = [];
  if (r.verified) {
    const only = r.sources.length === 1 ? r.sources[0] : '';
    const label = only === 'Cross-checked' ? 'Cross-checked phrase' : only ? `Verified · ${only}` : 'Verified sentences';
    pills.push(`<span class="pill ok">${icon('check')}${esc(label)}</span>`);
  }
  else {
    pills.push(`<span class="pill info">Dictionary + grammar rules</span>`);
    if (r.indonesian && r.indonesian.length) pills.push(`<span class="pill info">Indonesian: ${esc(r.indonesian.slice(0, 4).join(', '))}</span>`);
    if (r.unknown.length) pills.push(`<span class="pill warn">${icon('alert')}${r.unknown.length} word${r.unknown.length > 1 ? 's' : ''} not in dictionary: ${esc(r.unknown.slice(0, 4).join(', '))}</span>`);
    else pills.push(`<span class="pill ok">${icon('check')}All words in dictionary</span>`);
  }
  $('#trust').innerHTML = pills.join('');
  $('#literal').textContent = r.literal;
  $('details.literal').hidden = r.verified;
  $('#similar').innerHTML = r.similar.length ? `<div class="similar"><h3>Closest verified sentences</h3>${r.similar.map(s =>
    `<button class="sim" data-sim-tet="${esc(s.tet)}" data-sim-en="${esc(s.en)}"><b lang="tet">${esc(r.from === 'tet' ? s.tet : s.en)}</b><span>${esc(r.from === 'tet' ? s.en : s.tet)}</span> <small class="src-tag">${esc(s.src)}</small></button>`).join('')}</div>` : '';
  $('#starOut').setAttribute('aria-pressed', String(store.isStarred($('#srcText').value.trim(), state.dir)));
}

function autoGrow(el) { el.style.height = 'auto'; el.style.height = Math.min(el.scrollHeight, 220) + 'px'; }

// ------------------------------------------------------------------ microphone (main)
function setMicIdle(msg) {
  const m = $('#micBtn'); m.classList.remove('on', 'busy'); m.querySelector('use').setAttribute('href', '#i-mic');
  m.setAttribute('aria-label', `Start speaking ${LANG[srcLang()]}`);
  const eng = pickEngine(srcLang());
  $('#micStatus').textContent = msg || (srcLang() === 'tet' ? 'Tap to speak Tetun (beta, offline)' : `Tap to speak English${eng === 'whisper' ? ' (offline)' : ''}`);
}

async function toggleMain() {
  if (!state.rec && isRecording()) { toast('A long conversation is recording. Stop it first (tap the red bar).'); return; }
  if (state.rec) { const r = state.rec; state.rec = null; $('#micBtn').classList.remove('on'); $('#micBtn').classList.add('busy'); await r.stop(); return; }
  const lang = srcLang();
  const m = $('#micBtn');
  m.classList.add('busy');
  tts.stop();
  const before = $('#srcText').value;
  try {
    state.recTarget = 'main';
    state.rec = await listen(lang, {
      onStatus: (s) => { $('#micStatus').textContent = s; },
      onPartial: (t) => { $('#srcText').value = t; scheduleTranslate(); },
      onFinal: (t, info) => {
        state.rec = null;
        V.lastClipId = null;
        if (t && info && collectingFor(lang)) saveConversationClip({ audio: info.audio, raw: info.raw, text: t, translation: translate(t, state.dir).text }).then(c => c && toast(`Saved for training (${c.speakerId}). Tap the pencil to correct it.`));
        if (t) { $('#srcText').value = t; runTranslate(true); if (store.get('autoSpeakMain', false)) speakOut(); }
        else { $('#srcText').value = before; runTranslate(); }
        setMicIdle(t ? 'Done. Tap to speak again' : "Didn't catch that. Try again closer to the mic.");
      },
      onError: (e) => { state.rec = null; setMicIdle(); toast(e.message, 5000); },
      onLongStop: () => { toast('Stopped after 90 seconds. For longer speech use Talk → Long conversation.', 5000); if (state.rec) toggleMain(); },
      onLevel: null,
    });
    m.classList.remove('busy'); m.classList.add('on');
    m.querySelector('use').setAttribute('href', '#i-stop');
    m.setAttribute('aria-label', 'Stop');
  } catch (e) {
    state.rec = null; setMicIdle();
    toast(/Permission|NotAllowed/i.test(e.name + e.message) ? 'Microphone permission was blocked. Allow it in your browser settings.' : `Couldn't start speech: ${e.message}`, 5000);
  }
}

function stopListening() {
  if (state.rec) { const r = state.rec; state.rec = null; try { r.stop(); } catch {} }
  for (const b of $$('.mic')) b.classList.remove('on', 'busy');
}

function speakOut() {
  if (!state.result) return;
  tts.speak(state.result.text, outLang()).catch(e => toast(e.message));
}

// ------------------------------------------------------------------ word sheet
function openSheet(title, html) {
  $('#sheetTitle').textContent = title;
  $('#sheetBody').innerHTML = html;
  $('#sheetWrap').hidden = false;
  $('#sheetBody').scrollTop = 0;
}
function closeSheet() { $('#sheetWrap').hidden = true; }

function entryHtml(head) {
  const senses = D.tet[head] || [];
  const ex = examplesFor(head, 3).filter(e => !senses.some(s => s[2] === e[0]));
  return `<div class="sense-block"><h3 lang="tet" style="margin:6px 0 8px;font-size:20px">${esc(head)}
    <button class="icon-btn sm" data-say-tet="${esc(head)}" aria-label="Say ${esc(head)}">${icon('volume')}</button></h3>
    ${senses.map(([pos, gloss, et, ee]) => `<p class="sense">${pos ? `<span class="pos">${esc(pos)}.</span>` : ''}${esc(gloss)}
      ${et ? `<span class="ex"><span lang="tet">${esc(et)}</span><i>${esc(ee)}</i></span>` : ''}</p>`).join('')}
    ${ex.length ? `<p class="label" style="margin:12px 0 4px">More examples</p>${ex.map(e => `<span class="ex sense" style="display:block"><span lang="tet">${esc(e[0])}</span><i style="display:block;color:var(--ink-2)">${esc(e[1])}</i></span>`).join('')}` : ''}
    <p class="src-tag">Source: tetun.org dictionary</p></div>`;
}

function openWord(tet) {
  const heads = tetHeads(tet);
  if (!heads.length) {
    const guess = correctTetun(tet);
    const g = guess !== tet && tetHeads(guess).length ? `<p>Did you mean <button class="btn" data-word="${esc(guess)}">${esc(guess)}</button>?</p>` : '';
    openSheet(tet, `<p>This word isn't in the offline dictionary. It may be a name, a Portuguese or Indonesian loanword, or a spelling variant.</p>${g}`);
    return;
  }
  openSheet(tet, heads.slice(0, 3).map(entryHtml).join('<hr style="border:0;border-top:1px solid var(--line)">'));
}

function openEnglishWord(en) {
  const e = engEntry(en);
  if (!e) { openSheet(en, '<p>Not in the dictionary.</p>'); return; }
  openSheet(en, `<p class="label">Tetun</p>${e.map(([t, note]) => `<button class="row" data-word="${esc(t)}"><b lang="tet">${esc(t)}</b>${note ? `<small>${esc(note)}</small>` : ''}</button>`).join('')}<p class="src-tag">Source: tetun.org dictionary</p>`);
}

// ------------------------------------------------------------------ big view
function showBig(main, sub) {
  $('#bigText').textContent = main; $('#bigSub').textContent = sub || '';
  $('#bigView').hidden = false;
}

// ------------------------------------------------------------------ conversation
function talkRender(dir, srcText, r, interim = false) {
  // The listener's half shows the translation big; the speaker's half shows what was heard.
  const speakerEl = dir === 'en-tet' ? $('#talkEn .talk-msg') : $('#talkTet .talk-msg');
  const listenerEl = dir === 'en-tet' ? $('#talkTet .talk-msg') : $('#talkEn .talk-msg');
  speakerEl.innerHTML = `<p class="t-sub">${interim ? 'Hearing…' : 'You said'}</p><p class="t-main" style="font-size:20px">${esc(srcText)}</p>` +
    (!interim && r ? `<button class="chip" data-talk-fix="${dir}">Fix</button>` : '');
  if (!interim && r) state.lastTalk = { dir, src: srcText, r };
  if (r) {
    const trust = r.verified ? 'Verified sentence' : r.unknown.length ? `${r.unknown.length} unknown word${r.unknown.length > 1 ? 's' : ''}` : 'Dictionary + grammar';
    listenerEl.innerHTML = `<p class="t-main">${esc(r.text)}</p><p class="t-sub">${esc(srcText)} · ${trust}</p>`;
  }
}

async function toggleTalk(dir, btn) {
  if (!state.rec && isRecording()) { toast('A long conversation is recording. Stop it first (tap the red bar).'); return; }
  if (state.rec) {
    const r = state.rec; state.rec = null;
    $$('#view-talk .mic').forEach(b => b.classList.remove('on')); btn.classList.add('busy');
    await r.stop(); return;
  }
  const lang = srcLang(dir);
  tts.stop();
  btn.classList.add('busy');
  try {
    state.rec = await listen(lang, {
      onStatus: () => {},
      onPartial: (t) => talkRender(dir, t, translate(t, dir), true),
      onFinal: (t, info) => {
        state.rec = null; btn.classList.remove('on', 'busy');
        if (!t) { toast("Didn't catch that. Try again."); return; }
        V.lastClipId = null;
        if (info && collectingFor(lang)) saveConversationClip({ audio: info.audio, raw: info.raw, text: t, translation: translate(t, dir).text });
        commitTalk(dir, t);
      },
      onError: (e) => { state.rec = null; btn.classList.remove('on', 'busy'); toast(e.message, 5000); },
      onLongStop: () => { toast('Stopped after 90 seconds. For longer speech use Long conversation.', 5000); if (state.rec) toggleTalk(dir, btn); },
    });
    btn.classList.remove('busy'); btn.classList.add('on');
  } catch (e) { state.rec = null; btn.classList.remove('on', 'busy'); toast(`Couldn't start speech: ${e.message}`, 5000); }
}

function commitTalk(dir, text) {
  const r = translate(text, dir);
  talkRender(dir, text, r);
  state.talkLog.push({ dir, src: text, out: r.text, verified: r.verified, t: Date.now() });
  store.addHistory({ src: text, out: r.text, dir });
  if (state.autoSpeak) tts.speak(r.text, outLang(dir)).catch(() => {});
}

// One-tap replies (all verified phrasebook sentences), shown big in the Tetun half and read aloud.
const QUICK = [
  ["Favór ida, ko'alia neineik.", 'Speak slowly'], ['Favór ida, hatete fali.', 'Say it again'], ["Ha'u la komprende.", "I don't understand"],
  ["Ha'u la hatene.", "I don't know"], ['Obrigadu barak.', 'Thank you'], ['Sin.', 'Yes'], ['Lae.', 'No'], ['Deskulpa.', 'Sorry'], ['Lisensa.', 'Excuse me'],
];
function renderQuick() {
  const row = $('#quickRow'); if (!row) return;
  const f = tSettings.gender === 'f';
  row.innerHTML = QUICK.map(([tet, en], i) => {
    const t = f ? tet.replace('Obrigadu', 'Obrigada') : tet;
    return `<button class="quick" data-quick="${i}" lang="tet">${esc(en)}<small>${esc(t.replace(/[.!?]$/, ''))}</small></button>`;
  }).join('');
}
function sayQuick(i) {
  const [tet0, en] = QUICK[i];
  const tet = tSettings.gender === 'f' ? tet0.replace('Obrigadu', 'Obrigada') : tet0;
  $('#talkTet .talk-msg').innerHTML = `<p class="t-main" lang="tet">${esc(tet)}</p><p class="t-sub">${esc(en)} · Verified phrase</p>`;
  $('#talkEn .talk-msg').innerHTML = `<p class="t-sub">Quick reply</p><p class="t-main" style="font-size:20px">${esc(en)}</p>`;
  state.talkLog.push({ dir: 'en-tet', src: en, out: tet, verified: true, t: Date.now() });
  tts.speak(tet, 'tet').catch(() => {});
}

function typeTalk(dir) {
  openSheet(dir === 'en-tet' ? 'Type English' : 'Type Tetun', `<textarea id="talkInput" rows="3" style="border:1px solid var(--line);border-radius:10px;padding:10px" placeholder="${dir === 'en-tet' ? 'Where is the market?' : "Merkadu iha ne'ebé?"}"></textarea>
    <p style="margin-top:10px"><button class="btn primary" id="talkSend">Translate</button></p>`);
  setTimeout(() => $('#talkInput').focus(), 50);
  $('#talkSend').onclick = () => { const t = $('#talkInput').value.trim(); if (!t) return; closeSheet(); commitTalk(dir, t); };
}

function showTalkLog() {
  if (!state.talkLog.length) { openSheet('Transcript', '<p class="empty">Nothing said yet in this conversation.</p>'); return; }
  openSheet('Transcript', state.talkLog.map(x => `<div class="row"><small>${x.dir === 'en-tet' ? 'English speaker' : 'Tetun speaker'} · ${new Date(x.t).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}</small><b>${esc(x.src)}</b><span>${esc(x.out)}</span></div>`).join('') +
    `<p style="margin-top:12px"><button class="btn" id="copyLog">${icon('copy')}Copy transcript</button> <button class="btn" id="clearLog">Clear</button></p>`);
  $('#copyLog').onclick = () => { navigator.clipboard?.writeText(state.talkLog.map(x => `${x.src}\n→ ${x.out}`).join('\n\n')).then(() => toast('Transcript copied')); };
  $('#clearLog').onclick = () => { state.talkLog = []; closeSheet(); for (const el of $$('#view-talk .talk-msg')) el.innerHTML = ''; };
}

// ------------------------------------------------------------------ phrasebook
let currentTopic = null;
function renderTopics() {
  const pb = D.phrasebook;
  const grid = $('#topicGrid'), list = $('#phraseList');
  if (!pb) { grid.innerHTML = '<p class="empty">Phrasebook not available.</p>'; return; }
  if ($('#phraseSearch').value.trim()) return renderPhraseSearch();
  if (currentTopic) return renderTopic(currentTopic);
  list.hidden = true; grid.hidden = false;
  grid.innerHTML = pb.topics.map(t => `<button class="topic" data-topic="${t.id}"><b>${esc(t.title)}</b><i lang="tet">${esc(t.tet_title)}</i><small>${t.phrases.length} phrases</small></button>`).join('');
}
function phraseRow(p) {
  return `<div class="row"><b lang="tet">${esc(p.tet)}</b><span>${esc(p.en)}</span>${p.note ? `<small>${esc(p.note)}</small>` : ''}<small class="src-tag">${esc(p.src === 'Lia (dictionary-checked)' ? 'Composed from dictionary words; not yet checked by a native speaker' : 'Source: ' + p.src)}</small>
    <div class="row-actions">
      <button class="icon-btn sm" data-say-tet="${esc(p.tet)}" aria-label="Say in Tetun">${icon('volume')}</button>
      <button class="icon-btn sm" data-big="${esc(p.tet)}" data-big-sub="${esc(p.en)}" aria-label="Show large">${icon('maximize')}</button>
      <button class="icon-btn sm" data-use="${esc(p.tet)}" aria-label="Open in translator">${icon('swap')}</button>
    </div></div>`;
}
function renderTopic(id) {
  const t = D.phrasebook.topics.find(x => x.id === id);
  currentTopic = id;
  $('#topicGrid').hidden = true;
  const list = $('#phraseList'); list.hidden = false;
  list.innerHTML = `<div class="list-head"><button class="icon-btn" data-topic-back aria-label="All topics">${icon('back')}</button><h2>${esc(t.title)} <span lang="tet" style="color:var(--ink-3);font-weight:400">· ${esc(t.tet_title)}</span></h2></div>
    ${t.intro ? `<p class="hint">${esc(t.intro)}</p>` : ''}${t.phrases.map(phraseRow).join('')}`;
}
function renderPhraseSearch() {
  const q = $('#phraseSearch').value.trim().toLowerCase();
  const fk = fkey(q);
  const hits = [];
  for (const t of D.phrasebook.topics) for (const p of t.phrases) if (p.en.toLowerCase().includes(q) || fkey(p.tet).includes(fk)) hits.push(p);
  $('#topicGrid').hidden = true;
  const list = $('#phraseList'); list.hidden = false;
  list.innerHTML = hits.length ? hits.slice(0, 80).map(phraseRow).join('') : '<p class="empty">No phrases match. Try the Dictionary tab.</p>';
}

// ------------------------------------------------------------------ dictionary
function renderDict() {
  const q = $('#dictSearch').value;
  const el = $('#dictResults');
  if (!q.trim()) { el.innerHTML = `<p class="hint">Search ${Object.keys(D.tet).length.toLocaleString()} Tetun and ${Object.keys(D.eng).length.toLocaleString()} English headwords from tetun.org. Spelling is forgiving: <i>hau</i> finds <i>ha'u</i>, <i>nebee</i> finds <i>ne'ebé</i>.</p>`; return; }
  const r = search(q, 30);
  const tet = r.tet.map(h => { const s = D.tet[h][0]; return `<button class="row" data-word="${esc(h)}"><b lang="tet">${esc(h)}</b><span>${esc(s[0] ? s[0] + '. ' : '')}${esc(s[1].slice(0, 110))}</span></button>`; }).join('');
  const eng = r.eng.map(k => `<button class="row" data-eng="${esc(k)}"><b>${esc(k)}</b><span lang="tet">${esc(D.eng[k].slice(0, 4).map(x => x[0]).join(', '))}</span></button>`).join('');
  el.innerHTML = (tet ? `<p class="label">Tetun → English</p>${tet}` : '') + (eng ? `<p class="label" style="margin-top:14px">English → Tetun</p>${eng}` : '') || '<p class="empty">No matches.</p>';
}

// ------------------------------------------------------------------ history
function renderHistory() {
  const h = store.history().filter(x => state.histFilter === 'all' || x.star);
  const el = $('#histList');
  if (!h.length) { el.innerHTML = `<p class="empty">${state.histFilter === 'star' ? 'Tap the star on a translation to keep it here.' : 'Your translations will appear here. They stay on this phone.'}</p>`; return; }
  el.innerHTML = h.map((x, i) => `<button class="row" data-hist-i="${i}"><small>${x.dir === 'en-tet' ? 'English → Tetun' : 'Tetun → English'}${x.star ? ' · ★' : ''}</small><b>${esc(x.src)}</b><span>${esc(x.out)}</span></button>`).join('') +
    (state.histFilter === 'all' ? `<p><button class="btn" id="clearHist">Clear history (keeps favourites)</button></p>` : '');
  el._items = h;
}

// ------------------------------------------------------------------ settings sheet
function segHtml(name, options, value) {
  return `<div class="seg" role="radiogroup">${options.map(([v, l]) => `<button role="radio" data-set="${name}" data-val="${v}" aria-selected="${v === value}" aria-checked="${v === value}">${l}</button>`).join('')}</div>`;
}
function packHtml(lang) {
  const m = MODELS[lang];
  const st = modelState[lang] === 'ready' ? 'Ready offline' : isDownloaded(lang) ? 'Downloaded' : `${m.size} MB download`;
  return `<div class="set-row pack" id="pack-${lang}"><div><b>${m.label}</b><small>${st}${lang === 'tet' ? ' · experimental, see notes below' : ''}</small><div class="progress" hidden><i></i></div></div>
    <button class="btn" data-pack="${lang}">${icon('download')}${isDownloaded(lang) ? 'Check' : 'Download'}</button></div>`;
}
function openSettings() {
  const s = store.get('settings', {});
  openSheet('Settings', `
    <div class="set-row"><button class="btn" id="guideBtn">${icon('book')}Field guide: preparing, tips and fixing problems</button></div>
    <div class="set-row" id="readyRow"><b>Offline readiness</b><p>Before travelling, check that everything works with no internet.</p>
      <div id="readyList"><p class="src-tag">Checking…</p></div>
      <p class="row-actions"><button class="btn" id="readyCheck">${icon('check')}Check again</button><button class="btn primary" id="readyTest">Run full self-test</button></p>
      <div id="readyTestOut"></div></div>
    <div class="set-row"><b>Offline speech packs</b><p>Speech recognition that runs on this phone with no internet. Download once on Wi-Fi.</p></div>
    ${packHtml('en')}${packHtml('tet')}
    <div class="set-row"><b>Tetun read-aloud</b><p>An Indonesian phone voice reads the Tetun spelling (no download needed).</p>
      <p><button class="btn" id="voiceSample">${icon('volume')}Play sample</button> <small id="voiceStatus" style="color:var(--ink-3)"></small></p></div>
    <div class="set-row"><b>"Thank you" as</b><p>In Tetun the speaker's gender decides: men say obrigadu, women say obrigada.</p>
      ${segHtml('gender', [['m', 'Obrigadu'], ['f', 'Obrigada']], s.gender || 'm')}</div>
    <div class="set-row"><b>"You" as</b><p>Ita is polite and safe with anyone. Ó is for close friends, children and family.</p>
      ${segHtml('youForm', [['ita', 'Ita (polite)'], ['o', 'Ó (familiar)']], s.youForm || 'ita')}</div>
    <div class="set-row"><b>Appearance</b>${segHtml('theme', [['auto', 'Auto'], ['light', 'Sand'], ['dark', 'Night']], s.theme || 'auto')}
      <div style="height:8px"></div>${segHtml('size', [['normal', 'Normal text'], ['large', 'Large text']], s.size || 'normal')}</div>
    <details class="set-row"><summary><b>Advanced (leave as they are unless told otherwise)</b></summary>
      <div class="set-row"><b>English speech engine</b><p>Auto uses the offline pack once it is downloaded. "Phone" uses the iPhone's own recogniser, which needs internet.</p>
        ${segHtml('engine', [['auto', 'Auto'], ['device', 'Phone'], ['whisper', 'Offline']], s.engine || 'auto')}</div>
      <div class="set-row"><b>Tetun speech: listen as</b><p>Lia hears Tetun through a related language's sounds; Indonesian measured best.</p>
        ${segHtml('tetProxy', [['indonesian', 'Indonesian'], ['portuguese', 'Portuguese'], ['malay', 'Malay']], s.tetProxy || 'indonesian')}</div>
      <div class="set-row"><b>Experimental neural Tetun voices</b><p>About 64 MB each, less clear than the phone voice in tests, licence not stated by their authors.</p>
        ${segHtml('tetVoice', [['system', 'Phone voice'], ['bvk-pt', 'Neural A'], ['bvk-id', 'Neural B']], s.tetVoice || 'system')}</div>
    </details>
    <div class="set-row"><b>About the translations</b><p>Lia never sends your words anywhere. It first looks for a verified sentence (tetun.org examples and the Peace Corps Tetun course), then translates with the tetun.org dictionary and Tetun grammar rules. Words it doesn't know are marked, not guessed.</p>
      <p>Dictionary: tetun.org (data from Dili Institute of Technology and INL). Phrasebook: based on the Peace Corps East Timor Tetun Language Course (3rd ed.). Offline speech: OpenAI Whisper via transformers.js.</p></div>
    <p class="src-tag" id="storageInfo"></p>`);
  const vs = $('#voiceStatus');
  if (vs) vs.textContent = (s.tetVoice || 'system') === 'system' ? (tts.systemTetunVoiceName() ? `Using ${tts.systemTetunVoiceName()}` : 'No Indonesian voice found on this device') : '';
  $('#voiceSample').onclick = () => tts.speak("Bondia! Ita di'ak ka lae? Ha'u hakarak hemu bee.", 'tet').catch(e => toast(e.message));
  navigator.storage?.estimate?.().then(e => { const el = $('#storageInfo'); if (el) el.textContent = `Storage used on this phone: ${Math.round((e.usage || 0) / 1e6)} MB`; });
  renderReadiness();
  $('#guideBtn').onclick = () => openSheet('Field guide', GUIDE_HTML);
  $('#readyCheck').onclick = renderReadiness;
  $('#readyTest').onclick = runSelfTest;
}

function checkHtml(c) {
  const cls = c.ok ? (c.warn ? 'warn' : 'ok') : 'bad';
  const fixBtn = c.fix === 'reload' ? ' <button class="chip" data-ready-fix="reload">Reload now</button>' : c.fix && c.fix.startsWith('pack-') ? ` <button class="chip" data-ready-fix="${c.fix}">Download</button>` : '';
  return `<div class="check ${cls}">${icon(c.ok && !c.warn ? 'check' : 'alert')}<div><b>${esc(c.title)}</b>${fixBtn}${c.detail ? `<small>${esc(c.detail)}</small>` : ''}</div></div>`;
}
async function renderReadiness() {
  const el = $('#readyList'); if (!el) return;
  try {
    const checks = await checkReadiness();
    el.innerHTML = checks.map(checkHtml).join('');
    const bad = checks.filter(c => !c.ok).length;
    updateReadyBanner(bad);
    for (const b of $$('[data-ready-fix]')) b.onclick = () => {
      const f = b.dataset.readyFix;
      if (f === 'reload') location.reload();
      else { const lang = f.slice(5); const btn = $(`[data-pack="${lang}"]`); if (btn) { btn.scrollIntoView({ block: 'center' }); downloadPack(lang, btn).then(renderReadiness); } }
    };
  } catch (e) { el.innerHTML = `<p class="src-tag">Couldn't check: ${esc(e.message)}</p>`; }
}
async function runSelfTest() {
  const out = $('#readyTestOut'), btn = $('#readyTest');
  btn.disabled = true;
  out.innerHTML = '<p class="src-tag" id="stStep">Starting…</p>';
  try {
    const res = await selfTest((t) => { const s = $('#stStep'); if (s) s.textContent = t; });
    const allOk = res.every(r => r.ok);
    out.innerHTML = `<p><b>${allOk ? 'All tests passed' : 'Some tests failed'}${navigator.onLine ? '' : ' (offline)'}</b></p>` + res.map(r => checkHtml({ ok: r.ok, title: r.title, detail: r.detail })).join('') +
      (allOk && navigator.onLine ? '<p class="src-tag">For a real offline test, turn on Aeroplane mode, reopen Lia from the Home Screen and run this again.</p>' : '');
  } catch (e) { out.innerHTML = `<p class="src-tag">Self-test stopped: ${esc(e.message)}</p>`; }
  btn.disabled = false;
}
function updateReadyBanner(bad) {
  const b = $('#readyBanner'); if (!b) return;
  b.hidden = !bad;
  b.textContent = `⚠ Lia isn't fully ready for offline use (${bad} issue${bad > 1 ? 's' : ''}). Tap to check.`;
  b.onclick = openSettings;
}

async function downloadPack(lang, btn) {
  const row = $('#pack-' + lang);
  const bar = row.querySelector('.progress'); const fill = bar.querySelector('i');
  bar.hidden = false; btn.disabled = true;
  const files = new Map();
  const off = onModelProgress(p => {
    if (p.status === 'retry') { row.querySelector('small').textContent = p.text; fill.style.width = '100%'; return; }
    if (p.model !== MODELS[lang].id || !p.file) return;
    if (p.total) files.set(p.file, [p.loaded || 0, p.total]);
    let a = 0, b = 0; for (const [x, y] of files.values()) { a += x; b += y; }
    if (b) fill.style.width = Math.round((a / b) * 100) + '%';
  });
  try {
    await loadModel(lang);
    fill.style.width = '100%';
    row.querySelector('small').textContent = 'Ready offline';
    toast(`${MODELS[lang].label} is ready offline`);
  } catch (e) {
    const sm = row.querySelector('small');
    sm.style.whiteSpace = 'pre-line';
    sm.textContent = navigator.onLine ? `Download failed: ${e.message}` : 'Connect to the internet to download';
  } finally { off(); btn.disabled = false; }
}

async function prepareVoice(key) {
  const st = $('#voiceStatus');
  const say = (m) => { if (st) st.textContent = m; };
  try {
    say('Preparing voice…');
    await loadVoice(key, (got, total) => say(total ? `Downloading ${Math.round(got / total * 100)}%` : `Downloading ${Math.round(got / 1e6)} MB`));
    say('Ready offline');
  } catch (e) { say(navigator.onLine ? `Couldn't load voice: ${e.message}` : 'Connect to the internet to download this voice'); }
}

// ------------------------------------------------------------------ fix a translation (teaches Lia)
function fixSheet(dir, src, r) {
  const tetSide = dir === 'tet-en';
  const unknown = r && r.unknown ? r.unknown : [];
  openSheet('Fix this translation', `
    <p>Your correction is saved on this phone and used from now on (shown as "Verified · Your conversations").${tetSide ? ' If this was a saved recording, its transcript is corrected too.' : ''}</p>
    ${tetSide ? `<label class="field"><span>Tetun: what was actually said</span><textarea id="fxTet" rows="2" lang="tet">${esc(src)}</textarea></label>
      <label class="field"><span>English: what it means</span><textarea id="fxEn" rows="2">${esc(r ? r.text : '')}</textarea></label>`
    : `<label class="field"><span>English</span><textarea id="fxEn" rows="2">${esc(src)}</textarea></label>
      <label class="field"><span>Tetun: the right way to say it</span><textarea id="fxTet" rows="2" lang="tet">${esc(r ? r.text : '')}</textarea></label>`}
    ${unknown.length ? `<p class="label" style="margin-top:12px">New words: what do they mean?</p>${unknown.map(w => `<label class="field"><span lang="tet">${esc(w)}</span><input data-newword="${esc(w)}" placeholder="English meaning (leave empty if unsure)"></label>`).join('')}` : ''}
    <p><button class="btn primary" id="fxSave">${icon('check')}Save correction</button></p>`);
  $('#fxSave').onclick = async () => {
    const tet = $('#fxTet').value.trim(), en = $('#fxEn').value.trim();
    if (!tet || !en) { toast('Fill in both the Tetun and the English'); return; }
    if (tetSide && V.lastClipId) await confirmLastClip(tet, en);
    await learnTranslation(tet, en);
    for (const inp of $$('[data-newword]')) if (inp.value.trim()) await learnWord(inp.dataset.newword, inp.value.trim());
    closeSheet();
    toast('Saved. Lia will use this from now on.');
    if (state.view === 'translate') { $('#srcText').value = tetSide ? tet : en; runTranslate(true); }
  };
}

// ------------------------------------------------------------------ camera translation
async function photoTranslate(file) {
  openSheet('Photo translation', `<p id="phSt">Reading the text… (works offline)</p><div class="progress"><i id="phBar"></i></div><div id="phOut"></div>`);
  try {
    const base = await loadImage(file);
    const lines = await readLines(base, (m) => {
      const bar = $('#phBar'), st = $('#phSt');
      if (m.status === 'recognizing text' && bar) { bar.style.width = Math.round((m.progress || 0) * 100) + '%'; if (st) st.textContent = 'Reading the text…'; }
      else if (st && m.status) st.textContent = /traineddata/.test(m.status) ? 'Loading the text reader…' : 'Preparing…';
    });
    if (!lines.length) { $('#phSt').textContent = 'No readable text found. Try a closer, sharper photo with good light.'; $('#phBar').parentElement.hidden = true; return; }
    for (const l of lines) { l.dir = guessLanguage(l.text) === 'tet' ? 'tet-en' : 'en-tet'; const r = translate(l.text, l.dir); l.translation = r.text; l.r = r; }
    const cs = getComputedStyle(document.documentElement);
    const colors = { bg: cs.getPropertyValue('--surface').trim() || '#fff', ink: cs.getPropertyValue('--ink').trim() || '#000' };
    let showT = true;
    const draw = () => { const wrap = $('#phCanvas'); if (!wrap) return; wrap.innerHTML = ''; wrap.appendChild(drawOverlay(base, lines, showT, colors)); };
    $('#phSt').textContent = `${lines.length} line${lines.length > 1 ? 's' : ''} found. Tap a line to open it in the translator.`;
    $('#phBar').parentElement.hidden = true;
    $('#phOut').innerHTML = `<p class="row-actions"><button class="chip" id="phToggle" aria-pressed="true">Showing translation</button></p>
      <div class="photo-wrap" id="phCanvas"></div>
      ${lines.map((l, i) => `<button class="row ocr-line" data-ocr="${i}"><small>${l.dir === 'tet-en' ? 'Tetun → English' : 'English → Tetun'}${l.r.unknown.length ? ` · ${l.r.unknown.length} unknown` : ''}</small><b lang="${l.dir === 'tet-en' ? 'tet' : 'en'}">${esc(l.text)}</b><span>${esc(l.translation)}</span></button>`).join('')}`;
    draw();
    $('#phToggle').onclick = () => { showT = !showT; $('#phToggle').setAttribute('aria-pressed', String(showT)); $('#phToggle').textContent = showT ? 'Showing translation' : 'Showing original'; draw(); };
    for (const b of $$('[data-ocr]')) b.onclick = () => { const l = lines[+b.dataset.ocr]; closeSheet(); showView('translate'); setDir(l.dir); $('#srcText').value = l.text; runTranslate(true); };
  } catch (e) {
    const st = $('#phSt'); if (st) st.textContent = `Couldn't read the photo: ${e.message}`;
  }
}


// ------------------------------------------------------------------ events
function bind() {
  for (const b of $$('.tabs button')) b.onclick = () => showView(b.dataset.view);
  for (const b of $$('#view-translate .seg button')) b.onclick = () => setDir(b.dataset.dir);
  $('#swapBtn').onclick = () => {
    const out = state.result ? state.result.text : '';
    setDir(state.dir === 'en-tet' ? 'tet-en' : 'en-tet');
    if (out) { $('#srcText').value = out; runTranslate(); }
  };
  $('#srcText').addEventListener('input', scheduleTranslate);
  $('#srcText').addEventListener('change', () => runTranslate(true));
  $('#srcText').addEventListener('blur', () => { if ($('#srcText').value.trim()) runTranslate(true); });
  $('#clearBtn').onclick = () => { $('#srcText').value = ''; runTranslate(); $('#srcText').focus(); };
  $('#micBtn').onclick = toggleMain;
  $('#speakOut').onclick = speakOut;
  $('#speakBtnDock').onclick = speakOut;
  $('#copyOut').onclick = () => { if (state.result) navigator.clipboard?.writeText(state.result.text).then(() => toast('Copied'), () => toast("Couldn't copy")); };
  $('#starOut').onclick = () => { const src = $('#srcText').value.trim(); if (!src || !state.result) return; const on = store.toggleStar(src, state.dir, state.result.text); $('#starOut').setAttribute('aria-pressed', String(on)); toast(on ? 'Saved to favourites' : 'Removed from favourites'); };
  $('#bigOut').onclick = () => state.result && showBig(state.result.text, $('#srcText').value.trim());
  $('#settingsBtn').onclick = openSettings;
  $('#historyBtn').onclick = () => showView('history');
  $('#fixOut').onclick = () => { if (state.result) fixSheet(state.dir, $('#srcText').value.trim(), state.result); };
  $('#cameraBtn').onclick = () => $('#photoInput').click();
  $('#photoInput').onchange = () => { const f = $('#photoInput').files[0]; $('#photoInput').value = ''; if (f) photoTranslate(f); };

  // talk
  for (const b of $$('[data-talk]')) b.onclick = () => toggleTalk(b.dataset.talk, b);
  for (const b of $$('[data-talk-type]')) b.onclick = () => typeTalk(b.dataset.talkType);
  $('#flipBtn').setAttribute('aria-pressed', String(state.talkFlip));
  $('#autoSpeakBtn').setAttribute('aria-pressed', String(state.autoSpeak));
  $('#flipBtn').onclick = () => { state.talkFlip = !state.talkFlip; store.set('talkFlip', state.talkFlip); $('#flipBtn').setAttribute('aria-pressed', String(state.talkFlip)); $('#view-talk').classList.toggle('flip', state.talkFlip); };
  $('#autoSpeakBtn').onclick = () => { state.autoSpeak = !state.autoSpeak; store.set('autoSpeak', state.autoSpeak); $('#autoSpeakBtn').setAttribute('aria-pressed', String(state.autoSpeak)); };
  $('#talkLogBtn').onclick = showTalkLog;
  $('#listenBtn').onclick = () => showView('listen');
  $('#listenBack').onclick = () => showView('talk');
  $('#recBanner').onclick = () => showView('listen');

  // phrasebook, dictionary, history
  $('#phraseSearch').addEventListener('input', () => { if (!$('#phraseSearch').value.trim()) currentTopic = null; renderTopics(); });
  $('#dictSearch').addEventListener('input', renderDict);
  for (const b of $$('#view-history .seg button')) b.onclick = () => { state.histFilter = b.dataset.hist; for (const x of $$('#view-history .seg button')) x.setAttribute('aria-selected', String(x === b)); renderHistory(); };

  // delegated clicks
  document.addEventListener('click', (e) => {
    const t = e.target.closest('[data-tet],[data-word],[data-eng],[data-say-tet],[data-big],[data-use],[data-topic],[data-topic-back],[data-hist-i],[data-close],[data-close-big],[data-set],[data-pack],[data-sim-tet],[data-talk-fix],[data-quick],#clearHist');
    if (!t) return;
    if (t.matches('[data-close]')) return closeSheet();
    if (t.dataset.quick != null) return sayQuick(+t.dataset.quick);
    if (t.dataset.talkFix && state.lastTalk) return fixSheet(state.lastTalk.dir, state.lastTalk.src, state.lastTalk.r);
    if (t.matches('[data-close-big]')) { $('#bigView').hidden = true; return; }
    if (t.dataset.tet != null) return openWord(t.dataset.tet);
    if (t.dataset.word != null) return openWord(t.dataset.word);
    if (t.dataset.eng != null) return openEnglishWord(t.dataset.eng);
    if (t.dataset.sayTet != null) return tts.speak(t.dataset.sayTet, 'tet').catch(err => toast(err.message));
    if (t.dataset.big != null) return showBig(t.dataset.big, t.dataset.bigSub);
    if (t.dataset.use != null) { showView('translate'); setDir('tet-en'); $('#srcText').value = t.dataset.use; runTranslate(true); return; }
    if (t.dataset.topic) return renderTopic(t.dataset.topic);
    if (t.matches('[data-topic-back]')) { currentTopic = null; return renderTopics(); }
    if (t.dataset.histI != null) { const it = $('#histList')._items[+t.dataset.histI]; showView('translate'); setDir(it.dir); $('#srcText').value = it.src; runTranslate(); return; }
    if (t.id === 'clearHist') { store.clearHistory(true); return renderHistory(); }
    if (t.dataset.simTet != null) { const ex = state.dir === 'tet-en' ? t.dataset.simTet : t.dataset.simEn; $('#srcText').value = ex; runTranslate(true); return; }
    if (t.dataset.set) {
      setSetting(t.dataset.set, t.dataset.val);
      if (t.dataset.set === 'tetVoice' && t.dataset.val !== 'system') prepareVoice(t.dataset.val);
      for (const b of t.parentElement.children) { b.setAttribute('aria-selected', String(b === t)); b.setAttribute('aria-checked', String(b === t)); }
      if (state.view === 'translate') { setMicIdle(); runTranslate(); }
      if (state.view === 'talk') renderQuick();
      return;
    }
    if (t.dataset.pack) return downloadPack(t.dataset.pack, t);
  });
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') { closeSheet(); $('#bigView').hidden = true; }
    if ((e.key === 'Enter' || e.key === ' ') && e.target.classList.contains('w')) { e.preventDefault(); openWord(e.target.dataset.tet); }
  });
  window.addEventListener('online', () => { updateNet(); setMicIdle(); });
  window.addEventListener('offline', () => { updateNet(); setMicIdle(); });
}

// ------------------------------------------------------------------ boot
async function boot() {
  applySettings();
  updateNet();
  bind();
  showView('translate');
  $('#micStatus').textContent = 'Loading dictionary…';
  try { await loadData(); }
  catch (e) { $('#micStatus').textContent = "Couldn't load the dictionary. Reload the page."; return; }
  try { await loadLearning(); } catch (e) { console.warn('Learning data unavailable', e); }
  try { await initVoices({ toast, openSheet, closeSheet, icon }); } catch (e) { console.warn('Voice store unavailable', e); }
  initListen({ toast, openSheet, closeSheet, icon });
  setDir(state.dir);
  // quick readiness check a few seconds after start (cheap): shows a banner if something is missing
  setTimeout(() => checkReadiness().then(cs => updateReadyBanner(cs.filter(c => !c.ok).length)).catch(() => {}), 4000);
  if ('serviceWorker' in navigator && location.protocol !== 'file:') {
    navigator.serviceWorker.register('sw.js').then(() => {
      if (self.crossOriginIsolated) return;
      // The service worker adds the headers that let offline speech use several CPU
      // threads (~10x faster). They apply from the next load, so reload once.
      const once = () => {
        let done = false;
        try { done = sessionStorage.getItem('lia.isolationReload') === '1'; sessionStorage.setItem('lia.isolationReload', '1'); } catch { done = true; }
        if (!done && !state.rec) location.reload();
      };
      if (navigator.serviceWorker.controller) once();
      else navigator.serviceWorker.addEventListener('controllerchange', once, { once: true });
    }).catch(err => console.warn('Service worker registration failed', err));
  }
}
boot();
