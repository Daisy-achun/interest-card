import catalog from './stamp-alpha.json';

// 82 × 82 alpha masks from the approved Web preview, cropped only for storage.
const variants = catalog as unknown as Record<string, Record<string, [number, number, number, number, string]>>;
const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
const side = 82;
const cache = new Map<string, Uint8Array>();

export function stampAlpha(id: string, velvet: boolean): Uint8Array | undefined {
  const variant = velvet ? 'velvet' : 'standard';
  const key = variant + ':' + id;
  const existing = cache.get(key);
  if (existing) return existing;
  const entry = variants[variant][id];
  if (!entry) return undefined;

  const [left, top, right, bottom, encoded] = entry;
  const width = right - left;
  const pixels = new Uint8Array(side * side);
  let bits = 0;
  let value = 0;
  let index = 0;
  for (const symbol of encoded) {
    if (symbol === '=') break;
    value = (value << 6) | alphabet.indexOf(symbol);
    bits += 6;
    if (bits < 8) continue;
    bits -= 8;
    const row = top + Math.floor(index / width);
    if (row >= bottom) break;
    pixels[row * side + left + index % width] = (value >> bits) & 255;
    index++;
  }
  cache.set(key, pixels);
  return pixels;
}

export function sampleStampAlpha(pixels: Uint8Array, x: number, y: number): number {
  const left = Math.floor(x);
  const top = Math.floor(y);
  const dx = x - left;
  const dy = y - top;
  const at = (column: number, row: number) =>
    column >= 0 && column < side && row >= 0 && row < side ? pixels[row * side + column] : 0;
  const upper = at(left, top) * (1 - dx) + at(left + 1, top) * dx;
  const lower = at(left, top + 1) * (1 - dx) + at(left + 1, top + 1) * dx;
  return Math.round(upper * (1 - dy) + lower * dy);
}
