/**
 * 图片资源加载（平台端）。
 * - 网络背景图先经 Taro.getImageInfo 拿到本地路径，再解码为可绘制图像；
 * - 解码通道优先级：页面 Canvas 节点 createImage（端上正式通道）→
 *   浏览器 Image（Web 预览链路）→ 失败返回 null，由 surfaces 程序化地面兜底。
 * - LoadedImage 只携带 source 与尺寸，供 drawImage 消费；图片本体在页面内合成，
 *   不上传、不外发。
 */
import Taro from '@tarojs/taro';
import type { LoadedImage } from './surfaces';

const photoCache = new Map<string, Promise<LoadedImage | null>>();

/** 端上 Canvas 节点的 createImage 通道；找不到画布时由调用方走浏览器兜底 */
function decodeViaCanvasNode(
  localPath: string,
  width: number,
  height: number,
): Promise<LoadedImage | null> | null {
  try {
    const query = Taro.createSelectorQuery();
    query.select('#writing-canvas').fields({ node: true, size: true });
    return new Promise<LoadedImage | null>((resolve) => {
      const timeout = setTimeout(() => resolve(null), 4000);
      const finish = (image: LoadedImage | null) => {
        clearTimeout(timeout);
        resolve(image);
      };
      query.exec((results: unknown[]) => {
        const canvasInfo = results?.[0] as
          | {
              node?: {
                createImage?: () => {
                  src: string;
                  onload: (() => void) | null;
                  onerror: ((error: unknown) => void) | null;
                };
              };
            }
          | undefined;
        const resolveImage = (image: {
          src: string;
          onload: (() => void) | null;
          onerror: ((error: unknown) => void) | null;
        }): void => {
          image.onload = () => {
            finish({ source: image as unknown as CanvasImageSource, width, height });
          };
          image.onerror = (error) => {
            console.warn('[writing] canvas node decode failed', error);
            finish(null);
          };
          image.src = localPath;
        };
        const creator = canvasInfo?.node;
        if (!creator || typeof creator.createImage !== 'function') {
          // 预览链路：selectorQuery 的 node 可能是 Canvas 包装（TMA host 或 iframe 内层），
          // 包装对象无 createImage 但内部真实 canvas 有；钻取一层再试。
          const host = creator as unknown as {
            querySelector?: (selector: string) => HTMLCanvasElement | null;
          };
          const inner =
            typeof host?.querySelector === 'function' ? host.querySelector('canvas') : null;
          const innerCreator = inner as unknown as {
            createImage?: () => {
              src: string;
              onload: (() => void) | null;
              onerror: ((error: unknown) => void) | null;
            };
          };
          if (!innerCreator || typeof innerCreator.createImage !== 'function') {
            finish(null);
            return;
          }
          resolveImage(innerCreator.createImage());
          return;
        }
        resolveImage(creator.createImage());
      });
    });
  } catch (error) {
    console.warn('[writing] canvas node query unavailable', error);
    return null;
  }
}

/** Web 预览链路兜底：浏览器 Image 直接解码。
 *  注意两点：
 *  1) 预览沙箱的模块包装会把 globalThis/window 声明为函数形参并遮蔽全局
 *     （globalThis 形参实测为 undefined）。因此禁止读取 globalThis，改为：
 *     形参 window（TMA 传入 taroWindowProvider，从真实全局复制了 Image）
 *     或裸 Image 标识符（未被遮蔽，解析到真实全局）。
 *  2) 图片会被绘入 Canvas 并经 getImageData 做地形采样：必须设置
 *     crossOrigin='anonymous'（CDN 已返回 CORS 头），否则画布被跨域数据污染，
 *     getImageData 抛 SecurityError 导致整条渲染链中断。 */
function decodeViaBrowser(sourceUrl: string): Promise<LoadedImage | null> {
  let ImageCtor: (typeof Image) | null = null;
  if (typeof window === 'object' && window && typeof window.Image === 'function') {
    ImageCtor = window.Image;
  } else if (typeof Image === 'function') {
    ImageCtor = Image;
  }
  if (!ImageCtor) return Promise.resolve(null);
  return new Promise<LoadedImage | null>((resolve) => {
    const image = new ImageCtor();
    image.crossOrigin = 'anonymous';
    image.onload = () => {
      resolve({
        source: image as unknown as CanvasImageSource,
        width: image.naturalWidth || image.width,
        height: image.naturalHeight || image.height,
      });
    };
    image.onerror = (error) => {
      console.warn('[writing] image decode failed', sourceUrl, error);
      resolve(null);
    };
    image.src = sourceUrl;
  });
}

async function loadImage(sourceUrl: string): Promise<LoadedImage | null> {
  try {
    let localPath = sourceUrl;
    let width = 0;
    let height = 0;
    try {
      const info = await Taro.getImageInfo({ src: sourceUrl });
      localPath = info.path ?? sourceUrl;
      width = info.width ?? 0;
      height = info.height ?? 0;
    } catch (error) {
      // getImageInfo 在 Web 预览可能不可用：退回远程 URL 直接解码
      console.warn('[writing] getImageInfo unavailable, decode from url', error);
    }
    const viaCanvas = width > 0 && height > 0 ? decodeViaCanvasNode(localPath, width, height) : null;
    if (viaCanvas) {
      const loaded = await viaCanvas;
      if (loaded) {
        return loaded.width ? loaded : { ...loaded, width: width || loaded.width, height: height || loaded.height };
      }
    }
    return await decodeViaBrowser(sourceUrl);
  } catch (error) {
    console.warn('[writing] getImageInfo failed', sourceUrl, error);
    return null;
  }
}

export async function loadSavedPicture(dataUrl: string, width: number, height: number): Promise<LoadedImage | null> {
  const nativeImage = await decodeViaCanvasNode(dataUrl, width, height);
  return nativeImage ?? decodeViaBrowser(dataUrl);
}

export function loadScenePhoto(lookUrl: string): Promise<LoadedImage | null> {
  if (!lookUrl) return Promise.resolve(null);
  if (!photoCache.has(lookUrl)) {
    const request = loadImage(lookUrl).then((image) => {
      if (!image) photoCache.delete(lookUrl);
      return image;
    });
    photoCache.set(lookUrl, request);
  }
  return photoCache.get(lookUrl)!;
}
