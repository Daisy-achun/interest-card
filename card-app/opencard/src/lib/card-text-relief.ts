/**
 * 卡面字体蒙版 + 笔顺时序字迹渲染（移植落地页 snow-text.ts，效果与落地页一致）。
 * 与落地页的差异（兴趣卡运行时约束）：
 * - 离屏蒙版图层经卡片实例 createOffscreenCanvas / 浏览器 document 兜底创建（LayerSource 注入），
 *   不依赖 Taro.loadFontFace 与 document.fonts：演示字固定走 natural 自然手写（笔顺墨点成字形，
 *   不依赖字体字形），缺字时按字回退 fillText（系统楷体渲染单字）；
 * - relief 点集输出与落地页 createSnowTextRelief 同构：{x, y, depth, ridge, at}，
 *   x/y 为画布像素坐标、at 为「书写时刻」（0~笔画总数 + 0.2 收尾），
 *   渲染器 revealOpacity((progress-at)*8) 逐笔推进，与落地页同窗口同节奏。
 */
import { phaseAt, writingSamples, type StrokeData } from './card-writing';
import { createCardLayer, type LayerSource } from './card-terrain';

export { phaseAt, writingSamples };
export type { StrokeData };

export interface TextReliefPoint {
  x: number;
  y: number;
  depth: number;
  ridge: number;
  at: number;
}

/** 离屏图层来源（与 card-terrain.ts 共用同一注入结构） */
export type { LayerSource };

const CARD_FONT = '"LetterHand", "SnowHand", KaiTi, "Kaiti SC", serif';

function textLines(value: string, limit: number): string[] {
  return value
    .trim()
    .split(/\r?\n/u)
    .flatMap((line) => {
      const characters = Array.from(line.trim());
      const lines: string[] = [];
      while (characters.length) lines.push(characters.splice(0, limit).join(''));
      return lines;
    });
}

export interface CardTextReliefOptions {
  /** 前景线（画面中可供书写的地面起始 y，像素）：字迹整体落在线下方 */
  foregroundLine: number;
  /** 场景材质：snow 粉雪压痕 / sand 沙沟 */
  material: 'snow' | 'sand';
  /** 短句放大（velvet 雪地演示字同款排字比例） */
  velvet: boolean;
}

/**
 * 把演示字排进卡面画布：字体蒙版（natural 笔顺墨点成字形）→ 高度场 relief 点集。
 * - at 为像素书写时刻：start + phase（字内笔顺 0~1 段 + 前字累计笔画数），
 *   调用方用 progress ∈ [0, strokes+0.2] 驱动 revealOpacity((progress-at)*8) 逐笔显现；
 * - depth / ridge 与落地页 createSnowTextRelief 同式（含 reach 邻域、内外 alpha 剖面）。
 */
export function createCardTextRelief(
  source: LayerSource | null,
  text: string,
  width: number,
  height: number,
  options: CardTextReliefOptions,
  strokeData: StrokeData = {},
): TextReliefPoint[] {
  const sand = options.material === 'sand';
  const velvet = options.velvet;
  const lines = textLines(text, sand ? 10 : 7);
  if (!lines.length || width <= 0 || height <= 0) return [];
  const maskLayer = createCardLayer(source, width, 1);
  if (!maskLayer || !maskLayer.context) return [];
  const mask = maskLayer.canvas;
  const ctx = maskLayer.context;
  const font = CARD_FONT;
  const short = lines.length <= 2 && lines.every((line) => Array.from(line).length <= 4);
  // 卡面画布为宽短构图（落地页手机画布为高瘦）：height 上限由 0.085h 放宽到 0.2h，
  // 让「0.72×宽」的排字缩放主导，最终字号 ≈ 0.12×画布宽，与落地页成品字块比例一致
  const maxSize = velvet && short
    ? Math.min(133, width * 0.32, height * 0.3)
    : Math.min(65, width * (sand ? 0.14 : 0.17), height * 0.2);
  ctx.font = `400 ${maxSize}px ${font}`;
  const longest = Math.max(...lines.map((line) => ctx.measureText(line).width));
  const size = maxSize * Math.min(1, (width * 0.72) / Math.max(1, longest));
  const leading = size * (velvet && short ? 1.11 : 1.27);
  const slantMargin = width * 0.034;
  mask.height = Math.ceil(leading * lines.length + 2 * slantMargin + 12);
  // 卡面宽短构图：字块锚到画布视觉中心（落地页按 0.56~0.65h 前景区下移，卡面无近景遮挡）
  const top = Math.max(options.foregroundLine + 10, Math.round(height * 0.75 - mask.height / 2));
  ctx.font = `400 ${size}px ${font}`;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.lineJoin = 'round';
  ctx.lineWidth = Math.max(0.4, size * (velvet ? 0.026 : 0.012));
  ctx.fillStyle = '#000';
  ctx.translate(width / 2, mask.height / 2);
  const angle = velvet ? -0.105 : -0.06;
  ctx.rotate(angle);
  let nextGlyph = 0;
  const lineMetrics = lines.map((line) => {
    const glyphs = Array.from(line);
    const steps = glyphs.map((character) => {
      const start = nextGlyph;
      const medians = strokeData[character];
      nextGlyph += medians?.length || 1;
      return { start, samples: writingSamples(medians, true) };
    });
    return {
      steps,
      width: ctx.measureText(line).width,
      edges: glyphs.map((_, i) => ctx.measureText(glyphs.slice(0, i + 1).join('')).width),
    };
  });
  const penTimes: Float32Array | null = new Float32Array(mask.width * mask.height).fill(Infinity);

  function markInk(x: number, y: number, radius: number, at: number): void {
    ctx.beginPath();
    ctx.arc(x, y, radius, 0, Math.PI * 2);
    ctx.fill();
    const cos = Math.cos(angle);
    const sin = Math.sin(angle);
    const cx = width / 2 + x * cos - y * sin;
    const cy = mask.height / 2 + x * sin + y * cos;
    for (let sy = Math.max(0, Math.floor(cy - radius)); sy < Math.min(mask.height, cy + radius); sy++) {
      for (let sx = Math.max(0, Math.floor(cx - radius)); sx < Math.min(mask.width, cx + radius); sx++) {
        if (Math.hypot(sx + 0.5 - cx, sy + 0.5 - cy) > radius) continue;
        const pixel = sy * mask.width + sx;
        penTimes![pixel] = Math.min(penTimes![pixel], at);
      }
    }
  }

  lines.forEach((line, index) => {
    const y = leading * (index - (lines.length - 1) / 2);
    const metrics = lineMetrics[index];
    Array.from(line).forEach((character, glyph) => {
      const left = metrics.edges[glyph - 1] ?? 0;
      const advance = metrics.edges[glyph] - left;
      const center = left + advance / 2 - metrics.width / 2;
      const { start, samples } = metrics.steps[glyph];
      const lean = 0.047 * Math.sin(start * 1.39 + glyph * 0.65);
      const baseline = y + size * 0.047 * Math.sin(start * 1.27 + index * 0.8);
      if (!samples.length) {
        // 缺字兜底：系统楷体渲染单字（同落地页 natural 无笔顺数据分支）
        ctx.save();
        ctx.translate(center, baseline);
        ctx.rotate(lean);
        ctx.fillText(character, 0, 0);
        ctx.restore();
        return;
      }
      const span = Math.min(advance * 0.79, size * 0.75);
      const tall = size * (0.73 + 0.05 * Math.sin(start * 0.77));
      let previous: { x: number; y: number; at: number; radius: number; stroke: number } | undefined;
      for (const [u, v, phase] of samples) {
        const hash = phase + start * 7;
        const x = center + (u - 0.5) * span + (v - 0.5) * size * lean + size * 0.014 * Math.sin(hash * 10.2);
        const py = baseline + (v - 0.5) * tall + size * 0.013 * Math.cos(hash * 13);
        const at = start + phase;
        const along = (phase % 1) / 0.87;
        const taper = 0.64 + 0.36 * Math.sin(Math.PI * Math.min(1, along));
        const radius = Math.max(0.72, size * (sand ? 0.02 : 0.03)) * taper * (0.9 + 0.13 * Math.cos(hash * 11));
        if (previous && previous.stroke === Math.floor(phase)) {
          const distance = Math.hypot(x - previous.x, py - previous.y);
          const count = Math.max(1, Math.ceil(distance / (radius * 0.58)));
          for (let j = 1; j < count; j++) {
            const t = j / count;
            markInk(
              previous.x + (x - previous.x) * t,
              previous.y + (py - previous.y) * t,
              previous.radius + (radius - previous.radius) * t,
              previous.at + (at - previous.at) * t,
            );
          }
        }
        markInk(x, py, radius, at);
        previous = { x, y: py, at, radius, stroke: Math.floor(phase) };
      }
    });
  });

  const { data } = ctx.getImageData(0, 0, mask.width, mask.height);
  const stride = mask.width;
  const relief: TextReliefPoint[] = [];
  const reach = (size > 90 ? 5 : size > 48 ? 4 : 3) + (velvet ? 2 : 0);
  const neighbors: { offset: number; distance: number }[] = [];
  for (let dy = -reach; dy <= reach; dy++) {
    for (let dx = -reach; dx <= reach; dx++) {
      const distance = Math.hypot(dx, dy);
      if (distance > 0 && distance <= reach) neighbors.push({ offset: dy * stride + dx, distance });
    }
  }
  for (let y = reach; y < mask.height - reach; y++) {
    for (let x = reach; x < mask.width - reach; x++) {
      const index = y * stride + x;
      const alpha = data[index * 4 + 3] / 255;
      let outer = 0;
      let inside = 0;
      let penTime = penTimes ? penTimes[index] : Infinity;
      for (const { offset, distance } of neighbors) {
        const nearby = data[(index + offset) * 4 + 3] / 255;
        const weight = 1 - distance / (reach + 0.7);
        outer = Math.max(outer, nearby * weight);
        if (penTimes && alpha < 0.5) penTime = Math.min(penTime, penTimes[index + offset] + distance * 0.055);
        inside = Math.max(inside, (1 - nearby) * weight);
      }
      if (!alpha && !outer) continue;
      const variation = 0.78 + 0.22 * Math.sin(x * 0.4 + y * 0.29) * Math.cos(y * 0.47);
      const roundedFloor = velvet ? alpha * alpha * (3 - 2 * alpha) : alpha;
      const depth = roundedFloor * (sand ? 2.0 + 2.4 * (1 - inside) : 1.75 + 1.5 * (1 - inside));
      const ridge = outer * (1 - alpha) * (sand ? 2.9 : velvet ? 3.35 : 2.7) * variation;
      const dx = x - width / 2;
      const dy = y - mask.height / 2;
      const localX = dx * Math.cos(angle) + dy * Math.sin(angle);
      const localY = -dx * Math.sin(angle) + dy * Math.cos(angle);
      const line = Math.max(0, Math.min(lines.length - 1, Math.round(localY / leading + (lines.length - 1) / 2)));
      const metrics = lineMetrics[line];
      const letterX = localX + metrics.width / 2;
      const match = metrics.edges.findIndex((edge) => letterX <= edge);
      const glyph = match < 0 ? metrics.edges.length - 1 : match;
      const startX = metrics.edges[glyph - 1] ?? 0;
      const within = Math.max(0, Math.min(1, (letterX - startX) / Math.max(1, metrics.edges[glyph] - startX)));
      const vertical = Math.max(0, Math.min(1, localY / leading + (lines.length - 1) / 2 - line + 0.5));
      const step = metrics.steps[glyph];
      const at = Number.isFinite(penTime) ? penTime : step.start + phaseAt(step.samples, within, vertical, within * 0.58 + vertical * 0.34);
      relief.push({ x, y: top + y, depth, ridge, at });
    }
  }
  return relief;
}
