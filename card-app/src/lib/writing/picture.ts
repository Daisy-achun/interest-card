/**
 * 本地图片/贴纸绘制（来自交接包 preview/materials.js 的 drawPicture）。
 * 素材是 SVG path 需转成位图；本地图片是离屏画布承载的图像源。
 */
import { materialById } from './materials';
import { parseSvgPath, strokeSvgPath } from './svg-path';
import { createLayerCanvas } from './offscreen';
import type { LoadedImage } from './surfaces';

export interface PictureStroke {
  tool: 'picture';
  x: number;
  y: number;
  image?: LoadedImage;
  kind?: string;
}

export function drawPicture(
  ctx: CanvasRenderingContext2D,
  stroke: PictureStroke,
  width: number,
  height: number,
): void {
  const max = Math.min(width * 0.35, height * 0.22);
  if (stroke.image) {
    const aspect = stroke.image.width / stroke.image.height;
    const w = max * Math.min(aspect, 1);
    const h = max / Math.max(aspect, 1);
    ctx.drawImage(stroke.image.source, stroke.x * width - w / 2, stroke.y * height - h / 2, w, h);
    return;
  }
  if (stroke.kind) {
    const item = materialById(stroke.kind);
    if (!item) return;
    const size = Math.round(Math.min(width * 0.18, height * 0.125, 72));
    const stampLayer = createLayerCanvas(size + 10, size + 10);
    if (!stampLayer || !stampLayer.context) return;
    const stampCtx = stampLayer.context;
    stampCtx.translate(5, 5);
    const scale = size / 24;
    stampCtx.lineCap = 'round';
    stampCtx.lineJoin = 'round';
    stampCtx.lineWidth = 1.8 * scale;
    stampCtx.strokeStyle = '#ffffff';
    stampCtx.shadowColor = 'rgba(0,0,0,.35)';
    stampCtx.shadowBlur = 4;
    stampCtx.shadowOffsetY = 1;
    strokeSvgPath(stampCtx, parseSvgPath(item.path), scale);
    ctx.drawImage(
      stampLayer.canvas as unknown as CanvasImageSource,
      stroke.x * width - stampLayer.width / 2,
      stroke.y * height - stampLayer.height / 2,
    );
  }
}
