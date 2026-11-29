import { boxCenter } from './geom.js';

const linked = (e) => e.from && e.to;

// Edges that close a loop (found depth-first from the sources) are marked `back`: the signal
// follows them a bounded number of times, and merges never wait for them.
export function markBackEdges(nodes, edges) {
  const out = new Map(nodes.map((n) => [n, edges.filter((e) => linked(e) && e.from === n)]));
  const state = new Map();
  const visit = (n) => {
    state.set(n, 1);
    for (const e of out.get(n) || []) {
      const s = state.get(e.to);
      if (s === 1) e.back = true;
      else if (!s) visit(e.to);
    }
    state.set(n, 2);
  };
  const sources = nodes.filter((n) => !edges.some((e) => linked(e) && e.to === n));
  for (const n of [...sources, ...nodes]) if (!state.get(n)) visit(n);
}

// Flow order for a figure: from each sink, pull in whatever feeds it first (the deeper branch
// before the shallower), so a whole branch is told before the branch it joins.
export function pullOrder(nodes, edges) {
  const forward = edges.filter((e) => linked(e) && !e.back);
  const depth = new Map();
  const depthOf = (n) => {
    if (!depth.has(n)) {
      depth.set(n, 0);
      depth.set(n, Math.max(0, ...forward.filter((e) => e.to === n).map((e) => depthOf(e.from) + 1)));
    }
    return depth.get(n);
  };
  const order = [], seen = new Set();
  const visit = (n) => {
    if (seen.has(n)) return;
    seen.add(n);
    const preds = [...new Set(forward.filter((e) => e.to === n).map((e) => e.from))].sort((a, b) => depthOf(b) - depthOf(a));
    preds.forEach(visit);
    order.push(n);
  };
  const sinks = nodes.filter((n) => !forward.some((e) => e.from === n))
    .sort((a, b) => depthOf(b) - depthOf(a) || boxCenter(a.box).x - boxCenter(b.box).x);
  [...sinks, ...nodes].forEach(visit);
  return order;
}

// Steps: the stage first, then each node with the arrows that reach it drawn just before it, and
// arrows that close loops or leave the picture right after their source.
export function stepsOf(groups, nodeOrder, edges) {
  const steps = [...groups], done = new Set(), placed = new Set();
  const place = (e) => { if (e.items?.length && !placed.has(e)) { placed.add(e); steps.push(e); } };
  for (const n of nodeOrder) {
    edges.filter((e) => e.to === n && (!e.from || done.has(e.from))).forEach(place);
    steps.push(n);
    done.add(n);
    edges.filter((e) => e.from === n && (!e.to || done.has(e.to))).forEach(place);
  }
  edges.forEach(place);
  return steps;
}
