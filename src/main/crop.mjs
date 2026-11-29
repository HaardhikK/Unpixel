// Cuts the part of a screen frame that holds a figure, for F13 to redraw. The box is normalised (0 to 1) and
// widened a little; small crops are scaled up so F13 can read their labels.
const MARGIN = 0.02;
const MIN_LONG_SIDE = 1024;
// Smaller than this share of the frame, or this many pixels, a figure is too small to redraw well.
const MIN_AREA = 0.04;
const MIN_PIXELS = 220;

export async function cropFrame(jpeg, box) {
  const { nativeImage } = await import('electron');
  const image = nativeImage.createFromBuffer(jpeg);
  const { width, height } = image.getSize();
  const nums = [box?.x0, box?.y0, box?.x1, box?.y1].map(Number);
  if (!width || nums.some((n) => !Number.isFinite(n) || n < -0.05 || n > 1.05)) return null;
  const [x0, y0, x1, y1] = [Math.min(nums[0], nums[2]), Math.min(nums[1], nums[3]), Math.max(nums[0], nums[2]), Math.max(nums[1], nums[3])]
    .map((n, i) => Math.max(0, Math.min(1, n + (i < 2 ? -MARGIN : MARGIN))));
  if ((x1 - x0) * (y1 - y0) < MIN_AREA) return null;
  const rect = { x: Math.round(x0 * width), y: Math.round(y0 * height), width: Math.round((x1 - x0) * width), height: Math.round((y1 - y0) * height) };
  if (rect.width < MIN_PIXELS || rect.height < MIN_PIXELS) return null;
  let crop = image.crop(rect);
  const long = Math.max(rect.width, rect.height);
  if (long < MIN_LONG_SIDE) {
    const k = MIN_LONG_SIDE / long;
    crop = crop.resize({ width: Math.round(rect.width * k), height: Math.round(rect.height * k), quality: 'best' });
  }
  return crop.toPNG();
}
