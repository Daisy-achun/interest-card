/**
 * 字体清单与排字蒙版（来自交接包 preview/snow-text.js，适配平台 Canvas）。
 * - 有笔顺数据的字沿中心线绘墨，字宽、倾斜和笔锋由样式控制；
 * - 缺少笔顺数据的字符使用已注册字体绘制。
 * - 平台无 document.fonts / ctx.filter / Path2D：字体经 loadFontFace 尝试注册，
 *   blur 与模糊滤镜省略，Path2D 用素材 path 解析器替代。
 */
import Taro from '@tarojs/taro';
import { phaseAt, writingSamples, type StrokeData } from './stroke-order';
import { createLayerCanvas } from './offscreen';

export const MAX_SNOW_TEXT = 21;

export const WRITING_FONTS = [
  { id: 'natural', name: '自然手写', family: 'LetterHand' },
  { id: 'soft', name: '圆润手写', family: 'SnowHand' },
  { id: 'ink', name: '细笔行楷', family: 'SandHand' },
  { id: 'casual', name: '随性手记', family: 'LetterHand' },
] as const;

const SAND_FONT = '"SandHand", KaiTi, "Kaiti SC", serif';
const HAND_FONT = '"SnowHand", KaiTi, "Kaiti SC", serif';

export function fontFor(material: string, style: string): string {
  const chosen = WRITING_FONTS.find((font) => font.id === style);
  return chosen ? `"${chosen.family}", ${HAND_FONT}` : material === 'sand' ? SAND_FONT : HAND_FONT;
}

/** 注册网络字体（尽力而为；失败回退系统楷体，不阻塞书写）。
 *  通道优先级：Taro.loadFontFace（端上正式通道）→ document.fonts / @font-face
 *  （H5 预览宿主的 tt 对象未提供 loadFontFace，运行时实测
 *  `taro.Taro.loadFontFace is not a function`；按宿主形态用标准 H5 通道兜底）。
 *  注意：预览沙箱的模块包装会把 globalThis/document 声明为函数形参
 *  （实测均 undefined），不能用裸 document 或 globalThis；
 *  形参 window 是 TMA 注入的真实浏览器 window，取 window.document 即真实 document；
 *  FontFace 构造器从 window.FontFace 读取（同为真实全局）。 */
const registeredFamilies = new Set<string>();

function registerViaDocumentFont(family: string, url: string): boolean {
  try {
    const browserWindow =
      typeof window === 'object' && window ? (window as unknown as { document?: Document; FontFace?: typeof FontFace }) : null;
    const doc = browserWindow?.document ?? (typeof document === 'object' && document ? document : null);
    if (!doc) return false;
    const FontFaceCtor = browserWindow?.FontFace ?? (typeof FontFace === 'function' ? FontFace : null);
    const fonts = (doc as { fonts?: FontFaceSet }).fonts;
    if (fonts && FontFaceCtor) {
      const face = new FontFaceCtor(family, `url("${url}")`);
      void face.load().then(
        () => {
          fonts.add(face);
          console.log('[font] registered via document.fonts', family);
        },
        (error) => console.warn('[font] document.fonts load failed, fallback to system kaiti', family, error),
      );
      return true;
    }
    const style = doc.createElement('style');
    style.textContent = `@font-face{font-family:"${family}";src:url("${url}");}`;
    doc.head.appendChild(style);
    console.log('[font] registered via @font-face', family);
    return true;
  } catch {
    return false;
  }
}

export function tryRegisterFont(family: string, url: string): void {
  if (registeredFamilies.has(family)) return;
  registeredFamilies.add(family);
  if (typeof Taro.loadFontFace !== 'function') {
    if (registerViaDocumentFont(family, url)) return;
    console.warn('[font] register unavailable: no font channel on this host, fallback to system kaiti', family);
    return;
  }
  try {
    Taro.loadFontFace({
      family,
      source: `url("${url}")`,
      success: (res) => console.log('[font] registered', family, res.status),
      fail: (error) => {
        // loadFontFace 通道失败时再尝试 H5 兜底，避免双重注册
        if (!registerViaDocumentFont(family, url)) {
          console.warn('[font] load failed, fallback to system kaiti', family, error);
        }
      },
    });
  } catch (error) {
    console.warn('[font] register unavailable', family, error);
  }
}

export function revealOpacity(at: number | undefined, progress: number | undefined): number {
  if (progress === undefined || at === undefined) return 1;
  return Math.max(0, Math.min(1, (progress - at) * 8));
}

function snowTextLines(value: string, limit: number): string[] {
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

export interface TextReliefPoint {
  x: number;
  y: number;
  depth: number;
  ridge: number;
  at: number;
}

/** 把文字排进高度场：返回压痕点集（雪/沙/雾通用） */
export function createSnowTextRelief(
  text: string,
  width: number,
  height: number,
  foregroundLine: number,
  velvet: boolean,
  material: string,
  style: string,
  strokeData: StrokeData = {},
): TextReliefPoint[] {
  const sand = material === 'sand';
  const profiles = {
    natural: { width: 0.79, height: 0.73, weight: 1, lean: 0, taper: 0.36, sway: 1 },
    soft: { width: 0.88, height: 0.67, weight: 1.62, lean: 0, taper: 0.10, sway: 0.38 },
    ink: { width: 0.68, height: 0.85, weight: 0.67, lean: 0.17, taper: 0.55, sway: 0.43 },
    casual: { width: 0.85, height: 0.76, weight: 0.88, lean: -0.13, taper: 0.31, sway: 1.55 },
  };
  const profile = profiles[style as keyof typeof profiles] ?? profiles.natural;
  const font = fontFor(material, style);
  const lines = snowTextLines(text, sand ? 10 : 7);
  const maskLayer = createLayerCanvas(width, 1);
  if (!maskLayer || !maskLayer.context) return [];
  const mask = maskLayer.canvas;
  const maskCtx = maskLayer.context;
  const ctx = maskCtx;
  const short = lines.length <= 2 && lines.every((line) => Array.from(line).length <= 4);
  const maxSize = velvet && short ? Math.min(133, width * 0.32, height * 0.16) : Math.min(65, width * (sand ? 0.14 : 0.17), height * 0.085);
  ctx.font = `400 ${maxSize}px ${font}`;
  const longest = Math.max(...lines.map((line) => ctx.measureText(line).width));
  const size = maxSize * Math.min(1, (width * 0.72) / Math.max(1, longest));
  const leading = size * (velvet && short ? 1.11 : 1.27);
  const slantMargin = width * 0.034;
  mask.height = Math.ceil(leading * lines.length + 2 * slantMargin + 12);
  const top = Math.max(foregroundLine + 10, Math.round(height * (sand ? 0.65 : velvet ? 0.56 : 0.58) - mask.height / 2));
  maskLayer.height = mask.height;
  ctx.font = `400 ${size}px ${font}`;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.lineJoin = 'round';
  ctx.lineWidth = Math.max(0.4, size * (velvet ? 0.026 : 0.012));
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
  const penTimes = new Float32Array(mask.width * mask.height).fill(Infinity);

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
        penTimes[pixel] = Math.min(penTimes[pixel], at);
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
      const lean = profile.lean + 0.047 * Math.sin(start * 1.39 + glyph * 0.65);
      const baseline = y + size * 0.047 * Math.sin(start * 1.27 + index * 0.8);
      if (!samples.length) {
        ctx.save();
        ctx.translate(center, baseline);
        ctx.rotate(lean);
        ctx.fillText(character, 0, 0);
        ctx.restore();
        return;
      }
      const span = Math.min(advance * profile.width, size * profile.width);
      const tall = size * (profile.height + 0.05 * Math.sin(start * 0.77));
      let previous: { x: number; y: number; at: number; radius: number; stroke: number } | undefined;
      for (const [u, v, phase] of samples) {
        const hash = phase + start * 7;
        const x = center + (u - 0.5) * span + (v - 0.5) * size * lean + size * 0.014 * profile.sway * Math.sin(hash * 10.2);
        const py = baseline + (v - 0.5) * tall + size * 0.013 * profile.sway * Math.cos(hash * 13);
        const at = start + phase;
        const along = (phase % 1) / 0.87;
        const taper = 1 - profile.taper + profile.taper * Math.sin(Math.PI * Math.min(1, along));
        const radius = Math.max(0.48, size * (sand ? 0.02 : 0.03) * profile.weight) * taper * (0.9 + 0.13 * Math.cos(hash * 11));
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
      let penTime = penTimes?.[index] ?? Infinity;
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
