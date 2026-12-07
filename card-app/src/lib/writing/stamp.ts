import { sampleStampAlpha, stampAlpha } from './stamp-masks';
import type { TextReliefPoint } from './snow-text';

export interface StampStroke {
  tool: 'stamp';
  kind: string;
  x: number;
  y: number;
}

export function createStampRelief(
  stroke: { kind: string; x: number; y: number },
  width: number,
  height: number,
  velvet: boolean,
): TextReliefPoint[] {
  const source = stampAlpha(stroke.kind, velvet);
  const size = Math.round(Math.min(width * 0.18, height * 0.125, 72));
  if (!source || size < 1) return [];

  const side = size + 10;
  const pixels = new Uint8Array(side * side);
  const scale = size / 72;
  for (let y = 0; y < side; y++) {
    for (let x = 0; x < side; x++) {
      pixels[y * side + x] = sampleStampAlpha(source, (x - 4.5) / scale + 4.5, (y - 4.5) / scale + 4.5);
    }
  }

  const offsetX = Math.round(stroke.x * width - side / 2);
  const offsetY = Math.round(stroke.y * height - side / 2);
  const relief: TextReliefPoint[] = [];
  for (let y = 2; y < side - 2; y++) {
    for (let x = 2; x < side - 2; x++) {
      const i = y * side + x;
      const alpha = pixels[i] / 255;
      const edge = Math.max(pixels[i - 1], pixels[i + 1], pixels[i - side], pixels[i + side]) / 255;
      if (alpha || edge) {
        relief.push({
          x: offsetX + x,
          y: offsetY + y,
          depth: alpha * 2.9,
          ridge: edge * (1 - alpha) * (velvet ? 1.5 : 1.1),
          at: 0,
        });
      }
    }
  }
  return relief;
}
