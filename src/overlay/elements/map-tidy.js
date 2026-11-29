const INK = '#1d1f23';
const DOT_PX = 3.6;
const LABEL_PX = 13;
const GAP_PX = 6;
const AIR_PX = 4;

const unitsPerPx = (n) => {
  const m = n.getScreenCTM();
  return m && (m.a || m.b) ? 1 / Math.hypot(m.a, m.b) : 1;
};

// F13's maps carry blobs for each place, hairline strokes on every shape and labels set for a 100-unit
// page. Here: land in one pale tone, one clean 1.5 px border, a dot per place, and its name beside it
// at a fixed readable size. `layout()` runs whenever the picture changes size.
export function tidyMap(svg) {
  svg.setAttribute('stroke', 'none');
  const tagged = [...svg.querySelectorAll('[data-name]')];
  const named = (name) => tagged.filter((n) => n.dataset.name === name);
  const places = [];
  for (const n of tagged) {
    const parts = n.dataset.name.split('|').map((s) => s.trim());
    if (parts[0] !== 'map-anchor') continue;
    const english = parts[3] || parts[4], local = parts[4] || parts[3];
    if (named(`${english} outline`).length || named(`${local} outline`).length) { n.setAttribute('display', 'none'); continue; }
    named(local).concat(english === local ? [] : named(english)).forEach((a) => a.setAttribute('display', 'none'));
    const label = named(`${english} label`)[0];
    const text = label && label.querySelector('text');
    places.push({ dot: n, text });
  }
  for (const n of tagged) {
    const name = n.dataset.name;
    const shapes = n.matches('polygon, path, polyline, rect') ? [n] : [...n.querySelectorAll('polygon, path, polyline, rect')];
    if (/border|coast/i.test(name)) {
      shapes.forEach((s) => {
        s.setAttribute('stroke', '#3a3f47');
        s.setAttribute('stroke-width', '1.5');
        s.setAttribute('stroke-linejoin', 'round');
        s.setAttribute('vector-effect', 'non-scaling-stroke');
        s.setAttribute('fill', 'none');
      });
    } else if (/outline|land|sea|shore/i.test(name)) {
      shapes.forEach((s) => s.setAttribute('fill', '#eef0f3'));
    }
  }
  for (const { text } of places) {
    if (!text) continue;
    text.setAttribute('fill', INK);
    text.setAttribute('font-weight', '500');
  }
  const land = tagged.filter((n) => /outline|land/i.test(n.dataset.name))
    .flatMap((n) => (n.matches('polygon, path, rect') ? [n] : [...n.querySelectorAll('polygon, path, rect')]));

  // How many sample points of the label's box lie on the other side of the coast from the rest: a
  // label wholly inside or wholly outside the land crosses no outline.
  function crossing(text) {
    // The label's box with 4 px of air all round: a name never sits closer than that to the coast.
    const t = text.getBoundingClientRect();
    const r = { left: t.left - AIR_PX, top: t.top - AIR_PX, width: t.width + 2 * AIR_PX, height: t.height + 2 * AIR_PX };
    let inside = 0, n = 0;
    for (let i = 0; i <= 4; i++) for (let j = 0; j <= 2; j++) {
      const p = new DOMPoint(r.left + (r.width * i) / 4, r.top + (r.height * j) / 2);
      n++;
      if (land.some((s) => { const m = s.getScreenCTM(); return m && s.isPointInFill(p.matrixTransform(m.inverse())); })) inside++;
    }
    return { cross: Math.min(inside, n - inside), inside: inside === n };
  }

  return {
    layout() {
      const taken = [];
      const hits = (r) => taken.filter((o) => r.left < o.right + 2 && o.left < r.right + 2 && r.top < o.bottom + 2 && o.top < r.bottom + 2).length;
      for (const { dot } of places) taken.push(dot.getBoundingClientRect());
      for (const { dot, text } of places) {
        const u = unitsPerPx(dot);
        const cx = +dot.getAttribute('cx'), cy = +dot.getAttribute('cy');
        dot.setAttribute('r', (DOT_PX * u).toFixed(4));
        dot.setAttribute('fill', INK);
        dot.setAttribute('stroke', '#ffffff');
        dot.setAttribute('stroke-width', '1.5');
        dot.setAttribute('vector-effect', 'non-scaling-stroke');
        if (!text) continue;
        const t = unitsPerPx(text);
        // The label shares the dot's coordinates when both sit in the same group; otherwise map through the screen.
        const p = new DOMPoint(cx, cy).matrixTransform(dot.getScreenCTM()).matrixTransform(text.getScreenCTM().inverse());
        text.setAttribute('font-size', (LABEL_PX * t).toFixed(4));
        // Beside the dot on whichever side keeps the name off the coastline, right first.
        const off = (DOT_PX + GAP_PX) * t, mid = LABEL_PX * 0.35 * t;
        const spots = [
          ['start', p.x + off, p.y + mid], ['end', p.x - off, p.y + mid],
          ['middle', p.x, p.y - off - mid], ['middle', p.x, p.y + off + LABEL_PX * 0.9 * t],
        ];
        let best = null;
        for (const [anchor, x, y] of spots) {
          text.setAttribute('text-anchor', anchor);
          text.setAttribute('x', x.toFixed(4));
          text.setAttribute('y', y.toFixed(4));
          const { cross, inside } = land.length ? crossing(text) : { cross: 0, inside: true };
          // Never on another place's name or dot; then off the coastline; inside the land if it can be.
          const cost = hits(text.getBoundingClientRect()) * 100 + cross * 10 + (inside ? 0 : 1);
          if (!best || cost < best.cost) best = { cost, anchor, x, y };
          if (cost === 0) break;
        }
        text.setAttribute('text-anchor', best.anchor);
        text.setAttribute('x', best.x.toFixed(4));
        text.setAttribute('y', best.y.toFixed(4));
        taken.push(text.getBoundingClientRect());
      }
    },
  };
}
