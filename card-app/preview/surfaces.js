import { createSnowTextRelief, revealOpacity } from './snow-text'
import { createStampRelief, drawPicture } from './materials'
import { createSnowWorld } from './snow-world'
import { createTerrainRenderer } from './terrain'
const photoUrls = import.meta.glob('./assets/{snow-velvet,snow-wallpaper,snow-moon,snow-yard,snow-hill,snow-morning,sand-wallpaper,sand-pink,sand-fire,sand-sunset-front,sand-sunset-sparks,sand-gold-tide,sand-rose,rain-wallpaper,rain-neon,rain-amber}.jpg',{eager:true,query:'?url',import:'default'})
const photos = new Map()

export function loadScenePhoto(lookId) {
  const url = photoUrls[`./assets/${lookId}.jpg`]
  if (!url) return Promise.resolve(null)
  if (!photos.has(lookId)) {
    photos.set(lookId,new Promise(resolve => {
      const image = new Image()
      image.onload = () => resolve(image)
      image.onerror = () => {
        photos.delete(lookId)
        resolve(null)
      }
      image.src = url
    }))
  }
  return photos.get(lookId)
}

function drawBackdrop(ctx,image,width,height,align) {
  const scale = Math.max(width/image.naturalWidth,height/image.naturalHeight)
  const renderedWidth = image.naturalWidth*scale
  ctx.drawImage(image,(width-renderedWidth)*align,0,renderedWidth,image.naturalHeight*scale)
}

function seeded(seed) {
  return () => {
    seed = (Math.imul(1664525, seed) + 1013904223) >>> 0
    return seed / 4294967296
  }
}

function layer(width, height, scale) {
  const canvas = document.createElement('canvas')
  canvas.width = Math.round(width * scale)
  canvas.height = Math.round(height * scale)
  const context = canvas.getContext('2d')
  context.scale(scale, scale)
  return { canvas, context }
}

function glow(ctx, x, y, radius, center, edge) {
  const gradient = ctx.createRadialGradient(x,y,0,x,y,radius)
  gradient.addColorStop(0,center)
  gradient.addColorStop(1,edge)
  ctx.fillStyle = gradient
  ctx.fillRect(x-radius,y-radius,radius*2,radius*2)
}

function ground(width,height,scale,scene) {
  const texture = layer(width,height,scale)
  const ctx = texture.context
  const snow = scene.id === 'snow'
  const random = seeded(scene.grain)
  const tint = ctx.createLinearGradient(0,0,width,height)
  tint.addColorStop(0,snow ? '#f7fcff' : '#d4b589')
  tint.addColorStop(.48,snow ? '#dcebf3' : '#ba9569')
  tint.addColorStop(1,snow ? '#abc2d5' : '#e9c694')
  ctx.fillStyle = tint
  ctx.fillRect(0,0,width,height)

  for (let i=0; i<28; i++) {
    const x = random()*width
    const y = random()*height
    glow(ctx,x,y,22+random()*74,snow ? '#fffdfc66' : '#75543335',snow ? '#fffdfc00' : '#75543300')
  }
  for (let i=0; i<width*height*.13; i++) {
    const x = random()*width
    const y = random()*height
    const grain = random()
    ctx.fillStyle = grain < .5 ? (snow ? '#648ead19' : '#75513246') : (snow ? '#ffffffad' : '#fff0c87d')
    ctx.fillRect(x,y,.3+grain*1.5,.3+grain*.78)
  }

  if (snow) {
    for (let i=0; i<44; i++) {
      const x = random()*width
      const y = random()*height
      const size = 1+random()*2
      ctx.fillStyle = '#fff'
      ctx.fillRect(x,y,size,.54)
      ctx.fillRect(x+size*.45,y-size*.45,.54,size)
    }
  } else {
    ctx.save()
    ctx.globalAlpha = .32
    ctx.lineWidth = 1
    for (let i=0; i<19; i++) {
      const y = height*.7+i*4.5
      ctx.strokeStyle = i%2 ? '#f2d6a8' : '#b08c66'
      ctx.beginPath()
      ctx.moveTo(-8,y)
      ctx.bezierCurveTo(width*.22,y+16,width*.72,y-34,width+8,y-16)
      ctx.stroke()
    }
    ctx.restore()
  }
  return texture.canvas
}

function windowLayers(width,height,scale,scene,photo) {
  const backdrop = layer(width,height,scale)
  const fog = layer(width,height,scale)
  const random = seeded(scene.grain)
  const ctx = backdrop.context
  if (photo) {
    drawBackdrop(ctx,photo,width,height,.5)
  } else {
    const sky = ctx.createLinearGradient(0,0,0,height)
    sky.addColorStop(0,'#111b36')
    sky.addColorStop(.58,'#26344e')
    sky.addColorStop(1,'#171f32')
    ctx.fillStyle = sky
    ctx.fillRect(0,0,width,height)

    const lights = ['255,158,94','255,222,162','181,106,157','112,178,229','236,141,113']
    for (let i=0; i<48; i++) {
      const x = random()*width
      const y = height*(.18+random()*.82)
      const color = lights[i%lights.length]
      const radius = 3+random()*22
      glow(ctx,x,y,radius,`rgba(${color},.88)`,`rgba(${color},0)`)
      if (i%3===0) {
        ctx.fillStyle = `rgba(${color},.33)`
        ctx.fillRect(x-1,y+2,2,3+random()*15)
      }
    }
  }

  const haze = fog.context
  haze.save()
  haze.filter = `blur(${Math.max(7,width*.021)}px)`
  const overscan = width*.035
  haze.drawImage(backdrop.canvas,-overscan,-overscan,width+2*overscan,height+2*overscan)
  haze.restore()
  const gradient = haze.createLinearGradient(0,0,width,height)
  gradient.addColorStop(0,'#a8b6c684')
  gradient.addColorStop(.63,'#a0aab88c')
  gradient.addColorStop(1,'#8b9ba98f')
  haze.fillStyle = gradient
  haze.fillRect(0,0,width,height)
  for (let i=0; i<width*height*.035; i++) {
    const x = random()*width
    const y = random()*height
    const size = .28+random()*.85
    haze.fillStyle = i%2 ? '#e3f4ff35' : '#253b5950'
    haze.fillRect(x,y,size,size)
  }
  for (let i=0; i<145; i++) {
    const x = random()*width
    const y = random()*height
    const size = .55+Math.pow(random(),4)*5.3
    if (i%7===0) {
      const trail = haze.createLinearGradient(x,y-20,x,y)
      trail.addColorStop(0,'#d4e6f700')
      trail.addColorStop(1,'#d4e6f76b')
      haze.fillStyle = trail
      haze.fillRect(x-.55,y-20,1.1,20)
    }
    haze.beginPath()
    haze.ellipse(x,y,size*.69,size,.12,0,Math.PI*2)
    haze.fillStyle = '#33486160'
    haze.fill()
    haze.beginPath()
    haze.ellipse(x-.19*size,y+.3*size,size*.42,size*.25,.12,0,Math.PI*2)
    haze.fillStyle = '#e2f0fabb'
    haze.fill()
  }
  return { backdrop: backdrop.canvas, fog: fog.canvas }
}

function wipeFog(ctx,points,width,height,brush) {
  const outer = new Path2D()
  const core = new Path2D()
  function mark(x,y,size) {
    outer.moveTo(x+size,y)
    outer.ellipse(x,y,size,size*.84,0,0,Math.PI*2)
    core.moveTo(x+size*.79,y+.6)
    core.ellipse(x,y+.6,size*.79,size*.66,0,0,Math.PI*2)
  }
  const first = points[0]
  mark(first.x*width,first.y*height,brush*.52)
  for (let i=1; i<points.length; i++) {
    const from = points[i-1]
    const to = points[i]
    const dx = (to.x-from.x)*width
    const dy = (to.y-from.y)*height
    const distance = Math.hypot(dx,dy)
    const speed = distance/Math.max(4,(to.time ?? 0)-(from.time ?? 0))
    const slow = 1/(1+speed*2)
    const size = brush*(.36+.18*slow+.10*(to.pressure ?? .45))
    const steps = Math.ceil(distance/2)
    for (let step=1; step<=steps; step++) {
      const t = step/steps
      mark(from.x*width+dx*t,from.y*height+dy*t,size*(1+.05*Math.sin(i+t)))
    }
  }
  ctx.fillStyle = '#0006'
  ctx.fill(outer)
  ctx.fillStyle = '#000e'
  ctx.fill(core)
  trace(ctx,points,width,height,1.3,'#0004',brush*.21)
}

function trace(ctx,points,width,height,brush,color,offset=0) {
  const first = points[0]
  ctx.beginPath()
  ctx.moveTo(first.x*width,first.y*height+offset)
  for (let i=1; i<points.length; i++) {
    const previous = points[i-1]
    const point = points[i]
    ctx.quadraticCurveTo(previous.x*width,previous.y*height+offset,
      (previous.x+point.x)*width/2,(previous.y+point.y)*height/2+offset)
  }
  const last = points.at(-1)
  ctx.lineTo(last.x*width+.01,last.y*height+offset)
  ctx.lineCap = 'round'
  ctx.lineJoin = 'round'
  ctx.lineWidth = brush
  ctx.strokeStyle = color
  ctx.stroke()
}

export function createSurface(canvas,width,height,scene,photo,scale = Math.min(window.devicePixelRatio || 1,2)) {
  canvas.width = Math.round(width*scale)
  canvas.height = Math.round(height*scale)
  const ctx = canvas.getContext('2d')
  ctx.scale(scale,scale)
  ctx.imageSmoothingEnabled = true
  const rain = scene.id === 'rain'
  const velvet = scene.id === 'snow' && scene.look.id === 'snow-velvet'
  const source = rain ? windowLayers(width,height,scale,scene,photo) : photo ?? ground(width,height,scale,scene)
  const groundBase = rain ? null : layer(width,height,scale)
  if (groundBase) {
    if (photo) drawBackdrop(groundBase.context,photo,width,height,velvet ? 0 : scene.look.id === 'snow-wallpaper' ? 1 : .5)
    else groundBase.context.drawImage(source,0,0,width,height)
  }
  const foregroundStart = photo && !rain
    ? (scene.look.snowLine ?? (velvet ? .32 : scene.look.id === 'snow-wallpaper' ? .30 : .27))*Math.max(height,width*photo.naturalHeight/photo.naturalWidth)
    : 0
  const world = !rain && photo ? createSnowWorld(width,height,scale,groundBase.canvas,velvet,scene.look.sunSide ?? (velvet ? 1 : -1),scene.id === 'sand') : null
  canvas.dataset.renderer = world ? 'three' : 'canvas'
  const renderTerrain = groundBase
    ? createTerrainRenderer(width,height,scene.grain,groundBase.canvas,foregroundStart,scene.id,world,velvet)
    : null
  const marks = rain ? layer(width,height,scale) : null
  const wipe = rain ? layer(width,height,scale) : null
  const lettering = new WeakMap()
  const rainReliefs = new WeakMap()
  const brush = Math.max(12,Math.min(21,Math.min(width,height)*.045))

  function erase(target,points) {
    target.globalCompositeOperation = 'destination-out'
    trace(target,points,width,height,brush+15,'#000')
    target.globalCompositeOperation = 'source-over'
  }

  function render(strokes) {
    ctx.clearRect(0,0,width,height)
    if (renderTerrain) {
      ctx.drawImage(groundBase.canvas,0,0,width,height)
      renderTerrain(strokes,ctx)
      for (const stroke of strokes) {
        if (stroke.tool === 'picture') drawPicture(ctx,stroke,width,height)
      }
      return
    }
    const drawn = marks.context
    drawn.clearRect(0,0,width,height)
    ctx.drawImage(source.backdrop,0,0,width,height)
    const mist = wipe.context
    mist.clearRect(0,0,width,height)
    mist.drawImage(source.fog,0,0,width,height)
    const latestText = strokes.findLast(stroke => stroke.tool === 'text')
    for (const stroke of strokes) {
      const {points,tool,size=1} = stroke
      if (tool === 'picture') continue
      if (tool === 'eraser') erase(drawn,points)
      else if (tool === 'pen') wipeFog(drawn,points,width,height,brush*size)
      else if (tool === 'stamp' || stroke === latestText) {
        let mask = stroke.progress === undefined ? lettering.get(stroke) : null
        if (!mask) {
          mask = document.createElement('canvas')
          mask.width = Math.ceil(width)
          mask.height = Math.ceil(height)
          const maskContext = mask.getContext('2d')
          const pixels = maskContext.createImageData(mask.width,mask.height)
          let relief = rainReliefs.get(stroke)
          if (!relief) {
            relief = tool === 'stamp'
              ? createStampRelief(stroke,width,height,true)
              : createSnowTextRelief(stroke.text,width,height,0,true,'rain',stroke.style,stroke.strokeData)
            rainReliefs.set(stroke,relief)
          }
          for (const {x,y,depth,ridge,at} of relief) {
            if (x<0 || y<0 || x>=mask.width || y>=mask.height) continue
            pixels.data[(y*mask.width+x)*4+3] = Math.min(244,depth*92+ridge*16)*revealOpacity(at,stroke.progress)
          }
          maskContext.putImageData(pixels,0,0)
          if (stroke.progress === undefined) lettering.set(stroke,mask)
        }
        drawn.drawImage(mask,0,0,width,height)
      }
    }
    mist.globalCompositeOperation = 'destination-out'
    mist.drawImage(marks.canvas,0,0,width,height)
    mist.globalCompositeOperation = 'source-over'
    ctx.drawImage(wipe.canvas,0,0,width,height)
    for (const stroke of strokes) if (stroke.tool === 'picture') drawPicture(ctx,stroke,width,height)
  }
  render.dispose = () => world?.dispose()
  return render
}
