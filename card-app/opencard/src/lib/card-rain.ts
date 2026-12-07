import { createCardLayer, type CardInkSample, type LayerSource } from './card-terrain';
import { drawBackdropCover } from './card-writing';

interface RainPhoto {
  source: CanvasImageSource;
  width: number;
  height: number;
}

export type RainGlass = (
  ctx: CanvasRenderingContext2D, progress: number, samples: CardInkSample[], steps: number,
) => void;

export function createRainGlass(
  layers: LayerSource,
  width: number,
  height: number,
  photo?: RainPhoto,
): RainGlass {
  const fog = createCardLayer(layers, width, height);
  const frame = createCardLayer(layers, width, height);
  const mask = createCardLayer(layers, width, height);
  const haze = fog?.context;
  const glass = frame?.context;
  if (!fog || !frame || !haze || !glass || !mask?.context) {
    return (ctx) => {
      ctx.fillStyle = 'rgba(170, 189, 211, 0.58)';
      ctx.fillRect(0, 0, width, height);
    };
  }

  const low = createCardLayer(layers, width * 0.105, height * 0.105);
  if (photo && low?.context) {
    drawBackdropCover(low.context, photo.source, photo.width, photo.height, low.width, low.height);
    haze.drawImage(low.canvas as CanvasImageSource, 0, 0, width, height);
  }
  const tint = haze.createLinearGradient(0, 0, width, height);
  tint.addColorStop(0, 'rgba(178, 199, 220, 0.53)');
  tint.addColorStop(0.55, 'rgba(188, 203, 221, 0.68)');
  tint.addColorStop(1, 'rgba(154, 175, 200, 0.63)');
  haze.fillStyle = tint;
  haze.fillRect(0, 0, width, height);

  let seed = 9151;
  const random = () => ((seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) / 4294967296);
  for (let i = 0; i < 135; i++) {
    const x = random() * width;
    const y = random() * height;
    const radius = 0.6 + random() ** 4 * 2.8;
    if (i % 12 === 0) {
      const trail = haze.createLinearGradient(x, y - 20, x, y);
      trail.addColorStop(0, 'rgba(222, 238, 249, 0)');
      trail.addColorStop(1, 'rgba(222, 238, 249, 0.48)');
      haze.fillStyle = trail;
      haze.fillRect(x - 0.45, y - 20, 0.9, 20);
    }
    haze.beginPath();
    haze.arc(x, y, radius, 0, Math.PI * 2);
    haze.fillStyle = 'rgba(34, 56, 81, 0.34)';
    haze.fill();
    haze.beginPath();
    haze.arc(x - radius * 0.24, y + radius * 0.28, Math.max(0.3, radius * 0.49), 0, Math.PI * 2);
    haze.fillStyle = 'rgba(236, 247, 254, 0.63)';
    haze.fill();
  }

  const maskContext = mask.context;
  const pixels = maskContext.createImageData(mask.width, mask.height);
  return (ctx, progress, samples, steps) => {
    if (progress <= 0 || !samples.length) {
      ctx.drawImage(fog.canvas as CanvasImageSource, 0, 0, width, height);
      return;
    }
    pixels.data.fill(0);
    for (const { x, y, depth, ridge, at } of samples) {
      if (x < 0 || y < 0 || x >= mask.width || y >= mask.height) continue;
      const visible = Math.min(1, Math.max(0, (progress * (steps + 0.2) - at) * 2));
      const offset = (y * mask.width + x) * 4 + 3;
      pixels.data[offset] = Math.max(pixels.data[offset], Math.min(255, depth * 109 + ridge * 25) * visible);
    }
    maskContext.putImageData(pixels, 0, 0);
    glass.clearRect(0, 0, width, height);
    glass.drawImage(fog.canvas as CanvasImageSource, 0, 0, width, height);
    glass.globalCompositeOperation = 'destination-out';
    glass.drawImage(mask.canvas as CanvasImageSource, 0, 0, width, height);
    glass.globalCompositeOperation = 'source-over';
    ctx.drawImage(frame.canvas as CanvasImageSource, 0, 0, width, height);
  };
}
