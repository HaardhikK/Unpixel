// Translate spoken cues into the same motion primitives as the diagram demo page (flow/demo.html).
export function narratedFlow(flow) {
  let active = true;
  let tour = -1;
  const steps = flow.steps;
  const locate = name => {
    const q = String(name || '').toLowerCase().trim();
    if (!q) return -1;
    const exact = steps.findIndex(s => s.name.toLowerCase() === q);
    return exact >= 0 ? exact : steps.findIndex(s => s.name && (s.name.toLowerCase().includes(q) || q.includes(s.name.toLowerCase())));
  };
  return {
    motion: true,
    reveal(cue) {
      if (!active) return;
      if (cue == null) return flow.ghost();
      if (cue.type === 'flow') {
        if (steps.length) flow.build(steps.length - 1);
        flow.unfocus();
        return flow.run({ loop: true });
      }
      const i = locate(typeof cue === 'string' ? cue : cue.match);
      if (i >= flow.built) flow.build(i);
      else if (i < 0 && !cue.type) flow.build();
      if (cue.type === 'focus' && i >= 0) flow.focus(steps[i].id);
    },
    revealAll() {
      if (active && steps.length) { flow.unfocus(); flow.build(steps.length - 1); }
    },
    // By hand, once the answer is over: the next part of the build, then a tour of the blocks, then
    // the whole picture again.
    next() {
      if (!active) return;
      if (flow.built < steps.length) return flow.build();
      const nodes = steps.filter((s) => s.kind === 'node');
      tour = tour + 1 >= nodes.length ? -1 : tour + 1;
      if (tour < 0) return flow.unfocus();
      flow.run({ loop: true });
      return flow.focus(nodes[tour].id);
    },
    get left() { return active ? steps.length - flow.built + steps.filter((s) => s.kind === 'node').length - tour : 0; },
    // The signal flows through the whole figure again.
    replay() {
      if (!active || !steps.length) return;
      flow.build(steps.length - 1);
      tour = -1;
      flow.unfocus();
      flow.run({ loop: true });
    },
    stop() { if (active) flow.destroy(); active = false; },
  };
}
