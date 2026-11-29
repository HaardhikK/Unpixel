// What the rasters found in a drawing, kept in memory by the drawing's geometry, so reopening the
// same figure (a notebook page, a replay) needs no raster work at all.
const memos = new Map();
const KEEP = 24;

export function geometryKey(comps) {
  let h = 0x811c9dc5, n = 0;
  for (const g of comps) {
    const s = g.outerHTML;
    for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 16777619);
    n += s.length;
  }
  return `${(h >>> 0).toString(36)}-${n}`;
}

export function memoFor(key) {
  let memo = memos.get(key);
  if (!memo) {
    memo = { comps: [], walks: {} };
    memos.set(key, memo);
    if (memos.size > KEEP) memos.delete(memos.keys().next().value);
  }
  return memo;
}
