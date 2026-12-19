import { Canvas, Text, View } from '@tarojs/components'
import { Input } from '@open-dy/vibecoding-sdk-taro/ui/input'
import { useEffect, useRef, useState } from 'react'
import { CustomNavSpace } from '@/components/custom-nav-space'
import { toCanvasPoint, useCanvas2D } from '@/lib/canvas-game'
import { getPointerPoint } from '@/lib/pointer'
import { drawInk, drawLeaf, SIZE, type Leaf, type Stroke } from '../../../opencard/src/art/leaf'
import './index.css'

const leaves = [{ id: 'ginkgo', name: '金黄银杏' }, { id: 'maple', name: '铜红枫叶' }] as const
const inks = [{ name: '松烟墨', color: '#302117' }, { name: '朱砂', color: '#952f22' }]
type Mark = { type: 'stroke'; value: Stroke } | { type: 'text'; value: string; ink: string } | { type: 'seal' }

export default function Index() {
  const { ctxRef, canvasRectRef, canvasReady, canvasInitFailed, initCanvas } = useCanvas2D({
    canvasId: 'writing-leaf',
    logicalWidth: SIZE,
    logicalHeight: SIZE,
  })
  const [leaf, setLeaf] = useState<Leaf>('ginkgo')
  const [ink, setInk] = useState(inks[0].color)
  const [marks, setMarks] = useState<Mark[]>([])
  const [panel, setPanel] = useState<'text' | 'ink' | 'clear' | null>(null)
  const [draft, setDraft] = useState('')
  const activeStroke = useRef<Stroke | null>(null)
  const inscription = [...marks].reverse().find((mark): mark is Extract<Mark, { type: 'text' }> => mark.type === 'text')

  useEffect(() => {
    const ctx = ctxRef.current
    if (!canvasReady || !ctx) return
    const strokes = marks.flatMap(mark => mark.type === 'stroke' ? [mark.value] : [])
    drawLeaf(ctx, leaf)
    drawInk(ctx, leaf, strokes, marks.some(mark => mark.type === 'seal'), '', inscription?.value, inscription?.ink)
  }, [ctxRef, canvasReady, leaf, marks, inscription])

  function addPoint(event: unknown, start: boolean) {
    const ctx = ctxRef.current
    const pointer = getPointerPoint(event)
    if (!ctx || !pointer || panel) return
    const point = toCanvasPoint(pointer, canvasRectRef.current, SIZE, SIZE)
    if (start) {
      activeStroke.current = { ink, points: [point] }
      drawInk(ctx, leaf, [activeStroke.current], false)
      return
    }
    const stroke = activeStroke.current
    if (!stroke) return
    const previous = stroke.points[stroke.points.length - 1]
    if (Math.hypot(previous.x - point.x, previous.y - point.y) < 1) return
    stroke.points.push(point)
    drawInk(ctx, leaf, [{ ink: stroke.ink, points: [previous, point] }], false)
  }

  function finishStroke() {
    const stroke = activeStroke.current
    activeStroke.current = null
    if (stroke) setMarks(current => [...current, { type: 'stroke', value: stroke }])
  }

  function placeText() {
    const value = draft.trim().replace(/\s+/g, '')
    if (!value) return
    setMarks(current => [...current, { type: 'text', value, ink }])
    setPanel(null)
  }

  return (
    <View className="leaf-studio">
      <CustomNavSpace />
      <View className="studio-header">
        <Text className="studio-title">在叶子上写字</Text>
        <Text className="studio-leaf-name">{leaves.find(item => item.id === leaf)?.name}</Text>
      </View>

      <View className="studio-workspace">
        <Canvas id="writing-leaf" type="2d" className="studio-canvas"
          onTouchStart={event => addPoint(event, true)}
          onTouchMove={event => addPoint(event, false)}
          onTouchEnd={finishStroke}
          onTouchCancel={finishStroke}
        />
        {canvasInitFailed
          ? <Text className="studio-hint" onClick={() => initCanvas()}>画布未就绪，点这里重试</Text>
          : <Text className="studio-hint studio-hint-pass">{canvasReady ? marks.length ? '' : '在叶面上按住滑动，或点下方「打字」' : '正在铺开叶片…'}</Text>}

        {panel === 'text' ? (
          <View className="studio-sheet">
            <Text className="studio-sheet-title">写一句话</Text>
            <Input className="studio-input" focus adjustPosition={false} maxlength={12} value={draft}
              placeholder="最多 12 个字"
              onInput={event => { setDraft(event.detail.value) }}
              onConfirm={placeText}
              confirmType="done"
            />
            <View className="studio-sheet-actions">
              <Text onClick={() => setPanel(null)}>取消</Text>
              <Text className={draft.trim() ? 'studio-accent' : 'studio-muted'} onClick={placeText}>写上叶面</Text>
            </View>
          </View>
        ) : null}
        {panel === 'ink' ? (
          <View className="studio-sheet studio-sheet-actions">
            {inks.map(option => <Text key={option.color} className={option.color === ink ? 'studio-accent' : ''} onClick={() => {
              setInk(option.color)
              setPanel(null)
            }}>{option.name}</Text>)}
          </View>
        ) : null}
        {panel === 'clear' ? (
          <View className="studio-sheet">
            <Text className="studio-sheet-title">清空这片叶上的文字和印章？</Text>
            <View className="studio-sheet-actions">
              <Text onClick={() => setPanel(null)}>取消</Text>
              <Text className="studio-accent" onClick={() => { setMarks([]); setPanel(null) }}>清空</Text>
            </View>
          </View>
        ) : null}

      </View>

      <View className="studio-nav">
        <View className="studio-scenes">
          {leaves.map(item => (
            <View key={item.id} className={`studio-scene ${leaf === item.id ? 'studio-scene-active' : ''}`}
              onClick={() => { setLeaf(item.id); setPanel(null) }}>
              <Text>{item.name}</Text>
            </View>
          ))}
        </View>
        <View className="studio-tools">
          <Text onClick={() => { setDraft(inscription?.value ?? ''); setPanel('text') }}>打字</Text>
          <Text onClick={() => setPanel(panel === 'ink' ? null : 'ink')}>墨色</Text>
          <Text onClick={() => { setPanel(null); setMarks(current => current.some(mark => mark.type === 'seal') ? current : [...current, { type: 'seal' }]) }}>盖印</Text>
          <Text className={marks.length ? '' : 'studio-muted'} onClick={() => { setPanel(null); setMarks(current => current.slice(0, -1)) }}>撤销</Text>
          <Text className={marks.length ? '' : 'studio-muted'} onClick={() => marks.length > 0 && setPanel('clear')}>重写</Text>
        </View>
      </View>
    </View>
  )
}
