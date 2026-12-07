/**
 * 写在风景里 · 场景与背景配置。
 * 16 款背景为线上资源（README.md 中的背景 ID → 线上 URL 映射）。
 * 与 handoff 包内 server/src/writing.controller.ts 的场景清单保持一致。
 */

export interface SceneLook {
  id: string;
  name: string;
  /** 前景可写区起点（相对高度 0~1）；无雪线约束的场景省略 */
  snowLine?: number;
  /** 光照方向：1 = 右侧受光，-1 = 左侧受光 */
  sunSide?: number;
}

export interface SceneConfig {
  id: string;
  name: string;
  hint: string;
  grain: number;
  looks: SceneLook[];
}

/** 背景图线上资源映射（背景 ID → CDN URL） */
export const SCENE_PHOTO_URLS: Record<string, string> = {
  'snow-velvet': 'https://lf-aihub.douyinpic.com/obj/developer/card_7710439782626822927_ext/121fb1b280e2.jpg',
  'snow-wallpaper': 'https://lf-aihub.douyinpic.com/obj/developer/card_7710439782626822927_ext/f311d42d21a0.jpg',
  'snow-moon': 'https://lf-aihub.douyinpic.com/obj/developer/card_7710439782626822927_ext/6c0ab9d21bd9.jpg',
  'snow-yard': 'https://lf-aihub.douyinpic.com/obj/developer/card_7710439782626822927_ext/8bcf3f82e800.jpg',
  'snow-hill': 'https://lf-aihub.douyinpic.com/obj/developer/card_7710439782626822927_ext/74da215d370c.jpg',
  'snow-morning': 'https://lf-aihub.douyinpic.com/obj/developer/card_7710439782626822927_ext/7c2d321ff4df.jpg',
  'sand-wallpaper': 'https://lf-aihub.douyinpic.com/obj/developer/card_7710439782626822927_ext/0f11a9a3bcf6.jpg',
  'sand-pink': 'https://lf-aihub.douyinpic.com/obj/developer/card_7710439782626822927_ext/64ab158b30b1.jpg',
  'sand-fire': 'https://lf-aihub.douyinpic.com/obj/developer/card_7710439782626822927_ext/5e7f82c31da1.jpg',
  'sand-sunset-front': 'https://lf-aihub.douyinpic.com/obj/developer/card_7710439782626822927_ext/dbb507f8749a.jpg',
  'sand-gold-tide': 'https://lf-aihub.douyinpic.com/obj/developer/card_7710439782626822927_ext/d55e37f06e88.jpg',
  'sand-rose': 'https://lf-aihub.douyinpic.com/obj/developer/card_7710439782626822927_ext/07d116158ca1.jpg',
  'rain-wallpaper': 'https://lf-aihub.douyinpic.com/obj/developer/card_7710439782626822927_ext/28b10e45c5be.jpg',
  'rain-neon': 'https://lf-aihub.douyinpic.com/obj/developer/card_7710439782626822927_ext/745246092cce.jpg',
  'rain-amber': 'https://lf-aihub.douyinpic.com/obj/developer/card_7710439782626822927_ext/375c2b9d1b1a.jpg',
};

export const SCENES: SceneConfig[] = [
  {
    id: 'snow',
    name: '雪地',
    hint: '在松软的雪上写几个字',
    grain: 1729,
    looks: [
      { id: 'snow-velvet', name: '绒雪' },
      { id: 'snow-wallpaper', name: '雪林' },
      { id: 'snow-moon', name: '暮雪木屋' },
      { id: 'snow-yard', name: '晴日庭院', snowLine: 0.25, sunSide: 1 },
      { id: 'snow-hill', name: '落日雪坡', snowLine: 0.29, sunSide: 1 },
      { id: 'snow-morning', name: '树影雪地', snowLine: 0.23, sunSide: -1 },
    ],
  },
  {
    id: 'sand',
    name: '沙滩',
    hint: '在潮湿的沙上划一道痕',
    grain: 3083,
    looks: [
      { id: 'sand-wallpaper', name: '金沙' },
      { id: 'sand-pink', name: '粉贝晨潮' },
      { id: 'sand-fire', name: '傍晚烟火', snowLine: 0.44, sunSide: 1 },
      { id: 'sand-sunset-front', name: '海边日落', snowLine: 0.42, sunSide: 1 },
      { id: 'sand-gold-tide', name: '金色落潮', snowLine: 0.5, sunSide: 1 },
      { id: 'sand-rose', name: '晴日玫瑰', snowLine: 0.36, sunSide: 1 },
    ],
  },
  {
    id: 'rain',
    name: '雨天车窗',
    hint: '擦开车窗水雾，画只小猫',
    grain: 9151,
    looks: [
      { id: 'rain-wallpaper', name: '雨夜街灯' },
      { id: 'rain-neon', name: '霓虹小巷' },
      { id: 'rain-amber', name: '雨中咖啡馆' },
    ],
  },
];
