/**
 * 高度场笔迹渲染（交接包 preview/terrain.js + snow-world.js 着色器光照移植）。
 * 平台端无 WebGL：把 snow-world 的光照数学逐式移植到 Canvas 2D 像素路径——
 * 雪沟粉雪反照、顺光 5 步投影、沙沟刻痕提亮与沙粒溅光，输出与端外一致的真实压痕。
 * - 静态场（地形噪声/晶粒/团簇/原地形光照）按画布尺寸缓存，切场景零重算；
 * - 增量渲染：手势进行中只重放新增段；打字动画帧只按当前进度重算字迹包围盒；
 * - 颗粒纹理缓存：同 grain 同尺寸只生成一次。
 */
import { createStampRelief } from './stamp';
import { createSnowTextRelief, revealOpacity, type TextReliefPoint } from './snow-text';
import { createLayerCanvas, type LayerCanvas } from './offscreen';

export interface StrokePoint {
  x: number;
  y: number;
  time: number;
  pressure?: number;
}

export interface BaseStroke {
  tool: string;
  points?: StrokePoint[];
  hold?: number;
  size?: number;
  x?: number;
  y?: number;
  kind?: string;
  text?: string;
  style?: string;
  strokeData?: Record<string, number[][][]>;
  progress?: number;
}

export interface TerrainRenderOptions {
  /** 增量模式：deltas 为有新增点的进行中手势笔 */
  incremental?: boolean;
  deltas?: BaseStroke[];
  commit?: boolean;
  presentPatch?: (ink: CanvasImageSource, x: number, y: number, width: number, height: number) => void;
  /** 打字逐笔动画帧：按该 text 笔当前 progress 只重算字迹包围盒（结束由全量帧定格） */
  textProgress?: BaseStroke;
}

/** 颗粒纹理缓存：同 grain 同尺寸只生成一次（切换背景免 30 万次随机数） */
const textureCache = new Map<string, Float32Array>();
const TEXTURE_CACHE_LIMIT = 4;

function grainTexture(grain: number, length: number): Float32Array {
  const key = `${grain}:${length}`;
  const cached = textureCache.get(key);
  if (cached) {
    textureCache.delete(key);
    textureCache.set(key, cached);
    return cached;
  }
  const texture = new Float32Array(length);
  let seed = grain;
  for (let i = 0; i < texture.length; i++) {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    texture[i] = seed / 4294967296;
  }
  if (textureCache.size >= TEXTURE_CACHE_LIMIT) {
    const oldest = textureCache.keys().next().value;
    if (oldest !== undefined) textureCache.delete(oldest);
  }
  textureCache.set(key, texture);
  return texture;
}

/**
 * hash / value-noise / terrain：snow-world.js 着色器同名函数的 JS 移植。
 * terrain() 是纯坐标函数（不含随机种子），静态场按画布尺寸全局缓存。
 */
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

/** 未扰动地形高度（着色器 terrain()）：drift 大波 + crust 细晶 */
function terrainElevation(x: number, y: number): number {
  const qx = x * 0.76;
  const qy = y;
  const drift = 5.1 * valueNoise(qx * 0.014, qy * 0.014) + 2.6 * valueNoise(qx * 0.041, qy * 0.041);
  const crust = 0.58 * valueNoise(qx * 0.31, qy * 0.31) + 0.22 * valueNoise(qx * 1.34, qy * 1.34);
  return drift + crust;
}

/** 静态光照场缓存（与场景无关，只随画布尺寸变化）：切场景零重算 */
interface StaticRelightFields {
  terrain: Float32Array;
  crystals: Float32Array;
  clusters: Float32Array;
}

const relightFieldCache = new Map<string, StaticRelightFields>();
const RELIGHT_FIELD_LIMIT = 4;

function relightFields(cols: number, rows: number): StaticRelightFields {
  const key = `${cols}x${rows}`;
  const cached = relightFieldCache.get(key);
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
  if (relightFieldCache.size >= RELIGHT_FIELD_LIMIT) {
    const oldest = relightFieldCache.keys().next().value;
    if (oldest !== undefined) relightFieldCache.delete(oldest);
  }
  relightFieldCache.set(key, fields);
  return fields;
}

interface TerrainSnapshot {
  nextPass: number;
  bed: Float32Array;
  bank: Float32Array;
  touchedBy: Uint32Array;
  originalDepth: Float32Array;
}

export function createTerrainRenderer(
  width: number,
  height: number,
  grain: number,
  backgroundSource: CanvasImageSource,
  foregroundStart: number,
  material: string,
  velvet: boolean,
  sunSide: number = velvet ? 1 : -1,
): ((strokes: BaseStroke[], output: CanvasRenderingContext2D, options?: TerrainRenderOptions) => boolean) | null {
  const surface: LayerCanvas | null = createLayerCanvas(width, height);
  if (!surface || !surface.context) return null;
  const surfaceCanvas = surface.canvas as unknown as CanvasImageSource;
  const cols = surface.width;
  const rows = surface.height;
  const ctx = surface.context;
  ctx.drawImage(backgroundSource, 0, 0, cols, rows);
  const albedo = ctx.getImageData(0, 0, cols, rows).data;
  ctx.clearRect(0, 0, cols, rows);
  const sand = material === 'sand';
  const foregroundLine = Math.ceil(foregroundStart);
  const bed = new Float32Array(cols * rows);
  const bank = new Float32Array(cols * rows);
  const touchedBy = new Uint32Array(cols * rows);
  const originalDepth = new Float32Array(cols * rows);
  const texture = grainTexture(grain, cols * rows);
  const staticFields = relightFields(cols, rows);
  const lettering = new WeakMap();
  const image = ctx.createImageData(cols, rows);
  const radius = Math.max(5, Math.min(velvet ? 14 : 11, cols * (sand ? 0.017 : velvet ? 0.027 : 0.021)));
  let snapshot: TerrainSnapshot | null = null;
  /** 进行中手势笔 → 固定 pass 号（WeakMap 不长期持有已撤销笔迹） */
  const activePasses = new WeakMap<BaseStroke, number>();
  /** 手势笔 → 已雕刻到的段下标（增量只处理新增点） */
  const sculptedUpto = new WeakMap<BaseStroke, number>();
  /** 连续增量帧直接在活跃高度场上续算（免每帧 4×全幅像素恢复/快照拷贝） */
  const stampedHold = new WeakMap<BaseStroke, number>();
  let incrementalLive = false;
  let dirtyMinX = cols;
  let dirtyMinY = rows;
  let dirtyMaxX = 0;
  let dirtyMaxY = 0;

  // —— 着色器常量（snow-world.js fragment）——
  const lightDirectionX = 0.75 * sunSide;
  const lightDirectionY = 0.66;
  const grainD = velvet ? 1.95 : 1.55;
  const sunTintR = 1.06;
  const sunTintG = 1.0;
  const sunTintB = 0.94;
  const powderR = 0.47;
  const powderG = 0.57;
  const powderB = 0.77;
  const sunX = lightDirectionX;
  const sunY = lightDirectionY;
  const sunZ = 0.77;
  const sunLen = Math.hypot(sunX, sunY, sunZ);
  const sunNx = sunX / sunLen;
  const sunNy = sunY / sunLen;
  const sunNz = sunZ / sunLen;

  function smoothstep(edge0: number, edge1: number, x: number): number {
    const t = Math.max(0, Math.min(1, (x - edge0) / (edge1 - edge0)));
    return t * t * (3 - 2 * t);
  }

  /** 原地形光照（diffuse×(1−shadow×.78)）：只依赖静态地形场，渲染器创建时一次算清 */
  const originalLight = (() => {
    const values = new Float32Array(cols * rows);
    const terrainField = staticFields.terrain;
    for (let y = 0; y < rows; y++) {
      for (let x = 0; x < cols; x++) {
        const i = y * cols + x;
        const here = terrainField[i];
        const gx = ((x < cols - 1 ? terrainField[i + 1] : here) - (x > 0 ? terrainField[i - 1] : here)) * 0.43;
        const gy = ((y < rows - 1 ? terrainField[i + cols] : here) - (y > 0 ? terrainField[i - cols] : here)) * 0.43;
        const len = Math.hypot(-gx, -gy, 1);
        const diffuse = Math.max(0, (-gx / len) * sunNx + (-gy / len) * sunNy + (1 / len) * sunNz);
        let shadow = 0;
        for (let s = 1; s <= 5; s++) {
          const d = s * grainD;
          const lx = x + Math.round(lightDirectionX * d);
          const ly = y + Math.round(lightDirectionY * d);
          if (lx < 0 || ly < 0 || lx >= cols || ly >= rows) continue;
          const blocker = terrainField[ly * cols + lx] - here - d * 0.38;
          shadow = Math.max(shadow, smoothstep(0.2, 2.4, blocker));
        }
        values[i] = diffuse * (1 - shadow * 0.78);
      }
    }
    return values;
  })();

  const sampleForce = (sample: StrokePoint): number => sample.pressure ?? 0.45;
  const reachAt = (y: number): number =>
    0.69 + 0.39 * Math.max(0, Math.min(1, (y * height - foregroundLine) / Math.max(1, height - foregroundLine)));

  function noteRange(x: number, y: number, distance: number, vertical: number): void {
    const left = Math.max(1, Math.floor(x - distance));
    const right = Math.min(cols - 2, Math.ceil(x + distance));
    const top = Math.max(1, foregroundLine, Math.floor(y - distance * vertical));
    const bottom = Math.min(rows - 2, Math.ceil(y + distance * vertical));
    if (left > right || top > bottom) return;
    if (left < dirtyMinX) dirtyMinX = left;
    if (top < dirtyMinY) dirtyMinY = top;
    if (right > dirtyMaxX) dirtyMaxX = right;
    if (bottom > dirtyMaxY) dirtyMaxY = bottom;
  }

  function stamp(x: number, y: number, size: number, depth: number, direction: { x: number; y: number } | null, erasing: boolean, pass: number): void {
    const distance = erasing ? size * 1.5 : size * (sand ? 1.46 : velvet ? 1.9 : 1.75);
    const vertical = 0.58 + 0.32 * Math.max(0, Math.min(1, (y - foregroundLine) / Math.max(1, height - foregroundLine)));
    noteRange(x, y, distance, vertical);
    for (let py = Math.max(1, foregroundLine, Math.floor(y - distance * vertical)); py < Math.min(rows - 1, y + distance * vertical); py++) {
      for (let px = Math.max(1, Math.floor(x - distance)); px < Math.min(cols - 1, x + distance); px++) {
        const index = py * cols + px;
        const dx = px - x;
        const dy = (py - y) / vertical;
        const grainNoise = texture[index] - 0.5;
        const variation = Math.sin(px * 0.53 + py * 0.38) * 0.038 + Math.sin(px * 0.14 - py * 0.21) * 0.046;
        const drift = sand ? variation * 1.65 : variation * (velvet ? 2.1 : 1.55);
        const r = Math.sqrt(dx * dx + dy * dy) / size + drift + grainNoise * 0.035;
        if (r > distance / size) continue;
        if (erasing) {
          bed[index] = 0;
          bank[index] = 0;
          continue;
        }
        if (r < 0.96) {
          const lip = Math.min(1, (0.96 - r) * (sand ? 2.75 : velvet ? 2.8 : 4.1));
          const profile = sand ? lip : lip * lip * (3 - 2 * lip);
          if (touchedBy[index] !== pass) {
            touchedBy[index] = pass;
            originalDepth[index] = bed[index];
          }
          const prior = -originalDepth[index];
          const compression = depth * profile * (1 + grainNoise * 0.16);
          const extra = prior > 0.2 ? Math.min(1.35, compression * 0.48) : compression;
          bed[index] = Math.min(bed[index], -Math.min(5.8, prior + extra));
          if (r < 0.81) bank[index] = 0;
          continue;
        }
        const cross = direction ? (dx * direction.y - dy * direction.x) / size : 0.7;
        const along = direction ? (dx * direction.x + dy * direction.y) / size : 0;
        const side = Math.min(1, Math.abs(cross) + 0.16);
        const leading = Math.max(0, along - 0.3);
        const patch = 0.73 + 0.27 * Math.sin(px * 0.22 + py * 0.29);
        const ridge = Math.max(0, 1 - Math.abs(r - 1.12) / (sand ? 0.46 : velvet ? 0.55 : 0.39));
        const clumps = 0.46 + texture[index] * 0.29 + leading * 0.4;
        const tufts = velvet ? 0.78 + 0.33 * Math.sin(px * 0.39 + py * 0.33) * Math.cos(py * 0.52) : 1;
        const brokenCrest = sand
          ? Math.max(0.18, patch * (0.79 + 0.47 * Math.sin(px * 0.67 - py * 0.72)))
          : patch * tufts * (0.92 + 0.29 * Math.sin(px * 0.61 - py * 0.55));
        bank[index] = Math.max(bank[index], depth * (sand ? 0.7 : velvet ? 0.79 : 0.68) * ridge * side * brokenCrest * clumps);
      }
    }
  }

  function sculptSegments(points: StrokePoint[], fromIndex: number, toolRadius: number, erasing: boolean, pass: number): void {
    for (let i = fromIndex; i < points.length; i++) {
      const from = points[i - 1];
      const to = points[i];
      const dx = (to.x - from.x) * width;
      const dy = (to.y - from.y) * height;
      const distance = Math.hypot(dx, dy);
      if (!distance) continue;
      const speed = distance / Math.max(4, (to.time ?? 0) - (from.time ?? 0));
      const slow = 1 / (1 + speed * 1.8);
      const direction = { x: dx / distance, y: dy / distance };
      const steps = Math.ceil(distance / (toolRadius * 0.23));
      for (let step = 1; step <= steps; step++) {
        const t = step / steps;
        const pressure = sampleForce(from) * (1 - t) + sampleForce(to) * t;
        const y = from.y + (to.y - from.y) * t;
        const travel = Math.min(1, (i - 1 + t) / 3);
        const size = toolRadius * reachAt(y) * (0.68 + 0.34 * pressure + 0.24 * slow);
        const depth = (0.85 + 1.53 * pressure + 1.72 * slow) * (0.68 + 0.32 * travel);
        stamp(from.x * width + dx * t, y * height, size, depth, direction, erasing, pass);
      }
    }
  }

  function sculpt(stroke: BaseStroke, pass: number): void {
    if (!stroke.points?.length) return;
    const erasing = stroke.tool === 'eraser';
    const toolRadius = radius * (erasing ? 1.4 : stroke.size ?? 1);
    const first = stroke.points[0];
    const starter = toolRadius * reachAt(first.y) * (0.76 + 0.32 * sampleForce(first));
    const dwell = 1.7 * (1 - Math.exp(-(stroke.hold ?? 0) / 260));
    const entryDepth = 0.91 + 1.35 * sampleForce(first) + dwell;
    stamp(first.x * width, first.y * height, starter, entryDepth, null, erasing, pass);
    sculptSegments(stroke.points, 1, toolRadius, erasing, pass);
  }

  function sculptDelta(stroke: BaseStroke, pass: number): void {
    if (!stroke.points?.length) return;
    const erasing = stroke.tool === 'eraser';
    const toolRadius = radius * (erasing ? 1.4 : stroke.size ?? 1);
    const first = stroke.points[0];
    const hold = stroke.hold ?? 0;
    const consumed = sculptedUpto.get(stroke) ?? 0;
    if (stampedHold.get(stroke) !== hold) {
      const starter = toolRadius * reachAt(first.y) * (0.76 + 0.32 * sampleForce(first));
      const dwell = 1.7 * (1 - Math.exp(-hold / 260));
      const entryDepth = 0.91 + 1.35 * sampleForce(first) + dwell;
      stamp(first.x * width, first.y * height, starter, entryDepth, null, erasing, pass);
      stampedHold.set(stroke, hold);
    }
    sculptSegments(stroke.points, consumed + 1, toolRadius, erasing, pass);
    sculptedUpto.set(stroke, stroke.points.length - 1);
  }

  function applyRelief(stroke: BaseStroke, relief: { points: TextReliefPoint[] }): void {
    for (const { x, y, depth, ridge, at } of relief.points) {
      if (x < 1 || x >= cols - 1 || y < foregroundLine || y >= rows - 1) continue;
      const i = y * cols + x;
      const grain = (0.8 + texture[i] * 0.4) * revealOpacity(at, stroke.progress);
      bed[i] = Math.min(bed[i], -depth * grain);
      bank[i] = depth * grain > 2 ? 0 : Math.max(bank[i], ridge * grain);
      if (x < dirtyMinX) dirtyMinX = x;
      if (x > dirtyMaxX) dirtyMaxX = x;
      if (y < dirtyMinY) dirtyMinY = y;
      if (y > dirtyMaxY) dirtyMaxY = y;
    }
  }

  /**
   * 光照合成（snow-world.js fragment 着色器逐式移植）：
   * elevation = terrain + bank − bed；法线斜率、5 步顺光投影、未扰动光照抵消，
   * 沙沟 trench 暗沟 + 溅粒提亮 + 沙脊暖光；雪沟 depthDarkening + 粉雪反照 + 松雪晶粒。
   * 触到像素 alpha=255（RGB 为修改后的照片色），未触碰 alpha=0 保留底图。
   */
  function shade(x0: number, y0: number, x1: number, y1: number): void {
    const terrainField = staticFields.terrain;
    const crystalsField = staticFields.crystals;
    const clustersField = staticFields.clusters;
    for (let y = y0; y <= y1; y++) {
      for (let x = x0; x <= x1; x++) {
        const i = y * cols + x;
        const depth = bed[i];
        const ridge = bank[i];
        if (!depth && !ridge) continue;
        const pixel = i * 4;
        const here = terrainField[i];
        const heightHere = here + ridge + depth;
        // 梯度（elevation = terrain + bank + bed，bed 为负）
        const heightLeft = (x > 0 ? terrainField[i - 1] + bank[i - 1] + bed[i - 1] : heightHere);
        const heightRight = (x < cols - 1 ? terrainField[i + 1] + bank[i + 1] + bed[i + 1] : heightHere);
        const heightAbove = (y > 0 ? terrainField[i - cols] + bank[i - cols] + bed[i - cols] : heightHere);
        const heightBelow = (y < rows - 1 ? terrainField[i + cols] + bank[i + cols] + bed[i + cols] : heightHere);
        const gradX = (heightRight - heightLeft) * 0.43;
        const gradY = (heightBelow - heightAbove) * 0.43;
        const normalLen = Math.sqrt(gradX * gradX + gradY * gradY + 1);
        const diffuse = Math.max(0, (-gradX / normalLen) * sunNx + (-gradY / normalLen) * sunNy + (1 / normalLen) * sunNz);
        // 5 步顺光投影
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
        const looseGrain = (crystalsField[i] * 0.058 + clustersField[i] * 0.061) * Math.max(ridgeS, groove * 0.6);
        const r0 = albedo[pixel];
        const g0 = albedo[pixel + 1];
        const b0 = albedo[pixel + 2];
        if (sand) {
          const trench = smoothstep(0.08, 2.5, -depth);
          const grains = smoothstep(0.16, 1.4, ridge);
          const nearbyX = Math.round(x + lightDirectionX * 4);
          const nearbyY = Math.round(y + lightDirectionY * 4);
          const nearbyRidge =
            nearbyX >= 0 && nearbyY >= 0 && nearbyX < cols && nearbyY < rows
              ? smoothstep(0.14, 2.0, bank[nearbyY * cols + nearbyX])
              : 0;
          const bankShadow = smoothstep(0.07, 1.5, nearbyRidge) * shadow * (1 - coverage * 0.5);
          const sandGrain = (crystalsField[i] * 0.3 + clustersField[i] * 0.22) * Math.max(grains, trench * 0.66);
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
          // 粉雪反照：mix(color, powderBounce, groove*.48)
          const mixT = groove * 0.48;
          r += (powderR * 255 - r) * mixT;
          g += (powderG * 255 - g) * mixT;
          b += (powderB * 255 - b) * mixT;
        }
        const tintLight = localChange * (velvet ? 0.35 : 0.52) * coverage + looseGrain;
        r += r * sunTintR * tintLight;
        g += g * sunTintG * tintLight;
        b += b * sunTintB * tintLight;
        if (velvet) {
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
  }

  function clearImageRect(x0: number, y0: number, x1: number, y1: number): void {
    for (let y = y0; y <= y1; y++) {
      image.data.fill(0, (y * cols + x0) * 4, (y * cols + x1 + 1) * 4);
    }
  }

  function captureSnapshot(nextPass: number): void {
    if (snapshot) {
      snapshot.nextPass = nextPass;
      snapshot.bed.set(bed);
      snapshot.bank.set(bank);
      snapshot.touchedBy.set(touchedBy);
      snapshot.originalDepth.set(originalDepth);
    } else {
      snapshot = { nextPass, bed: bed.slice(), bank: bank.slice(), touchedBy: touchedBy.slice(), originalDepth: originalDepth.slice() };
    }
  }

  function renderFull(strokes: BaseStroke[], output: CanvasRenderingContext2D): boolean {
    incrementalLive = false;
    bed.fill(0);
    bank.fill(0);
    touchedBy.fill(0);
    if (!strokes.length) {
      if (snapshot) ctx.clearRect(0, 0, cols, rows);
      captureSnapshot(1);
      return false;
    }
    dirtyMinX = cols;
    dirtyMinY = rows;
    dirtyMaxX = 0;
    dirtyMaxY = 0;
    const currentText = [...strokes].reverse().find((stroke) => stroke.tool === 'text');
    let pass = 0;
    strokes.forEach((stroke) => {
      if (stroke.tool === 'picture') return;
      if (stroke.tool !== 'text' && stroke.tool !== 'stamp') {
        pass += 1;
        sculpt(stroke, pass);
        // 全量重放后同步增量进度：进行中笔后续增量只处理新增点
        activePasses.set(stroke, pass);
        sculptedUpto.set(stroke, (stroke.points?.length ?? 1) - 1);
        stampedHold.set(stroke, stroke.hold ?? 0);
        return;
      }
      if (stroke.tool === 'text' && stroke !== currentText) return;
      let relief = lettering.get(stroke) as { points: TextReliefPoint[] } | undefined;
      if (!relief) {
        const points =
          stroke.tool === 'stamp'
            ? createStampRelief({ kind: stroke.kind ?? '', x: stroke.x ?? 0.5, y: stroke.y ?? 0.5 }, width, height, velvet)
            : createSnowTextRelief(
                stroke.text ?? '',
                width,
                height,
                foregroundLine,
                velvet,
                material,
                stroke.style ?? 'natural',
                stroke.strokeData ?? {},
              );
        relief = { points };
        lettering.set(stroke, relief);
      }
      applyRelief(stroke, relief);
    });
    image.data.fill(0);
    if (dirtyMaxX >= dirtyMinX && dirtyMaxY >= dirtyMinY) {
      shade(
        Math.max(1, dirtyMinX - 1),
        Math.max(1, dirtyMinY - 1),
        Math.min(cols - 2, dirtyMaxX + 1),
        Math.min(rows - 2, dirtyMaxY + 1),
      );
    }
    ctx.putImageData(image, 0, 0);
    captureSnapshot(pass + 1);
    output.drawImage(surfaceCanvas, 0, 0, width, height);
    return true;
  }

  function renderIncremental(strokes: BaseStroke[], deltas: BaseStroke[], output: CanvasRenderingContext2D, options: TerrainRenderOptions): boolean {
    if (!snapshot) return renderFull(strokes, output);
    if (!incrementalLive) {
      bed.set(snapshot.bed);
      bank.set(snapshot.bank);
      touchedBy.set(snapshot.touchedBy);
      originalDepth.set(snapshot.originalDepth);
      incrementalLive = true;
    }
    let nextPass = snapshot.nextPass;
    dirtyMinX = cols;
    dirtyMinY = rows;
    dirtyMaxX = 0;
    dirtyMaxY = 0;
    for (const delta of deltas) {
      let passForStroke = activePasses.get(delta);
      if (passForStroke === undefined) {
        passForStroke = nextPass;
        nextPass += 1;
        activePasses.set(delta, passForStroke);
      }
      nextPass = Math.max(nextPass, passForStroke + 1);
      sculptDelta(delta, passForStroke);
    }
    if (dirtyMaxX >= dirtyMinX && dirtyMaxY >= dirtyMinY) {
      const x0 = Math.max(1, dirtyMinX - 1);
      const y0 = Math.max(1, dirtyMinY - 1);
      const x1 = Math.min(cols - 2, dirtyMaxX + 1);
      const y1 = Math.min(rows - 2, dirtyMaxY + 1);
      clearImageRect(x0, y0, x1, y1);
      shade(x0, y0, x1, y1);
      ctx.putImageData(image, 0, 0, x0, y0, x1 - x0 + 1, y1 - y0 + 1);
      const dirtyWidth = x1 - x0 + 1;
      const dirtyHeight = y1 - y0 + 1;
      if (options.presentPatch) options.presentPatch(surfaceCanvas, x0, y0, dirtyWidth, dirtyHeight);
      else output.drawImage(surfaceCanvas, x0, y0, dirtyWidth, dirtyHeight, x0, y0, dirtyWidth, dirtyHeight);
    }
    if (options.commit) captureSnapshot(nextPass);
    return true;
  }

  /** 打字逐笔动画帧：快照恢复 + 按 textStroke 当前 progress 只重算字迹包围盒 */
  function renderTextProgressFrame(
    textStroke: BaseStroke,
    strokes: BaseStroke[],
    output: CanvasRenderingContext2D,
  ): boolean {
    if (!snapshot) return renderFull(strokes, output);
    // 每帧从快照恢复（含动画前已提交笔迹），再按当前 progress 重新应用该 text 笔——
    // revealOpacity(at, progress) 单调加深，逐帧重应用与全量重放逐像素一致
    bed.set(snapshot.bed);
    bank.set(snapshot.bank);
    touchedBy.set(snapshot.touchedBy);
    originalDepth.set(snapshot.originalDepth);
    dirtyMinX = cols;
    dirtyMinY = rows;
    dirtyMaxX = 0;
    dirtyMaxY = 0;
    let relief = lettering.get(textStroke) as { points: TextReliefPoint[] } | undefined;
    if (!relief) {
      const points = createSnowTextRelief(
        textStroke.text ?? '',
        width,
        height,
        foregroundLine,
        velvet,
        material,
        textStroke.style ?? 'natural',
        textStroke.strokeData ?? {},
      );
      relief = { points };
      lettering.set(textStroke, relief);
    }
    applyRelief(textStroke, relief);
    if (dirtyMaxX >= dirtyMinX && dirtyMaxY >= dirtyMinY) {
      const x0 = Math.max(1, dirtyMinX - 2);
      const y0 = Math.max(1, dirtyMinY - 2);
      const x1 = Math.min(cols - 2, dirtyMaxX + 2);
      const y1 = Math.min(rows - 2, dirtyMaxY + 2);
      clearImageRect(x0, y0, x1, y1);
      shade(x0, y0, x1, y1);
      ctx.putImageData(image, 0, 0, x0, y0, x1 - x0 + 1, y1 - y0 + 1);
    }
    output.drawImage(surfaceCanvas, 0, 0, width, height);
    return true;
  }

  return (strokes: BaseStroke[], output: CanvasRenderingContext2D, options?: TerrainRenderOptions) => {
    if (options?.textProgress !== undefined) {
      return renderTextProgressFrame(options.textProgress, strokes, output);
    }
    if (options?.incremental === true) {
      const deltas = options.deltas ?? [];
      if (!deltas.length) return false;
      return renderIncremental(strokes, deltas, output, options);
    }
    return renderFull(strokes, output);
  };
}
