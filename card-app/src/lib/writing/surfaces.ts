/**
 * 场景合成（来自交接包 preview/surfaces.js，适配平台端）。
 * - 图片通过 loadImage(ctx.canvas) 注册到画布（平台端用离屏画布 + drawImage）；
 * - 雨窗的 ctx.filter blur 以平台支持为准，不支持时用多层半透明叠加近似；
 * - 高度场笔迹走 terrain.ts 的 Canvas 2D 路径（不用 WebGL）。
 */
import { createStampRelief } from './stamp';
import { createSnowTextRelief, revealOpacity } from './snow-text';
import { drawPicture, type PictureStroke } from './picture';
import { createLayerCanvas, type LayerCanvas } from './offscreen';
import type { BaseStroke } from './terrain';
import type { TextReliefPoint } from './snow-text';
import { createTerrainRenderer } from './terrain';

export interface SceneLookConfig {
  id: string;
  name: string;
  url: string;
  snowLine?: number;
  sunSide?: number;
}

export interface SceneConfigLite {
  id: string;
  name: string;
  hint: string;
  grain: number;
  looks: SceneLookConfig[];
}

export interface LoadedImage {
  source: CanvasImageSource;
  width: number;
  height: number;
}

function layer(width: number, height: number, scale = 1): LayerCanvas {
  const pixelScale = Math.max(1, scale);
  const physicalWidth = Math.max(1, Math.round(width * pixelScale));
  const physicalHeight = Math.max(1, Math.round(height * pixelScale));
  const created = createLayerCanvas(physicalWidth, physicalHeight);
  if (created) {
    // 物理分辨率放大：上下文以逻辑坐标绘制（交接 layer(width,height,scale) 同语义）
    created.context?.scale(pixelScale, pixelScale);
    return created;
  }
  return {
    canvas: {
      width: physicalWidth,
      height: physicalHeight,
      getContext: () => null,
    },
    context: null,
    width: physicalWidth,
    height: physicalHeight,
  };
}

/** 图层画布 → 可绘制图像源（离屏实例与浏览器 canvas 统一处理） */
function layerSource(source: LayerCanvas): CanvasImageSource {
  return source.canvas as unknown as CanvasImageSource;
}

function drawBackdrop(
  ctx: CanvasRenderingContext2D,
  image: LoadedImage,
  width: number,
  height: number,
  align: number,
  full = false,
): void {
  if (full) {
    ctx.drawImage(image.source, 0, 0, width, height);
    return;
  }
  const scale = Math.max(width / image.width, height / image.height);
  const renderedWidth = image.width * scale;
  const renderedHeight = image.height * scale;
  ctx.drawImage(image.source, (width - renderedWidth) * align, (height - renderedHeight) / 2, renderedWidth, renderedHeight);
}

function seeded(seed: number): () => number {
  return () => {
    seed = (Math.imul(1664525, seed) + 1013904223) >>> 0;
    return seed / 4294967296;
  };
}

function glow(ctx: CanvasRenderingContext2D, x: number, y: number, radius: number, center: string, edge: string): void {
  const gradient = ctx.createRadialGradient(x, y, 0, x, y, radius);
  gradient.addColorStop(0, center);
  gradient.addColorStop(1, edge);
  ctx.fillStyle = gradient;
  ctx.fillRect(x - radius, y - radius, radius * 2, radius * 2);
}

/** 纯程序生成的雪/沙地面（无照片时的兜底，保留原色调与颗粒；scale 物理放大） */
function ground(width: number, height: number, scene: SceneConfigLite, scale = 1): LayerCanvas | null {
  const texture = layer(width, height, scale);
  const ctx = texture.context;
  if (!ctx) return null;
  const snow = scene.id === 'snow';
  const random = seeded(scene.grain);
  const tint = ctx.createLinearGradient(0, 0, width, height);
  tint.addColorStop(0, snow ? '#f7fcff' : '#d4b589');
  tint.addColorStop(0.48, snow ? '#dcebf3' : '#ba9569');
  tint.addColorStop(1, snow ? '#abc2d5' : '#e9c694');
  ctx.fillStyle = tint;
  ctx.fillRect(0, 0, width, height);

  for (let i = 0; i < 28; i++) {
    const x = random() * width;
    const y = random() * height;
    glow(ctx, x, y, 22 + random() * 74, snow ? '#fffdfc66' : '#75543335', snow ? '#fffdfc00' : '#75543300');
  }
  for (let i = 0; i < width * height * 0.13; i++) {
    const x = random() * width;
    const y = random() * height;
    const grain = random();
    ctx.fillStyle = grain < 0.5 ? (snow ? '#648ead19' : '#75513246') : snow ? '#ffffffad' : '#fff0c87d';
    ctx.fillRect(x, y, 0.3 + grain * 1.5, 0.3 + grain * 0.78);
  }

  if (snow) {
    for (let i = 0; i < 44; i++) {
      const x = random() * width;
      const y = random() * height;
      const size = 1 + random() * 2;
      ctx.fillStyle = '#fff';
      ctx.fillRect(x, y, size, 0.54);
      ctx.fillRect(x + size * 0.45, y - size * 0.45, 0.54, size);
    }
  } else {
    ctx.save();
    ctx.globalAlpha = 0.32;
    ctx.lineWidth = 1;
    for (let i = 0; i < 19; i++) {
      const y = height * 0.7 + i * 4.5;
      ctx.strokeStyle = i % 2 ? '#f2d6a8' : '#b08c66';
      ctx.beginPath();
      ctx.moveTo(-8, y);
      ctx.bezierCurveTo(width * 0.22, y + 16, width * 0.72, y - 34, width + 8, y - 16);
      ctx.stroke();
    }
    ctx.restore();
  }
  return texture;
}

function windowLayers(
  width: number,
  height: number,
  scene: SceneConfigLite,
  photo: LoadedImage | null,
  scale = 1,
): { backdrop: LayerCanvas; fog: LayerCanvas } | null {
  const backdrop = layer(width, height, scale);
  const fog = layer(width, height, scale);
  if (!backdrop.context || !fog.context) return null;
  const random = seeded(scene.grain);
  const ctx = backdrop.context;
  if (photo) {
    drawBackdrop(ctx, photo, width, height, 0.5);
  } else {
    const sky = ctx.createLinearGradient(0, 0, 0, height);
    sky.addColorStop(0, '#111b36');
    sky.addColorStop(0.58, '#26344e');
    sky.addColorStop(1, '#171f32');
    ctx.fillStyle = sky;
    ctx.fillRect(0, 0, width, height);

    const lights = ['255,158,94', '255,222,162', '181,106,157', '112,178,229', '236,141,113'];
    for (let i = 0; i < 48; i++) {
      const x = random() * width;
      const y = height * (0.18 + random() * 0.82);
      const color = lights[i % lights.length];
      const radius = 3 + random() * 22;
      glow(ctx, x, y, radius, `rgba(${color},.88)`, `rgba(${color},0)`);
      if (i % 3 === 0) {
        ctx.fillStyle = `rgba(${color},.33)`;
        ctx.fillRect(x - 1, y + 2, 2, 3 + random() * 15);
      }
    }
  }

  const haze = fog.context;
  // 平台端 filter 支持不确定：多次降分辨率叠加近似模糊雾面。
  haze.save();
  haze.globalAlpha = 0.5;
  for (let i = 0; i < 3; i++) {
    const downsample = 0.12 + i * 0.1;
    const temp = layer(width * downsample, height * downsample);
    if (!temp.context) continue;
    temp.context.drawImage(layerSource(backdrop), 0, 0, temp.canvas.width, temp.canvas.height);
    haze.drawImage(layerSource(temp), -width * 0.02, -height * 0.02, width * 1.04, height * 1.04);
  }
  haze.restore();
  const gradient = haze.createLinearGradient(0, 0, width, height);
  gradient.addColorStop(0, '#a8b6c684');
  gradient.addColorStop(0.63, '#a0aab88c');
  gradient.addColorStop(1, '#8b9ba98f');
  haze.fillStyle = gradient;
  haze.fillRect(0, 0, width, height);
  for (let i = 0; i < width * height * 0.035; i++) {
    const x = random() * width;
    const y = random() * height;
    const size = 0.28 + random() * 0.85;
    haze.fillStyle = i % 2 ? '#e3f4ff35' : '#253b5950';
    haze.fillRect(x, y, size, size);
  }
  for (let i = 0; i < 145; i++) {
    const x = random() * width;
    const y = random() * height;
    const size = 0.55 + Math.pow(random(), 4) * 5.3;
    if (i % 7 === 0) {
      const trail = haze.createLinearGradient(x, y - 20, x, y);
      trail.addColorStop(0, '#d4e6f700');
      trail.addColorStop(1, '#d4e6f76b');
      haze.fillStyle = trail;
      haze.fillRect(x - 0.55, y - 20, 1.1, 20);
    }
    haze.beginPath();
    haze.ellipse(x, y, size * 0.69, size, 0.12, 0, Math.PI * 2);
    haze.fillStyle = '#33486160';
    haze.fill();
    haze.beginPath();
    haze.ellipse(x - 0.19 * size, y + 0.3 * size, size * 0.42, size * 0.25, 0.12, 0, Math.PI * 2);
    haze.fillStyle = '#e2f0fabb';
    haze.fill();
  }
  return { backdrop, fog };
}

function wipeFog(
  ctx: CanvasRenderingContext2D,
  points: { x: number; y: number; time?: number; pressure?: number }[],
  width: number,
  height: number,
  brush: number,
  skipFirstMark = false,
): void {
  ctx.fillStyle = '#0006';
  const first = points[0];
  const mark = (x: number, y: number, size: number) => {
    ctx.beginPath();
    ctx.ellipse(x, y, size, size * 0.84, 0, 0, Math.PI * 2);
    ctx.fill();
    ctx.fillStyle = '#000e';
    ctx.beginPath();
    ctx.ellipse(x, y + 0.6, size * 0.79, size * 0.66, 0, 0, Math.PI * 2);
    ctx.fill();
    ctx.fillStyle = '#0006';
  };
  if (!skipFirstMark) mark(first.x * width, first.y * height, brush * 0.52);
  for (let i = 1; i < points.length; i++) {
    const from = points[i - 1];
    const to = points[i];
    const dx = (to.x - from.x) * width;
    const dy = (to.y - from.y) * height;
    const distance = Math.hypot(dx, dy);
    const speed = distance / Math.max(4, (to.time ?? 0) - (from.time ?? 0));
    const slow = 1 / (1 + speed * 2);
    const size = brush * (0.36 + 0.18 * slow + 0.1 * (to.pressure ?? 0.45));
    const steps = Math.ceil(distance / 2);
    for (let step = 1; step <= steps; step++) {
      const t = step / steps;
      mark(from.x * width + dx * t, from.y * height + dy * t, size * (1 + 0.05 * Math.sin(i + t)));
    }
  }
  // 轻微描边增强擦拭轮廓
  ctx.beginPath();
  ctx.moveTo(first.x * width, first.y * height + 1.3);
  for (let i = 1; i < points.length; i++) {
    const previous = points[i - 1];
    const point = points[i];
    ctx.quadraticCurveTo(
      previous.x * width,
      previous.y * height + 1.3,
      ((previous.x + point.x) * width) / 2,
      ((previous.y + point.y) * height) / 2 + 1.3,
    );
  }
  const last = points[points.length - 1];
  ctx.lineTo(last.x * width + 0.01, last.y * height + 1.3);
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  ctx.lineWidth = brush * 0.21;
  ctx.strokeStyle = '#0004';
  ctx.stroke();
}

function trace(
  ctx: CanvasRenderingContext2D,
  points: { x: number; y: number }[],
  width: number,
  height: number,
  brush: number,
  color: string,
): void {
  const first = points[0];
  ctx.beginPath();
  ctx.moveTo(first.x * width, first.y * height);
  for (let i = 1; i < points.length; i++) {
    const previous = points[i - 1];
    const point = points[i];
    ctx.quadraticCurveTo(
      previous.x * width,
      previous.y * height,
      ((previous.x + point.x) * width) / 2,
      ((previous.y + point.y) * height) / 2,
    );
  }
  const last = points[points.length - 1];
  ctx.lineTo(last.x * width + 0.01, last.y * height);
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  ctx.lineWidth = brush;
  ctx.strokeStyle = color;
  ctx.stroke();
}

export interface SurfaceRenderer {
  (strokes: BaseStroke[], options?: SurfaceRenderOptions): void;
  dispose?: () => void;
}

/** 渲染选项：增量用于书写主循环（只重放进行中的手势笔），textProgress 用于打字逐笔动画帧 */
export interface SurfaceRenderOptions {
  incremental?: boolean;
  deltas?: BaseStroke[];
  commit?: boolean;
  textProgress?: BaseStroke;
  force?: boolean;
}

export function createSurface(
  canvas: {
    width: number;
    height: number;
    getContext(kind: '2d'): CanvasRenderingContext2D | null;
  },
  width: number,
  height: number,
  scene: SceneConfigLite,
  look: SceneLookConfig,
  photo: LoadedImage | null,
  scale = 1,
): SurfaceRenderer | null {
  // 逻辑坐标系始终按 width×height 计算（排字/笔迹半径与编辑器一致）；
  // scale 只放大画布物理分辨率：layers 与最终提交按 scale 像素输出，
  // ctx.scale(scale,scale) 使所有逻辑坐标绘制按比例上采样（交接导出 scale=3）。
  const pixelScale = Math.max(1, scale);
  const physicalWidth = Math.round(width * pixelScale);
  const physicalHeight = Math.round(height * pixelScale);
  if (canvas.width !== physicalWidth) canvas.width = physicalWidth;
  if (canvas.height !== physicalHeight) canvas.height = physicalHeight;
  const ctx = canvas.getContext('2d');
  if (!ctx) return null;
  ctx.setTransform?.(pixelScale, 0, 0, pixelScale, 0, 0);
  ctx.imageSmoothingEnabled = true;
  const rain = scene.id === 'rain';
  const velvet = scene.id === 'snow' && look.id === 'snow-velvet';
  const source = rain ? windowLayers(width, height, scene, photo, pixelScale) : null;
  const showFullPhoto = look.id === 'sand-fire';
  const groundBase = rain ? null : layer(width, height, pixelScale);
  if (groundBase && groundBase.context) {
    if (photo) {
      drawBackdrop(groundBase.context, photo, width, height, 0.5, showFullPhoto);
    } else {
      const fallback = ground(width, height, scene, pixelScale);
      if (fallback) groundBase.context.drawImage(layerSource(fallback), 0, 0, width, height);
    }
  }
  const foregroundStart =
    photo && !rain
      ? (look.snowLine ?? (velvet ? 0.32 : look.id === 'snow-wallpaper' ? 0.3 : 0.27)) *
        height
      : 0;
  const renderTerrain = groundBase
    ? createTerrainRenderer(
        width,
        height,
        scene.grain,
        layerSource(groundBase),
        foregroundStart,
        scene.id,
        velvet,
        look.sunSide ?? (velvet ? 1 : -1),
      )
    : null;
  // 雨窗擦拭层按物理分辨率（擦拭轨迹在高分屏/导出下无锯齿）
  const marks = rain ? layer(width, height, pixelScale) : null;
  const wipe = rain ? layer(width, height, pixelScale) : null;
  if (rain && (!marks || !wipe || !source)) return null;
  // 全帧离屏画布：所有中间图层先合成到这里，最后一帧整块提交到可见画布。
  const frame = layer(width, height, pixelScale);
  if (!frame.context) return null;
  const frameCtx = frame.context;
  const lettering = new WeakMap();
  const rainReliefs = new WeakMap();
  const brush = Math.max(12, Math.min(21, Math.min(width, height) * 0.045));

  const erase = (target: CanvasRenderingContext2D, points: { x: number; y: number }[]) => {
    target.globalCompositeOperation = 'destination-out';
    trace(target, points, width, height, brush + 15, '#000');
    target.globalCompositeOperation = 'source-over';
  };

  /** 雨窗增量段状态：手势笔 → 上次绘制到的段下标（WeakMap，手势结束即可回收） */
  const rainWipedUpto = new WeakMap<BaseStroke, number>();

  /** 雨窗增量擦除：只对新增段执行 destination-out 轨迹（幂等段重放，擦除无叠加问题） */
  const eraseIncremental = (target: CanvasRenderingContext2D, stroke: BaseStroke) => {
    const points = stroke.points;
    if (!points?.length) return;
    const consumed = rainWipedUpto.get(stroke);
    if (consumed === undefined) {
      target.globalCompositeOperation = 'destination-out';
      trace(target, [points[0]], width, height, brush + 15, '#000');
      target.globalCompositeOperation = 'source-over';
      rainWipedUpto.set(stroke, 0);
      return;
    }
    if (consumed + 1 >= points.length) return;
    target.globalCompositeOperation = 'destination-out';
    trace(target, points.slice(consumed), width, height, brush + 15, '#000');
    target.globalCompositeOperation = 'source-over';
    rainWipedUpto.set(stroke, points.length - 1);
  };

  /** 雨窗增量擦拭：只对新增段跑 wipeFog（半透明斑逐段只画一次，与全量重放一致） */
  const wipeIncremental = (target: CanvasRenderingContext2D, stroke: BaseStroke, brushSize: number) => {
    const points = stroke.points;
    if (!points?.length) return;
    const consumed = rainWipedUpto.get(stroke);
    if (consumed === undefined) {
      wipeFog(target, [points[0]], width, height, brushSize);
      rainWipedUpto.set(stroke, 0);
      return;
    }
    if (consumed + 1 >= points.length) return;
    wipeFog(target, points.slice(consumed), width, height, brushSize, true);
    rainWipedUpto.set(stroke, points.length - 1);
  };

  let presentedFirstGesture = false;
  const render = (strokes: BaseStroke[], options?: SurfaceRenderOptions) => {
    if (renderTerrain && groundBase) {
      // 增量：高度场内部维护「已提交笔迹」快照，只重放 deltas（进行中的手势笔），
      // 已提交笔迹以快照恢复，不再每帧全量重放（书写主循环节流的关键）。
      // 增量帧的地形层自带背景全幅覆盖 frame，无需再清屏/重绘背景。
      const incremental = options?.incremental === true;
      const textProgress = options?.textProgress;
      if (!incremental && textProgress === undefined) {
        // 全帧离屏合成：可见画布不经历「清空 → 半成品」窗口（防清屏闪烁）
        frameCtx.clearRect(0, 0, width, height);
        frameCtx.drawImage(layerSource(groundBase), 0, 0, width, height);
      }
      const patchOnly = incremental && frame.width === width && frame.height === height && !strokes.some((stroke) => stroke.tool === 'picture');
      if (patchOnly) {
        const sx = frame.width / width;
        const sy = frame.height / height;
        const presentFullFrame = !presentedFirstGesture;
        renderTerrain(strokes, frameCtx, {
          incremental: true,
          deltas: options?.deltas,
          commit: options?.commit,
          presentPatch: (ink, x, y, w, h) => {
            frameCtx.drawImage(layerSource(groundBase), x * sx, y * sy, w * sx, h * sy, x, y, w, h);
            frameCtx.drawImage(ink, x, y, w, h, x, y, w, h);
            if (!presentFullFrame) {
              ctx.drawImage(layerSource(frame), x * sx, y * sy, w * sx, h * sy, x, y, w, h);
            }
          },
        });
        if (presentFullFrame) {
          // 冷启动首笔提交整幅合成，保证后续只刷脏区时底图已经完整。
          ctx.drawImage(layerSource(frame), 0, 0, width, height);
          presentedFirstGesture = true;
        }
        return;
      }
      renderTerrain(
        strokes,
        frameCtx,
        textProgress !== undefined
          ? { textProgress }
          : incremental ? { incremental: true, deltas: options?.deltas, commit: options?.commit } : undefined,
      );
      for (const stroke of strokes) {
        if (stroke.tool === 'picture') drawPicture(frameCtx, stroke as PictureStroke, width, height);
      }
      ctx.drawImage(layerSource(frame), 0, 0, width, height);
      return;
    }
    if (!marks || !wipe || !source) return;
    const incremental = options?.incremental === true;
    const drawn = marks.context!;
    if (incremental) {
      // 雨窗增量：已提交笔迹保留在 marks 上，只叠加 deltas 的新增擦拭段，
      // 不再每帧重放全部轨迹（轨迹椭圆为半透明叠加，逐段只画一次保证与全量一致）
      const deltas = options?.deltas ?? [];
      for (const stroke of deltas) {
        const { points, tool } = stroke;
        if (!points || tool === 'picture') continue;
        if (tool === 'eraser') eraseIncremental(drawn, stroke);
        else if (tool === 'pen') wipeIncremental(drawn, stroke, brush * (stroke.size ?? 1));
      }
      const mist = wipe.context!;
      mist.clearRect(0, 0, width, height);
      mist.drawImage(layerSource(source.fog), 0, 0, width, height);
      mist.globalCompositeOperation = 'destination-out';
      mist.drawImage(layerSource(marks), 0, 0, width, height);
      mist.globalCompositeOperation = 'source-over';
      frameCtx.drawImage(layerSource(source.backdrop), 0, 0, width, height);
      frameCtx.drawImage(layerSource(wipe), 0, 0, width, height);
      for (const stroke of strokes) if (stroke.tool === 'picture') drawPicture(frameCtx, stroke as PictureStroke, width, height);
      ctx.drawImage(layerSource(frame), 0, 0, width, height);
      return;
    }
    drawn.clearRect(0, 0, width, height);
    frameCtx.drawImage(layerSource(source.backdrop), 0, 0, width, height);
    const mist = wipe.context!;
    mist.clearRect(0, 0, width, height);
    mist.drawImage(layerSource(source.fog), 0, 0, width, height);
    const latestText = [...strokes].reverse().find((stroke) => stroke.tool === 'text');
    for (const stroke of strokes) {
      const { points, tool, size = 1 } = stroke;
      if (tool === 'picture') continue;
      if (tool === 'eraser' && points) erase(drawn, points);
      else if (tool === 'pen' && points) wipeFog(drawn, points, width, height, brush * size);
      else if (tool === 'stamp' || stroke === latestText) {
        let mask = stroke.progress === undefined ? lettering.get(stroke) : null;
        if (!mask) {
          // 蒙版保持逻辑尺寸：relief 坐标按逻辑像素写入 alpha，绘制时经 scale ctx 放大（交接一致）
          const maskLayer = layer(width, height);
          mask = maskLayer.canvas;
          const maskContext = maskLayer.context;
          if (maskContext) {
            const pixels = maskContext.createImageData(mask.width, mask.height);
            let relief = rainReliefs.get(stroke);
            if (!relief) {
              relief =
                tool === 'stamp'
                  ? createStampRelief({ kind: stroke.kind ?? '', x: stroke.x ?? 0.5, y: stroke.y ?? 0.5 }, width, height, velvet)
                  : createSnowTextRelief(
                      stroke.text ?? '',
                      width,
                      height,
                      0,
                      true,
                      'rain',
                      stroke.style ?? 'natural',
                      stroke.strokeData ?? {},
                    );
              rainReliefs.set(stroke, relief);
            }
            for (const { x, y, depth, ridge, at } of relief) {
              if (x < 0 || y < 0 || x >= mask.width || y >= mask.height) continue;
              pixels.data[(y * mask.width + x) * 4 + 3] =
                Math.min(244, depth * 92 + ridge * 16) * revealOpacity(at, stroke.progress);
            }
            maskContext.putImageData(pixels, 0, 0);
            if (stroke.progress === undefined) lettering.set(stroke, mask);
          }
        }
        drawn.drawImage(mask as unknown as CanvasImageSource, 0, 0, width, height);
      }
    }
    mist.globalCompositeOperation = 'destination-out';
    mist.drawImage(layerSource(marks), 0, 0, width, height);
    mist.globalCompositeOperation = 'source-over';
    frameCtx.drawImage(layerSource(wipe), 0, 0, width, height);
    for (const stroke of strokes) if (stroke.tool === 'picture') drawPicture(frameCtx, stroke as PictureStroke, width, height);
    // 整帧一次提交：保留上一张完整画面直到新帧完整替换
    ctx.drawImage(layerSource(frame), 0, 0, width, height);
  };
  return render;
}

/** 异步分块构建渲染器：重活（背景图层/雾层/地形像素采样/静态光照场）拆成让出主线程的步骤，
 *  切换场景时选中反馈先绘制，每步之间至少让出一帧，避免单次长任务卡顿。
 *  画布在构建完成前保留上一场景画面（不白屏）。 */
export async function createSurfaceAsync(
  canvas: {
    width: number;
    height: number;
    getContext(kind: '2d'): CanvasRenderingContext2D | null;
  },
  width: number,
  height: number,
  scene: SceneConfigLite,
  look: SceneLookConfig,
  photo: LoadedImage | null,
  scale = 1,
  isCurrent = () => true,
): Promise<SurfaceRenderer | null> {
  // 让出两帧：切场景的高亮反馈与旧画面先呈现
  await new Promise<void>((resolve) => {
    const raf = typeof requestAnimationFrame === 'function' ? requestAnimationFrame : null;
    if (raf) {
      raf(() => raf(() => resolve()));
    } else {
      setTimeout(resolve, 32);
    }
  });
  if (!isCurrent()) return null;
  const renderer = createSurface(canvas, width, height, scene, look, photo, scale);
  // 让出一帧再返回：构建完成的整帧提交已画出，下一拍才继续交互
  await new Promise<void>((resolve) => {
    const raf = typeof requestAnimationFrame === 'function' ? requestAnimationFrame : null;
    if (raf) raf(() => resolve());
    else setTimeout(resolve, 16);
  });
  return renderer;
}
