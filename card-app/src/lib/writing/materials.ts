/**
 * 素材形状定义（来自交接包 preview/materials.js 的 SVG path）。
 * 平台 Canvas 不支持 Path2D，SVG path 在绘制前解析为标准命令序列。
 * icon 为面板缩略图（转存 CDN 的 144×144 透明底线稿 PNG，与 path 同源）：
 * 预览逻辑层的模块包装把 Function/document 等标识符作为形参遮蔽全局，
 * 运行时离屏描线 → blob/dataURL 导出链路拿不到原生实现（实测 new Function 返回桩、
 * url=undefined），动态生成图标在预览端全部退化为空方框；改为静态 CDN URL 后，
 * 缩略图由 Image 组件直接加载，落章仍按 path 在画布描成压痕（不依赖该链路）。
 */

export interface MaterialDef {
  id: string;
  name: string;
  path: string;
  icon: string;
}

const ICON_BASE = 'https://lf-aihub.douyinpic.com/obj/developer/card_7710439782626822927_ext/imagex-q75';

const ICONS: Record<string, string> = {
  heart: '4c43d07bea3a.png',
  bear: 'f62be247977d.png',
  bow: '62bc4198edbd.png',
  cat: '9953ed9f2324.png',
  cloud: '727679939d75.png',
  crab: 'a920bed4dd7c.png',
  drops: '01b9a5634e50.png',
  flake: '69344b771702.png',
  flower: '94448352274a.png',
  letter: '04fb6cffccd2.png',
  moon: '6eac24d2392c.png',
  mug: '9b033e13c6b0.png',
  'my-picture': '609048ca2ba3.png',
  paw: 'a6456ab7794a.png',
  rabbit: '29bcbe43690b.png',
  sail: '7062880b6e26.png',
  shell: 'a65a82ca6e34.png',
  snowman: '0c65c8a7b16d.png',
  spark: '676d8fedb0ad.png',
  starfish: '52836f3358f7.png',
  star: '0e3732a92dd3.png',
  steps: '48ceafd32ecf.png',
  umbrella: '56757aa5d980.png',
  wave: '148aa4969606.png',
  window: '1a0a921e76e7.png',
};

export function materialIconUrl(id: string): string {
  const file = ICONS[id];
  return file ? `${ICON_BASE}/${file}` : '';
}

export const MATERIAL_DEFS: MaterialDef[] = [
  { id: 'heart', name: '爱心', path: 'M12 21S2 15 2 8c0-5 7-6 10-1 3-5 10-4 10 1 0 7-10 13-10 13Z', icon: materialIconUrl('heart') },
  { id: 'bow', name: '蝴蝶结', path: 'M10 12C2 15 0 8 4 7c2-1 5 1 6 3m4 2c8 3 10-4 6-5-2-1-5 1-6 3m-4 3-4 7m8-7 4 7M10 10h4v4h-4z', icon: materialIconUrl('bow') },
  { id: 'spark', name: '闪闪', path: 'M9 3 11 9 17 11 11 13 9 19 7 13 1 11 7 9zM19 1l1 3 3 1-3 1-1 3-1-3-3-1 3-1zM19 15v7m-3.5-3.5h7', icon: materialIconUrl('spark') },
  { id: 'star', name: '星星', path: 'M12 2l3 6 7 1-5 5 1 7-6-3-6 3 1-7-5-5 7-1z', icon: materialIconUrl('star') },
  { id: 'flake', name: '雪花', path: 'M12 2v20M3 7l18 10M3 17 21 7M9 4l3 3 3-3M9 20l3-3 3 3M4 11l4-1-1-4m13 7-4 1 1 4M4 13l4 1-1 4m13-7-4-1 1-4', icon: materialIconUrl('flake') },
  { id: 'flower', name: '小花', path: 'M12 9C6 1 18 1 12 9c10-3 11 7 2 5 6 8-7 9-4 0-9 3-10-7 2-5zm2 3a2 2 0 1 1-4 0 2 2 0 0 1 4 0', icon: materialIconUrl('flower') },
  { id: 'cloud', name: '云朵', path: 'M5 18a4 4 0 1 1 .5-8 6 6 0 0 1 11-1 4.5 4.5 0 1 1 2 9z', icon: materialIconUrl('cloud') },
  { id: 'snowman', name: '雪人', path: 'M16 7a4 4 0 1 1-8 0 4 4 0 0 1 8 0Zm2 10a6 6 0 1 1-12 0 6 6 0 0 1 12 0ZM10.5 6.5h.1m2.8 0h.1M12 14.5v.1m0 3v.1M7 14l-5-3m15 3 5-3', icon: materialIconUrl('snowman') },
  { id: 'bear', name: '小熊', path: 'M6 8a3 3 0 1 1 3-4m6 0a3 3 0 1 1 3 4M20 13a8 8 0 1 1-16 0 8 8 0 0 1 16 0ZM9 12h.1m5.9 0h.1M11 15h2l-1 1z', icon: materialIconUrl('bear') },
  { id: 'rabbit', name: '兔兔', path: 'M8 9C2-1 10-2 11 8h2c1-10 9-9 3 1 7 3 5 13-4 13S1 12 8 9Zm1 5h.1m5.9 0h.1M11 17h2l-1 1z', icon: materialIconUrl('rabbit') },
  { id: 'cat', name: '猫猫', path: 'M4 13 3 4l7 3h4l7-3-1 9c4 10-20 10-16 0zm4 0h.1m7.9 0h.1M11 16h2l-1 1zM2 15l5 1m10 0 5-1M2 19l5-1m10 0 5 1', icon: materialIconUrl('cat') },
  { id: 'paw', name: '爪印', path: 'M6 16c0-2 4-6 6-6s6 4 6 6c0 4-4 5-6 3-2 2-6 1-6-3ZM5 10a2 3 0 1 1 0-6 2 3 0 0 1 0 6Zm5-3a2 3 0 1 1 0-6 2 3 0 0 1 0 6Zm5 0a2 3 0 1 1 0-6 2 3 0 0 1 0 6Zm5 3a2 3 0 1 1 0-6 2 3 0 0 1 0 6Z', icon: materialIconUrl('paw') },
  { id: 'steps', name: '脚印', path: 'M5 9c-1-2 0-5 2-5s4 2 3 5l-2 2c-1 1-2 0-3-2zm0 5 3-1c2 5-4 6-3 1Zm10-2c-1-3 1-5 3-5s3 3 2 6l-2 2c-1 1-3-1-3-3zm1 6 3-1c2 5-4 6-3 1Z', icon: materialIconUrl('steps') },
  { id: 'letter', name: '信封', path: 'M3 5h18v14H3zM3 6l9 8 9-8M3 18l7-6m11 6-7-6', icon: materialIconUrl('letter') },
  { id: 'crab', name: '螃蟹', path: 'M6 13c0-5 12-5 12 0v3c0 4-12 4-12 0zm2-4V6m8 3V6M6 12 3 9 2 5l3 2 2-3 1 4m10 4 3-3 1-4-3 2-2-3-1 4M6 15l-4 1m4 1-3 4m15-6 4 1m-4 1 3 4', icon: materialIconUrl('crab') },
  { id: 'shell', name: '贝壳', path: 'M10 21 3 14C-1 8 6 4 8 6c1-5 7-5 8 0 4-2 9 4 5 8l-7 7zM12 19V5m2 14 4-10m-8 10L6 9', icon: materialIconUrl('shell') },
  { id: 'starfish', name: '海星', path: 'M12 2c2 0 2 5 4 6 2 1 6-1 7 1 1 2-4 4-5 6s2 6 0 7-4-3-6-4c-2 0-5 5-7 3s1-5 0-7-5-3-4-5 5 0 7-1 2-6 4-6zM12 12h.1m2 2h.1m-4 0h.1', icon: materialIconUrl('starfish') },
  { id: 'wave', name: '浪花', path: 'M2 16c5 1 6-8 12-10 4-2 8 1 8 4-6-2-6 5-2 6h2M2 20c2 0 3-2 5-2s3 2 5 2 3-2 5-2 3 2 5 2', icon: materialIconUrl('wave') },
  { id: 'sail', name: '帆船', path: 'M12 2v14H3zM14 5v11h6zM2 18h20l-4 4H6z', icon: materialIconUrl('sail') },
  { id: 'umbrella', name: '雨伞', path: 'M2 12a10 9 0 0 1 20 0c-3-3-7-3-10 0-3-3-7-3-10 0Zm10 0v7a2 2 0 0 0 4 0M12 3V1', icon: materialIconUrl('umbrella') },
  { id: 'drops', name: '雨滴', path: 'M12 2C9 6 5 11 5 15a7 7 0 0 0 14 0c0-4-4-9-7-13Zm-4 13c0 2 1 3 3 4', icon: materialIconUrl('drops') },
  { id: 'mug', name: '热茶', path: 'M4 10h13v6a5 5 0 0 1-5 5H9a5 5 0 0 1-5-5zm13 1h3a3 3 0 0 1 0 6h-3M8 7c-3-2 2-3 0-5m5 5c-3-2 2-3 0-5', icon: materialIconUrl('mug') },
  { id: 'moon', name: '弯月', path: 'M16 3a9 9 0 1 0 5 14A9 9 0 0 1 16 3zM20 3v5m-2.5-2.5h5', icon: materialIconUrl('moon') },
  { id: 'window', name: '窗灯', path: 'M4 21V4l8-2 8 2v17zM12 3v18M4 12h16M2 22h20', icon: materialIconUrl('window') },
];

const SCENE_MATERIALS: Record<string, string[]> = {
  snow: ['heart', 'flake', 'snowman', 'bear', 'rabbit', 'cat', 'paw', 'steps', 'spark', 'star', 'letter', 'bow'],
  sand: ['crab', 'shell', 'starfish', 'wave', 'sail', 'heart', 'flower', 'spark', 'letter'],
  rain: ['umbrella', 'drops', 'mug', 'moon', 'window', 'cloud', 'cat', 'heart', 'letter', 'spark'],
};

export function materialsForScene(scene: string): MaterialDef[] {
  const ids = SCENE_MATERIALS[scene];
  if (!ids) return [];
  return ids
    .map((id) => MATERIAL_DEFS.find((item) => item.id === id))
    .filter((item): item is MaterialDef => Boolean(item));
}

export function materialById(kind: string): MaterialDef | undefined {
  return MATERIAL_DEFS.find((item) => item.id === kind);
}
