import { Injectable } from '@nestjs/common';
import type { CardData } from './card-data.types';
import { SCENES, SCENE_PHOTO_URLS } from '../writing/scenes.config';

/** 端内绘制的应景素材清单（与素材形状表保持一致的 ID 集合） */
const MATERIALS = [
  {
    id: 'snow',
    name: '雪地素材',
    items: [
      { id: 'heart', name: '爱心' },
      { id: 'flake', name: '雪花' },
      { id: 'snowman', name: '雪人' },
      { id: 'bear', name: '小熊' },
      { id: 'rabbit', name: '兔兔' },
      { id: 'cat', name: '猫猫' },
      { id: 'paw', name: '爪印' },
      { id: 'steps', name: '脚印' },
      { id: 'spark', name: '闪闪' },
      { id: 'star', name: '星星' },
      { id: 'letter', name: '信封' },
      { id: 'bow', name: '蝴蝶结' },
    ],
  },
  {
    id: 'sand',
    name: '沙滩素材',
    items: [
      { id: 'crab', name: '螃蟹' },
      { id: 'shell', name: '贝壳' },
      { id: 'starfish', name: '海星' },
      { id: 'wave', name: '浪花' },
      { id: 'sail', name: '帆船' },
      { id: 'heart', name: '爱心' },
      { id: 'flower', name: '小花' },
      { id: 'spark', name: '闪闪' },
      { id: 'letter', name: '信封' },
    ],
  },
  {
    id: 'rain',
    name: '雨天素材',
    items: [
      { id: 'umbrella', name: '雨伞' },
      { id: 'drops', name: '雨滴' },
      { id: 'mug', name: '热茶' },
      { id: 'moon', name: '弯月' },
      { id: 'window', name: '窗灯' },
      { id: 'cloud', name: '云朵' },
      { id: 'cat', name: '猫猫' },
      { id: 'heart', name: '爱心' },
      { id: 'letter', name: '信封' },
      { id: 'spark', name: '闪闪' },
    ],
  },
];

const DEMO_TEXTS: Record<string, string> = {
  snow: '今日好雪',
  sand: '今日看海',
  rain: '听雨',
};

const TEXT_LIMITS: Record<string, number> = {
  snow: 21,
  sand: 48,
  rain: 21,
};

const FONTS = [
  {
    id: 'natural',
    name: '自然手写',
    family: 'LetterHand',
    url: 'https://lf-aihub.douyinvod.com/obj/developer/card_7710439782626822927_ext/2e0325d2b291.ttf',
  },
  {
    id: 'soft',
    name: '圆润手写',
    family: 'SnowHand',
    url: 'https://lf-aihub.douyinvod.com/obj/developer/card_7710439782626822927_ext/c1963337cfce.ttf',
  },
  {
    id: 'ink',
    name: '细笔行楷',
    family: 'SandHand',
    url: 'https://lf-aihub.douyinvod.com/obj/developer/card_7710439782626822927_ext/77b1a44953db.ttf',
  },
  {
    id: 'casual',
    name: '随性手记',
    family: 'LetterHand',
    url: 'https://lf-aihub.douyinvod.com/obj/developer/card_7710439782626822927_ext/2e0325d2b291.ttf',
  },
];

/**
 * 场景环境音与书写音效（在线音频，InnerAudioContext 播放；由下方 URL 注入）。
 * 音频工具尚未返回时先保持空串占位（buildCardData 在启动时读取该常量），
 * 生成后由 AUDIO_URLS 更新，服务重启即生效。
 */
const AUDIO_URLS = {
  snow: 'https://lf-aihub.douyinvod.com/obj/developer/card_7710439782626822927_ext/f5778d669aa4.mp3',
  sand: 'https://lf-aihub.douyinvod.com/obj/developer/card_7710439782626822927_ext/60bd3dcda799.mp3',
  rain: 'https://lf-aihub.douyinvod.com/obj/developer/card_7710439782626822927_ext/2de78a4336d8.mp3',
  write: 'https://lf-aihub.douyinvod.com/obj/developer/card_7710439782626822927_ext/914442229ece.mp3',
  writeByScene: {
    snow: 'https://lf-aihub.douyinvod.com/obj/developer/card_7710439782626822927_ext/9669c612f5c0.mp3',
    sand: 'https://lf-aihub.douyinvod.com/obj/developer/card_7710439782626822927_ext/7bcd896a39da.mp3',
    rain: 'https://lf-aihub.douyinvod.com/obj/developer/card_7710439782626822927_ext/528393601705.mp3',
  },
};

@Injectable()
export class CardDataService {
  /**
   * 组装 CardData payload。该接口必须保持轻量且耗时可界定。
   * 场景/背景/素材/字体/音频均为静态配置，无数据库读取。
   */
  buildCardData(_openId?: string, _delegateToken?: string): CardData {
    return {
      contractVersion: '1.0.0',
      displayMode: 'initial',
      views: {
        initial: {
          title: '把字写进风景里',
          subtitle: '雪地、沙滩、雨天车窗',
          hint: '点一下，看字被写进雪里',
          scenes: SCENES.map((scene) => ({
            id: scene.id,
            name: scene.name,
            hint: scene.hint,
            grain: scene.grain,
            demoText: DEMO_TEXTS[scene.id] ?? '你好',
            textLimit: TEXT_LIMITS[scene.id] ?? 21,
            looks: scene.looks.map((look) => ({
              ...look,
              url: SCENE_PHOTO_URLS[look.id] ?? '',
            })),
          })),
          fonts: FONTS,
          materials: MATERIALS,
          audio: { ...AUDIO_URLS },
        },
      },
      userState: {
        hasExpanded: false,
      },
      meta: {
        source: 'scenes-config',
      },
    };
  }

  buildDyCardResponse(openId?: string, delegateToken?: string): { success: boolean; data: string } {
    try {
      const payload = this.buildCardData(openId, delegateToken);
      return {
        success: true,
        data: JSON.stringify(payload),
      };
    } catch (error: unknown) {
      const message = error instanceof Error ? error.message : '获取卡片数据失败';
      console.error('[CardData] build failed:', error);
      return {
        success: false,
        data: JSON.stringify({ error: message }),
      };
    }
  }
}
