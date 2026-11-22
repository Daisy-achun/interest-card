import { createWritingSound } from './sound'
import { materialsForScene } from './materials'
import { loadStrokeOrder, strokeCount } from './stroke-order'
import React, { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { createRoot } from 'react-dom/client'
import { createSurface, loadScenePhoto } from './surfaces'
import { loadSnowTypeface, MAX_SNOW_TEXT, writingFonts } from './snow-text'
import './style.css'

function Icon({name}) {
  const shapes = {
    snow: <><path d="M12 2v20M3.34 7l17.32 10m0-10L3.34 17"/><path d="m9 4 3 3 3-3M9 20l3-3 3 3m-10-9 4-1-1-4m11 7-4 1 1 4M5 13l4 1-1 4m11-7-4-1 1-4"/></>,
    sand: <><path d="M3 17c3-3 6 3 9 0s6-3 9 0M3 21c3-3 6 3 9 0s6-3 9 0M8 12a4 4 0 0 1 8 0M12 3v2M5 6l2 2m12-2-2 2"/></>,
    rain: <><rect x="3" y="4" width="18" height="16" rx="3"/><path d="M12 4v16m-5-9 2-3m6 8 2-3m-10 3 1-2"/></>,
    sound: <><path d="M4 9h4l5-4v14l-5-4H4z"/><path d="M16 9a4 4 0 0 1 0 6m2-8a7 7 0 0 1 0 10"/></>,
    mute: <><path d="M4 9h4l5-4v14l-5-4H4z"/><path d="m17 10 4 4m0-4-4 4"/></>,
    materials: <><rect x="3" y="3" width="18" height="18" rx="3"/><path d="M12 7v10m-5-5h10"/></>,
    text: <path d="M4 7V4h16v3M12 4v16m-3 0h6"/>,
    pen: <><path d="m4 20 4-.8L20 7l-3-3L5 16zM14.5 6.5l3 3"/></>,
    eraser: <><path d="m4 14 9-9a2 2 0 0 1 3 0l4 4a2 2 0 0 1 0 3l-8 8H9zM8 10l8 8m-4 2h9"/></>,
    undo: <path d="m8 5-4 4 4 4M4 9h10a5 5 0 0 1 0 10h-3"/>,
    reset: <path d="M4 11a8 8 0 1 1 2 6m-2-6V5m0 6h6"/>,
    save: <><path d="M12 3v12m-4-4 4 4 4-4M5 15v5h14v-5"/></>,
  }
  return <svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">{shapes[name]}</svg>
}

const tips = [
  { id:'fine', label:'细枝', size:.56 },
  { id:'finger', label:'指尖', size:1 },
  { id:'wide', label:'宽笔', size:1.48 },
]

function Simulator() {
  const [scenes,setScenes] = useState([])
  const [selected,setSelected] = useState('snow')
  const [muted,setMuted] = useState(false)
  const [soundOn,setSoundOn] = useState(false)
  const sound = useRef(null)
  const soundIdle = useRef(0)
  const [lookPreferences,setLookPreferences] = useState({})
  const [tool,setTool] = useState('pen')
  const [tip,setTip] = useState('finger')
  const [tipsOpen,setTipsOpen] = useState(false)
  const [stack,setStack] = useState({})
  const [writing,setWriting] = useState(false)
  const [error,setError] = useState(false)
  const [feedback,setFeedback] = useState('')
  const [saving,setSaving] = useState(false)
  const [textOpen,setTextOpen] = useState(false)
  const [materialsOpen,setMaterialsOpen] = useState(false)
  const [pendingMaterial,setPendingMaterial] = useState(null)
  const fileInput = useRef(null)
  const [textDraft,setTextDraft] = useState('')
  const [textBusy,setTextBusy] = useState(false)
  const [fontStyle,setFontStyle] = useState('natural')
  const textFrame = useRef(0)
  const [textError,setTextError] = useState('')
  const textDialog = useRef(null)
  const snowMessage = textDraft.trim().split(/\r?\n/u).map(line => line.trim().replace(/[^\S\n]+/gu,' ')).filter(Boolean).join('\n')
  const textLimit = selected === 'sand' ? 48 : MAX_SNOW_TEXT
  const textCount = Array.from(snowMessage.replace(/\n/gu,'')).length
  const canvas = useRef(null)
  const gesture = useRef(null)
  const twig = useRef(null)
  const paint = useRef(null)
  const frame = useRef(0)
  const committed = useRef([])
  const scene = useMemo(() => {
    const current = scenes.find(item => item.id === selected)
    if (!current) return null
    const look = current.looks.find(item => item.id === lookPreferences[selected]) ?? current.looks[0]
    return {...current,look}
  },[scenes,selected,lookPreferences])
  const strokes = stack[selected] ?? []

  async function load() {
    setError(false)
    try {
      const response = await fetch('/api/dy_card/data')
      if (!response.ok) throw new Error('场景加载失败')
      const data = await response.json()
      setScenes(data.scenes)
    } catch {
      setError(true)
    }
  }

  useEffect(() => { void load() }, [])

  useLayoutEffect(() => {
    committed.current = strokes
    paint.current?.(strokes)
  }, [selected,stack])

  useLayoutEffect(() => {
    if (!scene) return
    const element = canvas.current
    let photo = null
    let disposed = false
    let lastWidth = 0
    let lastHeight = 0
    const resize = (force = false) => {
      const { width,height } = element.getBoundingClientRect()
      if (!width || !height || (force !== true && width === lastWidth && height === lastHeight)) return
      lastWidth = width
      lastHeight = height
      paint.current?.dispose()
      paint.current = createSurface(element,width,height,scene,photo)
      paint.current(gesture.current ? [...committed.current,gesture.current] : committed.current)
    }
    resize()
    void loadScenePhoto(scene.look.id).then(image => {
      if (disposed || !image) return
      photo = image
      resize(true)
    })
    const observer = new ResizeObserver(resize)
    observer.observe(element)
    return () => {
      disposed = true
      observer.disconnect()
      paint.current?.dispose()
      paint.current = null
      cancelAnimationFrame(frame.current)
      cancelAnimationFrame(textFrame.current)
      frame.current = 0
    }
  },[scene])

  useEffect(() => {
    sound.current?.scene(selected)
  },[selected])

  useEffect(() => {
    const silence = () => {
      sound.current?.stop()
      if (document.hidden) void sound.current?.enable(false)
    }
    document.addEventListener('visibilitychange',silence)
    return () => {
      document.removeEventListener('visibilitychange',silence)
      clearTimeout(soundIdle.current)
      sound.current?.dispose()
    }
  },[])

  async function enableSound() {
    try {
      if (!sound.current) {
        sound.current = createWritingSound()
        sound.current?.scene(selected)
      }
      if (!sound.current) return
      await sound.current.enable(true)
      setSoundOn(true)
    } catch {
      setSoundOn(false)
    }
  }

  function toggleSound() {
    if (soundOn && !muted) {
      setMuted(true)
      void sound.current?.enable(false)
    } else {
      setMuted(false)
      void enableSound()
    }
  }

  function playScrape(speed) {
    if (muted || !sound.current) return
    sound.current.rub(speed)
    clearTimeout(soundIdle.current)
    soundIdle.current = window.setTimeout(() => sound.current?.stop(),85)
  }

  function point(event,element) {
    const rect = element.getBoundingClientRect()
    return {
      x: Math.max(0,Math.min(1,(event.clientX-rect.left)/rect.width)),
      y: Math.max(0,Math.min(1,(event.clientY-rect.top)/rect.height)),
      time: event.timeStamp,
      pressure: event.pointerType !== 'mouse' && event.pressure > 0 ? event.pressure : undefined,
    }
  }

  function queuePaint() {
    if (frame.current) return
    frame.current = requestAnimationFrame(now => {
      frame.current = 0
      const current = gesture.current
      if (!current) return
      const pressing = selected !== 'rain' && current.tool === 'pen' && current.points.length === 1
      if (pressing) current.hold = Math.max(0,now-current.points[0].time)
      paint.current?.([...strokes,current])
      if (pressing && current.hold < 720) queuePaint()
    })
  }

  function start(event) {
    if (writing || gesture.current || event.button !== 0) return
    if (!muted) void enableSound()
    if (pendingMaterial) {
      const place = point(event,event.currentTarget)
      if (pendingMaterial.tool === 'stamp' && selected !== 'rain' && place.y < (selected === 'sand' ? scene.look.snowLine ?? .30 : .37)) {
        setFeedback(selected === 'sand' ? '请点近处沙面' : '请点近处雪面')
        return
      }
      update([...strokes,{...pendingMaterial,x:place.x,y:place.y}])
      setPendingMaterial(null)
      return
    }
    if (materialsOpen || (tool === 'eraser' && !strokes.length)) return
    event.currentTarget.setPointerCapture(event.pointerId)
    setTipsOpen(false)
    const startPoint = point(event,event.currentTarget)
    gesture.current = { id:event.pointerId, tool, size:tips.find(item => item.id === tip).size, points:[startPoint] }
    positionTwig(startPoint)
    if (tool === 'pen') playScrape(.08)
    setWriting(true)
    setFeedback('')
    queuePaint()
  }

  function positionTwig(sample) {
    if (!twig.current || selected === 'rain' || tip !== 'fine' || tool !== 'pen') return
    twig.current.style.left = `${sample.x*100}%`
    twig.current.style.top = `${sample.y*100}%`
    twig.current.hidden = false
  }

  function move(event) {
    const current = gesture.current
    if (current?.id !== event.pointerId) return
    const events = event.nativeEvent.getCoalescedEvents?.()
    for (const sample of events?.length ? events : [event]) {
      const next = point(sample,event.currentTarget)
      const last = current.points.at(-1)
      const travel = Math.hypot(next.x-last.x,next.y-last.y)
      if (travel >= .002) {
        current.points.push(next)
        if (current.tool === 'pen') playScrape(travel*500/Math.max(4,next.time-last.time))
      }
    }
    positionTwig(current.points.at(-1))
    queuePaint()
  }

  function end(event) {
    const current = gesture.current
    if (current?.id !== event.pointerId) return
    current.hold = current.points.length === 1 ? Math.max(0,event.timeStamp-current.points[0].time) : 0
    gesture.current = null
    sound.current?.stop()
    if (twig.current) twig.current.hidden = true
    setWriting(false)
    setStack(previous => ({ ...previous,[selected]:[...(previous[selected] ?? []),current] }))
  }

  function update(next) {
    setStack(previous => ({ ...previous,[selected]:next }))
    setFeedback('')
  }

  function openText() {
    setTipsOpen(false)
    setMaterialsOpen(false)
    setPendingMaterial(null)
    setTextError('')
    const previous = strokes.findLast(item => item.tool === 'text')
    setTextDraft(previous?.text ?? '')
    setFontStyle(previous?.style ?? 'natural')
    setTextOpen(true)
  }

  useEffect(() => {
    if (textOpen) textDialog.current?.showModal()
  },[textOpen])

  async function writeText(event) {
    event.preventDefault()
    if (!snowMessage || textCount > textLimit || textBusy) return
    setTextBusy(true)
    setTextError('')
    try {
      const [,strokeData] = await Promise.all([loadSnowTypeface(snowMessage,selected,fontStyle),loadStrokeOrder(snowMessage).catch(() => ({}))])
      const previous = strokes.findLast(item => item.tool === 'text')
      if (previous?.text !== snowMessage || previous?.style !== fontStyle) {
        const inscription = {tool:'text',text:snowMessage,style:fontStyle,strokeData}
        const next = [...strokes,inscription]
        if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
          update(next)
        } else {
          inscription.progress = 0
          update(next)
          setWriting(true)
          const start = performance.now()
          const steps = Math.max(1,strokeCount(snowMessage,strokeData))
          const duration = Math.min(11000,360+steps*108)
          function writeFrame(now) {
            const fraction = Math.min(1,(now-start)/duration)
            if (fraction === 1) {
              delete inscription.progress
              setWriting(false)
              textFrame.current = 0
            } else {
              inscription.progress = fraction*(steps+.2)
              textFrame.current = requestAnimationFrame(writeFrame)
            }
            paint.current?.(next)
          }
          textFrame.current = requestAnimationFrame(writeFrame)
        }
      }
      setTextOpen(false)
    } catch {
      setTextError('字形加载失败，请重试')
    } finally {
      setTextBusy(false)
    }
  }

  function selectMaterial(value) {
    setPendingMaterial(value)
    setMaterialsOpen(false)
    setFeedback('点画面放置')
  }

  async function loadPicture(event) {
    const file = event.target.files?.[0]
    event.target.value = ''
    if (!file) return
    const url = URL.createObjectURL(file)
    try {
      const image = new Image()
      image.src = url
      await image.decode()
      selectMaterial({tool:'picture',image})
    } catch {
      setMaterialsOpen(false)
      setFeedback('无法读取图片，请换一张')
    } finally {
      URL.revokeObjectURL(url)
    }
  }

  async function download() {
    if (saving) return
    setSaving(true)
    setFeedback('')
    try {
      const photo = await loadScenePhoto(scene.look.id)
      if (!photo) throw new Error('Wallpaper photo unavailable')
      const wallpaper = document.createElement('canvas')
      // Render at a phone-sized logical width to retain the natural brush scale.
      const scale = 3
      const render = createSurface(wallpaper,1080/scale,2400/scale,scene,photo,scale)
      let blob
      try {
        render(strokes)
        blob = await new Promise(resolve => wallpaper.toBlob(resolve,'image/png'))
      } finally {
        render.dispose()
      }
      if (!blob) throw new Error('Wallpaper encoding failed')
      const url = URL.createObjectURL(blob)
      const link = document.createElement('a')
      link.href = url
      link.download = `${scene.look.name}手写壁纸.png`
      link.click()
      window.setTimeout(() => URL.revokeObjectURL(url),2000)
      setFeedback('壁纸已生成')
    } catch {
      setFeedback('壁纸生成失败，请重试')
    } finally {
      setSaving(false)
    }
  }

  return <main className={'studio theme-'+selected}>
    <section className="widget-root" aria-label="写字工作台">
      {scene ? <>
        <div className="scene-switcher" aria-label="切换写字场景">
          {scenes.map(item => <button key={item.id} disabled={writing} aria-pressed={item.id===selected} onClick={() => {setSelected(item.id); setTipsOpen(false); setMaterialsOpen(false); setPendingMaterial(null); setFeedback('')}}>
            <Icon name={item.id}/>{item.name}
          </button>)}
        </div>
        <div className={'snow-looks'+(scene.looks.length>3 ? ' snow-looks-extended' : '')} aria-label={scene.name+'背景'}>
          {scene.looks.map(look => <button key={look.id} disabled={writing}
            aria-pressed={scene.look.id===look.id}
            onClick={() => setLookPreferences(previous => ({...previous,[selected]:look.id}))}>{look.name}</button>)}
        </div>
        <button className="sound-toggle" type="button" aria-label={soundOn && !muted ? '关闭声音' : '开启声音'} aria-pressed={soundOn && !muted} onClick={toggleSound}>
          <Icon name={soundOn && !muted ? 'sound' : 'mute'}/>
        </button>
        <div className="writing-area">
          <canvas ref={canvas} data-tool={tool} aria-label={scene.name+'写字画布'}
            onPointerDown={start} onPointerMove={move} onPointerUp={end}
            onPointerCancel={end} onLostPointerCapture={end}/>
          <span ref={twig} className="twig" hidden aria-hidden="true" />
          {!writing && !strokes.length && <div className="canvas-hint">{scene.hint}<small>按住并滑动</small></div>}
        </div>
        {tipsOpen && <div className="tip-panel" aria-label="笔尖粗细">
          {tips.map(item => <button key={item.id} aria-pressed={tip===item.id}
            onClick={() => {setTip(item.id); setTipsOpen(false)}}>
            <span className="tip-sample" style={{height:Math.round(item.size*5)}}/>
            {selected === 'rain' && item.id === 'fine' ? '细笔' : item.label}
          </button>)}
        </div>}
        {textOpen && <dialog ref={textDialog} className="text-dialog" aria-labelledby="snow-text-title"
          onCancel={event => {event.preventDefault(); if (!textBusy) setTextOpen(false)}}>
          <form onSubmit={writeText}>
            <h2 id="snow-text-title">{selected === 'sand' ? '把字写在沙上' : selected === 'rain' ? '把字写在车窗上' : '把字写进雪里'}</h2>
            <label htmlFor="snow-message">名字或短句</label>
            <textarea id="snow-message" autoFocus rows={2} value={textDraft} placeholder={selected === 'sand' ? '比如：下次一起看海' : selected === 'rain' ? '比如：雨会停的' : '比如：等你一起看雪'}
              onChange={event => setTextDraft(event.target.value.slice(0,120))}/>
            <span className="text-count" aria-live="polite" data-over={textCount>textLimit}>{textCount} / {textLimit}</span>
            <div className="font-label">手写字体</div>
            <div className="font-options" aria-label="手写字体">
              {writingFonts.map(font => <button key={font.id} type="button" aria-pressed={fontStyle===font.id}
                disabled={textBusy} onClick={() => setFontStyle(font.id)}>
                <span style={{fontFamily:font.family}}>写</span>{font.name}
              </button>)}
            </div>
            {textError && <p role="alert">{textError}</p>}
            <div className="text-actions">
              <button type="button" disabled={textBusy} onClick={() => setTextOpen(false)}>取消</button>
              <button type="submit" disabled={textBusy || !textCount || textCount>textLimit}>{textBusy ? '正在写字…' : selected === 'sand' ? '写到沙滩上' : selected === 'rain' ? '写到车窗上' : '写到雪地上'}</button>
            </div>
          </form>
        </dialog>}
        {materialsOpen && <section className="material-panel" aria-label="素材">
          <div className="material-heading"><strong>素材</strong><button onClick={() => setMaterialsOpen(false)} aria-label="关闭素材">×</button></div>
          <div className="material-grid">
            {materialsForScene(selected).map(item => <button key={item.id} onClick={() => selectMaterial({tool:'stamp',kind:item.id})}>
              <svg viewBox="0 0 24 24" width="24" height="24" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d={item.path}/></svg>
              {item.name}
            </button>)}
            <button onClick={() => fileInput.current.click()}><Icon name="materials"/>我的图片</button>
          </div>
          <input ref={fileInput} type="file" accept="image/*" hidden onChange={loadPicture}/>
        </section>}
        <nav className="toolbar" aria-label="写字工具">
          <button disabled={writing} onClick={openText}><Icon name="text"/>打字</button>
          <button aria-expanded={materialsOpen} aria-pressed={Boolean(pendingMaterial)} disabled={writing} onClick={() => {
            setTipsOpen(false);setPendingMaterial(null);setFeedback('');setMaterialsOpen(!materialsOpen)
          }}><Icon name="materials"/>素材</button>
          <button aria-pressed={tool==='pen'} aria-expanded={tipsOpen} disabled={writing} onClick={() => {
            setMaterialsOpen(false);setPendingMaterial(null);setFeedback('')
            if (tool === 'pen') setTipsOpen(!tipsOpen)
            else setTool('pen')
          }}><Icon name="pen"/>笔</button>
          <button aria-pressed={tool==='eraser'} disabled={writing} onClick={() => {setTool('eraser'); setTipsOpen(false); setMaterialsOpen(false); setPendingMaterial(null); setFeedback('')}}><Icon name="eraser"/>橡皮</button>
          <button disabled={writing || !strokes.length} onClick={() => update(strokes.slice(0,-1))}><Icon name="undo"/>撤销</button>
          <button disabled={writing || !strokes.length} onClick={() => update([])}><Icon name="reset"/>重写</button>
          
          <button className="save" disabled={saving || writing || !strokes.length} onClick={download}><Icon name="save"/>{saving ? '生成中' : '存壁纸'}</button>
        </nav>
        <span className="feedback" aria-live="polite">{feedback}</span>
      </> : <div className="wait">{error ? <button onClick={load}>加载失败，重试</button> : '正在加载场景…'}</div>}
    </section>
  </main>
}

createRoot(document.getElementById('root')).render(<Simulator/>)
