import { createCardLayer, type CardInkSample, type LayerSource } from './card-terrain';

type Point = readonly [number, number];
type Motif = 'cake' | 'heart' | 'spark' | 'ribbon';
type Drawing = Motif | 'gift' | 'balloon' | 'envelope' | 'lantern' | 'flower' | 'wave';
type SceneId = 'snow' | 'sand' | 'rain';

const presets = [
  { scene: 'snow', occasion: '生日祝福', text: '生日快乐呀', motif: 'cake' },
  { scene: 'sand', occasion: '情侣表白', text: '想和你看海', motif: 'heart' },
  { scene: 'rain', occasion: '新年寄语', text: '新年皆如愿', motif: 'spark' },
  { scene: 'snow', occasion: '纪念日', text: '又一年有你', motif: 'ribbon' },
  { scene: 'sand', occasion: '生日祝福', text: '今天你最大', motif: 'cake' },
  { scene: 'rain', occasion: '情侣表白', text: '想和你听雨', motif: 'heart' },
  { scene: 'snow', occasion: '新年寄语', text: '新年常欢喜', motif: 'spark' },
  { scene: 'sand', occasion: '纪念日', text: '年年一起看海', motif: 'ribbon' },
  { scene: 'rain', occasion: '生日祝福', text: '生日要开心', motif: 'cake' },
  { scene: 'snow', occasion: '情侣表白', text: '等你一起看雪', motif: 'heart' },
  { scene: 'sand', occasion: '新年寄语', text: '新年有好事', motif: 'spark' },
  { scene: 'rain', occasion: '纪念日', text: '那天也是雨天', motif: 'ribbon' },
] as const satisfies readonly { scene: SceneId; occasion: string; text: string; motif: Motif }[];

const wishes: Record<Motif, string> = {
  cake: '愿你天天开心', heart: '把浪漫留给你', spark: '岁岁平安', ribbon: '把今天记下来',
};

export const reels = presets.map((preset) => ({
  ...preset, caption: preset.text, text: preset.text + '\n' + wishes[preset.motif],
}));

type Placement = readonly [Drawing, number, number, number];
const compositions: Record<Motif, readonly Placement[]> = {
  cake: [['cake', 0.5, 0.565, 1.18], ['balloon', 0.29, 0.54, 0.73], ['gift', 0.71, 0.59, 0.68], ['spark', 0.79, 0.51, 0.37], ['spark', 0.21, 0.60, 0.32]],
  heart: [['envelope', 0.49, 0.565, 1.04], ['heart', 0.66, 0.53, 0.76], ['heart', 0.30, 0.55, 0.52], ['wave', 0.71, 0.61, 0.56], ['spark', 0.23, 0.62, 0.35]],
  spark: [['lantern', 0.5, 0.56, 1.14], ['spark', 0.30, 0.55, 0.67], ['spark', 0.70, 0.53, 0.70], ['spark', 0.77, 0.61, 0.37]],
  ribbon: [['ribbon', 0.50, 0.565, 1.11], ['flower', 0.31, 0.57, 0.80], ['flower', 0.69, 0.57, 0.72], ['heart', 0.77, 0.53, 0.37]],
};

type Line = readonly Point[];
const paths: Record<Drawing, readonly Line[]> = {
  cake: [
    [[3,22],[3,14],[21,14],[21,22],[3,22]], [[2,22],[22,22]],
    [[3,17],[6,18],[9,16],[12,18],[15,16],[18,18],[21,17]],
    [[7,14],[7,9]], [[12,14],[12,8]], [[17,14],[17,9]],
    [[7,7],[6,5],[7,3],[8,5],[7,7]], [[12,6],[11,4],[12,2],[13,4],[12,6]], [[17,7],[16,5],[17,3],[18,5],[17,7]],
  ],
  heart: [[[12,22],[4,15],[2,11],[2,7],[4,4],[7,3],[10,4],[12,7],[14,4],[17,3],[20,4],[22,7],[22,11],[20,15],[12,22]]],
  spark: [
    [[10,2],[11.7,8.3],[18,10],[11.7,11.7],[10,18],[8.3,11.7],[2,10],[8.3,8.3],[10,2]],
    [[19,13],[20,16],[23,17],[20,18],[19,21],[18,18],[15,17],[18,16],[19,13]],
  ],
  ribbon: [
    [[10,10],[6,7],[3,7],[2,9],[3,12],[6,13],[10,12]], [[14,10],[18,7],[21,7],[22,9],[21,12],[18,13],[14,12]],
    [[10,10],[14,10],[14,13],[10,13],[10,10]], [[11,13],[8,17],[5,20]], [[13,13],[16,17],[19,20]],
  ],
  gift: [[[3,11],[21,11],[21,21],[3,21],[3,11]], [[2,8],[22,8],[22,12],[2,12],[2,8]], [[12,8],[12,21]], [[12,8],[7,7],[5,5],[6,3],[9,4],[12,8],[15,4],[18,3],[19,5],[17,7],[12,8]]],
  balloon: [[[11,15],[5,12],[3,7],[4,4],[8,3],[11,6],[14,3],[18,3],[21,6],[21,9],[18,12],[11,15]], [[11,15],[9,18],[13,19],[12,22]]],
  envelope: [[[2,5],[22,5],[22,19],[2,19],[2,5]], [[2,5],[12,13],[22,5]], [[2,19],[9,12]], [[22,19],[15,12]]],
  lantern: [[[7,4],[17,4]], [[7,5],[4,8],[4,13],[8,17],[16,17],[20,13],[20,8],[17,5],[7,5]], [[9,5],[7,10],[9,17]], [[15,5],[17,10],[15,17]], [[8,18],[16,18]], [[12,18],[12,23]], [[10,20],[9,23]], [[14,20],[15,23]]],
  flower: [[[12,10],[9,6],[10,3],[13,3],[15,6],[12,10],[17,7],[21,9],[20,12],[15,13],[18,16],[17,19],[14,19],[11,15],[8,19],[5,18],[5,15],[9,12],[4,11],[3,8],[6,6],[12,10]], [[11,15],[11,23]]],
  wave: [[[2,13],[6,12],[10,8],[15,6],[20,7],[22,10],[18,9],[15,10],[13,14],[17,15],[22,14]], [[2,18],[6,17],[10,18],[14,17],[18,18],[22,17]]],

};

function drawMotif(
  layers: LayerSource, [motif, x, y, scale]: Placement, width: number, height: number, start: number,
): CardInkSample[] {
  const side = Math.round(Math.min(width * 0.19, height * 0.16, 51) * scale);
  if (side < 3) return [];
  const layer = createCardLayer(layers, side, side);
  if (!layer?.context) return [];
  const ctx = layer.context;
  ctx.scale(side / 24, side / 24);
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  ctx.lineWidth = 1.55;
  ctx.strokeStyle = '#000';
  for (const [first, ...line] of paths[motif]) {
    ctx.beginPath();
    ctx.moveTo(...first);
    for (const point of line) ctx.lineTo(...point);
    ctx.stroke();
  }

  const { data } = ctx.getImageData(0, 0, side, side);
  const left = Math.round(width * x - side / 2);
  const top = Math.round(height * y - side / 2);
  const alpha = (x: number, y: number) => data[(y * side + x) * 4 + 3] / 255;
  const result: CardInkSample[] = [];
  for (let y = 1; y < side - 1; y++) {
    for (let x = 1; x < side - 1; x++) {
      const value = alpha(x, y);
      const edge = Math.max(alpha(x - 1, y), alpha(x + 1, y), alpha(x, y - 1), alpha(x, y + 1));
      if (edge || value) result.push({
        x: left + x, y: top + y, depth: value * 2.9,
        ridge: edge * (1 - value) * 1.7, at: start + (x / side) * 4,
      });
    }
  }
  return result;
}

export function motifRelief(layers: LayerSource, motif: Motif, width: number, height: number, start: number) {
  return compositions[motif].flatMap((placement) => drawMotif(layers, placement, width, height, start));
}
