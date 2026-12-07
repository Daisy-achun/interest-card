/**
 * 触摸事件坐标提取（canvas-2d.md 第 7 节：兼容 touch.x/y、clientX/Y、pageX/Y）。
 * 额外透传指针压力（端上 touch.force 0~1；浏览器压感为 pressure），
 * 供笔迹深浅计算使用；缺省时由渲染核心按 0.45 兜底，与浏览器原型一致。
 */
export interface PointerPoint {
  clientX: number;
  clientY: number;
  force?: number;
}

function toStrength(value: unknown): number | undefined {
  return typeof value === 'number' && value > 0 && value < 1 ? value : undefined;
}

export function getPointerPoint(event: unknown): PointerPoint | null {
  const record = event as Record<string, unknown> | undefined;
  if (!record) return null;
  const touch = record.touches?.[0] ?? record.changedTouches?.[0];
  if (touch && typeof touch === 'object') {
    const { x, y, clientX, clientY, pageX, pageY, force, pressure } = touch as Record<string, unknown>;
    const strength = toStrength(force ?? pressure);
    if (typeof x === 'number' && typeof y === 'number') {
      return { clientX: x, clientY: y, force: strength };
    }
    if (typeof clientX === 'number' && typeof clientY === 'number') {
      return { clientX, clientY, force: strength };
    }
    if (typeof pageX === 'number' && typeof pageY === 'number') {
      return { clientX: pageX, clientY: pageY, force: strength };
    }
  }
  const { clientX, clientY, pageX, pageY, pressure } = record;
  if (typeof clientX === 'number' && typeof clientY === 'number') {
    return { clientX, clientY, force: toStrength(pressure) };
  }
  if (typeof pageX === 'number' && typeof pageY === 'number') {
    return { clientX: pageX, clientY: pageY, force: toStrength(pressure) };
  }
  return null;
}
