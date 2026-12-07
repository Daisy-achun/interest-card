/**
 * 卡面书写渲染子集（沿用落地页渲染算法的卡面适配）。
 * - 卡面画布无 requestAnimationFrame / createPath2D（兴趣卡 2D Canvas 方法范围限制），
 *   逐笔动画由 setTimeout 定时器驱动离散重绘；
 * - 背景图 + 压痕字迹：背景照片 cover 绘制，字迹沿笔顺中心线绘墨，
 *   双层墨点（深色压痕 + 亮边高光）近似雪/沙/雨窗压痕效果，完整高度场渲染在落地页。
 */

export interface SceneLookLite {
  id: string;
  name: string;
  url: string;
  snowLine?: number;
  sunSide?: number;
}

export interface SceneLite {
  id: string;
  name: string;
  hint: string;
  grain: number;
  demoText: string;
  looks: SceneLookLite[];
}

export type StrokeData = Record<string, number[][][]>;

/** 将笔顺中心线归一化到 0~1（与落地页 stroke-order.ts 同一算法）；
 *  preserveAspect 保留细长笔画宽高比（落地页 natural 手写传 true） */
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

/** 最近采样点的 phase（落地页 stroke-order.ts 同名函数）：蒙版像素缺 penTime 时的 at 兜底 */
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

export function strokeCountOf(text: string, data: StrokeData): number {
  return Array.from(text.replace(/\r?\n/gu, '')).reduce(
    (total, char) => total + (data[char]?.length || 1),
    0,
  );
}

/** 卡面压痕墨点：沿笔顺采样，x/y 归一化、depth 压深、at 为出现时刻 */
export interface InkPoint {
  x: number;
  y: number;
  depth: number;
  at: number;
}

const LAYOUT: Record<string, { perLine: number; base: number; slant: number; top: number }> = {
  snow: { perLine: 6, base: 0.46, slant: -0.055, top: 0.75 },
  sand: { perLine: 7, base: 0.4, slant: -0.03, top: 0.75 },
};

/** 生成雪地和沙滩的笔顺墨点，供压痕渲染使用。 */
export function buildInkPoints(text: string, width: number, height: number, grain: number, sceneId: string, strokeData: StrokeData): InkPoint[] {
  const layout = LAYOUT[sceneId] ?? LAYOUT.snow;
  const characters = Array.from(text.replace(/\r?\n/gu, ''));
  if (!characters.length || width <= 0 || height <= 0) return [];
  const lines: string[][] = [];
  for (let i = 0; i < characters.length; i += layout.perLine) lines.push(characters.slice(i, i + layout.perLine));
  const glyphSize = Math.min((width * 0.9) / layout.perLine, (height * 0.56) / lines.length, 72);
  const sizeUnit = Math.max(6, Math.min(width, height) * layout.base * 0.16);
  const inkPoints: InkPoint[] = [];
  let grainSeed = grain;
  const next = () => {
    grainSeed = (Math.imul(grainSeed, 1664525) + 1013904223) >>> 0;
    return grainSeed / 4294967296;
  };
  let step = 0;
  lines.forEach((line, lineIndex) => {
    const count = line.length;
    const lineWidth = count * glyphSize * 1.06;
    line.forEach((character, glyphIndex) => {
      const samples = writingSamples(strokeData[character]);
      const slot = glyphIndex - (count - 1) / 2;
      const lean = 0.05 * Math.sin(step * 1.37 + glyphIndex * 0.61);
      if (!samples.length) {
        // 缺字兜底：用淡色点阵示意该字位置（前端展示占位，等待服务端补字后重放）
        for (let i = 0; i < 26; i++) {
          const u = next();
          const v = next();
          inkPoints.push({
            x: (width / 2 + slot * glyphSize * 1.06 + (u - 0.5) * glyphSize * 0.62) / width,
            y: (height * layout.top + (lineIndex - (lines.length - 1) / 2) * glyphSize * 1.3 + (v - 0.5) * glyphSize * 0.62) / height,
            depth: 0.5 + next() * 0.5,
            at: step + (i / 26) * 0.82,
          });
        }
        step += 1;
        return;
      }
      const span = glyphSize * 0.78;
      const tall = glyphSize * (0.72 + 0.05 * Math.sin(step * 0.77));
      let previous: { x: number; y: number; at: number } | undefined;
      for (const [u, v, phase] of samples) {
        const x =
          width / 2 +
          slot * glyphSize * 1.06 +
          (u - 0.5) * span +
          (v - 0.5) * glyphSize * lean +
          sizeUnit * 0.014 * Math.sin(phase * 10.2 + step);
        const y =
          height * layout.top +
          (lineIndex - (lines.length - 1) / 2) * glyphSize * 1.3 +
          (v - 0.5) * tall +
          sizeUnit * 0.013 * Math.cos(phase * 13 + step);
        const taper = 0.62 + 0.38 * Math.sin(Math.PI * Math.min(1, (phase % 1) / 0.87));
        if (previous && Math.floor(previous.at) === Math.floor(phase)) {
          const distance = Math.hypot(x - previous.x, y - previous.y);
          const segments = Math.max(1, Math.ceil(distance / (sizeUnit * 0.5)));
          for (let s = 1; s < segments; s++) {
            const t = s / segments;
            inkPoints.push({
              x: (previous.x + (x - previous.x) * t) / width,
              y: (previous.y + (y - previous.y) * t) / height,
              depth: taper,
              at: previous.at + (phase - previous.at) * t,
            });
          }
        }
        inkPoints.push({ x: x / width, y: y / height, depth: taper, at: phase });
        previous = { x, y, at: phase };
      }
      step += samples.length ? Math.max(...samples.map((s) => s[2])) - Math.min(...samples.map((s) => s[2])) + 1 : 1;
    });
  });
  return inkPoints.map((point) => ({ ...point, at: point.at / Math.max(1, step), x: point.x + layout.slant * 0.02 * point.y }));
}

export interface CardInkColors {
  /** 压痕主色（阴影侧） */
  ink: string;
  /** 受光侧高光 */
  light: string;
  /** 雨窗擦拭雾面 */
  wipe?: string;
}

export function inkColorsFor(sceneId: string): CardInkColors {
  if (sceneId === 'sand') return { ink: 'rgba(122,86,44,0.6)', light: 'rgba(255,236,196,0.85)' };
  if (sceneId === 'rain') return { ink: 'rgba(52,72,105,0.5)', light: 'rgba(228,242,255,0.9)', wipe: 'rgba(214,232,250,0.28)' };
  return { ink: 'rgba(96,124,152,0.62)', light: 'rgba(255,255,255,0.92)' };
}

export function drawBackdropCover(
  ctx: CanvasRenderingContext2D,
  image: CanvasImageSource,
  imageWidth: number,
  imageHeight: number,
  width: number,
  height: number,
): void {
  const scale = Math.max(width / imageWidth, height / imageHeight);
  const renderedWidth = imageWidth * scale;
  ctx.drawImage(image, (width - renderedWidth) / 2, 0, renderedWidth, imageHeight * scale);
}

export function drawInkPoints(
  ctx: CanvasRenderingContext2D,
  points: InkPoint[],
  width: number,
  height: number,
  progress: number,
  colors: CardInkColors,
): void {
  const radiusUnit = Math.max(1.1, Math.min(width, height) * 0.016);
  for (const point of points) {
    if (point.at > progress) break;
    const radius = radiusUnit * point.depth;
    const x = point.x * width;
    const y = point.y * height;
    ctx.beginPath();
    ctx.arc(x + radius * 0.16, y + radius * 0.2, radius, 0, Math.PI * 2);
    ctx.fillStyle = colors.ink;
    ctx.fill();
    ctx.beginPath();
    ctx.arc(x - radius * 0.18, y - radius * 0.24, radius * 0.62, 0, Math.PI * 2);
    ctx.fillStyle = colors.light;
    ctx.fill();
  }
}
