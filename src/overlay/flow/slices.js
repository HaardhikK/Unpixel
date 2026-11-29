// Runs a generator in short slices, handing the event loop back between them (and before the
// first), so a long analysis never holds a frame. Each `yield` inside it is a point where it may pause.
const BUDGET_MS = 6;

const channel = new MessageChannel();
const queue = [];
channel.port1.onmessage = () => queue.shift()?.();
const nextTask = () => new Promise((resolve) => { queue.push(resolve); channel.port2.postMessage(0); });

export function runSliced(gen, { budget = BUDGET_MS } = {}) {
  let cancelled = false;
  const done = (async () => {
    await nextTask();
    if (cancelled) throw new Error('cancelled');
    for (;;) {
      const t0 = performance.now();
      let step;
      do step = gen.next(); while (!step.done && performance.now() - t0 < budget);
      if (step.done) return step.value;
      await nextTask();
      if (cancelled) throw new Error('cancelled');
    }
  })();
  return { done, cancel() { cancelled = true; } };
}
