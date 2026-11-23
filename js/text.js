// Text helpers shared by the dictionary, translator and speech correction.

/** Spelling-tolerant key. MUST match fkey() in tools/build_data.py.
 *  ha'u / hau -> "hau", ne'ebé / nebee -> "nebe", han / haan -> "han". */
export function fkey(s) {
  s = String(s).toLowerCase().replace(/[’‘`]/g, "'");
  s = s.normalize('NFD').replace(/[̀-ͯ]/g, '');
  s = s.replace(/-/g, ' ').replace(/[^a-z0-9 ]/g, '');
  s = s.replace(/(.)\1+/g, '$1');
  return s.replace(/\s+/g, ' ').trim();
}

/** Lower-case, accent-preserving key for exact matching (apostrophe variants unified). */
export function exactKey(s) {
  return String(s).toLowerCase().replace(/[’‘`]/g, "'").normalize('NFC').trim();
}

/** English normaliser for lookups. */
export function enNorm(s) {
  return String(s).toLowerCase().replace(/[’‘`]/g, "'")
    .replace(/[^a-z0-9' ]/g, ' ').replace(/\s+/g, ' ').trim();
}

/** Split into word tokens, keeping trailing punctuation separately. */
export function words(s) {
  return String(s).match(/[\p{L}\p{N}'’]+(?:-[\p{L}\p{N}'’]+)*/gu) || [];
}

export function levenshtein(a, b, max = 99) {
  if (a === b) return 0;
  if (Math.abs(a.length - b.length) > max) return max + 1;
  let prev = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    const cur = [i];
    let rowMin = i;
    for (let j = 1; j <= b.length; j++) {
      cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
      if (cur[j] < rowMin) rowMin = cur[j];
    }
    if (rowMin > max) return max + 1;
    prev = cur;
  }
  return prev[b.length];
}

export function capFirst(s) { return s ? s[0].toUpperCase() + s.slice(1) : s; }

export function escapeHtml(s) {
  return String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

/** Token-set similarity in [0,1] used to find close verified sentences. */
export function similarity(aTokens, bTokens) {
  if (!aTokens.length || !bTokens.length) return 0;
  const A = new Set(aTokens), B = new Set(bTokens);
  let inter = 0;
  for (const t of A) if (B.has(t)) inter++;
  return (2 * inter) / (A.size + B.size);
}
