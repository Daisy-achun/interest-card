import Taro from '@tarojs/taro';
import type { StrokeData } from './stroke-order';
import { createDomCanvas, realBrowserDocument } from './offscreen';

export interface GestureStroke {
  tool: 'pen' | 'eraser';
  size: number;
  points: { x: number; y: number; time: number; pressure?: number }[];
  hold?: number;
}

export interface TextStroke {
  tool: 'text';
  text: string;
  style: string;
  strokeData: StrokeData;
  progress?: number;
}

export interface StampStroke {
  tool: 'stamp';
  kind: string;
  x: number;
  y: number;
}

interface SavedPicture {
  tool: 'picture';
  x: number;
  y: number;
  dataUrl: string;
  width: number;
  height: number;
}

export interface WorkDraft {
  sceneId: string;
  lookId: string;
  strokes: (GestureStroke | TextStroke | StampStroke | SavedPicture)[];
}

export interface SavedWork {
  id: string;
  title: string;
  createdAt: number;
  image: string;
  file?: string;
  draft?: WorkDraft;
}

const key = 'landscape.saved-works.v2';
const sheetCanvasId = 'wallpaper-export-canvas';
export { sheetCanvasId };

function browserWindow(): (Window & typeof globalThis) | null {
  try {
    const browser = new Function(
      'return typeof window === "object" && window?.document ? window : null',
    )() as (Window & typeof globalThis) | null;
    if (browser?.location && /^(https?:|blob:)/u.test(browser.location.protocol)) return browser;
  } catch {
    // Native hosts can restrict access to the browser global.
  }
  const browser = realBrowserDocument()?.defaultView;
  return browser?.location && /^(https?:|blob:)/u.test(browser.location.protocol) ? browser : null;
}

type WorkRecord = Omit<SavedWork, 'draft'> & { chunks?: number; draftChunks?: number };

function readIndex(): WorkRecord[] {
  const records: unknown = Taro.getStorageSync(key);
  return Array.isArray(records) ? records : [];
}

function draftKey(id: string, index: number): string {
  return `${key}.${id}.draft.${index}`;
}

function readDraft(record: WorkRecord): WorkDraft | undefined {
  if (!record.draftChunks) return;
  try {
    const json = Array.from({ length: record.draftChunks }, (_, index) =>
      Taro.getStorageSync(draftKey(record.id, index)),
    ).join('');
    const draft = JSON.parse(json) as WorkDraft;
    if (typeof draft.sceneId === 'string' && typeof draft.lookId === 'string' && Array.isArray(draft.strokes)) return draft;
  } catch (error) {
    console.warn('[writing] draft read failed', error);
  }
}

export async function readWorks(): Promise<SavedWork[]> {
  return readIndex().map((record) => ({
    ...record,
    draft: readDraft(record),
    image: record.chunks ? Array.from({ length: record.chunks }, (_, index) =>
      Taro.getStorageSync(`${key}.${record.id}.${index}`),
    ).join('') : record.image,
  })).filter((record) => record.image?.startsWith('data:image/')).sort((a, b) => b.createdAt - a.createdAt);
}

function removeWorkResource(path: string, isFile = false): void {
  try {
    if (isFile) Taro.getFileSystemManager().unlink({ filePath: path, fail: () => {} });
    else Taro.removeStorageSync(path);
  } catch (error) {
    console.warn('[writing] work resource cleanup failed', error);
  }
}

export function deleteWork(id: string): void {
  const records = readIndex();
  const record = records.find((item) => item.id === id);
  if (!record) return;
  Taro.setStorageSync(key, records.filter((item) => item.id !== id));
  for (let index = 0; index < (record.chunks ?? 0); index++) removeWorkResource(`${key}.${id}.${index}`);
  for (let index = 0; index < (record.draftChunks ?? 0); index++) removeWorkResource(draftKey(id, index));
  if (record.file?.startsWith('ttfile://user/landscape-')) removeWorkResource(record.file, true);
}

async function makeNativeFile(work: SavedWork): Promise<string> {
  const match = /^data:image\/(png|jpeg);base64,(.+)$/u.exec(work.image);
  if (!match) throw new Error('Invalid wallpaper image');
  const extension = match[1] === 'jpeg' ? 'jpg' : 'png';
  const path = `ttfile://user/landscape-${work.id}.${extension}`;
  const files = Taro.getFileSystemManager();
  await new Promise<void>((resolve, reject) => {
    const timeout = setTimeout(() => reject(new Error('图片写入超时')), 12000);
    files.writeFile({
      filePath: path, data: match[2], encoding: 'base64',
      success: () => { clearTimeout(timeout); resolve(); },
      fail: (error) => { clearTimeout(timeout); reject(error); },
    });
  });
  return path;
}

export async function persistWork(title: string, image: string, draft: WorkDraft): Promise<SavedWork> {
  const createdAt = Date.now();
  const id = `${createdAt}-${Math.random().toString(36).slice(2, 9)}`;
  const record: SavedWork = { id, title, createdAt, image, draft };
  if (!browserWindow()) {
    try {
      record.file = await makeNativeFile(record);
    } catch (error) {
      console.warn('[writing] share file preparation failed', error);
    }
  }

  // Keep Unicode characters intact across storage chunks.
  const chunks: [string, string][] = [];
  const addChunks = (value: string, makeKey: (index: number) => string) => {
    const parts = value.match(/[\s\S]{1,140000}/gu) ?? [];
    parts.forEach((part, index) => chunks.push([makeKey(index), part]));
  };
  addChunks(image, (index) => `${key}.${id}.${index}`);
  const imageCount = chunks.length;
  addChunks(JSON.stringify(draft), (index) => draftKey(id, index));
  let written = 0;
  try {
    for (const [chunkKey, value] of chunks) {
      Taro.setStorageSync(chunkKey, value);
      written++;
    }
    const entry: WorkRecord = { id, title, createdAt, image: '', chunks: imageCount, draftChunks: chunks.length - imageCount };
    if (record.file) entry.file = record.file;
    Taro.setStorageSync(key, [entry, ...readIndex()]);
  } catch (error) {
    for (const [chunkKey] of chunks.slice(0, written)) removeWorkResource(chunkKey);
    if (record.file) removeWorkResource(record.file, true);
    throw error;
  }
  return record;
}

export async function getExportCanvas(): Promise<HTMLCanvasElement> {
  if (browserWindow()) {
    const browserCanvas = createDomCanvas(1080, 2400)?.canvas as HTMLCanvasElement | undefined;
    if (typeof browserCanvas?.toDataURL === 'function') return browserCanvas;
  }
  return new Promise((resolve, reject) => {
    const timeout = setTimeout(() => reject(new Error('导出画布初始化超时')), 2500);
    const query = Taro.createSelectorQuery();
    query.select(`#${sheetCanvasId}`).fields({ node: true });
    query.exec((results) => {
      clearTimeout(timeout);
      const node = results?.[0]?.node as HTMLCanvasElement | undefined;
      if (typeof node?.toDataURL === 'function') resolve(node);
      else reject(new Error('当前环境无法生成作品图片'));
    });
  });
}

export function createWorkPreview(image: string): { src: string; dispose: () => void } {
  const browser = browserWindow();
  const match = /^data:(image\/(?:jpeg|png));base64,(.+)$/u.exec(image);
  if (!browser || !match || !browser.URL?.createObjectURL) return { src: image, dispose: () => {} };
  const binary = browser.atob(match[2]);
  const bytes = Uint8Array.from(binary, (character) => character.charCodeAt(0));
  const src = browser.URL.createObjectURL(new browser.Blob([bytes], { type: match[1] }));
  return { src, dispose: () => browser.URL.revokeObjectURL(src) };
}

function saveErrorDetails(error: unknown): { code: number; message: string } {
  const detail = error as { errNo?: number; errCode?: number; errMsg?: string; message?: string } | null;
  return { code: Number(detail?.errNo ?? detail?.errCode ?? 0), message: detail?.errMsg ?? detail?.message ?? '' };
}

export async function saveWorkImage(work: SavedWork): Promise<'download' | 'album'> {
  const doc = browserWindow()?.document;
  if (doc?.body && typeof doc.createElement('a').download === 'string') {
    const link = doc.createElement('a');
    const preview = createWorkPreview(work.image);
    link.href = preview.src;
    link.download = '写在风景里.' + (work.image.startsWith('data:image/jpeg') ? 'jpg' : 'png');
    doc.body.appendChild(link);
    link.click();
    link.remove();
    setTimeout(preview.dispose, 1000);
    return 'download';
  }
  const saveToAlbum = (filePath: string) => new Promise<'album'>((resolve, reject) => {
    const timeout = setTimeout(() => reject(new Error('相册保存超时')), 30000);
    try {
      Taro.saveImageToPhotosAlbum({
        filePath,
        success: () => { clearTimeout(timeout); resolve('album'); },
        fail: (error) => { clearTimeout(timeout); reject(error); },
      });
    } catch (error) {
      clearTimeout(timeout);
      reject(error);
    }
  });

  try {
    if (work.file) {
      try {
        return await saveToAlbum(work.file);
      } catch (error) {
        const { code, message } = saveErrorDetails(error);
        if (![112001, 112003, 112099].includes(code) && !/no such file|filepath is invalid/i.test(message)) throw error;
      }
    }

    let filePath: string;
    try {
      filePath = await makeNativeFile(work);
    } catch (error) {
      console.warn('[writing] image file write failed', error);
      throw new Error('无法写入作品图片，请重试。');
    }
    try {
      return await saveToAlbum(filePath);
    } finally {
      if (filePath !== work.file) removeWorkResource(filePath, true);
    }
  } catch (error) {
    const { code, message } = saveErrorDetails(error);
    console.warn('[writing] save to album failed', { code, message });
    if (code === 112095 || /cancel/i.test(message)) throw new Error('保存已取消');
    if (code === 112089 || /system auth deny/i.test(message)) throw new Error('请在手机设置中允许抖音添加照片，再回来保存。');
    if (code === 112079) throw new Error('作品暂未开通相册保存权限。');
    if (code === 112080 || /privacy permission/i.test(message)) throw new Error('请同意隐私授权后再保存图片。');
    if (code === 112090 || /auth deny/i.test(message)) throw new Error('请在作品设置中开启相册权限后重试。');
    if (code === 112002) throw new Error('相册不支持这张图片的格式，请重新生成作品。');
    if (message === '相册保存超时' || message === '无法写入作品图片，请重试。') throw error;
    throw new Error(code ? `图片保存失败（${code}），请重试。` : '无法保存到相册，请重试。');
  }
}

