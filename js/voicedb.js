// On-phone store for consented Tetun voice recordings (IndexedDB).
// Nothing here leaves the phone unless the user exports it.
const DB = 'lia-voice', VER = 2;
let dbp = null;

function open() {
  if (dbp) return dbp;
  dbp = new Promise((resolve, reject) => {
    const r = indexedDB.open(DB, VER);
    r.onupgradeneeded = () => {
      const db = r.result;
      if (!db.objectStoreNames.contains('speakers')) db.createObjectStore('speakers', { keyPath: 'id' });
      if (!db.objectStoreNames.contains('clips')) {
        const s = db.createObjectStore('clips', { keyPath: 'id' });
        s.createIndex('speakerId', 'speakerId');
        s.createIndex('status', 'status');
      }
      if (!db.objectStoreNames.contains('meta')) db.createObjectStore('meta');
      // v2: saved long conversations, and their audio when it isn't stored as a training clip
      if (!db.objectStoreNames.contains('conversations')) db.createObjectStore('conversations', { keyPath: 'id' });
      if (!db.objectStoreNames.contains('convAudio')) db.createObjectStore('convAudio');
    };
    r.onsuccess = () => resolve(r.result);
    r.onerror = () => reject(r.error);
  });
  return dbp;
}
function tx(store, mode, fn) {
  return open().then(db => new Promise((resolve, reject) => {
    const t = db.transaction(store, mode);
    const s = t.objectStore(store);
    let out;
    Promise.resolve(fn(s)).then(v => { out = v; });
    t.oncomplete = () => resolve(out);
    t.onerror = () => reject(t.error);
    t.onabort = () => reject(t.error || new Error('Storage was blocked'));
  }));
}
const req = (r) => new Promise((res, rej) => { r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error); });

export async function requestPersist() {
  try { return navigator.storage && navigator.storage.persist ? await navigator.storage.persist() : false; } catch { return false; }
}

// ------------------------------------------------------------ speakers
export async function listSpeakers() { return tx('speakers', 'readonly', s => req(s.getAll())); }
export async function getSpeaker(id) { return tx('speakers', 'readonly', s => req(s.get(id))); }
export async function saveSpeaker(sp) {
  if (!sp.id) {
    const all = await listSpeakers();
    const n = all.reduce((m, x) => Math.max(m, +String(x.id).replace(/\D/g, '') || 0), 0) + 1;
    sp.id = 'S' + String(n).padStart(3, '0');
  }
  await tx('speakers', 'readwrite', s => req(s.put(sp)));
  return sp;
}
/** Consent withdrawn: delete the speaker and every recording of them. */
export async function deleteSpeaker(id) {
  const clips = await listClips({ speakerId: id });
  await tx('clips', 'readwrite', s => Promise.all(clips.map(c => req(s.delete(c.id)))));
  await tx('speakers', 'readwrite', s => req(s.delete(id)));
  return clips.length;
}

// ------------------------------------------------------------ clips
export function wavBlob(float32, rate = 16000) {
  const n = float32.length, buf = new ArrayBuffer(44 + n * 2), v = new DataView(buf);
  const w = (o, str) => { for (let i = 0; i < str.length; i++) v.setUint8(o + i, str.charCodeAt(i)); };
  w(0, 'RIFF'); v.setUint32(4, 36 + n * 2, true); w(8, 'WAVE'); w(12, 'fmt ');
  v.setUint32(16, 16, true); v.setUint16(20, 1, true); v.setUint16(22, 1, true);
  v.setUint32(24, rate, true); v.setUint32(28, rate * 2, true); v.setUint16(32, 2, true); v.setUint16(34, 16, true);
  w(36, 'data'); v.setUint32(40, n * 2, true);
  for (let i = 0; i < n; i++) { const x = Math.max(-1, Math.min(1, float32[i])); v.setInt16(44 + i * 2, x < 0 ? x * 0x8000 : x * 0x7fff, true); }
  return new Blob([buf], { type: 'audio/wav' });
}

/** clip: {speakerId, audio: Float32Array (16 kHz), text, raw, source: 'prompt'|'conversation'|'free'|'consent', status, translation, prompt} */
export async function addClip(clip) {
  const id = 'c' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
  const rec = {
    id, speakerId: clip.speakerId, source: clip.source, status: clip.status || 'unchecked',
    text: clip.text || '', raw: clip.raw || '', prompt: clip.prompt || '', translation: clip.translation || '',
    duration: +(clip.audio.length / 16000).toFixed(2), createdAt: new Date().toISOString(),
    audio: wavBlob(clip.audio),
  };
  await tx('clips', 'readwrite', s => req(s.put(rec)));
  return rec;
}
export async function listClips(f = {}) {
  const all = await tx('clips', 'readonly', s => req(s.getAll()));
  return all.filter(c => (!f.speakerId || c.speakerId === f.speakerId) && (!f.status || c.status === f.status) && (!f.since || c.createdAt > f.since))
    .sort((a, b) => (a.createdAt < b.createdAt ? 1 : -1));
}
export async function updateClip(id, patch) {
  return tx('clips', 'readwrite', async s => { const c = await req(s.get(id)); if (!c) return null; Object.assign(c, patch); await req(s.put(c)); return c; });
}
export async function deleteClip(id) { return tx('clips', 'readwrite', s => req(s.delete(id))); }

export async function stats() {
  const [clips, speakers] = await Promise.all([listClips(), listSpeakers()]);
  const sum = (arr) => arr.reduce((a, c) => a + c.duration, 0);
  const usable = clips.filter(c => c.source !== 'consent');
  return {
    clips: usable.length, speakers: speakers.length,
    minutes: sum(usable) / 60,
    confirmedMinutes: sum(usable.filter(c => c.status === 'confirmed')) / 60,
    toReview: usable.filter(c => c.status === 'unchecked').length,
  };
}

// ------------------------------------------------------------ meta (learning, settings)
export async function getMeta(key, fallback) { const v = await tx('meta', 'readonly', s => req(s.get(key))); return v === undefined ? fallback : v; }
export async function setMeta(key, value) { return tx('meta', 'readwrite', s => req(s.put(value, key))); }

// ------------------------------------------------------------ saved conversations
export async function saveConversation(c) { await tx('conversations', 'readwrite', s => req(s.put(c))); return c; }
export async function listConversations() { return (await tx('conversations', 'readonly', s => req(s.getAll()))).sort((a, b) => (a.startedAt < b.startedAt ? 1 : -1)); }
export async function getConversation(id) { return tx('conversations', 'readonly', s => req(s.get(id))); }
export async function putConvAudio(key, float32) { return tx('convAudio', 'readwrite', s => req(s.put(wavBlob(float32), key))); }
export async function getConvAudio(key) { return tx('convAudio', 'readonly', s => req(s.get(key))); }
export async function getClip(id) { return tx('clips', 'readonly', s => req(s.get(id))); }
export async function deleteConversation(id) {
  const c = await getConversation(id);
  if (!c) return;
  await tx('convAudio', 'readwrite', s => Promise.all(c.segments.map((_, i) => req(s.delete(id + ':' + i)))));
  await tx('conversations', 'readwrite', s => req(s.delete(id)));
}
