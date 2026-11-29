const PURIFY = {
  USE_PROFILES: { svg: true },
  FORBID_TAGS: ['script', 'foreignObject', 'style', 'use', 'image', 'feImage', 'a',
    'animate', 'animateMotion', 'animateTransform', 'animateColor', 'set', 'mpath', 'discard'],
  FORBID_ATTR: ['style', 'href', 'xlink:href'],
  ALLOW_DATA_ATTR: true,
  RETURN_DOM_FRAGMENT: true,
};

let hooked = false;
function installHook() {
  if (hooked) return;
  hooked = true;
  // Keep url(...) references only when every one of them points at a local #id.
  window.DOMPurify.addHook('uponSanitizeAttribute', (node, data) => {
    const v = String(data.attrValue || '');
    const opens = v.match(/url\s*\(/gi);
    if (!opens) return;
    const refs = v.match(/url\s*\([^)]*\)/gi) || [];
    const local = refs.length === opens.length && refs.every((r) => /^url\s*\(\s*(['"]?)#[\w.:-]+\1\s*\)$/i.test(r));
    if (!local) data.keepAttr = false;
  });
}

// Part names live in comments (drawings) and <title> children (diagrams); both are copied into
// data-name before sanitising, which drops comments.
export function sanitizeSvg(text) {
  installHook();
  // Styles would be dropped anyway; removing them before parsing keeps the CSP from reporting them.
  const unstyled = text
    .replace(/<style[\s\S]*?<\/style>/gi, '')
    .replace(/\sstyle\s*=\s*("[^"]*"|'[^']*')/gi, '');
  const doc = new DOMParser().parseFromString(unstyled, 'image/svg+xml');
  const root = doc.documentElement;
  if (!root || root.localName !== 'svg' || doc.getElementsByTagName('parsererror').length) return null;
  for (const g of root.querySelectorAll('g[data-component-id]')) {
    const c = doc.createTreeWalker(g, NodeFilter.SHOW_COMMENT).nextNode();
    const name = c && c.nodeValue.trim().toLowerCase();
    if (name) g.setAttribute('data-name', name);
  }
  for (const n of root.querySelectorAll('[data-part]')) {
    const t = [...n.children].find((c) => c.localName === 'title');
    if (t) n.setAttribute('data-name', t.textContent.trim());
  }
  if (!root.querySelector('[data-component-id], [data-part]')) {
    const walker = doc.createTreeWalker(root, NodeFilter.SHOW_COMMENT);
    for (let c = walker.nextNode(); c; c = walker.nextNode()) {
      const next = c.nextElementSibling;
      const name = c.nodeValue.trim();
      if (next && name && !next.hasAttribute('data-name')) next.setAttribute('data-name', name);
    }
  }
  const frag = window.DOMPurify.sanitize(new XMLSerializer().serializeToString(root), PURIFY);
  const svg = frag && frag.querySelector('svg');
  if (!svg) return null;
  // Pictures sit straight on the card: no paper of their own behind them.
  for (const n of svg.querySelectorAll(':scope > rect, [data-name="paper"]')) {
    if (/^(#fff(fff)?|white)$/i.test(n.getAttribute('fill') || '')) n.remove();
  }
  // The card carries its own title; subtitles, ranges and source lines are left out.
  for (const n of svg.querySelectorAll('title, desc, metadata, [data-role="background"], [data-role="title"], [data-role="caption"]')) n.remove();
  // Map labels sit in clip groups sized for their original type; grown text must not be cut.
  for (const n of svg.querySelectorAll('[clip-path]')) if (n.querySelector('text')) n.removeAttribute('clip-path');
  return document.importNode(svg, true);
}
