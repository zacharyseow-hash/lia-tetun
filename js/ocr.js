// Camera translation: on-phone text recognition (Tesseract.js, Portuguese + English
// models, which cover Tetun's letters and accents), then each line is translated.
import { D } from './dict.js';
import { fkey, enNorm, words } from './text.js';

const BASE = new URL('../vendor/tesseract/', import.meta.url).href;
let workerP = null;
let progressFn = null;

function loadScript(src) {
  return new Promise((res, rej) => { const s = document.createElement('script'); s.src = src; s.onload = res; s.onerror = () => rej(new Error('Could not load the text reader')); document.head.appendChild(s); });
}

export function getOcr(onProgress) {
  progressFn = onProgress;
  if (!workerP) workerP = (async () => {
    if (!window.Tesseract) await loadScript(BASE + 'tesseract.min.js');
    return window.Tesseract.createWorker(['por', 'eng'], 1, {
      workerPath: BASE + 'worker.min.js',
      corePath: BASE + 'tesseract-core-simd-lstm.wasm.js',
      langPath: BASE + 'lang',
      gzip: true,
      cacheMethod: 'none',      // files are already cached by the service worker
      workerBlobURL: false,
      logger: (m) => progressFn && progressFn(m),
    });
  })().catch(e => { workerP = null; throw e; });
  return workerP;
}

/** Load a photo, scale it to at most 2000 px, return {canvas, scale}. */
export async function loadImage(file) {
  const bmp = await createImageBitmap(file, { imageOrientation: 'from-image' }).catch(() => createImageBitmap(file));
  const scale = Math.min(1, 2000 / Math.max(bmp.width, bmp.height));
  const c = document.createElement('canvas');
  c.width = Math.round(bmp.width * scale); c.height = Math.round(bmp.height * scale);
  c.getContext('2d').drawImage(bmp, 0, 0, c.width, c.height);
  return c;
}

/** Recognise text lines: [{text, bbox:{x0,y0,x1,y1}, conf}] */
export async function readLines(canvas, onProgress) {
  const w = await getOcr(onProgress);
  const { data } = await w.recognize(canvas, {}, { text: true, blocks: true });
  const lines = [];
  for (const b of data.blocks || []) for (const p of b.paragraphs || []) for (const l of p.lines || []) {
    const text = (l.text || '').replace(/\s+/g, ' ').trim();
    if (text.replace(/[^\p{L}]/gu, '').length >= 2 && l.confidence >= 35) lines.push({ text, bbox: l.bbox, conf: l.confidence });
  }
  return lines;
}

/** Is this text Tetun or English? Compares dictionary coverage. */
export function guessLanguage(text) {
  const ws = words(text);
  if (!ws.length) return 'en';
  let tet = 0, en = 0;
  for (const w of ws) {
    const k = fkey(w), e = enNorm(w);
    const inTet = D.tetFuzzy.has(k), inEn = D.engKeys.has(e);
    if (inTet && !inEn) tet += 1; else if (inEn && !inTet) en += 1; else if (inTet && inEn) { tet += 0.5; en += 0.5; }
    if (/['’]/.test(w) || /[áéíóúñ]/i.test(w)) tet += 0.5;
  }
  return tet > en ? 'tet' : 'en';
}

/** Draw translations over the photo, one box per line. */
export function drawOverlay(base, lines, showTranslation, colors) {
  const c = document.createElement('canvas');
  c.width = base.width; c.height = base.height;
  const g = c.getContext('2d');
  g.drawImage(base, 0, 0);
  if (!showTranslation) return c;
  for (const l of lines) {
    const { x0, y0, x1, y1 } = l.bbox, w = x1 - x0, h = y1 - y0;
    g.fillStyle = colors.bg; g.fillRect(x0 - 3, y0 - 3, w + 6, h + 6);
    let size = Math.max(10, h * 0.8);
    g.font = `600 ${size}px system-ui, sans-serif`;
    while (size > 10 && g.measureText(l.translation).width > w * 1.15) { size -= 1; g.font = `600 ${size}px system-ui, sans-serif`; }
    g.fillStyle = colors.ink; g.textBaseline = 'middle';
    g.fillText(l.translation, x0, y0 + h / 2, Math.max(w * 1.15, 40));
  }
  return c;
}
