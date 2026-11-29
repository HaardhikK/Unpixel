import { el } from './dom.js';

// The spoken lines of a note in order. Notes without a script fall back to the sentences of their answer.
function linesOf(note) {
  const beats = (note.script?.beats ?? []).filter((b) => String(b?.say ?? '').trim());
  if (beats.length) return beats.map((b) => ({ say: b.say.trim(), show: b.show }));
  const sentences = String(note.answer ?? '').match(/[^.!?]+[.!?]*/g) ?? [];
  return sentences.map((s) => s.trim()).filter(Boolean).map((say) => ({ say, show: null }));
}

// Everything the voice said, as text: a title beat opens a section with its heading; a point starts a
// new paragraph. A picture from `figures` (asset id → node) follows the sentence that brought it in,
// and is taken out of the map; whatever is left was never introduced by a sentence.
export function narrationText(note, figures = new Map()) {
  const out = [];
  let section = null, para = null;
  for (const line of linesOf(note)) {
    const type = line.show?.type;
    const heading = type === 'title' ? String(line.show.text ?? line.show.head ?? '').trim() : '';
    if (!section || heading) {
      section = el('section', { class: 'told' }, heading ? el('h2', {}, heading) : null);
      out.push(section);
      para = null;
    }
    if (!para || type === 'point') section.append(para = el('p', {}));
    if (para.childNodes.length) para.append(' ');
    para.append(line.say);
    const figure = (type === 'picture' || type === 'photo') && figures.get(line.show.asset);
    if (figure) {
      section.append(figure);
      figures.delete(line.show.asset);
      para = null;
    }
  }
  return out;
}
