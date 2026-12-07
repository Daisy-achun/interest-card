/**
 * 兴趣卡落地页 CardData 响应解析。
 *
 * Network.request resolve 的是 Taro.request 结果 { statusCode, data, header }，
 * data 为响应体；/api/dy_card/data 响应体是 { success: true, data: "<CardData JSON>" } 壳。
 * 这里统一解壳并校验，卡面侧同类逻辑见 opencard/src/services/card-data.ts。
 */

import type { CardData } from './types';

function parseJsonString(raw: string): unknown | null {
  try {
    return JSON.parse(raw);
  } catch {
    return null;
  }
}

function isCardDataShape(value: unknown): value is CardData {
  if (!value || typeof value !== 'object') return false;
  const record = value as Record<string, unknown>;
  return typeof record.contractVersion === 'string' && !!record.views && typeof record.views === 'object';
}

function unwrapBody(raw: unknown): unknown {
  if (!raw || typeof raw !== 'object') return raw;

  // Taro.request 响应对象：{ statusCode, data, header }
  const record = raw as Record<string, unknown>;
  if (typeof record.statusCode === 'number' && 'data' in record && !isCardDataShape(record)) {
    return record.data;
  }
  return record;
}

/** 把 Network.request 的返回值解壳为 CardData；非法结构返回 null。 */
export function parseCardDataResponse(raw: unknown): CardData | null {
  let current = unwrapBody(raw);
  if (typeof current === 'string') {
    current = parseJsonString(current);
  }

  if (isCardDataShape(current)) {
    return current;
  }

  // { success: true, data: "<json 字符串>" } 壳
  if (current && typeof current === 'object') {
    const body = current as Record<string, unknown>;
    if (body.success !== false && typeof body.data === 'string') {
      const inner = parseJsonString(body.data);
      if (isCardDataShape(inner)) return inner;
    }
    if (body.success !== false && body.data && typeof body.data === 'object') {
      const inner = body.data;
      if (isCardDataShape(inner)) return inner;
    }
  }

  return null;
}
