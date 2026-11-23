// Text-to-speech.
//  English: the phone's built-in voices (work offline on iOS and Android).
//  Tetun:   'system' = the phone's Indonesian voice reading Tetun spelling (best
//           intelligibility in Lia's tests, no download), or a downloadable neural
//           Tetun voice (Piper) that runs inside the app — see piper.js.
import { VOICES, loadVoice, makeEngine } from './piper.js';

export const ttsSettings = { tetVoice: 'system' };
let current = null;

function pickVoice(langs) {
  const voices = 'speechSynthesis' in window ? speechSynthesis.getVoices() : [];
  for (const l of langs) {
    const v = voices.find(v => v.lang && v.lang.toLowerCase().replace('_', '-').startsWith(l));
    if (v) return v;
  }
  return null;
}

export function stop() {
  try { speechSynthesis.cancel(); } catch {}
  if (current) { try { current.pause(); } catch {} current = null; }
}

/** Tetun spelling adjusted for an Indonesian voice: glottal stops become a short break,
 *  accents are dropped, x/j/ñ are respelled the Indonesian way. */
function tetunForIndonesianVoice(t) {
  return t.replace(/[’']/g, '').normalize('NFD').replace(/[̀-ͯ]/g, '')
    .replace(/x/gi, 'sy').replace(/j/gi, 'zh').replace(/ñ/gi, 'ny');
}

export async function speak(text, lang) {
  stop();
  if (!text) return;
  if (lang === 'tet' && ttsSettings.tetVoice !== 'system' && VOICES[ttsSettings.tetVoice]) {
    try {
      const v = await loadVoice(ttsSettings.tetVoice);
      current = await makeEngine(v).speak(text);
      return;
    } catch (e) { console.warn('Neural Tetun voice failed, using the phone voice', e); }
  }
  if (!('speechSynthesis' in window)) throw new Error('This browser has no speech output.');
  let say = text, v;
  if (lang === 'tet') {
    v = pickVoice(['id', 'ms', 'pt-pt', 'pt']);
    if (v && /^(id|ms)/i.test(v.lang)) say = tetunForIndonesianVoice(text);
  } else v = pickVoice(['en-au', 'en-gb', 'en-us', 'en']);
  const u = new SpeechSynthesisUtterance(say);
  if (v) { u.voice = v; u.lang = v.lang; } else u.lang = lang === 'tet' ? 'id-ID' : 'en-US';
  u.rate = lang === 'tet' ? 0.9 : 1;
  speechSynthesis.speak(u);
}

export function systemTetunVoiceName() {
  const v = pickVoice(['id', 'ms', 'pt-pt', 'pt']);
  return v ? `${v.name} (${v.lang})` : null;
}

if ('speechSynthesis' in window) { speechSynthesis.getVoices(); speechSynthesis.onvoiceschanged = () => speechSynthesis.getVoices(); }
