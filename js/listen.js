// Listen mode: record a long Tetun conversation continuously, transcribe and translate it
// piece by piece while it goes on, then summarise it and save it.
import * as db from './voicedb.js';
import { stream, transcribeRaw, correctTetun, isDownloaded, hasSpeech } from './speech.js';
import { translate } from './translate.js';
import { learnTranscript, learnTranslation } from './learn.js';
import { summarise, summaryText, fmt } from './summary.js';
import { V } from './voices.js';
import { escapeHtml as esc } from './text.js';

let ui = null;
const S = { rec: null, conv: null, queue: [], busy: false, wake: null, timer: null, finishing: false };

export function initListen(uiHelpers) { ui = uiHelpers; }

async function keepAwake() {
  try { if ('wakeLock' in navigator) S.wake = await navigator.wakeLock.request('screen'); } catch {}
}
document.addEventListener('visibilitychange', () => {
  if (!S.rec || document.visibilityState !== 'visible') return;
  keepAwake();
  S.rec.resume();
  // iOS stops the microphone when the screen locks or another app takes over.
  setTimeout(() => {
    if (S.rec && !S.rec.alive()) {
      ui.toast('Recording stopped when the phone was locked or switched apps. What was recorded is being translated and saved.', 7000);
      stop();
    }
  }, 600);
});
export function isRecording() { return !!S.rec; }
function updateBanner() {
  const b = document.getElementById('recBanner');
  if (b) b.hidden = !(S.rec && document.body.dataset.view !== 'listen');
}
setInterval(updateBanner, 1000);

export async function renderListen() {
  const el = document.getElementById('listenBody');
  if (S.rec || S.finishing) return renderLive();
  const speakers = await db.listSpeakers();
  const convs = await db.listConversations();
  el.innerHTML = `
    <div class="card">
      <span class="label">Long conversation</span>
      <p style="margin:6px 0">Records continuously while someone speaks Tetun, with no need to pause for translation. Lia transcribes and translates in the background, then gives you the main points. Everything is saved on this phone.</p>
      <label class="field"><span>Who is speaking?</span><select id="lsSpeaker">
        ${speakers.map(s => `<option value="${esc(s.id)}" ${V.speakerId === s.id ? 'selected' : ''}>${esc(s.id)}${s.nick ? ' · ' + esc(s.nick) : ''} (consented: audio also used for training)</option>`).join('')}
        <option value="" ${V.speakerId ? '' : 'selected'}>Someone else (audio kept for replay only, not for training)</option></select></label>
      <label class="field"><span><input type="checkbox" id="lsKnow"> They know this conversation is being recorded</span></label>
      <label class="field"><span><input type="checkbox" id="lsAudio" checked> Keep the audio (for replay, and for training if the speaker consented)</span></label>
      ${isDownloaded('tet') ? '' : '<p class="src-tag">The Tetun speech pack downloads first (about 77 MB). Use Wi-Fi.</p>'}
      <p style="text-align:center;margin:14px 0 4px"><button class="mic" id="lsStart" aria-label="Start recording the conversation"><span class="ring"></span><svg class="ic"><use href="#i-mic"/></svg></button></p>
      <p class="src-tag" style="text-align:center">Keep the app open with the screen on while recording. Place the phone between you, about an arm's length from the speaker.</p>
    </div>
    <p class="label" style="margin-top:14px">Saved conversations</p>
    ${convs.length ? convs.map(c => `<button class="row" data-conv="${esc(c.id)}"><small>${esc(new Date(c.startedAt).toLocaleString([], { dateStyle: 'medium', timeStyle: 'short' }))} · ${fmt(c.duration)}${c.speakerId ? ' · ' + esc(c.speakerId) : ''}</small><b>${esc((c.summary && c.summary.mainMessage) || (c.segments[0] && c.segments[0].en) || '(no speech recognised)')}</b><span>${c.segments.length} parts</span></button>`).join('') : '<p class="empty">No saved conversations yet.</p>'}`;
  document.getElementById('lsStart').onclick = start;
  for (const b of el.querySelectorAll('[data-conv]')) b.onclick = () => openConversation(b.dataset.conv);
}

async function start() {
  if (!document.getElementById('lsKnow').checked) { ui.toast('Let the person know you are recording first, then tick the box.'); return; }
  const speakerId = document.getElementById('lsSpeaker').value || null;
  const keepAudio = document.getElementById('lsAudio').checked;
  S.conv = { id: 'v' + Date.now().toString(36), startedAt: new Date().toISOString(), duration: 0, speakerId, keepAudio, segments: [], summary: null };
  S.queue = []; S.finishing = false;
  await db.requestPersist();
  try {
    S.rec = await stream({
      onLevel: (l) => { const el = document.getElementById('lvLevel'); if (el) el.style.width = Math.min(100, l * 400) + '%'; },
      onSegment: (audio, t) => { S.queue.push({ audio, ...t }); renderLive(); pump(); },
    });
  } catch (e) { ui.toast(/NotAllowed|Permission/i.test(e.name + e.message) ? 'Microphone permission was blocked.' : `Couldn't start recording: ${e.message}`, 5000); S.rec = null; return; }
  await db.saveConversation(S.conv);
  keepAwake();
  S.timer = setInterval(() => { const t = document.getElementById('lvTime'); if (t && S.rec) t.textContent = fmt(S.rec.seconds()); }, 500);
  renderLive();
}

async function stop() {
  if (!S.rec) return;
  const rec = S.rec; S.rec = null; S.finishing = true;
  S.conv.duration = rec.seconds();
  clearInterval(S.timer);
  await rec.stop();
  try { S.wake && S.wake.release(); } catch {}
  renderLive();
  pump();
}

// transcribe pieces one at a time, in order
async function pump() {
  if (S.busy) return;
  S.busy = true;
  try {
    while (S.queue.length) {
      const piece = S.queue.shift();
      renderLive();
      if (!hasSpeech(piece.audio)) continue; // silence / background noise: Whisper would invent words
      let raw = '';
      try { raw = await transcribeRaw('tet', piece.audio); } catch (e) { ui.toast(`Speech engine: ${e.message}`, 5000); raw = ''; }
      const tet = raw ? correctTetun(raw) : '';
      if (!tet.trim()) continue;
      const en = translate(tet, 'tet-en').text;
      const seg = { t0: piece.t0, t1: piece.t1, raw, tet, en };
      const i = S.conv.segments.length;
      if (S.conv.keepAudio) {
        if (S.conv.speakerId) {
          const clip = await db.addClip({ speakerId: S.conv.speakerId, audio: piece.audio, raw, text: tet, translation: en, source: 'conversation', status: 'unchecked' });
          seg.clipId = clip.id;
        } else await db.putConvAudio(S.conv.id + ':' + i, piece.audio);
      }
      S.conv.segments.push(seg);
      S.conv.duration = Math.max(S.conv.duration, piece.t1); // kept up to date in case the app is closed mid-way
      await db.saveConversation(S.conv);
      renderLive();
    }
  } finally { S.busy = false; }
  if (S.finishing && !S.queue.length) {
    S.conv.summary = summarise(S.conv.segments);
    await db.saveConversation(S.conv);
    S.finishing = false;
    const id = S.conv.id;
    renderListen();
    openConversation(id);
  }
}

function renderLive() {
  const el = document.getElementById('listenBody');
  if (!el || document.body.dataset.view !== 'listen') return;
  const c = S.conv; if (!c) return;
  const waiting = S.queue.length + (S.busy ? 1 : 0);
  if (!document.getElementById('lvList')) {
    el.innerHTML = `<div class="card" style="text-align:center">
      <p class="label">${S.rec ? 'Recording' : 'Finishing'}</p>
      <p style="font-size:32px;font-weight:700;margin:4px 0" id="lvTime">${fmt(S.rec ? S.rec.seconds() : c.duration)}</p>
      <div class="level"><i id="lvLevel"></i></div>
      <p class="src-tag" id="lvStatus"></p>
      <p><button class="btn primary" id="lvStop">${S.rec ? 'Stop and summarise' : 'Translating the rest…'}</button></p></div>
      <div id="lvList"></div>`;
    document.getElementById('lvStop').onclick = stop;
  }
  document.getElementById('lvStatus').textContent = `${c.segments.length} part${c.segments.length === 1 ? '' : 's'} translated${waiting ? ` · ${waiting} waiting` : ''}`;
  const stopBtn = document.getElementById('lvStop');
  if (!S.rec) { stopBtn.textContent = waiting ? `Translating the rest (${waiting} left)…` : 'Summarising…'; stopBtn.disabled = true; }
  document.getElementById('lvList').innerHTML = c.segments.slice(-8).map(g => `<div class="row"><small>${fmt(g.t0)}</small><b lang="tet">${esc(g.tet)}</b><span>${esc(g.en)}</span></div>`).join('');
}

// ------------------------------------------------------------------ saved conversation
async function playSegment(c, i) {
  const g = c.segments[i];
  let blob = null;
  if (g.clipId) { const clip = await db.getClip(g.clipId); blob = clip && clip.audio; }
  else blob = await db.getConvAudio(c.id + ':' + i);
  if (!blob) { ui.toast('No audio was kept for this part'); return; }
  const a = new Audio(URL.createObjectURL(blob)); a.play().catch(() => {});
}

export async function openConversation(id) {
  const c = await db.getConversation(id);
  if (!c) return;
  const s = c.summary || summarise(c.segments);
  const list = (arr) => arr.map(p => `<li><span>${esc(p.en)}</span><br><small lang="tet" style="color:var(--ink-3)">${esc(p.tet)}</small> <button class="chip" data-jump="${p.seg}">${fmt(c.segments[p.seg] ? c.segments[p.seg].t0 : 0)}</button></li>`).join('');
  ui.openSheet('Conversation', `
    <p class="src-tag">${esc(new Date(c.startedAt).toLocaleString())} · ${fmt(c.duration)}${c.speakerId ? ' · ' + esc(c.speakerId) : ''} · ${s.words || 0} Tetun words</p>
    ${s.empty ? '<p>No Tetun speech was recognised in this recording.</p>' : `
    <div class="consent"><p class="label">Main message</p><p class="tet" style="font-size:20px">${esc(s.mainMessage)}</p><p style="color:var(--ink-3)" lang="tet">${esc(s.mainMessageTet || '')}</p></div>
    <p class="label" style="margin-top:12px">Main points</p><ul class="sum">${list(s.points)}</ul>
    ${s.topics.length ? `<p class="label">Topics mentioned</p><p>${s.topics.map(t => `<span class="word-chip">${esc(t.en)} <small lang="tet">${esc(t.tet)} ×${t.count}</small></span>`).join(' ')}</p>` : ''}
    ${s.needs.length ? `<p class="label">Requests and needs</p><ul class="sum">${list(s.needs)}</ul>` : ''}
    ${s.questions.length ? `<p class="label">Questions asked</p><ul class="sum">${list(s.questions)}</ul>` : ''}
    ${s.facts.length ? `<p class="label">Numbers, times and names</p><ul class="sum">${list(s.facts)}</ul>` : ''}
    <p class="src-tag">Built from the transcript: these are the speaker's own sentences, translated, not a rewritten summary. Tetun speech recognition is in beta, so check important details with the speaker.</p>`}
    <p class="row-actions"><button class="btn" id="cvShare">Share as text</button><button class="btn" id="cvDel" style="color:var(--bad)">Delete</button></p>
    <p class="label" style="margin-top:14px">Full transcript</p>
    ${c.segments.map((g, i) => `<div class="clip" id="seg-${i}"><p class="src-tag">${fmt(g.t0)}–${fmt(g.t1)} <button class="chip" data-play="${i}">Play</button> <button class="chip" data-edit="${i}">Correct</button></p>
      <p lang="tet" style="margin:2px 0;font-weight:600">${esc(g.tet)}</p><p style="margin:0;color:var(--ink-2)">${esc(g.en)}</p></div>`).join('') || '<p class="empty">Nothing recognised.</p>'}`);
  const body = document.getElementById('sheetBody');
  body.onclick = async (e) => {
    const b = e.target.closest('button'); if (!b) return;
    if (b.dataset.jump != null) { const el = document.getElementById('seg-' + b.dataset.jump); if (el) el.scrollIntoView({ behavior: 'smooth', block: 'center' }); }
    if (b.dataset.play != null) playSegment(c, +b.dataset.play);
    if (b.dataset.edit != null) {
      const i = +b.dataset.edit, g = c.segments[i];
      const box = document.getElementById('seg-' + i);
      box.innerHTML = `<label class="field"><span>Tetun, exactly as spoken</span><textarea rows="3" lang="tet" id="ed-tet">${esc(g.tet)}</textarea></label>
        <label class="field"><span>English meaning (optional, leave as is if unsure)</span><textarea rows="2" id="ed-en">${esc(g.en)}</textarea></label>
        <p class="row-actions"><button class="btn primary" id="ed-save">Save</button><button class="chip" data-play="${i}">Play</button></p>`;
      document.getElementById('ed-save').onclick = async () => {
        const tet = document.getElementById('ed-tet').value.trim(); let en = document.getElementById('ed-en').value.trim();
        if (!tet) return;
        const enChanged = en && en !== g.en;
        if (tet !== g.tet) { await learnTranscript(g.raw, tet); if (!enChanged) en = translate(tet, 'tet-en').text; }
        if (enChanged) await learnTranslation(tet, en);
        Object.assign(g, { tet, en, checked: true });
        if (g.clipId) await db.updateClip(g.clipId, { text: tet, translation: enChanged ? en : '', status: 'confirmed' });
        c.summary = summarise(c.segments);
        await db.saveConversation(c);
        ui.toast('Saved. Lia learned from it.');
        openConversation(c.id);
      };
    }
  };
  document.getElementById('cvShare').onclick = async () => {
    const text = summaryText(c);
    if (navigator.share) { try { await navigator.share({ title: 'Conversation summary', text }); return; } catch (e) { if (e.name === 'AbortError') return; } }
    try { await navigator.clipboard.writeText(text); ui.toast('Copied to clipboard'); } catch { ui.toast("Couldn't share"); }
  };
  document.getElementById('cvDel').onclick = async () => {
    if (!confirm('Delete this conversation and its replay audio from this phone? Recordings already saved for training stay in Voices.')) return;
    await db.deleteConversation(c.id); ui.closeSheet(); ui.toast('Conversation deleted'); renderListen();
  };
}
