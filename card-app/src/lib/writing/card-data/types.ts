/**
 * CardData 类型定义（SSOT）。
 * 扩展业务时改本文件（视频列表项等也写在这里），并同步 server/src/card-data/card-data.types.ts 与 buildCardData() 返回值。
 * `@/services/card-data` 会 re-export 本文件全部类型；业务类型写在这里即可从服务层导入。
 */

/** 单款背景（线上资源，背景 ID → URL 映射由服务端下发） */
export interface SceneLook {
  id: string;
  name: string;
  url: string;
  snowLine?: number;
  sunSide?: number;
}

/** 写字场景（雪地/沙滩/雨天车窗） */
export interface ScenePayload {
  id: string;
  name: string;
  hint: string;
  /** 材质颗粒随机种子（稳定纹理） */
  grain: number;
  looks: SceneLook[];
  /** 卡面演示字（落地页首屏提示文案示例） */
  demoText: string;
  /** 落地页打字上限 */
  textLimit: number;
}

/** 手写字体（线上 TTF） */
export interface WritingFont {
  id: string;
  name: string;
  family: string;
  url: string;
}

/** 应景素材（Id → 名称；形状由端内绘制） */
export interface SceneMaterialItem {
  id: string;
  name: string;
}

export interface MaterialPayload {
  id: string;
  name: string;
  items: SceneMaterialItem[];
}

export interface InitialViewPayload {
  title: string;
  subtitle: string;
  hint: string;
  scenes: ScenePayload[];
  fonts: WritingFont[];
  materials: MaterialPayload[];
  audio: {
    snow: string;
    sand: string;
    rain: string;
    write: string;
    writeByScene?: Partial<Record<'snow' | 'sand' | 'rain', string>>;
  };
}

/** 卡面与落地页共用 views；多交互态按需扩展 */
export interface CardDataViews {
  initial: InitialViewPayload;
}

export interface CardData {
  contractVersion: string;
  displayMode: string;
  views: CardDataViews;
  userState?: {
    hasExpanded?: boolean;
  };
  meta?: {
    source?: string;
  };
}

/** 平台 dy_card/data 外层响应壳（固定） */
export interface DyCardApiResponse {
  success: boolean;
  data: string;
}
