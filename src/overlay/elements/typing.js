import { el, settle, whenDone } from '../motion.js';
import { edge } from './edge.js';

// The small box for typing a question instead of saying it. Esc or a click elsewhere dismisses it.
export function createTyping(root, { onSubmit, onToggle, onDismiss }) {
  const form = el('form', 'typing hit');
  const tag = el('span', 'typing-tag', 'ask');
  const input = el('input', 'typing-input');
  input.type = 'text';
  input.placeholder = 'Type a question and press Enter';
  input.autocomplete = 'off';
  input.spellcheck = false;
  input.setAttribute('aria-label', 'Question');
  form.append(tag, input);
  edge(form, { r: 12, key: 'typing' });

  let open = false;

  function close() {
    if (!open) return;
    open = false;
    onToggle(false);
    whenDone(form.animate([{ opacity: 1 }, { opacity: 0, transform: 'translateY(-4px)' }], { duration: 180, fill: 'forwards' }), () => { if (!open) form.remove(); });
  }

  function dismiss() {
    if (!open) return;
    close();
    onDismiss();
  }

  form.addEventListener('submit', (e) => {
    e.preventDefault();
    const text = input.value.trim();
    if (!text) return;
    close();
    onSubmit(text);
  });
  input.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') { e.stopPropagation(); dismiss(); }
  });
  document.addEventListener('pointerdown', (e) => { if (open && !form.contains(e.target)) dismiss(); });

  return {
    get isOpen() { return open; },
    open(sourceName) {
      input.placeholder = sourceName ? 'Ask about ' + sourceName : 'Type a question and press Enter';
      if (open) return input.focus();
      open = true;
      onToggle(true);
      input.value = '';
      form.getAnimations().forEach((a) => a.cancel());
      root.append(form);
      settle(form, { dy: -6, duration: 300 });
      input.focus();
    },
    close,
  };
}
