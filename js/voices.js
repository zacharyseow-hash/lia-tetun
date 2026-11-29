// Voices: collect consented Tetun recordings to train a real Tetun speech recogniser,
// and let Lia learn from them right away (see learn.js).
import { D } from './dict.js';
import * as db from './voicedb.js';
import { record, transcribeRaw, audioQuality, correctTetun, MODELS, isDownloaded, hasSpeech } from './speech.js';
import { learnTranscript, learnTranslation, learnWord, learningStats, learningExport, learningImport } from './learn.js';
import { translate } from './translate.js';
import * as tts from './tts.js';
import * as store from './store.js';
import { makeZip } from './zip.js';
import { escapeHtml as esc, fkey } from './text.js';

let ui = null; // {toast, openSheet, closeSheet, icon, $}
export const V = { collecting: store.get('collecting', false), speakerId: store.get('speakerId', null), speaker: null, lastClipId: null };

export const CONSENT_VERSION = '1';
export const CONSENT = [
  ["Ami hakarak grava ita-nia lian bainhira ita ko'alia Tetun.", 'We would like to record your voice when you speak Tetun.'],
  ["Lian ne'e atu ajuda telefone ida ne'e komprende Tetun di'ak liu.", 'The recordings will help this phone understand Tetun better.'],
  ["Ami la hakerek ita-nia naran.", "We don't write down your name."],
  ["Ami sei la fahe lian ne'e ho ema seluk se ita la konkorda.", "We won't share the recordings with anyone else unless you agree."],
  ["Ita bele dehan lae. Ita bele husu ami atu hamoos lian ne'e.", 'You can say no. You can ask us to delete the recordings.'],
  ["Ita konkorda ka lae?", 'Do you agree?'],
];
const MUNICIPALITIES = ['Aileu', 'Ainaro', 'Atauro', 'Baucau', 'Bobonaro', 'Covalima', 'Dili', 'Ermera', 'Lautém', 'Liquiçá', 'Manatuto', 'Manufahi', 'Oecusse', 'Viqueque'];
const FIRST_LANGS = ['Tetun', 'Mambae', 'Makasae', 'Fataluku', 'Bunak', 'Kemak', 'Tokodede', 'Galoli', 'Baikeno', 'Idalaka', 'Waima\'a', 'Other'];
const GOAL_HOURS = 10;

export async function initVoices(uiHelpers) {
  ui = uiHelpers;
  if (V.speakerId) V.speaker = await db.getSpeaker(V.speakerId).catch(() => null);
  if (!V.speaker) { V.speakerId = null; V.collecting = false; }
  updateChips();
}

export function collectingFor(lang) { return lang === 'tet' && V.collecting && !!V.speaker; }

export function updateChips() {
  for (const el of document.querySelectorAll('[data-collect-chip]')) {
    el.hidden = !V.speaker;
    el.classList.toggle('off', !V.collecting);
    el.textContent = V.collecting ? `Saving Tetun for training · ${V.speaker ? V.speaker.id + (V.speaker.nick ? ' ' + V.speaker.nick : '') : ''}` : 'Training recordings paused';
    el.onclick = () => { setCollecting(!V.collecting); };
  }
}
function setCollecting(on) {
  if (on && !V.speaker) { ui.toast('Add a speaker first (Voices tab)'); return; }
  V.collecting = on; store.set('collecting', on); updateChips();
  ui.toast(on ? `Saving Tetun recordings for ${V.speaker.id}` : 'Paused saving recordings');
  if (document.body.dataset.view === 'voices') renderVoices();
}
async function setSpeaker(sp) {
  V.speaker = sp; V.speakerId = sp ? sp.id : null; store.set('speakerId', V.speakerId);
  if (!sp) setCollecting(false); else updateChips();
}

/** Called after a Tetun utterance in Translate or Talk while collecting. */
export async function saveConversationClip({ audio, raw, text, translation }) {
  if (!audio || !V.speaker) return null;
  const q = audioQuality(audio);
  if (q.tooShort || q.tooQuiet || !hasSpeech(audio)) return null;
  const clip = await db.addClip({ speakerId: V.speaker.id, audio, raw, text, translation, source: 'conversation', status: 'unchecked' });
  V.lastClipId = clip.id;
  return clip;
}
/** The user corrected the Tetun text of the last utterance. */
export async function confirmLastClip(text, translation) {
  if (!V.lastClipId) return;
  const c = await db.updateClip(V.lastClipId, { text, translation: translation || '', status: 'confirmed' });
  if (c) await learnTranscript(c.raw, text);
}

// ------------------------------------------------------------------ dashboard
export async function renderVoices() {
  const el = document.getElementById('voicesBody');
  const [st, speakers] = await Promise.all([db.stats(), db.listSpeakers()]);
  const ls = learningStats();
  const pct = Math.min(100, (st.confirmedMinutes / 60 / GOAL_HOURS) * 100);
  el.innerHTML = `
    <p class="hint" style="margin-top:8px">Recordings of Tetun speakers, with their consent, are the missing piece for a real Tetun speech recogniser. Lia also learns from every recording you confirm and adapts straight away. Everything stays on this phone until you export it.</p>
    <div class="card">
      <div class="card-head"><span class="label">Current speaker</span>
        ${V.speaker ? `<button class="chip" id="vToggle" aria-pressed="${V.collecting}">${V.collecting ? 'Saving recordings' : 'Paused'}</button>` : ''}</div>
      ${V.speaker ? `<p style="margin:4px 0"><b>${esc(V.speaker.id)}${V.speaker.nick ? ' · ' + esc(V.speaker.nick) : ''}</b> <span style="color:var(--ink-3)">${esc([V.speaker.municipality, V.speaker.firstLang, V.speaker.ageBand].filter(Boolean).join(' · '))}</span></p>
        <p class="hint" style="padding:0">While saving is on, every Tetun sentence spoken in Translate or Talk is kept for training.</p>`
      : `<p class="hint" style="padding:0">No speaker selected. Add a speaker to start collecting.</p>`}
      <div class="row-actions"><button class="btn primary" id="vAdd">${ui.icon('user')}Add speaker</button>${speakers.length ? `<button class="btn" id="vPick">Switch speaker</button>` : ''}</div>
    </div>
    <div class="stat-grid">
      <div class="stat"><small>Recorded</small><b>${st.minutes.toFixed(1)}</b> min</div>
      <div class="stat"><small>Checked transcripts</small><b>${st.confirmedMinutes.toFixed(1)}</b> min</div>
      <div class="stat"><small>Speakers</small><b>${st.speakers}</b></div>
      <div class="stat"><small>Waiting for review</small><b>${st.toReview}</b></div>
    </div>
    <p class="src-tag">Goal for a first Tetun recogniser: about ${GOAL_HOURS} hours of checked speech from many speakers (${pct.toFixed(1)}% so far).</p>
    <div class="progress"><i style="width:${pct}%"></i></div>
    <div class="action-list">
      <button class="action" id="vPrompt">${ui.icon('mic')}<span><b>Record phrases</b><small>The speaker reads or repeats Tetun sentences. Each one comes with a checked transcript, the most useful data.</small></span></button>
      <button class="action" id="vFree">${ui.icon('wave')}<span><b>Record free speech</b><small>The speaker talks about a topic (family, farming, their village). You transcribe it later.</small></span></button>
      <button class="action" id="vConvs">${ui.icon('chat')}<span><b>Long conversations</b><small>Record a whole conversation, get the main points, and find saved conversations.</small></span></button>
      <button class="action" id="vReview">${ui.icon('pencil')}<span><b>Review recordings (${st.toReview})</b><small>Play each one, correct the Tetun text and confirm it. Lia learns from every confirmation.</small></span></button>
      <button class="action" id="vExport">${ui.icon('share')}<span><b>Export for training</b><small>A ZIP of audio, transcripts and anonymous speaker details in standard speech-dataset format.</small></span></button>
    </div>
    <div class="card"><span class="label">What Lia has learned from your conversations</span>
      <p style="margin:6px 0">${ls.fixes} word corrections · ${ls.sentences} confirmed sentences · ${ls.words} new words · ${ls.pairs} word pairs</p>
      <div class="row-actions"><button class="btn" id="vLearnExport">Back up learning</button><button class="btn" id="vLearnImport">Restore</button></div></div>
    <p class="label" style="margin-top:14px">Speakers</p>
    ${speakers.length ? speakers.map(s => `<button class="row" data-speaker="${esc(s.id)}"><b>${esc(s.id)}${s.nick ? ' · ' + esc(s.nick) : ''}</b><span>${esc([s.gender, s.ageBand, s.municipality, s.firstLang].filter(Boolean).join(' · '))}</span><small>Consent ${esc(s.consentAt.slice(0, 10))}${s.consentAudio ? ' · spoken consent recorded' : ''}</small></button>`).join('') : '<p class="empty">No speakers yet.</p>'}`;
  const $ = (id) => document.getElementById(id);
  if ($('vToggle')) $('vToggle').onclick = () => setCollecting(!V.collecting);
  $('vAdd').onclick = consentFlow;
  if ($('vPick')) $('vPick').onclick = pickSpeaker;
  $('vPrompt').onclick = () => (V.speaker ? promptSession() : consentFlow());
  $('vFree').onclick = () => (V.speaker ? freeSession() : consentFlow());
  $('vReview').onclick = reviewQueue;
  $('vConvs').onclick = () => document.querySelector('[data-view="talk"]').click() || document.getElementById('listenBtn').click();
  $('vExport').onclick = exportSheet;
  $('vLearnExport').onclick = backupLearning;
  $('vLearnImport').onclick = restoreLearning;
  for (const b of el.querySelectorAll('[data-speaker]')) b.onclick = () => speakerSheet(b.dataset.speaker);
}

// ------------------------------------------------------------------ consent + profile
function consentFlow() {
  const opt = (arr, ph) => `<option value="">${ph}</option>` + arr.map(x => `<option>${esc(x)}</option>`).join('');
  ui.openSheet('New speaker: consent', `
    <p>Show this to the speaker or play it aloud. Recording only starts if they agree.</p>
    <p><button class="btn" id="cRead">${ui.icon('volume')}Read aloud in Tetun</button></p>
    <div class="consent">${CONSENT.map(([t, e]) => `<p class="tet" lang="tet">${esc(t)}</p><p style="color:var(--ink-3);margin-bottom:10px">${esc(e)}</p>`).join('')}</div>
    <p class="src-tag">The Tetun wording was composed by Lia from dictionary words. Have a native speaker check it before relying on it; you can also explain it in your own words.</p>
    <label class="field"><span>Nickname (optional, stays on this phone, never exported)</span><input id="cNick" maxlength="30" autocomplete="off"></label>
    <label class="field"><span>Gender (optional)</span><select id="cGender">${opt(['female', 'male', 'other'], 'Not given')}</select></label>
    <label class="field"><span>Age (optional)</span><select id="cAge">${opt(['under 18', '18–29', '30–44', '45–59', '60+'], 'Not given')}</select></label>
    <label class="field"><span>Home municipality (optional)</span><select id="cMun">${opt(MUNICIPALITIES, 'Not given')}</select></label>
    <label class="field"><span>First language (optional)</span><select id="cLang">${opt(FIRST_LANGS, 'Not given')}</select></label>
    <p class="src-tag" id="cMinorNote" hidden>For speakers under 18, also get permission from a parent or guardian.</p>
    <p><button class="btn" id="cSpoken">${ui.icon('mic')}Record spoken consent (optional)</button> <small id="cSpokenSt" style="color:var(--ink-3)"></small></p>
    <p style="display:flex;gap:8px;flex-wrap:wrap"><button class="btn primary" id="cYes">Sin, ha'u konkorda · They agree</button><button class="btn" id="cNo">Lae · They don't agree</button></p>`);
  const $ = (id) => document.getElementById(id);
  $('cRead').onclick = () => tts.speak(CONSENT.map(x => x[0]).join(' '), 'tet').catch(e => ui.toast(e.message));
  $('cAge').onchange = () => { $('cMinorNote').hidden = $('cAge').value !== 'under 18'; };
  let spoken = null, rec = null;
  $('cSpoken').onclick = async () => {
    if (rec) { spoken = await rec.stop(); rec = null; $('cSpoken').innerHTML = `${ui.icon('mic')}Record spoken consent again`; $('cSpokenSt').textContent = `Recorded ${(spoken.length / 16000).toFixed(1)} s`; return; }
    try { rec = await record(); $('cSpoken').innerHTML = `${ui.icon('stop')}Stop`; $('cSpokenSt').textContent = 'Recording… ask them to say "Sin, ha\'u konkorda".'; }
    catch (e) { ui.toast(`Microphone: ${e.message}`); }
  };
  $('cNo').onclick = async () => { if (rec) await rec.stop(); ui.closeSheet(); ui.toast('Nothing was recorded or saved.'); };
  $('cYes').onclick = async () => {
    if (rec) { spoken = await rec.stop(); rec = null; }
    await db.requestPersist();
    const sp = await db.saveSpeaker({ nick: $('cNick').value.trim(), gender: $('cGender').value, ageBand: $('cAge').value, municipality: $('cMun').value, firstLang: $('cLang').value, consentAt: new Date().toISOString(), consentVersion: CONSENT_VERSION, consentAudio: !!spoken });
    if (spoken) await db.addClip({ speakerId: sp.id, audio: spoken, source: 'consent', status: 'confirmed', text: '' });
    await setSpeaker(sp);
    V.collecting = true; store.set('collecting', true); updateChips();
    ui.closeSheet(); ui.toast(`${sp.id} added. Tetun speech will now be saved for training.`);
    renderVoices();
  };
}

async function pickSpeaker() {
  const sps = await db.listSpeakers();
  ui.openSheet('Who is speaking?', sps.map(s => `<button class="row" data-pick="${esc(s.id)}"><b>${esc(s.id)}${s.nick ? ' · ' + esc(s.nick) : ''}</b><span>${esc([s.municipality, s.firstLang].filter(Boolean).join(' · '))}</span></button>`).join(''));
  for (const b of document.querySelectorAll('[data-pick]')) b.onclick = async () => { await setSpeaker(sps.find(s => s.id === b.dataset.pick)); ui.closeSheet(); renderVoices(); };
}

async function speakerSheet(id) {
  const s = await db.getSpeaker(id);
  const clips = (await db.listClips({ speakerId: id })).filter(c => c.source !== 'consent');
  const mins = clips.reduce((a, c) => a + c.duration, 0) / 60;
  ui.openSheet(`${s.id}${s.nick ? ' · ' + s.nick : ''}`, `
    <p>${esc([s.gender, s.ageBand, s.municipality, s.firstLang].filter(Boolean).join(' · ') || 'No details given')}</p>
    <p>${clips.length} recordings · ${mins.toFixed(1)} min · consent given ${esc(s.consentAt.slice(0, 10))} (version ${esc(s.consentVersion)})</p>
    <p class="row-actions"><button class="btn primary" id="sUse">Make current speaker</button></p>
    <p style="margin-top:18px" class="src-tag">If this person withdraws consent, delete them: every recording of them is erased from this phone (anything already exported must be deleted separately).</p>
    <p><button class="btn" id="sDel" style="color:var(--bad);border-color:var(--bad)">${ui.icon('trash')}Delete speaker and all ${clips.length} recordings</button></p>`);
  document.getElementById('sUse').onclick = async () => { await setSpeaker(s); ui.closeSheet(); renderVoices(); };
  document.getElementById('sDel').onclick = async () => {
    if (!confirm(`Permanently delete ${s.id} and all ${clips.length} of their recordings from this phone? This can't be undone.`)) return;
    const n = await db.deleteSpeaker(s.id);
    if (V.speakerId === s.id) await setSpeaker(null);
    ui.closeSheet(); ui.toast(`Deleted ${s.id} and ${n} recordings`); renderVoices();
  };
}

// ------------------------------------------------------------------ guided recording
async function nextPrompts(speakerId) {
  const done = new Set((await db.listClips({ speakerId })).filter(c => c.source === 'prompt').map(c => fkey(c.prompt)));
  const pool = [];
  // everyday phrasebook sentences first, then short verified tetun.org sentences
  for (const t of (D.phrasebook ? D.phrasebook.topics : [])) for (const p of t.phrases) if (!p.src.startsWith('Lia') && /\s/.test(p.tet.trim()) && !/,\s*\w+,/.test(p.tet)) pool.push(p);
  for (const [tet, en, src] of D.examples) if (src === 'tetun.org' && tet.split(' ').length >= 3 && tet.split(' ').length <= 9 && !/[:"“]/.test(tet)) pool.push({ tet, en, src });
  const seen = new Set();
  return pool.filter(p => { const k = fkey(p.tet); if (done.has(k) || seen.has(k)) return false; seen.add(k); return true; });
}

async function promptSession() {
  const sp = V.speaker;
  const prompts = await nextPrompts(sp.id);
  let i = 0, rec = null, take = null, saved = 0;
  const modelReady = isDownloaded('tet');
  const draw = () => {
    const p = prompts[i];
    if (!p) { ui.openSheet('Record phrases', `<p>All available phrases are recorded for ${esc(sp.id)}. Thank you!</p>`); return; }
    ui.openSheet(`Record phrases · ${sp.id}`, `
      <div class="prompt-card"><p class="label">Read or repeat</p><p class="tet" lang="tet">${esc(p.tet)}</p><p class="en">${esc(p.en)}</p>
        <div class="rec-controls">
          <button class="icon-btn" id="pListen" aria-label="Hear it in Tetun">${ui.icon('volume')}</button>
          <button class="mic" id="pRec" aria-label="Record"><span class="ring"></span>${ui.icon('mic')}</button>
          <button class="icon-btn" id="pPlay" aria-label="Play back" ${take ? '' : 'disabled'}>${ui.icon('play')}</button>
        </div>
        <div class="level"><i id="pLevel"></i></div>
        <p class="src-tag" id="pStatus">${take ? `Take: ${(take.length / 16000).toFixed(1)} s` : 'Tap the microphone, let them speak, tap again.'}</p>
        <label class="field" style="text-align:left"><span>If they said it differently, write what they actually said</span><input id="pSaid" lang="tet" value="${esc(p.tet)}"></label>
        <p style="display:flex;gap:8px;justify-content:center;flex-wrap:wrap"><button class="btn primary" id="pKeep" ${take ? '' : 'disabled'}>Keep and next</button><button class="btn" id="pSkip">Skip</button></p>
        <p class="src-tag">${saved} saved this session${modelReady ? '' : ' · download the Tetun speech pack in Settings so Lia can also learn from these'}</p></div>`);
    const $ = (id) => document.getElementById(id);
    $('pListen').onclick = () => tts.speak(p.tet, 'tet').catch(e => ui.toast(e.message));
    $('pRec').onclick = async () => {
      if (rec) {
        take = await rec.stop(); rec = null;
        const q = audioQuality(take);
        draw();
        if (q.tooQuiet || !hasSpeech(take)) document.getElementById('pStatus').textContent = 'No clear speech detected. Move closer and try again.';
        else if (q.clipped) document.getElementById('pStatus').textContent = 'Too loud (distorted). Hold the phone a bit further away.';
        return;
      }
      try {
        rec = await record(l => { const el = document.getElementById('pLevel'); if (el) el.style.width = Math.min(100, l * 400) + '%'; });
        $('pRec').classList.add('on'); $('pStatus').textContent = 'Recording…';
      } catch (e) { ui.toast(`Microphone: ${e.message}`); }
    };
    $('pPlay').onclick = () => take && playFloat(take);
    $('pSkip').onclick = () => { take = null; i++; draw(); };
    $('pKeep').onclick = async () => {
      const said = $('pSaid').value.trim() || p.tet;
      const audio = take; take = null; i++; saved++; draw();
      let raw = '';
      if (isDownloaded('tet')) { try { raw = await transcribeRaw('tet', audio); } catch {} }
      await db.addClip({ speakerId: sp.id, audio, raw, text: said, prompt: p.tet, translation: said === p.tet ? p.en : '', source: 'prompt', status: 'confirmed' });
      if (raw) await learnTranscript(raw, said);
    };
  };
  draw();
}

async function freeSession() {
  const sp = V.speaker;
  const topics = [["Konta kona-ba ita-nia família.", 'Talk about your family.'], ["Konta kona-ba ita-nia knua.", 'Talk about your village.'], ["Ita halo saida loron-loron?", 'What do you do every day?'], ["Ita kuda saida iha toos?", 'What do you grow in your field?']];
  let rec = null;
  ui.openSheet(`Free speech · ${sp.id}`, `
    <p>Ask the speaker to talk naturally for up to 25 seconds per recording. You can transcribe it later in Review.</p>
    ${topics.map(([t, e]) => `<p><b lang="tet">${esc(t)}</b> <span style="color:var(--ink-3)">${esc(e)}</span></p>`).join('')}
    <div class="rec-controls"><button class="mic" id="fRec" aria-label="Record"><span class="ring"></span>${ui.icon('mic')}</button></div>
    <div class="level"><i id="fLevel"></i></div><p class="src-tag" id="fStatus" style="text-align:center">Tap to record</p>`);
  const $ = (id) => document.getElementById(id);
  let timer = null;
  const stop = async () => {
    clearTimeout(timer);
    const audio = await rec.stop(); rec = null; $('fRec').classList.remove('on');
    const q = audioQuality(audio);
    if (q.tooShort || q.tooQuiet || !hasSpeech(audio)) { $('fStatus').textContent = 'No clear speech detected; not saved. Try again closer to the speaker.'; return; }
    $('fStatus').textContent = 'Saving…';
    let raw = '';
    if (isDownloaded('tet')) { try { raw = await transcribeRaw('tet', audio); } catch {} }
    await db.addClip({ speakerId: sp.id, audio, raw, text: raw ? correctTetun(raw) : '', source: 'free', status: 'unchecked' });
    $('fStatus').textContent = `Saved ${(audio.length / 16000).toFixed(1)} s. Tap to record another.`;
  };
  $('fRec').onclick = async () => {
    if (rec) return stop();
    try {
      rec = await record(l => { const el = $('fLevel'); if (el) el.style.width = Math.min(100, l * 400) + '%'; });
      $('fRec').classList.add('on'); $('fStatus').textContent = 'Recording… (stops by itself at 25 s)';
      timer = setTimeout(() => rec && stop(), 25000);
    } catch (e) { ui.toast(`Microphone: ${e.message}`); }
  };
}

// ------------------------------------------------------------------ review
let currentAudio = null;
function playBlob(blob) { try { currentAudio && currentAudio.pause(); } catch {} currentAudio = new Audio(URL.createObjectURL(blob)); currentAudio.play().catch(() => {}); }
function playFloat(f32) { playBlob(db.wavBlob(f32)); }

async function reviewQueue() {
  const clips = (await db.listClips({ status: 'unchecked' })).slice(0, 25);
  if (!clips.length) { ui.openSheet('Review recordings', '<p class="empty">Nothing waiting for review.</p>'); return; }
  ui.openSheet(`Review recordings (${clips.length})`, `<p>Play each recording and correct the Tetun so it matches exactly what was said. Optionally add what it means in English. Ask the speaker if you're unsure.</p>` +
    clips.map(c => `<div class="clip" data-clip="${c.id}">
      <p class="src-tag">${esc(c.speakerId)} · ${esc(c.source)} · ${c.duration.toFixed(1)} s · ${esc(c.createdAt.slice(0, 16).replace('T', ' '))}</p>
      <p class="row-actions"><button class="btn" data-play="${c.id}">${ui.icon('play')}Play</button></p>
      ${c.raw ? `<p class="raw">Recogniser heard: ${esc(c.raw)}</p>` : ''}
      <label class="field"><span>Tetun (exactly as spoken)</span><textarea rows="2" lang="tet" data-text>${esc(c.text)}</textarea></label>
      <label class="field"><span>English meaning (optional)</span><input data-en value="${esc(c.translation)}"></label>
      <p class="row-actions"><button class="btn primary" data-confirm="${c.id}">${ui.icon('check')}Confirm</button><button class="btn" data-del="${c.id}">${ui.icon('trash')}Delete</button></p></div>`).join(''));
  const body = document.getElementById('sheetBody');
  body.onclick = async (e) => {
    const b = e.target.closest('button'); if (!b) return;
    const card = b.closest('[data-clip]'); const id = card && card.dataset.clip;
    const clip = clips.find(c => c.id === id);
    if (b.dataset.play) playBlob(clip.audio);
    if (b.dataset.del) { await db.deleteClip(id); card.remove(); ui.toast('Recording deleted'); }
    if (b.dataset.confirm) {
      const text = card.querySelector('[data-text]').value.trim(), en = card.querySelector('[data-en]').value.trim();
      if (!text) { ui.toast('Write the Tetun first, or delete the recording'); return; }
      await db.updateClip(id, { text, translation: en, status: 'confirmed' });
      await learnTranscript(clip.raw, text);
      if (en) await learnTranslation(text, en);
      card.remove(); ui.toast('Confirmed. Lia learned from it.');
    }
  };
}

// ------------------------------------------------------------------ export
function csvCell(v) { v = v == null ? '' : String(v); return /[",\n]/.test(v) ? '"' + v.replace(/"/g, '""') + '"' : v; }

function exportSheet() {
  ui.openSheet('Export for training', `
    <p>Creates a ZIP in the standard "audiofolder" layout used for training speech models (Hugging Face datasets, Whisper fine-tuning): <code>clips/*.wav</code> (16 kHz mono) and <code>metadata.csv</code>, plus <code>speakers.csv</code> with anonymous details. Nicknames are never included.</p>
    <p>Only share it with people the speakers agreed to, and keep it private.</p>
    <label class="field"><span>Include</span><select id="xWhich"><option value="confirmed">Checked transcripts only (recommended)</option><option value="all">Everything, including unchecked</option></select></label>
    <label class="field"><span><input type="checkbox" id="xSince"> Only recordings since the last export</span></label>
    <p><button class="btn primary" id="xGo">${ui.icon('share')}Create export</button> <small id="xSt" style="color:var(--ink-3)"></small></p>`);
  document.getElementById('xGo').onclick = async () => {
    const st = document.getElementById('xSt');
    st.textContent = 'Preparing…';
    const since = document.getElementById('xSince').checked ? await db.getMeta('lastExport', null) : null;
    const which = document.getElementById('xWhich').value;
    const clips = (await db.listClips({ since })).filter(c => c.source !== 'consent' && (which === 'all' || c.status === 'confirmed'));
    if (!clips.length) { st.textContent = 'Nothing to export yet.'; return; }
    const speakers = await db.listSpeakers();
    const files = [];
    const meta = [['file_name', 'transcription', 'speaker_id', 'status', 'source', 'prompt', 'english', 'raw_asr', 'duration_s', 'recorded_at', 'gender', 'age_band', 'municipality', 'first_language']];
    for (const c of clips) {
      const s = speakers.find(x => x.id === c.speakerId) || {};
      files.push({ name: `clips/${c.id}.wav`, data: c.audio });
      meta.push([`clips/${c.id}.wav`, c.text, c.speakerId, c.status, c.source, c.prompt, c.translation, c.raw, c.duration, c.createdAt, s.gender, s.ageBand, s.municipality, s.firstLang]);
    }
    files.push({ name: 'metadata.csv', data: meta.map(r => r.map(csvCell).join(',')).join('\n') + '\n' });
    files.push({ name: 'speakers.csv', data: [['speaker_id', 'gender', 'age_band', 'municipality', 'first_language', 'consent_at', 'consent_version', 'spoken_consent_recorded'], ...speakers.map(s => [s.id, s.gender, s.ageBand, s.municipality, s.firstLang, s.consentAt, s.consentVersion, s.consentAudio ? 'yes' : 'no'])].map(r => r.map(csvCell).join(',')).join('\n') + '\n' });
    files.push({ name: 'learning.json', data: JSON.stringify(learningExport()) });
    files.push({ name: 'README.txt', data: `Lia Tetun voice recordings\nExported ${new Date().toISOString()}\n\nTetun (Tetun Dili, ISO 639-3 tdt) speech recorded with informed consent (consent text version ${CONSENT_VERSION}) for training speech recognition.\nAudio: 16 kHz mono 16-bit WAV. Transcripts: INL standard spelling where possible.\nstatus=confirmed means a person checked the transcript; unchecked means it is the app's automatic guess.\nNo names are included. Do not redistribute without the speakers' agreement.\n\nLoad in Python: datasets.load_dataset("audiofolder", data_dir=".")\n` });
    st.textContent = `Packing ${clips.length} recordings…`;
    const zip = await makeZip(files);
    const name = `lia-tetun-voices-${new Date().toISOString().slice(0, 10)}.zip`;
    const file = new File([zip], name, { type: 'application/zip' });
    await db.setMeta('lastExport', new Date().toISOString());
    if (navigator.canShare && navigator.canShare({ files: [file] })) {
      try { await navigator.share({ files: [file], title: name }); st.textContent = `Shared ${clips.length} recordings (${(zip.size / 1e6).toFixed(1)} MB)`; return; } catch (e) { if (e.name === 'AbortError') { st.textContent = 'Cancelled'; return; } }
    }
    const a = document.createElement('a'); a.href = URL.createObjectURL(zip); a.download = name; document.body.appendChild(a); a.click(); a.remove();
    st.textContent = `Saved ${name} (${clips.length} recordings, ${(zip.size / 1e6).toFixed(1)} MB)`;
  };
}

function downloadText(name, text) {
  const a = document.createElement('a'); a.href = URL.createObjectURL(new Blob([text], { type: 'application/json' })); a.download = name; document.body.appendChild(a); a.click(); a.remove();
}
function backupLearning() { downloadText(`lia-learning-${new Date().toISOString().slice(0, 10)}.json`, JSON.stringify(learningExport())); ui.toast('Learning saved as a file'); }
function restoreLearning() {
  const inp = document.createElement('input'); inp.type = 'file'; inp.accept = 'application/json,.json';
  inp.onchange = async () => { try { await learningImport(JSON.parse(await inp.files[0].text())); ui.toast('Learning restored'); renderVoices(); } catch { ui.toast("That file isn't a Lia learning backup"); } };
  inp.click();
}

export { learnTranslation, learnWord };
