import { SCENES, SCENE_PHOTO_URLS } from '../../../server/src/writing/scenes.config';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import Taro, { useDidHide, useDidShow, useLoad, useReady, useShareAppMessage } from '@tarojs/taro';
import { Canvas, Image, ScrollView, Text, View } from '@tarojs/components';
import { Button } from '@open-dy/vibecoding-sdk-taro/ui/button';
import { Textarea as UiTextarea } from '@open-dy/vibecoding-sdk-taro/ui/textarea';
import { FineTwig, type FineTwigHandle, type TwigPoint } from '@/components/fine-twig';
import { CustomNavSpace } from '@/components/custom-nav-space';
import { Network } from '@/network';
import type { CardData, ScenePayload, WritingFont } from '@/lib/writing/card-data/types';
import { parseCardDataResponse } from '@/lib/writing/card-data/response';
import { createSurface, createSurfaceAsync, type LoadedImage, type SceneConfigLite, type SceneLookConfig, type SurfaceRenderer } from '@/lib/writing/surfaces';
import { loadSavedPicture, loadScenePhoto } from '@/lib/writing/picture-loader';
import { createWritingSound, type WritingSound } from '@/lib/writing/sound';
import { createLayerCanvas, setLayerDocumentSource } from '@/lib/writing/offscreen';
import { strokeCount, type StrokeData } from '@/lib/writing/stroke-order';
import { tryRegisterFont, MAX_SNOW_TEXT, WRITING_FONTS } from '@/lib/writing/snow-text';
import { materialIconUrl, materialsForScene } from '@/lib/writing/materials';
import { parseSvgPath, strokeSvgPath } from '@/lib/writing/svg-path';
import { getPointerPoint } from '@/lib/writing/pointer';
import {
  createWorkPreview, deleteWork, getExportCanvas, persistWork, readWorks, saveWorkImage, sheetCanvasId,
  type GestureStroke, type SavedWork, type StampStroke, type TextStroke, type WorkDraft,
} from '@/lib/writing/works';
import {
  ensureImageUploadable,
  ensureTextsExportable,
  IMAGE_CHECK_PENDING_HINT,
  IMAGE_RISK_HINT,
  isLocallyBlockedText,
  SENSITIVE_INPUT_HINT,
  textsFromStrokes,
} from '@/lib/writing/content-safety';
import { FONT_SAMPLES } from '@/lib/writing/font-samples';
import './index.css';

type Tool = 'pen' | 'eraser';

interface PictureStroke {
  tool: 'picture';
  x: number;
  y: number;
  image: LoadedImage;
}

type WritingStroke = GestureStroke | TextStroke | StampStroke | PictureStroke;

const TIPS = [
  { id: 'fine', label: '细枝', size: 0.56 },
  { id: 'finger', label: '指尖', size: 1 },
  { id: 'wide', label: '宽笔', size: 1.48 },
];

/** 素材面板缩略图（CDN PNG，144×144 透明底线稿，与落章 path 同源）。
 *  实现说明：预览逻辑层的模块包装把 Function/document 等标识符作为形参遮蔽全局，
 *  离屏描线 → toDataURL/convertToBlob 导出链路拿不到原生实现（实测 url=undefined，
 *  重试全部抛错），动态生成图标在预览端退化为空方框；改为 CDN 静态引用后由
 *  Image 组件直接加载，端上/预览一致显示，落章压痕仍走画布 path 描线（不依赖该链路）。 */
function MaterialIcon({ src, fallbackKind }: { src: string; fallbackKind?: string }) {
  const [failed, setFailed] = useState(false);
  if (!src || failed) {
    return <View className="material-icon-fallback">{fallbackKind ? <Text className="material-icon-fallback-text">{fallbackKind}</Text> : null}</View>;
  }
  return (
    <Image
      className="material-icon"
      src={src}
      mode="aspectFit"
      onError={() => setFailed(true)}
    />
  );
}

/** 减少动态效果（prefers-reduced-motion）：端上无 matchMedia 时按平台设置推断；
 *  仅影响打字逐笔动画（直接呈现成品），书写与渲染不受影响。 */
function prefersReducedMotion(): boolean {
  try {
    const query =
      typeof window === 'object' && window
        ? (window as { matchMedia?: (q: string) => { matches: boolean } }).matchMedia
        : typeof matchMedia === 'function'
          ? matchMedia
          : null;
    return Boolean(query?.('(prefers-reduced-motion: reduce)').matches);
  } catch {
    return false;
  }
}

const SCENE_SHORT: Record<string, string> = { snow: '雪地', sand: '沙滩', rain: '雨天车窗' };
const TEXT_ACTION: Record<string, string> = { snow: '写到雪地上', sand: '写到沙滩上', rain: '写到车窗上' };
const TEXT_PLACEHOLDER: Record<string, string> = {
  snow: '比如：今日好雪',
  sand: '比如：今日看海',
  rain: '比如：听雨',
};
// The editor can open with the bundled public scene catalog while the server connects.
const localScenes: ScenePayload[] = SCENES.map((scene) => ({
  ...scene,
  demoText: '',
  textLimit: { snow: 21, sand: 48, rain: 21 }[scene.id] ?? 21,
  looks: scene.looks.map((look) => ({ ...look, url: SCENE_PHOTO_URLS[look.id] ?? '' })),
}));

const FACE_PREF_KEY = 'writing_face_pref';
const VALID_SCENES = new Set(['snow', 'sand', 'rain']);

export default function WritingPage() {
  const [cardData, setCardData] = useState<CardData | null>(null);
  const [paintedLook, setPaintedLook] = useState('');
  const [canvasFailed, setCanvasFailed] = useState(false);
  const [selected, setSelected] = useState('snow');
  const [lookPrefs, setLookPrefs] = useState<Record<string, string>>({});
  const [stack, setStack] = useState<Record<string, WritingStroke[]>>({});
  useLoad((query) => {
    const stamp = query?.stamp;
    if (stamp === 'heart' || stamp === 'paw' || stamp === 'flake') {
      setStack({ snow: [{ tool: 'stamp', kind: stamp, x: 0.5, y: 0.46 }] });
      setTextOpen(true);
    }
    const sceneFromQuery = typeof query?.scene === 'string' ? query.scene : '';
    const lookFromQuery = typeof query?.look === 'string' ? query.look : '';
    let sceneId = VALID_SCENES.has(sceneFromQuery) ? sceneFromQuery : '';
    let lookId = lookFromQuery;
    if (!sceneId) {
      try {
        const raw = Taro.getStorageSync(FACE_PREF_KEY);
        const pref = typeof raw === 'string' ? (JSON.parse(raw) as { sceneId?: string; lookId?: string }) : null;
        if (pref?.sceneId && VALID_SCENES.has(pref.sceneId)) sceneId = pref.sceneId;
        if (pref?.lookId) lookId = pref.lookId;
      } catch {
        // ignore broken pref
      }
    }
    if (sceneId) setSelected(sceneId);
    if (sceneId && lookId) setLookPrefs((prev) => ({ ...prev, [sceneId]: lookId }));
  });
  const [tool, setTool] = useState<Tool>('pen');
  const [tip, setTip] = useState('fine');
  const [tipsOpen, setTipsOpen] = useState(false);
  const [materialsOpen, setMaterialsOpen] = useState(false);
  /** 背景下拉面板展开态（DESIGN.md：单行前 3 + 「更多 ▾」展开完整背景面板） */
  const [looksOpen, setLooksOpen] = useState(false);
  const [pendingMaterial, setPendingMaterial] = useState<StampStroke | PictureStroke | null>(null);
  const [textOpen, setTextOpen] = useState(false);
  const [textDraft, setTextDraft] = useState('');
  const [textStyle, setTextStyle] = useState('natural');
  const [textBusy, setTextBusy] = useState(false);
  const [textError, setTextError] = useState('');
  const checkingText = useRef(false);
  const checkingPicture = useRef(false);
  const [pictureBusy, setPictureBusy] = useState(false);
  const [pictureHint, setPictureHint] = useState('');
  const [feedback, setFeedback] = useState('');
  const [writing, setWriting] = useState(false);
  const [saving, setSaving] = useState(false);
  const saveInProgress = useRef(false);
  const [workSheet, setWorkSheet] = useState<'history' | 'result' | null>(null);
  const [currentWork, setCurrentWork] = useState<SavedWork | null>(null);
  const [history, setHistory] = useState<SavedWork[]>([]);
  const [historyLoading, setHistoryLoading] = useState(false);
  const historyAction = useRef(false);
  const [historyBusy, setHistoryBusy] = useState(false);
  const [workMessage, setWorkMessage] = useState('');
  const [imageActionBusy, setImageActionBusy] = useState(false);
  const [workImages, setWorkImages] = useState<Record<string, string>>({});
  useEffect(() => {
    const works = workSheet === 'history' ? history : workSheet === 'result' && currentWork ? [currentWork] : [];
    const previews = works.map((work) => ({ id: work.id, ...createWorkPreview(work.image) }));
    setWorkImages(Object.fromEntries(previews.map((preview) => [preview.id, preview.src])));
    return () => previews.forEach((preview) => preview.dispose());
  }, [workSheet, history, currentWork]);
  const [soundOn, setSoundOn] = useState(false);
  const soundChosenRef = useRef(false);
  const [canvasTick, setCanvasTick] = useState(0);

  const canvasId = 'writing-canvas';
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const canvasRectRef = useRef({ left: 0, top: 0, width: 375, height: 600 });
  const canvasRetryRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const paintRef = useRef<SurfaceRenderer | null>(null);
  const committedRef = useRef<WritingStroke[]>([]);
  const gestureRef = useRef<GestureStroke | null>(null);
  const finishedGestureRef = useRef<GestureStroke | null>(null);
  const frameRef = useRef<number | null>(null);
  const textFrameRef = useRef<number | null>(null);
  const soundRef = useRef<WritingSound | null>(null);
  const sceneRef = useRef<SceneConfigLite | null>(null);
  const lookRef = useRef<SceneLookConfig | null>(null);
  const canvasWRef = useRef(375);
  const canvasHRef = useRef(600);
  // 渲染重建世代：切换场景/背景时递增，旧的异步重建结果（照片加载/图层构建）落地前核对，
  // 已过期则丢弃，避免快速切换时的串台闪烁（性能改造：切场景不卡死主线程，也不闪错画面）
  const rebuildGenRef = useRef(0);
  // 手写帧冻结：useDidHide 置位后，渲染入口（queuePaint / 触摸手势 / 逐笔动画）全部拒绝排帧；
  // useDidShow 解除。前台手势恢复不经过它，保持原实时书写行为。
  const frameFrozenRef = useRef(false);
  const twigActiveRef = useRef(false);
  const twigLayer = useRef<FineTwigHandle>(null);

  const initial = cardData?.views?.initial;
  const scenes: ScenePayload[] = useMemo(() => initial?.scenes ?? localScenes, [initial]);
  const scene = useMemo(() => scenes.find((item) => item.id === selected), [scenes, selected]);
  const look: SceneLookConfig | null = useMemo(() => {
    if (!scene) return null;
    return scene.looks.find((item) => item.id === lookPrefs[scene.id]) ?? scene.looks[0] ?? null;
  }, [scene, lookPrefs]);
  const strokes: WritingStroke[] = useMemo(() => stack[selected] ?? [], [stack, selected]);
  const normalizedText = useMemo(() => {
    return textDraft
      .trim()
      .split(/\r?\n/u)
      .map((line) => line.trim())
      .filter(Boolean)
      .join('\n');
  }, [textDraft]);
  const textLimit = scene?.textLimit ?? MAX_SNOW_TEXT;
  const textCount = useMemo(() => Array.from(normalizedText.replace(/\n/gu, '')).length, [normalizedText]);

  const load = useCallback(async () => {
    try {
      const res = await Network.request<CardData>({ url: '/api/dy_card/data', method: 'GET' });
      const parsed = parseCardDataResponse(res);
      if (!parsed?.views?.initial?.scenes?.length) {
        console.error('[writing] dy_card/data invalid', res);
        return;
      }
      setCardData(parsed);
      const fonts: WritingFont[] = parsed.views.initial.fonts ?? [];
      const seen = new Set<string>();
      fonts.forEach((font) => {
        if (seen.has(font.family)) return;
        seen.add(font.family);
        tryRegisterFont(font.family, font.url);
      });
    } catch (error) {
      console.error('[writing] load failed', error);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const moveTwig = useCallback((point: TwigPoint | null) => {
    twigLayer.current?.move(point ? { x: point.x * canvasWRef.current, y: point.y * canvasHRef.current } : null);
  }, []);

  const paintCurrentGesture = useCallback((incremental = false) => {
    const current = gestureRef.current;
    if (!current) {
      paintRef.current?.(committedRef.current);
      return;
    }
    paintRef.current?.([...committedRef.current, current], {
      incremental,
      deltas: incremental ? [current] : undefined,
    });
  }, []);

  const queuePaint = useCallback(() => {
    if (frameFrozenRef.current) return;
    if (frameRef.current !== null) return;
    const tick = () => {
      frameRef.current = null;
      if (frameFrozenRef.current) return;
      const current = gestureRef.current;
      if (!current) return;
      // 按压加深（交接 main.jsx queuePaint）：非雨窗 + 笔工具 + 单点按住时，
      // hold 随按住时长增长（≤720ms），渲染核心以 dwell 曲线持续加深压痕
      const pressing = sceneRef.current?.id !== 'rain' && current.tool === 'pen' && current.points.length === 1;
      if (pressing) current.hold = Math.max(0, Date.now() - current.points[0].time);
      paintCurrentGesture(true);
      // 按住未满 720ms 时继续排帧重绘（单点按压持续加深），其余由交互事件驱动
      if (pressing && (current.hold ?? 0) < 720) queuePaint();
    };
    const raf = typeof requestAnimationFrame === 'function' ? requestAnimationFrame : null;
    if (raf) {
      frameRef.current = raf(tick);
    } else {
      frameRef.current = setTimeout(tick, 16) as unknown as number;
    }
  }, [paintCurrentGesture]);

  const initCanvas = useCallback(
    (attempt: number) => {
      const sceneLite: SceneConfigLite | null = sceneRef.current;
      if (!sceneLite || !lookRef.current) return;
      const query = Taro.createSelectorQuery();
      query.select(`#${canvasId}`).fields({ node: true, size: true });
      query.select(`#${canvasId}`).boundingClientRect();
      query.exec((res: unknown[]) => {
        const canvasInfo = res[0] as { node?: HTMLCanvasElement; width?: number; height?: number } | undefined;
        const rect = res[1] as { left?: number; top?: number; width?: number; height?: number } | undefined;
        // 预览链路下 selectorQuery 的 node 可能是 Canvas 包装元素（无 getContext）；
        // 真实绘制目标是其内部 canvas。端上运行时 node 即 Canvas 节点本身。
        let canvas = canvasInfo?.node;
        if (canvas && typeof canvas.getContext !== 'function') {
          const host = canvas as unknown as { querySelector?: (selector: string) => HTMLCanvasElement | null };
          const inner = typeof host.querySelector === 'function' ? host.querySelector('canvas') : null;
          if (inner) canvas = inner;
        }
        if (!canvas || !canvasInfo?.width || !canvasInfo?.height) {
          // 预览链路兜底：selectorQuery 未返回 node 时按 id 直查真实 DOM。
          // 注意：预览沙箱的模块包装会把 globalThis 声明为函数形参（实测为 undefined），
          // 不能通过 globalThis.window 取 document；改用形参 window（浏览器真实 window）。
          const realDoc =
            typeof window === 'object' && window ? (window as { document?: Document }).document : null;
          const fallbackCanvas = realDoc
            ? (realDoc.querySelector(`#${canvasId} canvas`) as HTMLCanvasElement | null)
            : null;
          if (fallbackCanvas && canvasInfo?.width && canvasInfo?.height) {
            canvas = fallbackCanvas;
          } else if (attempt >= 8) {
            console.error('[writing] canvas init failed after retries');
            setCanvasFailed(true);
            setFeedback('画布初始化失败，请重试');
            return;
          } else {
            canvasRetryRef.current = setTimeout(() => initCanvas(attempt + 1), 150);
            return;
          }
        }
        const width = Math.round(canvasInfo.width);
        const height = Math.round(canvasInfo.height);
        // 先完成节点尺寸初始化，再由场景 effect 构建首帧。
        if (canvas.width !== width) canvas.width = width;
        if (canvas.height !== height) canvas.height = height;
        canvasRef.current = canvas;
        canvasWRef.current = width;
        canvasHRef.current = height;
        // 真实 canvas 节点就绪后，反查其 ownerDocument 注册给离屏图层：
        // 预览沙箱的模块形参遮蔽了 globalThis/document，静态探测拿不到真实 document。
        // TMA 宿主下 selectorQuery 的 node 是包装对象（无 ownerDocument/querySelector）；
        // 模块形参 window 即 TMA 的 taroWindowProvider（与真实 window 同树），
        // 其 document.querySelector 可直查内部真实 canvas，ownerDocument 为原生 HTMLDocument。
        let ownerDocument: Document | null =
          (canvas as { ownerDocument?: Document | null }).ownerDocument ?? null;
        if (!ownerDocument) {
          // 预览 TMA 链路：selectorQuery 返回的 node 是 TTA Canvas 包装（有 getContext 但
          // 无 ownerDocument），其内部 querySelector('canvas') 指向 iframe 内真实 canvas，
          // 后者 ownerDocument 为原生 HTMLDocument（探针实测 hostQueryInner/innerOwner 均真）。
          try {
            const host = canvas as unknown as {
              querySelector?: (selector: string) => HTMLCanvasElement | null;
            };
            const inner =
              typeof host.querySelector === 'function' ? host.querySelector('canvas') : null;
            ownerDocument = (inner as { ownerDocument?: Document | null } | null)?.ownerDocument ?? null;
          } catch {
            ownerDocument = null;
          }
        }
        if (!ownerDocument) {
          try {
            const frameWindow = typeof window === 'object' && window ? (window as unknown as { document?: { querySelector?: (selector: string) => HTMLCanvasElement | null } }) : null;
            const realCanvas =
              typeof frameWindow?.document?.querySelector === 'function'
                ? frameWindow.document.querySelector(`#${canvasId} canvas`)
                : null;
            ownerDocument = (realCanvas as { ownerDocument?: Document | null } | null)?.ownerDocument ?? null;
          } catch {
            ownerDocument = null;
          }
        }
        if (ownerDocument) {
          setLayerDocumentSource(ownerDocument);
        } else {
          console.warn('[writing] layer document unavailable: canvas host has no ownerDocument');
        }
        canvasRectRef.current = {
          left: rect?.left ?? 0,
          top: rect?.top ?? 0,
          width: rect?.width ?? canvasInfo.width,
          height: rect?.height ?? canvasInfo.height,
        };
        // 画布节点刚就绪时，场景重建 effect 可能已经跑过（彼时 canvas 尚未拿到）；
        // 通过 bump 状态触发一次场景重建，保证初始场景也能渲染
        setCanvasFailed(false);
        setCanvasTick((tick) => tick + 1);
        paintRef.current?.(committedRef.current);
      });
    },
    [],
  );

  // 场景/背景变化时重建渲染器（photo 异步到达后重建一次）
  useEffect(() => {
    if (!scene || !look) return;
    paintRef.current = null;
    const generation = ++rebuildGenRef.current;
    let disposed = false;
    const sceneLite: SceneConfigLite = {
      id: scene.id,
      name: scene.name,
      hint: scene.hint,
      grain: scene.grain,
      looks: scene.looks,
    };
    sceneRef.current = sceneLite;
    lookRef.current = look;
    const rebuild = async () => {
      const canvas = canvasRef.current;
      if (!canvas) return;
      let photo = await loadScenePhoto(look.url);
      if (!photo && !disposed && generation === rebuildGenRef.current) {
        photo = await loadScenePhoto(look.url);
      }
      if (disposed || generation !== rebuildGenRef.current) return;
      // 编辑预览使用逻辑像素，保持增量笔迹与底图在同一坐标系。
      const renderer = await createSurfaceAsync(
        canvas, canvasWRef.current, canvasHRef.current, sceneLite, look, photo, 1,
        () => !disposed && generation === rebuildGenRef.current,
      );
      if (disposed || generation !== rebuildGenRef.current) return;
      paintRef.current = renderer;
      paintCurrentGesture();
      if (renderer) setPaintedLook(look.id);
    };
    void rebuild();
    return () => {
      disposed = true;
    };
    // canvasTick：画布节点就绪后触发一次重建（时序兜底），其余依赖不变不重建
  }, [scene, look, canvasTick, paintCurrentGesture]);

  // 画布初始化：场景 ready 且 Canvas 挂载后执行
  useEffect(() => {
    initCanvas(0);
    return () => {
      if (canvasRetryRef.current) clearTimeout(canvasRetryRef.current);
    };
  }, [initCanvas]);

  // 先完成正在看的画面，再准备另外两个场景的默认背景。
  useEffect(() => {
    if (!look || paintedLook !== look.id) return;
    let cancelled = false;
    const timer = setTimeout(async () => {
      for (const item of scenes) {
        if (cancelled) break;
        const url = item.looks[0]?.url;
        if (url && url !== look.url) await loadScenePhoto(url);
      }
    }, 450);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [look, paintedLook, scenes]);

  useEffect(() => {
    committedRef.current = strokes;
    if (!paintRef.current || gestureRef.current) return;
    const finished = finishedGestureRef.current;
    finishedGestureRef.current = null;
    if (selected !== 'rain' && finished && strokes[strokes.length - 1] === finished) {
      paintRef.current(strokes, { incremental: true, deltas: [finished], commit: true });
    } else {
      paintRef.current(strokes);
    }
  }, [selected, strokes]);

  // 声音
  useEffect(() => {
    if (!initial?.audio) return;
    if (!soundRef.current) {
      soundRef.current = createWritingSound(initial.audio);
    }
    return () => {
      soundRef.current?.dispose();
      soundRef.current = null;
    };
  }, [initial?.audio]);

  useEffect(() => {
    soundRef.current?.scene(selected);
  }, [selected, soundOn]);

  // 手写期间冻结：后台或切页停止渲染链与声音，回到前台重绘当前状态并按开关恢复场景音。
  // 全页仅此一组 useDidHide/useDidShow，声音与冻结统一处理，避免重复注册。
  useDidHide(() => {
    frameFrozenRef.current = true;
    moveTwig(null);
    soundRef.current?.stop();
  });

  useDidShow(() => {
    const wasFrozen = frameFrozenRef.current;
    frameFrozenRef.current = false;
    if (wasFrozen) {
      const points = gestureRef.current?.points;
      if (twigActiveRef.current && points?.length) moveTwig(points[points.length - 1]);
      paintCurrentGesture();
    }
    if (soundOn) {
      soundRef.current?.scene(selected);
    }
  });

  const toggleSound = useCallback(() => {
    soundChosenRef.current = true;
    if (soundOn) {
      setSoundOn(false);
      soundRef.current?.enable(false);
    } else {
      setSoundOn(true);
      soundRef.current?.enable(true);
    }
  }, [soundOn]);

  const playScrape = useCallback(() => {
    // 声音内核自守卫（未启用/静音时静默）：首笔自动开声后本帧即可响应书写音
    soundRef.current?.rub();
  }, []);

  const update = useCallback(
    (next: WritingStroke[]) => {
      setStack((previous) => ({ ...previous, [selected]: next }));
      setFeedback('');
    },
    [selected],
  );

  const toCanvasPoint = useCallback(
    (event: unknown): { x: number; y: number; time: number; pressure?: number } | null => {
      const point = getPointerPoint(event);
      if (!point) return null;
      const rect = canvasRectRef.current;
      const x = Math.max(0, Math.min(1, (point.clientX - rect.left) / rect.width));
      const y = Math.max(0, Math.min(1, (point.clientY - rect.top) / rect.height));
      // 指针压力：触控/手写笔可用时参与深浅计算（terrain sculpt 的 force）；
      // 缺省时由渲染核心按 0.45 兜底，与浏览器原型一致。
      return { x, y, time: Date.now(), pressure: point.force };
    },
    [],
  );

  const handleTouchStart = useCallback(
    (event: unknown) => {
      if (frameFrozenRef.current || writing || gestureRef.current) return;
      if (!paintRef.current) return;
      // 首次落笔自动开启声音（交接 start()：未静音即 enableSound），之后可随时静音
      if (!soundChosenRef.current) {
        soundChosenRef.current = true;
        setSoundOn(true);
        soundRef.current?.enable(true);
      }
      if (pendingMaterial) {
        const place = toCanvasPoint(event);
        if (place) {
          // 素材只能放在近处地面：沙面/雪面按背景雪线限制（与原型一致）
          if (pendingMaterial.tool === 'stamp' && selected !== 'rain') {
            const limit = selected === 'sand' ? lookRef.current?.snowLine ?? 0.3 : 0.37;
            if (place.y < limit) {
              setFeedback(selected === 'sand' ? '请点近处沙面' : '请点近处雪面');
              return;
            }
          }
          update([...strokes, { ...pendingMaterial, x: place.x, y: place.y }]);
          setPendingMaterial(null);
          setFeedback('');
        }
        return;
      }
      if (materialsOpen) return;
      const startPoint = toCanvasPoint(event);
      if (!startPoint) return;
      setTipsOpen(false);
      gestureRef.current = { tool, size: TIPS.find((item) => item.id === tip)?.size ?? 1, points: [startPoint] };
      twigActiveRef.current = tool === 'pen' && tip === 'fine' && selected !== 'rain';
      if (twigActiveRef.current) moveTwig(startPoint);
      if (tool === 'pen') playScrape();
      setWriting(true);
      setFeedback('');
      queuePaint();
    },
    [writing, pendingMaterial, materialsOpen, tool, tip, selected, strokes, toCanvasPoint, update, playScrape, queuePaint, moveTwig],
  );

  const handleTouchMove = useCallback(
    (event: unknown) => {
      const current = gestureRef.current;
      if (!current || frameFrozenRef.current) return;
      const next = toCanvasPoint(event);
      if (!next) return;
      if (twigActiveRef.current) moveTwig(next);
      const last = current.points[current.points.length - 1];
      const travel = Math.hypot(next.x - last.x, next.y - last.y);
      if (travel >= 0.002) {
        current.points.push(next);
        if (current.tool === 'pen') {
          const elapsed = Math.max(8, next.time - last.time);
          soundRef.current?.rub(Math.min(1, travel * 350 / elapsed));
        }
        queuePaint();
      }
    },
    [toCanvasPoint, queuePaint, moveTwig],
  );

  const handleTouchEnd = useCallback(
    (event: unknown) => {
      const current = gestureRef.current;
      if (!current) return;
      const end = toCanvasPoint(event);
      if (end && current.points.length === 1) {
        current.hold = Math.max(0, end.time - current.points[0].time);
      }
      finishedGestureRef.current = current;
      gestureRef.current = null;
      twigActiveRef.current = false;
      moveTwig(null);
      soundRef.current?.stop();
      setWriting(false);
      setStack((previous) => ({ ...previous, [selected]: [...(previous[selected] ?? []), current] }));
    },
    [selected, toCanvasPoint, moveTwig],
  );

  const openText = useCallback(() => {
    setTipsOpen(false);
    setMaterialsOpen(false);
    setLooksOpen(false);
    setPendingMaterial(null);
    const previous = [...strokes].reverse().find((item) => item.tool === 'text') as TextStroke | undefined;
    setTextError('');
    setTextDraft(previous?.text ?? '');
    setTextStyle(previous?.style ?? 'natural');
    setTextOpen(true);
  }, [strokes]);

  const writeText = useCallback(async () => {
    if (!normalizedText || textCount > textLimit || checkingText.current) return;
    checkingText.current = true;
    setTextBusy(true);
    setTextError('');
    try {
      if (isLocallyBlockedText(normalizedText)) {
        setTextError(SENSITIVE_INPUT_HINT);
        return;
      }
      type CheckResult = { status?: string; text?: string; strokes?: StrokeData };
      const response = await Network.request<CheckResult>({
        url: '/api/writing/check',
        method: 'POST',
        data: { text: normalizedText },
      });
      const result = (response && typeof response === 'object' && 'data' in response
        ? response.data : response) as CheckResult | undefined;
      if (result?.status === 'blocked') {
        setTextError('文字存在风险，请修改后重新提交');
        return;
      }
      if (result?.status === 'invalid') {
        setTextError('请输入符合字数要求的文字');
        return;
      }
      if (result?.status !== 'approved' || result.text !== normalizedText ||
          !result.strokes || typeof result.strokes !== 'object' || Array.isArray(result.strokes)) {
        setTextError('文字安全检测暂未完成，请重试');
        return;
      }
      const strokeData = result.strokes;
      const previous = [...strokes].reverse().find((item) => item.tool === 'text') as TextStroke | undefined;
      if (previous?.text !== normalizedText || previous?.style !== textStyle) {
        const inscription: TextStroke = {
          tool: 'text',
          text: normalizedText,
          style: textStyle,
          strokeData,
        };
        const next = [...strokes, inscription];
        if (prefersReducedMotion()) {
          // 减少动态效果：跳过逐笔动画，直接呈现成品字迹（交接 prefers-reduced-motion 语义）
          update(next);
        } else {
          inscription.progress = 0;
          update(next);
          setWriting(true);
          soundRef.current?.rub();
          const steps = Math.max(1, strokeCount(normalizedText, strokeData));
          const duration = Math.min(11000, 360 + steps * 108);
          const start = Date.now();
          const tick = () => {
            if (frameFrozenRef.current) {
              // 后台期间不推进动画帧；恢复前台时由 useDidShow 重绘当前状态
              textFrameRef.current = null;
              return;
            }
            const fraction = Math.min(1, (Date.now() - start) / duration);
            if (fraction === 1) {
              delete inscription.progress;
              setWriting(false);
              soundRef.current?.stop();
              textFrameRef.current = null;
            } else {
              inscription.progress = fraction * (steps + 0.2);
              soundRef.current?.rub(inscription.progress % 1 < 0.87 ? 0.28 : 0);
              const raf = typeof requestAnimationFrame === 'function' ? requestAnimationFrame : null;
              textFrameRef.current = raf
                ? raf(tick)
                : (setTimeout(tick, 16) as unknown as number);
            }
            // 逐笔动画帧：只按当前进度重算字迹包围盒（textProgress 脏区帧，
            // 不再每帧重放全部笔画与全屏光照）
            paintRef.current?.(next, { textProgress: inscription });
          };
          const raf = typeof requestAnimationFrame === 'function' ? requestAnimationFrame : null;
          textFrameRef.current = raf ? raf(tick) : (setTimeout(tick, 16) as unknown as number);
        }
      }
      setTextOpen(false);
    } catch {
      setTextError('文字安全检测暂未完成，请重试');
    } finally {
      checkingText.current = false;
      setTextBusy(false);
    }
  }, [normalizedText, textCount, textLimit, strokes, textStyle, update]);

  const selectMaterial = useCallback(
    (value: StampStroke | PictureStroke) => {
      setPendingMaterial(value);
      setMaterialsOpen(false);
      setFeedback('点画面放置');
    },
    [],
  );

  const rejectUploadedPicture = useCallback(async (hint: string, blocked: boolean) => {
    // 风险图：不进入 pending、不上画布、不写入作品；弹窗文案按审核要求固定。
    setPendingMaterial(null);
    setPictureHint(hint);
    setFeedback(hint);
    setMaterialsOpen(true);
    if (blocked) {
      await Taro.showModal({
        title: '无法使用该图片',
        content: IMAGE_RISK_HINT,
        showCancel: false,
        confirmText: '知道了',
      });
      return;
    }
    await Taro.showToast({ title: hint, icon: 'none', duration: 2500 });
  }, []);

  const loadPicture = useCallback(async () => {
    if (checkingPicture.current) return;
    checkingPicture.current = true;
    setPictureBusy(true);
    setPictureHint('');
    try {
      const result = await Taro.chooseImage({
        count: 1,
        sizeType: ['compressed'],
        sourceType: ['album', 'camera'],
      });
      const path = result.tempFilePaths?.[0];
      if (!path) return;

      let filePath = path;
      try {
        const compressed = await Taro.compressImage({ src: path, quality: 60 });
        if (compressed?.tempFilePath) filePath = compressed.tempFilePath;
      } catch {
        // 压缩失败则用原图继续检测，仍不得跳过审核
      }

      setFeedback('正在检测图片…');
      setPictureHint('正在检测图片…');
      await Taro.showLoading({ title: '安全检测中', mask: true });
      const imageData = await new Promise<string>((resolve, reject) => {
        Taro.getFileSystemManager().readFile({
          filePath,
          encoding: 'base64',
          success: (res) => {
            const data = typeof res.data === 'string' ? res.data : '';
            if (!data) reject(new Error('empty image data'));
            else resolve(data);
          },
          fail: reject,
        });
      });

      const safety = await ensureImageUploadable(imageData);
      try { Taro.hideLoading(); } catch { /* ignore */ }
      if (safety === 'blocked') {
        await rejectUploadedPicture(IMAGE_RISK_HINT, true);
        return;
      }
      if (safety === 'invalid') {
        await rejectUploadedPicture('无法读取图片，请换一张', false);
        return;
      }
      if (safety !== 'approved') {
        await rejectUploadedPicture(IMAGE_CHECK_PENDING_HINT, false);
        return;
      }

      const loaded = await loadScenePhoto(filePath);
      if (!loaded) {
        await rejectUploadedPicture('无法读取图片，请换一张', false);
        return;
      }
      setPictureHint('');
      selectMaterial({ tool: 'picture', x: 0.5, y: 0.5, image: loaded });
      setMaterialsOpen(false);
      setFeedback('点画面放置');
    } catch (error) {
      try { Taro.hideLoading(); } catch { /* ignore */ }
      const detail = error as { errMsg?: string; message?: string };
      const message = `${detail?.errMsg ?? ''} ${detail?.message ?? ''}`.toLowerCase();
      if (message.includes('cancel') || message.includes('取消')) {
        setFeedback('');
        setPictureHint('');
        return;
      }
      console.warn('[writing] chooseImage / image check failed', error);
      await rejectUploadedPicture(IMAGE_CHECK_PENDING_HINT, false);
    } finally {
      checkingPicture.current = false;
      setPictureBusy(false);
    }
  }, [rejectUploadedPicture, selectMaterial]);

  useShareAppMessage(() => ({
    title: '写在风景里',
    path: '/pages/index/index',
  }));

  const openHistory = useCallback(async () => {
    setWorkSheet('history');
    setWorkMessage('');
    setHistoryLoading(true);
    try {
      setHistory(await readWorks());
    } catch {
      setWorkMessage('历史读取失败，请关闭后重试');
    } finally {
      setHistoryLoading(false);
    }
  }, []);

  const previewWork = (work: SavedWork) => {
    if (historyAction.current) return;
    setCurrentWork(work);
    setWorkMessage('');
    setWorkSheet('result');
  };

  const openSavedWork = async (work: SavedWork) => {
    if (historyAction.current) return;
    if (!work.draft) {
      previewWork(work);
      return;
    }
    const { sceneId, lookId, strokes: savedStrokes } = work.draft;
    const targetScene = scenes.find((item) => item.id === sceneId);
    if (!targetScene?.looks.some((item) => item.id === lookId)) {
      previewWork(work);
      setWorkMessage('原背景已下架，可以查看和保存成品图。');
      return;
    }
    if (writing || textBusy) {
      setWorkMessage('请等当前书写结束后再打开存档。');
      return;
    }
    historyAction.current = true;
    setHistoryBusy(true);
    setWorkMessage('');
    try {
      if (stack[sceneId]?.length) {
        const result = await Taro.showModal({
          title: '打开创作存档',
          content: '打开后会替换该场景画布上的内容。需要保留的话，请先完成制作并保存。',
          confirmText: '打开存档',
        });
        if (!result.confirm) return;
      }
      const restored = await Promise.all(savedStrokes.map(async (stroke): Promise<WritingStroke> => {
        if (stroke.tool !== 'picture') return stroke;
        const image = await loadSavedPicture(stroke.dataUrl, stroke.width, stroke.height);
        if (!image) throw new Error('存档中的图片无法读取');
        return { tool: 'picture', x: stroke.x, y: stroke.y, image };
      }));
      setSelected(sceneId);
      setLookPrefs((previous) => ({ ...previous, [sceneId]: lookId }));
      setStack((previous) => ({ ...previous, [sceneId]: restored }));
      setPendingMaterial(null);
      setMaterialsOpen(false);
      setLooksOpen(false);
      setTipsOpen(false);
      setTextOpen(false);
      setFeedback('已恢复存档，可以继续创作');
      setWorkSheet(null);
    } catch (error) {
      console.warn('[writing] restore work failed', error);
      setWorkMessage('创作存档恢复失败，仍可查看成品图。');
    } finally {
      historyAction.current = false;
      setHistoryBusy(false);
    }
  };

  const removeSavedWork = async (work: SavedWork) => {
    if (historyAction.current) return;
    historyAction.current = true;
    setHistoryBusy(true);
    setWorkMessage('');
    try {
      const result = await Taro.showModal({
        title: '删除作品？',
        content: '这条制作历史及其创作存档将被删除。',
        confirmText: '确认删除',
        confirmColor: '#9a3029',
      });
      if (!result.confirm) return;
      deleteWork(work.id);
      setHistory((previous) => previous.filter((item) => item.id !== work.id));
    } catch (error) {
      console.warn('[writing] delete work failed', error);
      setWorkMessage('删除失败，请重试。');
    } finally {
      historyAction.current = false;
      setHistoryBusy(false);
    }
  };

  const saveWork = useCallback(async () => {
    if (saveInProgress.current || writing || !strokes.length || !scene || !look) return;
    saveInProgress.current = true;
    setSaving(true);
    setFeedback('');
    setWorkMessage('');
    setCurrentWork(null);
    setWorkSheet('result');
    try {
      const typed = textsFromStrokes(strokes);
      if (typed.length) {
        const safety = await ensureTextsExportable(typed);
        if (safety === 'blocked') {
          setWorkMessage('画面含敏感内容，请修改后再保存');
          setWorkSheet(null);
          return;
        }
        if (safety === 'unavailable') {
          setWorkMessage('文字安全检测暂未完成，请稍后重试保存');
          setWorkSheet(null);
          return;
        }
      } else if (strokes.some((stroke) => stroke.tool === 'pen')) {
        const confirm = await Taro.showModal({
          title: '确认保存？',
          content: '手写内容无法自动识别。请确认画面不含约见、酒店房号、微信号等联系方式。',
          confirmText: '确认保存',
          cancelText: '再改改',
        });
        if (!confirm.confirm) {
          setWorkSheet(null);
          return;
        }
      }
      const canvas = await getExportCanvas();
      const renderer = createSurface(canvas, 360, 800, scene, look, await loadScenePhoto(look.url), 3);
      if (!renderer) throw new Error('作品渲染失败');
      let image: string;
      try {
        renderer(strokes);
        image = canvas.toDataURL('image/jpeg', 0.94);
      } finally {
        renderer.dispose?.();
      }
      if (!image.startsWith('data:image/')) throw new Error('作品编码失败');
      const title = `${scene.name} · ${look.name}`;
      try {
        const draft: WorkDraft = {
          sceneId: scene.id,
          lookId: look.id,
          strokes: strokes.map((stroke) => {
            if (stroke.tool !== 'picture') return stroke;
            const { source, width, height } = stroke.image;
            const scale = Math.min(1, 900 / Math.max(width, height));
            canvas.width = Math.max(1, Math.round(width * scale));
            canvas.height = Math.max(1, Math.round(height * scale));
            const context = canvas.getContext('2d');
            if (!context) throw new Error('图片存档画布不可用');
            context.drawImage(source, 0, 0, canvas.width, canvas.height);
            const dataUrl = canvas.toDataURL('image/png');
            if (!dataUrl.startsWith('data:image/')) throw new Error('图片存档编码失败');
            return { tool: 'picture', x: stroke.x, y: stroke.y, dataUrl, width: canvas.width, height: canvas.height };
          }),
        };
        const work = await persistWork(title, image, draft);
        setCurrentWork(work);
        setWorkMessage('已保存到制作历史');
      } catch (error) {
        console.warn('[writing] history save failed', error);
        setCurrentWork({ id: `unsaved-${Date.now()}`, title, createdAt: Date.now(), image });
        setWorkMessage('历史保存失败，仍可将图片保存到设备');
      }
    } catch (error) {
      console.error('[writing] wallpaper generation failed', error);
      setWorkMessage('作品生成失败，请返回后重试');
    } finally {
      saveInProgress.current = false;
      setSaving(false);
    }
  }, [writing, strokes, scene, look]);

  const handleSaveImage = useCallback(async () => {
    if (!currentWork || imageActionBusy) return;
    setImageActionBusy(true);
    try {
      const draftTexts = textsFromStrokes(currentWork.draft?.strokes ?? []);
      if (draftTexts.length) {
        const safety = await ensureTextsExportable(draftTexts);
        if (safety === 'blocked') {
          setWorkMessage('作品含敏感内容，无法保存到相册');
          return;
        }
        if (safety === 'unavailable') {
          setWorkMessage('文字安全检测暂未完成，请稍后重试');
          return;
        }
      }
      setWorkMessage('正在保存图片…');
      const destination = await saveWorkImage(currentWork);
      setWorkMessage(destination === 'download' ? '已开始下载图片' : '图片已保存到相册');
    } catch (error) {
      const detail = error as { name?: string; message?: string; errMsg?: string };
      if (detail.name === 'AbortError' || detail.errMsg?.includes('cancel')) return;
      setWorkMessage(detail.message ?? '图片保存失败，请重试。');
    } finally {
      setImageActionBusy(false);
    }
  }, [currentWork, imageActionBusy]);

  useReady(() => {
    /* 画布初始化走 effect（phase ready 时） */
  });

  useEffect(
    () => () => {
      const raf = typeof cancelAnimationFrame === 'function' ? cancelAnimationFrame : null;
      if (raf && frameRef.current !== null) raf(frameRef.current);
      if (raf && textFrameRef.current !== null) raf(textFrameRef.current);
      frameRef.current = null;
      textFrameRef.current = null;
    },
    [],
  );

  const themeClass = `theme-${selected}`;
  const sceneLooks = scene?.looks ?? [];
  const backdrop = paintedLook
    ? scenes.flatMap((item) => item.looks).find((item) => item.id === paintedLook) ?? look
    : look;
  const sceneMaterials = scene ? materialsForScene(scene.id) : [];
  // 当前选中背景是否在单行前 3 之外（DESIGN.md：此时「更多」按钮显示当前背景名）
  const currentLookHidden = Boolean(
    look && sceneLooks.length > 3 && sceneLooks.slice(0, 3).every((item) => item.id !== look.id),
  );

  return (
    <View className={`studio ${themeClass}`}>
      {scene && look ? (
        <View className="stage">
          <View className="stage-top">
            <CustomNavSpace />
            {/* 顶部仅保留背景选择行（单行前 3 + 「更多 ▾」；场景切换移到底部导航第一行）。
                点「更多」展开完整背景面板（雪 3 列两行 / 沙 4 列两行 / 雨 3 项单行），点选收起 */}
            <View className="sub-controls">
              <View
                className="sound-toggle"
                onClick={toggleSound}
                aria-label={soundOn ? '关闭声音' : '开启声音'}
              >
                <Text className="sound-icon">{soundOn ? '♪' : '✕'}</Text>
              </View>
              <View className={`snow-looks ${looksOpen ? 'snow-looks-open' : ''}`} aria-label={`${scene?.name ?? ''}背景`}>
                {(looksOpen ? [] : sceneLooks.slice(0, 3)).map((item) => (
                  <View
                    key={item.id}
                    className={`look-chip ${item.id === look.id ? 'is-selected' : ''}`}
                    onClick={() => {
                      if (writing) return;
                      setLookPrefs((previous) => ({ ...previous, [selected]: item.id }));
                    }}
                  >
                    <Text className="look-chip-text">{item.name}</Text>
                  </View>
                ))}
                {sceneLooks.length > 3 ? (
                  <View
                    className="look-chip looks-more-btn"
                    onClick={() => {
                      if (writing) return;
                      setLooksOpen(!looksOpen);
                    }}
                  >
                    <Text className="look-chip-text">
                      {looksOpen ? '收起 ▴' : currentLookHidden && look ? look.name : '更多 ▾'}
                    </Text>
                  </View>
                ) : null}
                {looksOpen ? (
                  <View className="looks-dropdown" aria-label="全部背景">
                    {sceneLooks.map((item) => (
                      <View
                        key={item.id}
                        className={`look-chip ${item.id === look.id ? 'is-selected' : ''}`}
                        onClick={() => {
                          if (writing) return;
                          setLookPrefs((previous) => ({ ...previous, [selected]: item.id }));
                          setLooksOpen(false);
                        }}
                      >
                        <Text className="look-chip-text">{item.name}</Text>
                      </View>
                    ))}
                  </View>
                ) : null}
              </View>
            </View>
          </View>

          <View className="writing-area">
            {backdrop?.url ? <Image className="writing-backdrop" src={backdrop.url} mode={backdrop.id === 'sand-fire' ? 'scaleToFill' : 'aspectFill'} /> : null}
            <Canvas
              id={canvasId}
              type="2d"
              className="writing-canvas"
              onTouchStart={handleTouchStart as never}
              onTouchMove={handleTouchMove as never}
              onTouchEnd={handleTouchEnd as never}
              onTouchCancel={handleTouchEnd as never}
            />
            {tip === 'fine' && selected !== 'rain' ? <FineTwig ref={twigLayer} /> : null}
            {!writing && !strokes.length && !textOpen && !pendingMaterial && !materialsOpen ? (
              <View className="canvas-hint">
                <Text className="canvas-hint-main">{selected === 'snow' ? '把字写进雪里' : scene.hint}</Text>
                <Text className="canvas-hint-sub">
                  {canvasFailed ? '画布未就绪，点下方重试' : paintedLook ? '按住并滑动' : '正在准备画布…'}
                </Text>
                <View
                  className="canvas-hint-action"
                  onClick={() => {
                    if (canvasFailed) {
                      setCanvasFailed(false);
                      setFeedback('');
                      initCanvas(0);
                      return;
                    }
                    openText();
                  }}
                >
                  <Text className="canvas-hint-action-text">{canvasFailed ? '重新加载画布' : '写一句到画面上'}</Text>
                </View>
              </View>
            ) : null}
          </View>

          {tipsOpen ? (
            <View className="tip-panel">
              {TIPS.map((item) => (
                <View
                  key={item.id}
                  className={`tip-btn ${tip === item.id ? 'is-selected' : ''}`}
                  onClick={() => {
                    setTip(item.id);
                    setTipsOpen(false);
                  }}
                >
                  <View
                    className="tip-sample"
                    style={{ height: `${Math.round(item.size * 5)}px`, width: '24px' }}
                  />
                  <Text className="tip-btn-text">{selected === 'rain' && item.id === 'fine' ? '细笔' : item.label}</Text>
                </View>
              ))}
            </View>
          ) : null}

          {textOpen ? (
            <View className="text-dialog">
              <View className="text-dialog-card">
                <Text className="text-dialog-title">{SCENE_SHORT[selected] === '沙滩' ? '把字写在沙上' : selected === 'rain' ? '把字写在车窗上' : '把字写进雪里'}</Text>
                <Text className="text-dialog-label">风景短句</Text>
                <View className="textarea-wrap">
                  <UiTextarea
                    className="text-textarea"
                    value={textDraft}
                    maxlength={120}
                    placeholder={TEXT_PLACEHOLDER[selected] ?? ''}
                    disabled={textBusy}
                    onInput={(e) => {
                      const next = e.detail.value.slice(0, 120);
                      setTextDraft(next);
                      if (next.trim() && isLocallyBlockedText(next)) {
                        setTextError(SENSITIVE_INPUT_HINT);
                      } else {
                        setTextError('');
                      }
                    }}
                    autoFocus
                  />
                </View>
                <Text className={`text-count ${textCount > textLimit ? 'is-over' : ''}`}>{`${textCount} / ${textLimit}`}</Text>
                {textError ? <Text className="text-check-error">{textError}</Text> : null}
                <Text className="text-dialog-label">手写字体</Text>
                <View className="font-options">
                  {WRITING_FONTS.map((font) => (
                    <View
                      key={font.id}
                      className={`font-btn ${textStyle === font.id ? 'is-selected' : ''}`}
                      onClick={() => !textBusy && setTextStyle(font.id)}
                    >
                      {font.id === 'natural' ? (
                        <Text className="font-btn-sample">写</Text>
                      ) : (
                        <Image className="font-btn-sample-image" mode="aspectFit" src={FONT_SAMPLES[font.id]} />
                      )}
                      <Text className="font-btn-name">{font.name}</Text>
                    </View>
                  ))}
                </View>
                <View className="text-actions">
                  <View className="text-action-btn" onClick={() => !textBusy && setTextOpen(false)}>
                    <Text className="text-action-text">取消</Text>
                  </View>
                  <View
                    className={`text-action-btn is-primary ${textBusy || !textCount || textCount > textLimit || !!textError ? 'is-disabled' : ''}`}
                    onClick={() => {
                      if (textBusy || !textCount || textCount > textLimit || textError) return;
                      void writeText();
                    }}
                  >
                    <Text className="text-action-text is-primary">{textBusy ? '正在检测…' : TEXT_ACTION[selected] ?? '写下'}</Text>
                  </View>
                </View>
              </View>
            </View>
          ) : null}

          {materialsOpen ? (
            <View className="material-panel">
              <View className="material-heading">
                <Text className="material-title">素材</Text>
                <View className="material-close" onClick={() => {
                  setMaterialsOpen(false);
                  setPictureHint('');
                }} aria-label="关闭素材">
                  <Text className="material-close-text">×</Text>
                </View>
              </View>
              <Text className="material-safety-note">「我的图片」上传后会先做安全检测，风险内容不会展示</Text>
              {pictureHint ? (
                <View className={`material-safety-banner ${pictureHint === IMAGE_RISK_HINT ? 'is-risk' : ''}`}>
                  <Text className="material-safety-banner-text">{pictureHint}</Text>
                </View>
              ) : null}
              <View className="material-grid">
                {sceneMaterials.map((item) => (
                  <View key={item.id} className="material-btn" onClick={() => selectMaterial({ tool: 'stamp', kind: item.id, x: 0.5, y: 0.5 })}>
                    {/* 素材缩略图：CDN 透明底线稿 PNG（与落章 path 同源），落章走画布压痕 */}
                    <MaterialIcon src={item.icon} />
                    <Text className="material-name">{item.name}</Text>
                  </View>
                ))}
                <View
                  className={`material-btn ${pictureBusy ? 'is-disabled' : ''}`}
                  onClick={() => {
                    if (!pictureBusy) void loadPicture();
                  }}
                >
                  <MaterialIcon src={materialIconUrl('my-picture')} />
                  <Text className="material-name">{pictureBusy ? '检测中' : '我的图片'}</Text>
                </View>
              </View>
            </View>
          ) : null}

          {/* 双行底部导航（DESIGN.md）：第一行场景切换（雪地/沙滩/雨天车窗），
              第二行编辑工具（打字/素材/笔/橡皮/撤销/重写/存壁纸） */}
          <View className="toolbar">
            <View className="toolbar-scenes">
              {scenes.map((item) => (
                <View
                  key={item.id}
                  className={`scene-btn ${item.id === selected ? 'is-selected' : ''}`}
                  onClick={() => {
                    if (writing) return;
                    setSelected(item.id);
                    setTipsOpen(false);
                    setMaterialsOpen(false);
                    setLooksOpen(false);
                    setPendingMaterial(null);
                    setFeedback('');
                  }}
                >
                  <Text className="scene-btn-text">{item.name}</Text>
                </View>
              ))}
              <View className="scene-btn works-entry" onClick={() => void openHistory()}>
                <Text className="scene-btn-text">制作历史</Text>
              </View>
            </View>
            <View className="toolbar-tools">
              <View className="tool-btn" onClick={() => !writing && openText()}>
                <Text className="tool-btn-text">打字</Text>
              </View>
              <View
                className={`tool-btn ${materialsOpen || pendingMaterial ? 'is-active' : ''}`}
                onClick={() => {
                  if (writing) return;
                  setTipsOpen(false);
                  setLooksOpen(false);
                  setPendingMaterial(null);
                  setFeedback('');
                  setMaterialsOpen(!materialsOpen);
                }}
              >
                <Text className="tool-btn-text">素材</Text>
              </View>
              <View
                className={`tool-btn ${tool === 'pen' ? 'is-active' : ''}`}
                onClick={() => {
                  if (writing) return;
                  setMaterialsOpen(false);
                  setLooksOpen(false);
                  setPendingMaterial(null);
                  setFeedback('');
                  if (tool === 'pen') setTipsOpen(!tipsOpen);
                  else setTool('pen');
                }}
              >
                <Text className="tool-btn-text">笔</Text>
              </View>
              <View
                className={`tool-btn ${tool === 'eraser' ? 'is-active' : ''}`}
                onClick={() => {
                  if (writing) return;
                  setTool('eraser');
                  setTipsOpen(false);
                  setMaterialsOpen(false);
                  setLooksOpen(false);
                  setPendingMaterial(null);
                  setFeedback('');
                }}
              >
                <Text className="tool-btn-text">橡皮</Text>
              </View>
              <View
                className={`tool-btn ${!strokes.length || writing ? 'is-disabled' : ''}`}
                onClick={() => !writing && strokes.length && update(strokes.slice(0, -1))}
              >
                <Text className="tool-btn-text">撤销</Text>
              </View>
              <View
                className={`tool-btn ${!strokes.length || writing ? 'is-disabled' : ''}`}
                onClick={() => !writing && strokes.length && update([])}
              >
                <Text className="tool-btn-text">重写</Text>
              </View>
              <View
                className={`tool-btn is-save ${saving || writing || !strokes.length ? 'is-disabled' : ''}`}
                onClick={() => void saveWork()}
              >
                <Text className="tool-btn-text">{saving ? '生成中' : '保存'}</Text>
              </View>
            </View>
          </View>
          {feedback ? (
            <View className="feedback">
              <Text className="feedback-text">{feedback}</Text>
            </View>
          ) : null}
        </View>
      ) : null}
      <Canvas id={sheetCanvasId} type="2d" className="wallpaper-export-canvas" />
      {workSheet ? (
        <View className="works-backdrop">
          <View className="works-sheet">
            <View className="works-heading">
              <Text className="works-title">{workSheet === 'history' ? '制作历史' : '作品预览'}</Text>
              <View className="works-close" onClick={() => !saving && !historyBusy && setWorkSheet(null)}>
                <Text>关闭</Text>
              </View>
            </View>
            {workSheet === 'history' ? (
              <ScrollView className="works-scroll" scrollY>
                {historyLoading ? <Text className="works-status">正在读取作品…</Text> : null}
                {!historyLoading && !history.length && !workMessage ? <Text className="works-status">保存的作品会出现在这里</Text> : null}
                <View className="works-grid">
                  {history.map((work) => (
                    <View key={work.id} className="work-tile">
                      <View className="work-tile-main" onClick={() => void openSavedWork(work)}>
                        <Image className="work-thumb" src={workImages[work.id] ?? ''} mode="aspectFill" />
                        <Text className="work-name">{work.title}</Text>
                        <Text className="work-date">{new Date(work.createdAt).toLocaleDateString()}</Text>
                      </View>
                      <View className="work-tile-actions">
                        {work.draft ? <Button className="work-tile-action" disabled={historyBusy} onClick={() => previewWork(work)}>预览</Button> : null}
                        <Button className="work-tile-action work-tile-delete" disabled={historyBusy} onClick={() => void removeSavedWork(work)}>删除</Button>
                      </View>
                    </View>
                  ))}
                </View>
              </ScrollView>
            ) : (
              <>
                {saving ? <Text className="works-status">正在生成壁纸…</Text> : null}
                {currentWork ? (
                  <>
                    <Image className="work-preview" src={workImages[currentWork.id] ?? ''} mode="aspectFit" />
                    <View className="work-actions">
                      <Button className="work-action is-primary" disabled={imageActionBusy} onClick={() => void handleSaveImage()}>保存为图片</Button>
                    </View>
                  </>
                ) : null}
              </>
            )}
            {workMessage ? <Text className="works-status">{workMessage}</Text> : null}
          </View>
        </View>
      ) : null}
    </View>
  );
}
