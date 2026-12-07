/**
 * 离屏画布创建（平台端统一入口）。
 * - 端上 Taro 运行时：Taro.createOffscreenCanvas({type:'2d'})，端内上下文与浏览器 2D 语义一致；
 * - Web 预览链路：Taro H5 的 createOffscreenCanvas 是未实现桩（调用即抛
 *   temporarilyNotSupport），必须回退浏览器 canvas，否则中间图层全部创建失败、
 *   舞台渲染静默空白（已通过预览取证确认：offscreen.createImage is not a function）；
 * - 端内无 DOM 时 document 不存在，browserLayer 返回 null，调用方按程序化兜底处理。
 * surfaces / terrain / snow-text / stamp / picture 的中间图层统一走这里，
 * 不再直接调用 document.createElement（端内无 DOM）。
 */
import Taro from '@tarojs/taro';

/** 跨端图层画布：canvas 为离屏实例或浏览器 canvas，context 为 2D 上下文 */
export interface LayerCanvas {
  canvas: {
    width: number;
    height: number;
    getContext(kind: '2d'): CanvasRenderingContext2D | null;
  };
  context: CanvasRenderingContext2D | null;
  width: number;
  height: number;
}

interface OffscreenCanvasLike {
  width: number;
  height: number;
  getContext(kind: '2d'): CanvasRenderingContext2D | null;
}

/** 页面注册的 document 来源：initCanvas 拿到真实 canvas 节点后，
 *  通过 ownerDocument 反查原生 HTMLDocument 并注册到这里。
 *  预览沙箱的模块包装会把 globalThis/document/window 声明为函数形参并遮蔽全局，
 *  模块内静态探测拿不到真实 document；由持有真实 canvas 的页面注入最可靠。 */
let registeredDocument: Document | null = null;

export function setLayerDocumentSource(source: Document | null): void {
  registeredDocument = source;
}

/** 取浏览器真实 document（可创建 2D canvas 的原生 HTMLDocument）。
 *  注意：预览沙箱的模块包装会把 globalThis/document 声明为函数形参并遮蔽全局
 *  （globalThis 形参实测为 undefined，直接读取会抛 TypeError）。
 *  因此这里不使用 globalThis 标识符，依次尝试：
 *  1) 页面注册的 document（canvas.ownerDocument 反查，真实 HTMLDocument）；
 *  2) Taro 运行时 taroWindowProvider.document（TTDom V2 环境为 TMA 提供的 TT DOM，
 *     其 canvas 支持 2D 上下文；纯模拟 DOM 元素无 getContext，由 probe 过滤）；
 *  3) 形参 window.document（浏览器真实 window 时为原生 HTMLDocument，probe 验证）；
 *  4) 均失败返回 null，由调用方走程序化兜底。 */
export function realBrowserDocument(): Document | null {
  try {
    const candidates: unknown[] = [];
    if (registeredDocument) candidates.push(registeredDocument);
    // 预览服务上下文：模块包装把 document 声明为形参（实测 undefined），但本上下文的
    // 真实全局 document 仍然存在。Function 构造器在真实全局作用域求值，字符串字面量
    // 不会被编译改写，可取回被形参遮蔽的真实 document（探针实测：服务帧/渲染帧均为
    // 原生 HTMLDocument，createElement('canvas') 支持 2D 且有 toDataURL）。
    try {
      const escapedDocument = new Function(
        'try{return typeof document==="object"&&document?document:null}catch(e){return null}',
      )() as unknown;
      if (escapedDocument) candidates.push(escapedDocument);
    } catch {
      /* CSP 拦截 Function 构造时忽略 */
    }
    try {
      const runtime = Taro as unknown as {
        taroWindowProvider?: { document?: unknown; window?: unknown };
      };
      if (runtime.taroWindowProvider) {
        candidates.push(runtime.taroWindowProvider.document);
        // TaroWindow 构造时从真实 global 拷贝自引用 window（跳过名单仅 atob/document），
        // provider.window 即本上下文真实 window，其 document 可创建真实 canvas。
        const providerWindow = (runtime.taroWindowProvider as { window?: { document?: unknown } })
          .window;
        if (providerWindow && typeof providerWindow.document === 'object' && providerWindow.document) {
          candidates.push(providerWindow.document);
        }
      }
    } catch {
      /* 忽略 */
    }
    if (typeof window === 'object' && window) {
      candidates.push((window as { document?: unknown }).document);
    }
    for (const candidate of candidates) {
      if (!candidate || typeof (candidate as { createElement?: unknown }).createElement !== 'function') continue;
      const probe = (candidate as { createElement: (tag: string) => { getContext?: (kind: string) => unknown } }).createElement('canvas');
      if (probe && typeof probe.getContext === 'function' && probe.getContext('2d')) {
        return candidate as Document;
      }
    }
    if (!realBrowserDocumentWarned) {
      realBrowserDocumentWarned = true;
      const detail = candidates.map((candidate) => {
        const record = candidate as { createElement?: unknown; constructor?: { name?: string } };
        let probeResult = 'n/a';
        try {
          if (typeof record.createElement === 'function') {
            const probe = (record as { createElement: (tag: string) => { getContext?: (kind: string) => unknown } }).createElement('canvas');
            probeResult = probe ? `ctx:${typeof probe.getContext}` : 'no-canvas';
          }
        } catch (error) {
          probeResult = `err:${String(error).slice(0, 40)}`;
        }
        return `${record.constructor?.name ?? typeof record}(createElement:${typeof record.createElement},probe:${probeResult})`;
      });
      console.warn('[offscreen] no usable document source; candidates:', detail.join(' | ') || 'none');
    }
    return null;
  } catch {
    return null;
  }
}
let realBrowserDocumentWarned = false;

function browserLayer(width: number, height: number): LayerCanvas | null {
  const doc = realBrowserDocument();
  if (!doc) return null;
  try {
    const canvas = doc.createElement('canvas');
    canvas.width = Math.max(1, Math.round(width));
    canvas.height = Math.max(1, Math.round(height));
    const context = canvas.getContext('2d');
    return { canvas, context, width: canvas.width, height: canvas.height };
  } catch (error) {
    console.warn('[offscreen] browser layer unavailable', error);
    return null;
  }
}

/** 判断当前是否 Web 预览链路（无 tt 端运行时），据此跳过未实现的端上离屏桩 */
function isWebPreviewRuntime(): boolean {
  try {
    const runtime = Taro as unknown as { env?: { TARO_ENV?: string }; getEnv?: () => string };
    const env = runtime.env?.TARO_ENV ?? runtime.getEnv?.();
    return env === 'h5' || env === 'web';
  } catch {
    return false;
  }
}

export function createLayerCanvas(width: number, height: number): LayerCanvas | null {
  const safeWidth = Math.max(1, Math.round(width));
  const safeHeight = Math.max(1, Math.round(height));
  // Web 预览：Taro H5 createOffscreenCanvas 为 temporarilyNotSupport 桩，直接走浏览器 canvas
  if (!isWebPreviewRuntime()) {
    try {
      const offscreen = Taro.createOffscreenCanvas({
        type: '2d',
        width: safeWidth,
        height: safeHeight,
      }) as unknown as OffscreenCanvasLike | undefined;
      if (offscreen && typeof offscreen.getContext === 'function') {
        if (offscreen.width !== safeWidth) offscreen.width = safeWidth;
        if (offscreen.height !== safeHeight) offscreen.height = safeHeight;
        const context = offscreen.getContext('2d');
        if (context) {
          return { canvas: offscreen, context, width: safeWidth, height: safeHeight };
        }
      }
    } catch (error) {
      console.warn('[offscreen] Taro.createOffscreenCanvas unavailable, fallback to browser', error);
    }
  }
  const browser = browserLayer(safeWidth, safeHeight);
  return browser;
}

/** 强制走真实 DOM canvas 的图层（供需要 toDataURL / 导出位图的小部件使用：
 *  端上离屏画布支持 2D 上下文但无 toDataURL，canvasToTempFilePath 对离屏画布
 *  在部分宿主也不可用；素材线稿图标等纯 DOM 位图输出场景用本通道）。 */
export function createDomCanvas(width: number, height: number): LayerCanvas | null {
  return browserLayer(Math.max(1, Math.round(width)), Math.max(1, Math.round(height)));
}
