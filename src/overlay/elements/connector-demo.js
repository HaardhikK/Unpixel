// Demo for connector.js: drag the cards, add thin and thick connectors between them.
import { connect } from './connector.js';

const stage = document.getElementById('stage');
const layer = document.getElementById('arrows');
const $ = (id) => document.getElementById(id);
const live = new Set();

for (const card of document.querySelectorAll('.card')) {
  card.style.left = `${Number(card.dataset.x) * innerWidth}px`;
  card.style.top = `${Number(card.dataset.y) * innerHeight}px`;
  card.addEventListener('pointerdown', (e) => {
    const sx = e.clientX - card.offsetLeft, sy = e.clientY - card.offsetTop;
    card.setPointerCapture(e.pointerId);
    card.classList.add('dragging');
    const move = (ev) => {
      card.style.left = `${ev.clientX - sx}px`;
      card.style.top = `${ev.clientY - sy}px`;
      for (const c of live) c.update();
    };
    const up = () => {
      card.classList.remove('dragging');
      card.removeEventListener('pointermove', move);
      card.removeEventListener('pointerup', up);
    };
    card.addEventListener('pointermove', move);
    card.addEventListener('pointerup', up);
  });
}

function add(from, to, opts = {}) {
  const c = connect($(from), $(to), { layer, ...opts });
  live.add(c);
  const remove = c.remove;
  c.remove = () => { live.delete(c); remove(); };
  // A replaced connector removes itself from the layer; drop it here too.
  for (const old of live) if (old.el && !old.el.isConnected) live.delete(old);
  return c;
}

let n = 0;
$('thin-ab').onclick = () => add('part-fan', 'card-b', { weight: 'thin', seed: 'ab' });
$('thick-ac').onclick = () => add('part-core', 'card-c', { weight: 'thick', seed: 'ac' });
$('thin-bc').onclick = () => add('card-b', 'card-c', { weight: 'thin', seed: 'bc' });
$('mixed').onclick = () => add(...[['card-a', 'card-b'], ['card-b', 'card-c'], ['card-a', 'card-c']][n % 3], { seed: `mixed-${n++}` });
$('clear').onclick = () => { for (const c of [...live]) c.remove(); };

window.demo = { add, live, stage };
