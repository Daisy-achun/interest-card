/**
 * 笔顺数据归一化（来自交接包 preview/stroke-order.js）。
 */

export type StrokeData = Record<string, number[][][]>;

export function strokeCount(text: string, data: StrokeData): number {
  return Array.from(text.replace(/\r?\n/gu, '')).reduce(
    (total, char) => total + (data[char]?.length || 1),
    0,
  );
}

/** 将笔顺中心线归一化到 0~1；preserveAspect 保留细长笔画宽高比 */
export function writingSamples(medians: number[][][] | undefined, preserveAspect = false): [number, number, number][] {
  if (!medians?.length) return [];
  const points = medians.flat();
  if (!points.length) return [];
  const xs = points.map((p) => p[0]);
  const ys = points.map((p) => p[1]);
  const minX = Math.min(...xs);
  const maxY = Math.max(...ys);
  const dx = Math.max(1, Math.max(...xs) - minX);
  const dy = Math.max(1, maxY - Math.min(...ys));
  const extent = Math.max(dx, dy);
  const scaleX = preserveAspect ? extent : dx;
  const scaleY = preserveAspect ? extent : dy;
  const padX = (1 - dx / scaleX) / 2;
  const padY = (1 - dy / scaleY) / 2;
  const samples: [number, number, number][] = [];
  medians.forEach((stroke, index) => {
    const parts = stroke.slice(1).map(([x, y], i) => Math.hypot(x - stroke[i][0], y - stroke[i][1]));
    const length = parts.reduce((sum, value) => sum + value, 0);
    let travelled = 0;
    stroke.slice(1).forEach(([x, y], i) => {
      const [a, b] = stroke[i];
      const n = Math.max(1, Math.ceil(parts[i] / 38));
      for (let j = 0; j <= n; j++) {
        const t = j / n;
        samples.push([
          (a + (x - a) * t - minX) / scaleX + padX,
          (maxY - b - (y - b) * t) / scaleY + padY,
          index + ((travelled + parts[i] * t) / Math.max(1, length)) * 0.87,
        ]);
      }
      travelled += parts[i];
    });
  });
  return samples;
}

export function phaseAt(samples: [number, number, number][], x: number, y: number, fallback: number): number {
  let best = Infinity;
  let phase = fallback;
  for (const [sx, sy, at] of samples) {
    const distance = (sx - x) ** 2 + (sy - y) ** 2;
    if (distance < best) {
      best = distance;
      phase = at;
    }
  }
  return phase;
}
