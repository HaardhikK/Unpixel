import { el } from '../motion.js';

const LABELS = { listening: 'Listening', thinking: 'Thinking', speaking: 'Speaking' };
const SWAP_MS = 160;

// The small dark pill at the top centre (while thinking, the line saying what is being done beside
// its label) and the live transcript under it while listening.
export function createStatus(root) {
  const pill = el('div', 'status');
  const anim = el('span', 'status-anim');
  const bars = [0, 1, 2, 3, 4].map(() => anim.appendChild(el('i')));
  const label = el('span', 'status-label');
  const step = el('span', 'status-step');
  const stepText = el('span', 'status-step-text');
  step.append(stepText);
  pill.append(label, step, anim);
  root.append(pill);
  const said = el('p', 'transcript');
  root.append(said);

  let state = 'idle';
  let swap = 0, stepSwap = 0;

  // The step line eases its width to the new text, crossfading the words.
  // A line that arrives just before the thinking state waits for it.
  let wanted = '';
  function progress(text) {
    wanted = String(text || '').trim();
    clearTimeout(stepSwap);
    const next = state === 'thinking' ? wanted : '';
    if (next === stepText.textContent) return;
    stepText.classList.add('swapping');
    stepSwap = setTimeout(() => {
      stepText.textContent = next;
      step.classList.toggle('on', !!next);
      step.style.width = next ? Math.ceil(stepText.getBoundingClientRect().width) + 'px' : '0px';
      stepText.classList.remove('swapping');
    }, stepText.textContent ? SWAP_MS : 0);
  }

  addEventListener('resize', () => {
    if (stepText.textContent) step.style.width = Math.ceil(stepText.getBoundingClientRect().width) + 'px';
  });

  return {
    set(next) {
      if (next === state) return;
      state = next;
      root.dataset.state = next;
      progress(next === 'thinking' ? wanted : '');
      const text = LABELS[next];
      if (!text) return;
      clearTimeout(swap);
      label.classList.add('swapping');
      swap = setTimeout(() => {
        label.textContent = text;
        label.classList.remove('swapping');
      }, label.textContent ? 140 : 0);
      if (next === 'listening') said.textContent = '';
    },
    progress,
    transcript(text) {
      said.textContent = text;
      said.classList.toggle('has-text', !!text);
    },
    // Voice level 0..1 drives the bars while listening.
    level(v) {
      if (state !== 'listening') return;
      bars.forEach((b, i) => {
        const h = 0.3 + Math.min(1, v * (1.6 - Math.abs(i - 2) * 0.3)) * 0.7;
        b.style.transform = `scaleY(${h.toFixed(3)})`;
      });
    },
  };
}
