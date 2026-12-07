import { censorImage, type CallOptions } from '@open-dy/ai_coding_sdk/openapi';
import type { ModerationDecision } from './text-moderation';

/** 约 6MB base64，对应压缩后约 4.5MB 原图，避免请求体过大且贴近平台图片体积上限。 */
const MAX_IMAGE_DATA_CHARS = 6 * 1024 * 1024;

function normalizeImageData(raw: string): string | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;
  const withoutPrefix = trimmed.replace(/^data:image\/[a-zA-Z0-9.+-]+;base64,/u, '');
  // 端上 readFile 偶发夹杂空白/换行，需剔除后再校验
  const base64 = withoutPrefix.replace(/\s+/gu, '');
  if (!base64 || /[^A-Za-z0-9+/=]/u.test(base64) || base64.length > MAX_IMAGE_DATA_CHARS) {
    return null;
  }
  return base64;
}

type ImageCensorPayload = {
  err_no?: number;
  error?: number;
  predicts?: { model_name?: string; hit?: boolean }[];
  data?: {
    err_no?: number;
    error?: number;
    predicts?: { model_name?: string; hit?: boolean }[];
  };
};

/**
 * 用户上传图片前置审核：仅在平台返回明确通过后放行。
 * 明确 hit=true → blocked；调用失败 / 空结果 → unavailable。
 */
export async function moderateImage(
  imageData: string,
  options: CallOptions,
): Promise<ModerationDecision> {
  const normalized = normalizeImageData(imageData);
  if (!normalized) return 'unavailable';

  const params = {
    app_id: process.env.APP_ID?.trim() || 'tt09357f88974857ee01',
    image_data: normalized,
  };

  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const result = (await Promise.race([
      censorImage(params, options),
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error('image moderation timeout')), 8000);
      }),
    ])) as ImageCensorPayload;

    const payload = result.data ?? result;
    const errNo = payload.err_no ?? payload.error ?? result.err_no ?? result.error;
    const predicts = payload.predicts ?? result.predicts;
    if (errNo !== 0 || !Array.isArray(predicts) || predicts.length === 0) {
      return 'unavailable';
    }

    let complete = true;
    for (const prediction of predicts) {
      if (prediction?.hit === true) return 'blocked';
      if (prediction?.hit !== false) complete = false;
    }
    return complete ? 'approved' : 'unavailable';
  } catch (error) {
    console.error('[writing] censorImage fail', error);
    return 'unavailable';
  } finally {
    clearTimeout(timer);
  }
}
