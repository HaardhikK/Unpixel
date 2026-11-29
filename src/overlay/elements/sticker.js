// The white edge round a frameless model and the soft shadow under it, drawn once into an image of
// its own that sits under the picture. A filter on the picture itself would be redrawn every frame
// while its parts ink in; this costs one canvas pass when the picture arrives.
const EDGE_PX = 1.5;
const DROP_PX = 14;

export async function addStickerEdge(svg, image) {
  const img = new Image();
  img.src = image.getAttribute('href');
  await img.decode();
  const shown = image.getBoundingClientRect().width;
  if (!shown || !svg.isConnected) return null;
  // Canvas pixels per screen pixel, so the edge is the same width on any picture.
  const k = img.naturalWidth / shown;
  const e = EDGE_PX * k, d = DROP_PX * k;
  const pad = Math.ceil(e + d * 2);
  const c = document.createElement('canvas');
  c.width = img.naturalWidth + pad * 2;
  c.height = img.naturalHeight + pad * 2;
  const g = c.getContext('2d');
  g.filter = `drop-shadow(${e}px 0 0 #fff) drop-shadow(${-e}px 0 0 #fff) drop-shadow(0 ${e}px 0 #fff) drop-shadow(0 ${-e}px 0 #fff) drop-shadow(0 ${d}px ${d / 2}px rgba(10, 14, 20, .3))`;
  g.drawImage(img, pad, pad);
  // Only the edge and the shadow stay: under the faint ghost the picture must not show through.
  g.filter = 'none';
  g.globalCompositeOperation = 'destination-out';
  g.drawImage(img, pad, pad);
  const blob = await new Promise((r) => c.toBlob(r));
  if (!blob || !svg.isConnected) return null;
  const unit = +image.getAttribute('width') / img.naturalWidth;
  const edge = document.createElementNS('http://www.w3.org/2000/svg', 'image');
  edge.setAttribute('class', 'pic-edge');
  edge.setAttribute('href', URL.createObjectURL(blob));
  edge.setAttribute('x', (+image.getAttribute('x') - pad * unit).toFixed(2));
  edge.setAttribute('y', (+image.getAttribute('y') - pad * unit).toFixed(2));
  edge.setAttribute('width', (c.width * unit).toFixed(2));
  edge.setAttribute('height', (c.height * unit).toFixed(2));
  edge.style.pointerEvents = 'none';
  image.before(edge);
  return edge;
}
