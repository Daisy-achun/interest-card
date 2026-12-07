/**
 * 卡面高度场压痕渲染器（把落地页 terrain.ts 的核心算法移植到兴趣卡运行时）。
 * 与落地页的差异（兴趣卡 2D Canvas 方法范围限制 + 卡面尺寸小）：
 * - 输入画布为可见 Canvas 节点（离屏图层经宿主 createOffscreenCanvas 通道创建）；
 * - 演示字压痕走 createCardTextRelief（笔顺中心线墨点 → 高度场），
 *   不做字体蒙版采样（卡面无自定义字体通道，笔顺字迹直接成压痕）；
 * - 光照为 terrain shader 的卡面子集：着色器光照数学（顺光投影/粉雪反照/沙沟提亮）逐式保留，
 *   静态场按画布尺寸缓存，逐笔动画只重算字迹包围盒；
 * - 墨点墨迹方向抖动、笔画弯曲与雪地排字（snow-text natural）共用同一套系数。
 */
import type { StrokeData } from './card-writing';

export type { StrokeData };

/** 离屏图层（兴趣卡运行时）：经卡片实例 createOffscreenCanvas 创建，失败返回 null 由调用方回退 */
export interface CardLayerCanvas {
  canvas: {
    width: number;
    height: number;
    getContext(kind: '2d'): CanvasRenderingContext2D | null;
  };
  context: CanvasRenderingContext2D | null;
  width: number;
  height: number;
}

interface OffscreenSource {
  createOffscreenCanvas?: (options: { type: '2d'; width: number; height: number }) => unknown;
}

/** 离屏图层来源：优先卡片实例 createOffscreenCanvas（端上）；
 *  预览链路 openCardTaro facade 未暴露该方法（产物 taro.js 无此 API），
 *  退而用浏览器 document.createElement('canvas')（真实 window 的原生实现）。
 *  两者都不可用返回 null，调用方回退墨点渲染。 */
export interface LayerSource {
  taro?: OffscreenSource | null;
  document?: { createElement: (tag: 'canvas') => unknown } | null;
}

export function createCardLayer(source: LayerSource | null, width: number, height: number): CardLayerCanvas | null {
  const safeWidth = Math.max(1, Math.round(width));
  const safeHeight = Math.max(1, Math.round(height));
  try {
    const taro = source?.taro;
    const offscreen = taro?.createOffscreenCanvas
      ? (taro.createOffscreenCanvas({ type: '2d', width: safeWidth, height: safeHeight }) as
          | { width: number; height: number; getContext(kind: '2d'): CanvasRenderingContext2D | null }
          | undefined)
      : undefined;
    if (offscreen && typeof offscreen.getContext === 'function') {
      const context = offscreen.getContext('2d');
      if (context) {
        if (offscreen.width !== safeWidth) offscreen.width = safeWidth;
        if (offscreen.height !== safeHeight) offscreen.height = safeHeight;
        return { canvas: offscreen, context, width: safeWidth, height: safeHeight };
      }
    }
    // 端上通道不可用：浏览器 document.createElement('canvas') 兜底（预览链路真实 canvas）。
    // 注意不用 `document` 裸标识符（预览沙箱模块形参遮蔽全局，此处经 source 传入）。
    // TMA 预览链路 document.createElement('canvas') 可能返回 TTA 自定义包装（无 getContext），
    // 其内部 querySelector('canvas') 才是原生 canvas；包装对象也可能缺 querySelector，逐层探测。
    const doc = source?.document;
    if (doc && typeof doc.createElement === 'function') {
      const probe = doc.createElement('canvas') as
        | {
            width: number;
            height: number;
            getContext(kind: '2d'): CanvasRenderingContext2D | null;
            querySelector?: (selector: string) => unknown;
          }
        | null;
      let canvas = probe;
      if (canvas && typeof canvas.getContext !== 'function' && typeof canvas.querySelector === 'function') {
        canvas = (canvas.querySelector('canvas') as typeof canvas) ?? null;
      }
      if (canvas && typeof canvas.getContext === 'function') {
        canvas.width = safeWidth;
        canvas.height = safeHeight;
        const context = canvas.getContext('2d');
        if (context) return { canvas, context, width: safeWidth, height: safeHeight };
      }
    }
  } catch (error) {
    console.warn('[card-terrain] offscreen layer unavailable', error);
  }
  return null;
}

export interface StrokePoint {
  x: number;
  y: number;
  time?: number;
  pressure?: number;
}

export interface CardInkSample {
  x: number;
  y: number;
  depth: number;
  ridge: number;
  at: number;
}

export interface InkPoint {
  x: number;
  y: number;
  depth: number;
  at: number;
}

/** hash / value-noise（snow-world 着色器同名函数 JS 移植；静态场缓存避免每帧重算） */
function hash2(x: number, y: number): number {
  const qx = x * 0.1031;
  const qy = y * 0.1031;
  const qz = (x + y) * 0.1031;
  const fx = qx - Math.floor(qx);
  const fy = qy - Math.floor(qy);
  const fz = qz - Math.floor(qz);
  const dot = fx * (fy + 33.33) + fy * (fz + 33.33) + fz * (fx + 33.33);
  const value = (fx + fy) * (fz + dot);
  return value - Math.floor(value);
}

function valueNoise(x: number, y: number): number {
  const kx = Math.floor(x);
  const ky = Math.floor(y);
  const fx = x - kx;
  const fy = y - ky;
  const ax = fx * fx * (3 - 2 * fx);
  const ay = fy * fy * (3 - 2 * fy);
  const h00 = hash2(kx, ky);
  const h10 = hash2(kx + 1, ky);
  const h01 = hash2(kx, ky + 1);
  const h11 = hash2(kx + 1, ky + 1);
  return (h00 + (h10 - h00) * ax) * (1 - ay) + (h01 + (h11 - h01) * ax) * ay;
}

function terrainElevation(x: number, y: number): number {
  const qx = x * 0.76;
  const qy = y;
  return (
    5.1 * valueNoise(qx * 0.014, qy * 0.014) +
    2.6 * valueNoise(qx * 0.041, qy * 0.041) +
    0.58 * valueNoise(qx * 0.31, qy * 0.31) +
    0.22 * valueNoise(qx * 1.34, qy * 1.34)
  );
}

interface StaticFields {
  terrain: Float32Array;
  crystals: Float32Array;
  clusters: Float32Array;
}

const staticFieldCache = new Map<string, StaticFields>();
const STATIC_FIELD_LIMIT = 4;

function staticFieldsFor(cols: number, rows: number): StaticFields {
  const key = `${cols}x${rows}`;
  const cached = staticFieldCache.get(key);
  if (cached) return cached;
  const terrain = new Float32Array(cols * rows);
  const crystals = new Float32Array(cols * rows);
  const clusters = new Float32Array(cols * rows);
  for (let y = 0; y < rows; y++) {
    for (let x = 0; x < cols; x++) {
      const i = y * cols + x;
      terrain[i] = terrainElevation(x, y);
      crystals[i] = hash2(x * 2.7, y * 2.7) - 0.5;
      clusters[i] = valueNoise(x * 0.41, y * 0.41) - 0.5;
    }
  }
  const fields = { terrain, crystals, clusters };
  if (staticFieldCache.size >= STATIC_FIELD_LIMIT) {
    const oldest = staticFieldCache.keys().next().value;
    if (oldest !== undefined) staticFieldCache.delete(oldest);
  }
  staticFieldCache.set(key, fields);
  return fields;
}

export function smoothstep(edge0: number, edge1: number, x: number): number {
  const t = Math.max(0, Math.min(1, (x - edge0) / (edge1 - edge0)));
  return t * t * (3 - 2 * t);
}

/**
 * 演示字墨点序列 → 高度场压痕（笔顺中心线圆盘 splat 成连续沟槽）：
 * - 墨点间距约 sizeUnit*0.5，圆盘半径按字高比例补足间隙，成连续笔画；
 * - 深度带平滑剖面，边缘堆 ridge（雪脊/沙脊）；
 * - at 为该点的书写时刻（0~总笔画数），progress 逐笔推进时 revealOpacity 单调显现。
 */
export function cardTextReliefFrom(
  inkPoints: InkPoint[],
  width: number,
  height: number,
  strokeCount: number,
  sunSide: number = 1,
  material: 'snow' | 'sand' = 'snow',
): CardInkSample[] {
  const samples: CardInkSample[] = [];
  const baseRadius = Math.max(1.8, Math.min(width, height) * 0.026);
  const sand = material === 'sand';
  // 沙脊散布宽度对齐交接包（reach 权重衰减 3~7px）：约占半径 45%；雪地碎雪略窄
  const rimSpread = sand ? 1.45 : 1.24;
  // 沙脊幅度对齐交接包（sand 2.9 / snow 2.7 / velvet 3.35）：bankShadow 与 displaced 都按此量级饱和
  const rimBase = sand ? 2.9 : 3.1;
  // 沙 V 型剖面（坡面快速加深、坡面主导）；雪 U 型（压深在中心）
  const profileFloor = sand ? 0.3 : 0.48;
  const push = (x: number, y: number, depth: number, ridge: number, at: number) => {
    const px = Math.round(x);
    const py = Math.round(y);
    if (px < 1 || px >= width - 1 || py < 1 || py >= height - 1) return;
    samples.push({ x: px, y: py, depth, ridge, at });
  };
  for (const point of inkPoints) {
    const centerX = point.x * width;
    const centerY = point.y * height;
    const radius = baseRadius * (0.72 + 0.28 * point.depth);
    // 沟深对齐实拍「刻进雪里」：深沟（重叠交叉处 bed 取 min 自动更深）
    // 实拍参照：笔画主体明显暗于雪面（暗沟），收笔/交叉更深
    const depth = 3.4 + point.depth * 2.4;
    const at = point.at * Math.max(1, strokeCount);
    const rimRadius = radius * rimSpread;
    const cx = Math.ceil(rimRadius);
    for (let dy = -cx; dy <= cx; dy++) {
      for (let dx = -cx; dx <= cx; dx++) {
        const distance = Math.hypot(dx, dy);
        if (distance > rimRadius) continue;
        const px = Math.round(centerX + dx);
        const py = Math.round(centerY + dy);
        if (px < 1 || px >= width - 1 || py < 1 || py >= height - 1) continue;
        if (distance <= radius) {
          // 沟底剖面：沙 V 型（坡面主导、中心接触阴影），雪 U 型（中心压深）
          const t = Math.max(0, Math.min(1, 1 - distance / radius));
          const shaped = sand ? Math.pow(t, 0.62) : t * t * (3 - 2 * t);
          const profile = profileFloor + (1 - profileFloor) * shaped;
          const grainRipple = 0.86 + 0.14 * hash2(px * 1.7, py * 1.7);
          push(px, py, depth * profile * grainRipple, 0, at);
        } else {
          // 堆边：沟缘环隆起，权重向笔画外衰减（交接包 reach 权重）；
          // 碎雪/堆沙偏向受光侧，另一侧保留少量塌边
          const rim = 1 - (distance - radius) / (rimRadius - radius);
          const broken = sand ? 0.5 + 0.5 * hash2(px * 0.9, py * 0.9) : 0.35 + 0.45 * hash2(px * 0.9, py * 0.9);
          const facing = Math.max(0, Math.min(1, 0.5 + (0.5 * (dx * sunSide * 0.8 + dy * 0.6)) / (rimRadius + 1)));
          const directional = sand ? 0.3 + 0.7 * facing : 0.35 + 0.65 * facing;
          push(px, py, depth * 0.12, rimBase * rim * broken * directional, at);
        }
      }
    }
  }
  return samples;
}

export interface CardRelightOptions {
  /** 光照方向：1 右侧受光，-1 左侧受光（背景 sunSide） */
  sunSide: number;
  velvet: boolean;
  sand: boolean;
  /** 颗粒纹理种子（落地页 terrain grainTexture 同式）；缺省 1729 */
  grain: number;
}

/** 卡面压痕渲染器实例：samples + progress 驱动整帧输出 */
export type CardTerrainRenderer = (
  samples: CardInkSample[],
  progress: number | null,
  strokeCount: number,
) => boolean;

/** 颗粒纹理缓存：同 grain 同尺寸只生成一次（落地页 terrain.ts grainTexture 同式） */
const grainTextureCache = new Map<string, Float32Array>();
const GRAIN_TEXTURE_LIMIT = 4;

function grainTexture(grain: number, length: number): Float32Array {
  const key = `${grain}:${length}`;
  const cached = grainTextureCache.get(key);
  if (cached) {
    grainTextureCache.delete(key);
    grainTextureCache.set(key, cached);
    return cached;
  }
  const texture = new Float32Array(length);
  let seed = grain >>> 0;
  for (let i = 0; i < texture.length; i++) {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    texture[i] = seed / 4294967296;
  }
  if (grainTextureCache.size >= GRAIN_TEXTURE_LIMIT) {
    const oldest = grainTextureCache.keys().next().value;
    if (oldest !== undefined) grainTextureCache.delete(oldest);
  }
  grainTextureCache.set(key, texture);
  return texture;
}

/** 落地页 revealOpacity 同式：progress 与 at 同为「笔画时刻」空间 */
export function revealOpacity(at: number | undefined, progress: number | undefined): number {
  if (progress === undefined || at === undefined) return 1;
  return Math.max(0, Math.min(1, (progress - at) * 8));
}

/**
 * 卡面压痕渲染器：背景照片 + 演示字高度场 + 着色器光照。
 * - background 传入已解码的背景图（photoCacheRef 中的图源）；
 * - render(inkSamples, progress) 逐帧调用：progress 推进时只重算字迹包围盒；
 * - 输出直接绘制到可见画布 ctx（逻辑坐标），由卡面页面传入 canvas 尺寸。
 */
export function createCardTerrainRenderer(
  source: LayerSource | null,
  canvas: {
    width: number;
    height: number;
    getContext(kind: '2d'): CanvasRenderingContext2D | null;
  },
  background: CanvasImageSource | null,
  backgroundWidth: number,
  backgroundHeight: number,
  options: CardRelightOptions,
): CardTerrainRenderer | null {
  const ctx = canvas.getContext('2d');
  if (!ctx) return null;
  const cols = Math.max(1, Math.round(canvas.width));
  const rows = Math.max(1, Math.round(canvas.height));
  // 高度场按可见画布物理像素采样（卡面画布已按节点尺寸创建，无额外 DPR 放大）
  const surface: CardLayerCanvas | null = createCardLayer(source, cols, rows);
  if (!surface || !surface.context) return null;
  const surfaceCanvas = surface.canvas as unknown as CanvasImageSource;
  const surfaceCtx = surface.context;
  const image = surfaceCtx.createImageData(cols, rows);
  const bed = new Float32Array(cols * rows);
  const bank = new Float32Array(cols * rows);
  const fields = staticFieldsFor(cols, rows);
  const { sunSide, velvet, sand } = options;
  const texture = grainTexture(options.grain ?? 1729, cols * rows);
  const lightDirectionX = 0.75 * sunSide;
  const lightDirectionY = 0.66;
  const grainD = velvet ? 1.95 : 1.55;
  const sunX = lightDirectionX;
  const sunY = lightDirectionY;
  const sunZ = 0.77;
  const sunLen = Math.hypot(sunX, sunY, sunZ);
  const sunNx = sunX / sunLen;
  const sunNy = sunY / sunLen;
  const sunNz = sunZ / sunLen;

  /** 背景照片 cover 绘制到采样层并取 albedo（每渲染器一次） */
  const albedoLayer = createCardLayer(source, cols, rows);
  if (!albedoLayer || !albedoLayer.context) return null;
  const albedoCtx = albedoLayer.context;
  if (background && backgroundWidth && backgroundHeight) {
    const scale = Math.max(cols / backgroundWidth, rows / backgroundHeight);
    const renderedWidth = backgroundWidth * scale;
    albedoCtx.drawImage(background, (cols - renderedWidth) / 2, 0, renderedWidth, backgroundHeight * scale);
  } else {
    // 无照片兜底：程序化渐变地面（与落地页 ground() 同色调）
    const gradient = albedoCtx.createLinearGradient(0, 0, cols, rows);
    if (sand) {
      gradient.addColorStop(0, '#fff3dd');
      gradient.addColorStop(0.55, '#e7c99b');
      gradient.addColorStop(1, '#d4a878');
    } else if (options.sunSide === 1) {
      gradient.addColorStop(0, '#f6fbff');
      gradient.addColorStop(0.52, '#ddebf4');
      gradient.addColorStop(1, '#b6cddd');
    } else {
      gradient.addColorStop(0, '#f6fbff');
      gradient.addColorStop(0.52, '#ddebf4');
      gradient.addColorStop(1, '#b6cddd');
    }
    albedoCtx.fillStyle = gradient;
    albedoCtx.fillRect(0, 0, cols, rows);
  }
  const albedo = albedoCtx.getImageData(0, 0, cols, rows).data;

  const originalLight = (() => {
    const values = new Float32Array(cols * rows);
    const terrainField = fields.terrain;
    for (let y = 0; y < rows; y++) {
      for (let x = 0; x < cols; x++) {
        const i = y * cols + x;
        const here = terrainField[i];
        const gx = ((x < cols - 1 ? terrainField[i + 1] : here) - (x > 0 ? terrainField[i - 1] : here)) * 0.43;
        const gy = ((y < rows - 1 ? terrainField[i + cols] : here) - (y > 0 ? terrainField[i - cols] : here)) * 0.43;
        const len = Math.hypot(-gx, -gy, 1);
        const diffuse = Math.max(0, (-gx / len) * sunNx + (-gy / len) * sunNy + (1 / len) * sunNz);
        values[i] = diffuse;
      }
    }
    return values;
  })();

  /** 光照合成（terrain.ts shade 同式）：elevation = terrain + bank − bed */
  const shade = (x0: number, y0: number, x1: number, y1: number) => {
    const terrainField = fields.terrain;
    for (let y = y0; y <= y1; y++) {
      for (let x = x0; x <= x1; x++) {
        const i = y * cols + x;
        const depth = bed[i];
        const ridge = bank[i];
        if (!depth && !ridge) continue;
        const pixel = i * 4;
        const here = terrainField[i];
        const heightHere = here + ridge + depth;
        const heightLeft = x > 0 ? terrainField[i - 1] + bank[i - 1] + bed[i - 1] : heightHere;
        const heightRight = x < cols - 1 ? terrainField[i + 1] + bank[i + 1] + bed[i + 1] : heightHere;
        const heightAbove = y > 0 ? terrainField[i - cols] + bank[i - cols] + bed[i - cols] : heightHere;
        const heightBelow = y < rows - 1 ? terrainField[i + cols] + bank[i + cols] + bed[i + cols] : heightHere;
        const gradX = (heightRight - heightLeft) * 0.43;
        const gradY = (heightBelow - heightAbove) * 0.43;
        const normalLen = Math.hypot(-gradX, -gradY, 1);
        const diffuse = Math.max(0, (-gradX / normalLen) * sunNx + (-gradY / normalLen) * sunNy + (1 / normalLen) * sunNz);
        let shadow = 0;
        for (let s = 1; s <= 5; s++) {
          const d = s * grainD;
          const lx = x + Math.round(lightDirectionX * d);
          const ly = y + Math.round(lightDirectionY * d);
          if (lx < 0 || ly < 0 || lx >= cols || ly >= rows) continue;
          const li = ly * cols + lx;
          const blocker = terrainField[li] + bank[li] + bed[li] - heightHere - d * 0.38;
          shadow = Math.max(shadow, smoothstep(0.2, 2.4, blocker));
        }
        const groove = smoothstep(0.35, 4.8, -depth);
        const ridgeS = smoothstep(0.14, 2.0, ridge);
        const changedDirect = diffuse * (1 - shadow * 0.78);
        const localChange = Math.max(-0.58, Math.min(0.46, changedDirect - originalLight[i]));
        const compression = smoothstep(0.04, 1.2, -depth);
        const displaced = smoothstep(0.04, 1.5, ridge);
        const coverage = Math.max(compression, displaced);
        const depthDarkening = (velvet ? 0.29 : 0.31) * groove * compression;
        const looseGrain = (fields.crystals[i] * 0.058 + fields.clusters[i] * 0.061) * Math.max(ridgeS, groove * 0.6);
        const r0 = albedo[pixel];
        const g0 = albedo[pixel + 1];
        const b0 = albedo[pixel + 2];
        if (sand) {
          // 沙沟分支（落地页 terrain.ts shade 同式）：trench 暗沟 + 溅粒 + 沙脊暖光 + 堆边阴影
          const trench = smoothstep(0.08, 2.5, -depth);
          const grains = smoothstep(0.16, 1.4, ridge);
          const nearbyX = Math.round(x + lightDirectionX * 4);
          const nearbyY = Math.round(y + lightDirectionY * 4);
          const nearbyRidge =
            nearbyX >= 0 && nearbyY >= 0 && nearbyX < cols && nearbyY < rows
              ? smoothstep(0.14, 2.0, bank[nearbyY * cols + nearbyX])
              : 0;
          const bankShadow = smoothstep(0.07, 1.5, nearbyRidge) * shadow * (1 - coverage * 0.5);
          const sandGrain = (fields.crystals[i] * 0.3 + fields.clusters[i] * 0.22) * Math.max(grains, trench * 0.66);
          const sunlitBank = grains * (0.035 + Math.max(0, localChange) * 0.4);
          const sandLight = 1 - trench * 0.34 + localChange * 0.69 * coverage + sandGrain - bankShadow * 0.27;
          image.data[pixel] = Math.max(0, Math.min(255, r0 * sandLight + sunlitBank * 255));
          image.data[pixel + 1] = Math.max(0, Math.min(255, g0 * sandLight + sunlitBank * 255 * 0.78));
          image.data[pixel + 2] = Math.max(0, Math.min(255, b0 * sandLight + sunlitBank * 255 * 0.48));
          image.data[pixel + 3] = 255;
          continue;
        }
        let r = r0 * (1 - depthDarkening);
        let g = g0 * (1 - depthDarkening);
        let b = b0 * (1 - depthDarkening);
        if (velvet) {
          // 粉雪反照（落地页 powder 常量 0.47/0.57/0.77）：mix(color, powderBounce, groove*0.48)
          const mixT = groove * 0.48;
          r += (0.47 * 255 - r) * mixT;
          g += (0.57 * 255 - g) * mixT;
          b += (0.77 * 255 - b) * mixT;
        }
        const tintLight = localChange * (velvet ? 0.35 : 0.52) * coverage + looseGrain;
        r += r * 1.06 * tintLight;
        g += g * 1.0 * tintLight;
        b += b * 0.94 * tintLight;
        if (velvet) {
          // 碎雪受光边（落地页 softCrest 0.085 同式，随 mask 边缘断续分布）
          const softCrest = ridgeS * smoothstep(0.015, 0.37, localChange);
          r += softCrest * 0.085 * 255;
          g += softCrest * 0.085 * 255 * 0.93;
          b += softCrest * 0.085 * 255 * 0.82;
        }
        image.data[pixel] = Math.max(0, Math.min(255, r));
        image.data[pixel + 1] = Math.max(0, Math.min(255, g));
        image.data[pixel + 2] = Math.max(0, Math.min(255, b));
        image.data[pixel + 3] = 255;
      }
    }
  };

  return (samples: CardInkSample[], progress: number | null, strokeCount: number): boolean => {
    // 高度场清零 → 按当前 progress 应用墨点 → 光照 → 输出（卡面尺寸小，全幅在预算内）
    bed.fill(0);
    bank.fill(0);
    image.data.fill(0);
    let minX = cols;
    let minY = rows;
    let maxX = 0;
    let maxY = 0;
    const reveal = (at: number): number =>
      progress === null ? 1 : Math.max(0, Math.min(1, (progress - at) * 8));
    for (const sample of samples) {
      const factor = reveal(sample.at);
      if (factor <= 0) continue;
      // applyRelief 同式（落地页 terrain.ts）：grain 颗粒调制 + 深沟抑制堆边 + 笔迹边界裁剪
      if (sample.x < 1 || sample.x >= cols - 1 || sample.y < 1 || sample.y >= rows - 1) continue;
      const i = sample.y * cols + sample.x;
      const grain = (0.8 + texture[i] * 0.4) * factor;
      bed[i] = Math.min(bed[i], -sample.depth * grain);
      bank[i] = sample.depth * grain > 2 ? 0 : Math.max(bank[i], sample.ridge * grain);
      if (sample.x < minX) minX = sample.x;
      if (sample.x > maxX) maxX = sample.x;
      if (sample.y < minY) minY = sample.y;
      if (sample.y > maxY) maxY = sample.y;
    }
    void strokeCount;
    if (maxX >= minX && maxY >= minY) {
      shade(
        Math.max(1, minX - 2),
        Math.max(1, minY - 2),
        Math.min(cols - 2, maxX + 2),
        Math.min(rows - 2, maxY + 2),
      );
    }
    surfaceCtx.putImageData(image, 0, 0);
    // 背景照片 + 压痕层合成到可见画布（先背景整幅，再压痕层透明叠加）
    ctx.clearRect(0, 0, cols, rows);
    ctx.drawImage((albedoLayer.canvas as unknown as CanvasImageSource), 0, 0, cols, rows);
    ctx.drawImage(surfaceCanvas, 0, 0, cols, rows);
    return true;
  };
}


/** 保留旧导出兼容（页面引用的 InkPoint 等类型与 drawBackdropCover） */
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

export type { SceneLite, SceneLookLite } from './card-writing';
export { writingSamples, phaseAt, strokeCountOf, buildInkPoints, inkColorsFor, drawInkPoints } from './card-writing';
