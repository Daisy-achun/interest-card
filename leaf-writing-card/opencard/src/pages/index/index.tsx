import { useEffect, useRef, useState } from 'react'
import { Canvas, Text, View } from '@tarojs/components'
import { useCardTaro, useReady } from '@tarojs/taro'
import { drawInk, drawLeaf, SIZE, type Leaf } from '../../art/leaf'
import './index.css'

type CanvasQuery = {
  select: (selector: string) => { fields: (options: { node: boolean; size: boolean }) => void }
  exec: (callback: (result: Array<{ node?: HTMLCanvasElement }>) => void) => void
}

const phrases = ['平安喜乐', '一路生花', '顺问冬安']

export default function IndexPage() {
  const taro = useRef<openCardTaro>()
  const context = useRef<CanvasRenderingContext2D>()
  const [ready, setReady] = useState(false)
  const [failed, setFailed] = useState(false)
  const [mounted, setMounted] = useState(false)
  const [hasTaro, setHasTaro] = useState(false)
  const [leaf, setLeaf] = useState<Leaf>('ginkgo')
  const [writing, setWriting] = useState({ phrase: 0, count: 0 })
  const [seal, setSeal] = useState(false)

  useCardTaro(instance => {
    taro.current = instance
    setHasTaro(true)
  })
  useReady(() => setMounted(true))

  useEffect(() => {
    if (!mounted || !hasTaro) return
    let disposed = false
    let timer: ReturnType<typeof setTimeout>
    function init(attempt: number) {
      const query = taro.current?.createSelectorQuery() as unknown as CanvasQuery | undefined
      const retry = () => {
        if (attempt < 8) timer = setTimeout(() => init(attempt + 1), 150)
        else setFailed(true)
      }
      if (!query) return retry()
      query.select('#leaf-preview').fields({ node: true, size: true })
      query.exec(result => {
        if (disposed) return
        const canvas = result?.[0]?.node
        if (!canvas) return retry()
        const ctx = canvas.getContext('2d')
        if (!ctx) return retry()
        canvas.width = SIZE
        canvas.height = SIZE
        context.current = ctx
        setReady(true)
      })
    }
    init(0)
    return () => {
      disposed = true
      clearTimeout(timer)
    }
  }, [mounted, hasTaro])

  useEffect(() => {
    const ctx = context.current
    if (!ready || !ctx) return
    drawLeaf(ctx, leaf)
    drawInk(ctx, leaf, [], seal, phrases[writing.phrase].slice(0, writing.count))
  }, [ready, leaf, writing, seal])

  return (
    <View className="widget-root leaf-widget">
      <View className="widget-body leaf-body" __lynx_timing_flag="__lynx_timing_actual_fmp">
        <Text className="leaf-instruction">
          {failed ? '可进入落地页继续写字' : writing.count ? phrases[writing.phrase].slice(0, writing.count) : '点一下，在秋叶上落一笔'}
        </Text>
        <View className="leaf-stage">
          <Canvas id="leaf-preview" type="2d" className="leaf-canvas" />
        </View>
      </View>
      <View className="widget-footer leaf-actions">
        <View className="leaf-button" onClick={() => setLeaf(value => value === 'ginkgo' ? 'maple' : 'ginkgo')}><Text className="leaf-button-text">换叶</Text></View>
        <View className="leaf-button leaf-primary" onClick={() => {
          if (ready) setWriting(value => value.count === 4
            ? { phrase: (value.phrase + 1) % phrases.length, count: 1 }
            : { ...value, count: value.count + 1 })
        }}><Text className="leaf-button-text">落墨</Text></View>
        <View className="leaf-button" onClick={() => ready && setSeal(value => !value)}><Text className="leaf-button-text">{seal ? '收印' : '盖印'}</Text></View>
      </View>
    </View>
  )
}
