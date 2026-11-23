// Small persistence layer (this device only). Every access is guarded: private
// browsing or blocked storage must never break the app.
const P = 'lia.';
export function get(key, fallback) {
  try { const v = localStorage.getItem(P + key); return v == null ? fallback : JSON.parse(v); } catch { return fallback; }
}
export function set(key, value) {
  try { localStorage.setItem(P + key, JSON.stringify(value)); } catch {}
}

const MAX = 200;
export function history() { return get('history', []); }
export function addHistory(item) {
  const h = history().filter(x => !(x.src === item.src && x.dir === item.dir));
  h.unshift({ ...item, t: Date.now(), star: item.star || false });
  set('history', h.slice(0, MAX));
}
export function toggleStar(src, dir, out) {
  const h = history();
  let it = h.find(x => x.src === src && x.dir === dir);
  if (!it) { it = { src, dir, out, t: Date.now(), star: false }; h.unshift(it); }
  it.star = !it.star;
  set('history', h.slice(0, MAX));
  return it.star;
}
export function isStarred(src, dir) { return history().some(x => x.src === src && x.dir === dir && x.star); }
export function clearHistory(keepStars = true) { set('history', keepStars ? history().filter(x => x.star) : []); }
