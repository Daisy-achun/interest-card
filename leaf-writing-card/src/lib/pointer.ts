export type PointerPoint = {
  clientX: number
  clientY: number
}

export function getPointerPoint(e: any): PointerPoint | null {
  const touch = e?.touches?.[0] || e?.changedTouches?.[0]
  const x = touch?.clientX ?? touch?.pageX ?? touch?.x ?? e?.clientX ?? e?.pageX
  const y = touch?.clientY ?? touch?.pageY ?? touch?.y ?? e?.clientY ?? e?.pageY

  if (typeof x !== "number" || typeof y !== "number") return null
  return { clientX: x, clientY: y }
}

/**
 * 鼠标拖拽兼容层已移除；兴趣卡落地页仅使用触摸事件。
 * 保留空实现，避免历史引用直接炸编译。
 */
export function getMouseDragBindProps(_params: {
  enabled?: boolean
  onStart?: (e: any) => void
  onMove: (e: any) => void
  onEnd?: () => void
}) {
  return {}
}
