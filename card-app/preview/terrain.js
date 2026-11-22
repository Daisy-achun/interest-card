import { createStampRelief } from './materials'
import { createSnowTextRelief, revealOpacity } from './snow-text'

// The height field is sampled roughly once per CSS pixel. Negative heights
// represent compressed material. Raised grains are stored independently so a
// later pass can cut back through a ridge without piling it up indefinitely.
export function createTerrainRenderer(width, height, grain, background, foregroundStart, material, world, velvet) {
  const surface = document.createElement('canvas')
  surface.width = Math.ceil(width)
  surface.height = Math.ceil(height)
  const cols = surface.width
  const rows = surface.height
  const ctx = surface.getContext('2d')
  ctx.drawImage(background,0,0,cols,rows)
  const albedo = ctx.getImageData(0,0,cols,rows).data
  const sand = material === 'sand'
  const cooling = [-10,-3,9]
  const foregroundLine = Math.ceil(foregroundStart)
  const bed = new Float32Array(cols * rows)
  const bank = new Float32Array(cols * rows)
  const touchedBy = new Uint32Array(cols * rows)
  const originalDepth = new Float32Array(cols * rows)
  const texture = new Float32Array(cols * rows)
  const lettering = new WeakMap()
  const image = ctx.createImageData(cols, rows)
  const radius = Math.max(5, Math.min(velvet ? 14 : 11, cols * (sand ? .017 : velvet ? .027 : .021)))
  let seed = grain
  for (let i = 0; i < texture.length; i++) {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0
    texture[i] = seed / 4294967296
  }

  function stamp(x, y, size, depth, direction, erasing, pass) {
    const distance = erasing ? size * 1.5 : size * (sand ? 1.46 : velvet ? 1.9 : 1.75)
    const vertical = .58 + .32*Math.max(0,Math.min(1,(y-foregroundLine)/Math.max(1,height-foregroundLine)))
    for (let py = Math.max(1,foregroundLine,Math.floor(y-distance*vertical)); py < Math.min(rows-1,y+distance*vertical); py++) {
      for (let px = Math.max(1, Math.floor(x-distance)); px < Math.min(cols-1,x+distance); px++) {
        const index = py*cols+px
        const dx = px-x
        const dy = (py-y)/vertical
        const grainNoise = texture[index]-.5
        const variation = Math.sin(px*.53+py*.38)*.038 + Math.sin(px*.14-py*.21)*.046
        const drift = sand ? variation*1.65 : variation*(velvet ? 2.1 : 1.55)
        const r = Math.hypot(dx,dy)/size + drift + grainNoise*.035
        if (r > distance/size) continue
        if (erasing) {
          bed[index] = 0
          bank[index] = 0
          continue
        }
        if (r < .96) {
          const lip = Math.min(1,(.96-r)*(sand ? 2.75 : velvet ? 2.8 : 4.1))
          const profile = sand ? lip : lip*lip*(3-2*lip)
          if (touchedBy[index] !== pass) {
            touchedBy[index] = pass
            originalDepth[index] = bed[index]
          }
          const prior = -originalDepth[index]
          const compression = depth*profile*(1+grainNoise*.16)
          const extra = prior > .2 ? Math.min(1.35,compression*.48) : compression
          bed[index] = Math.min(bed[index],-Math.min(5.8,prior+extra))
          if (r < .81) bank[index] = 0
          continue
        }
        const cross = direction ? (dx*direction.y-dy*direction.x)/size : .7
        const along = direction ? (dx*direction.x+dy*direction.y)/size : 0
        const side = Math.min(1,Math.abs(cross)+.16)
        const leading = Math.max(0,along-.3)
        const patch = .73+.27*Math.sin(px*.22+py*.29)
        const ridge = Math.max(0,1-Math.abs(r-1.12)/(sand ? .46 : velvet ? .55 : .39))
        const clumps = .46+texture[index]*.29+leading*.4
        const tufts = velvet ? .78+.33*Math.sin(px*.39+py*.33)*Math.cos(py*.52) : 1
        const brokenCrest = sand ? Math.max(.18,patch*(.79+.47*Math.sin(px*.67-py*.72))) : patch*tufts*(.92+.29*Math.sin(px*.61-py*.55))
        bank[index] = Math.max(bank[index],depth*(sand ? .70 : velvet ? .79 : .68)*ridge*side*brokenCrest*clumps)
      }
    }
  }

  function sculpt({points,tool,hold,size:tipSize=1},pass) {
    const erasing = tool === 'eraser'
    const toolRadius = radius*(erasing ? 1.4 : tipSize)
    const first = points[0]
    const force = sample => sample.pressure ?? .45
    const reach = y => .69+.39*Math.max(0,Math.min(1,(y*height-foregroundLine)/Math.max(1,height-foregroundLine)))
    const starter = toolRadius*reach(first.y)*(.76+.32*force(first))
    const dwell = 1.7*(1-Math.exp(-(hold ?? 0)/260))
    const entryDepth = .91+1.35*force(first)+dwell
    stamp(first.x*width,first.y*height,starter,entryDepth,null,erasing,pass)
    for (let i = 1; i < points.length; i++) {
      const from = points[i-1]
      const to = points[i]
      const dx = (to.x-from.x)*width
      const dy = (to.y-from.y)*height
      const distance = Math.hypot(dx,dy)
      if (!distance) continue
      const speed = distance/Math.max(4,(to.time ?? 0)-(from.time ?? 0))
      const slow = 1/(1+speed*1.8)
      const direction = {x:dx/distance,y:dy/distance}
      const steps = Math.ceil(distance/(toolRadius*.23))
      for (let step = 1; step <= steps; step++) {
        const t = step/steps
        const pressure = force(from)*(1-t)+force(to)*t
        const y = from.y+(to.y-from.y)*t
        const travel = Math.min(1,(i-1+t)/3)
        const size = toolRadius*reach(y)*(.68+.34*pressure+.24*slow)
        const depth = (.85+1.53*pressure+1.72*slow)*(.68+.32*travel)
        stamp(from.x*width+dx*t,y*height,size,depth,direction,erasing,pass)
      }
    }
  }

  return (strokes, output) => {
    if (!strokes.length && !world) return
    bed.fill(0)
    bank.fill(0)
    touchedBy.fill(0)
    const currentText = strokes.findLast(stroke => stroke.tool === 'text')
    strokes.forEach((stroke,index) => {
      if (stroke.tool === 'picture') return
      if (stroke.tool !== 'text' && stroke.tool !== 'stamp') {
        sculpt(stroke,index+1)
        return
      }
      if (stroke.tool === 'text' && stroke !== currentText) return
      let relief = lettering.get(stroke)
      if (!relief) {
        relief = stroke.tool === 'stamp'
          ? createStampRelief(stroke,width,height,velvet)
          : createSnowTextRelief(stroke.text,width,height,foregroundLine,velvet,material,stroke.style,stroke.strokeData)
        lettering.set(stroke,relief)
      }
      for (const {x,y,depth,ridge,at} of relief) {
        if (x<1 || x>=cols-1 || y < foregroundLine || y >= rows-1) continue
        const i = y*cols+x
        const grain = (.8+texture[i]*.4)*revealOpacity(at,stroke.progress)
        bed[i] = Math.min(bed[i],-depth*grain)
        bank[i] = depth*grain > 2 ? 0 : Math.max(bank[i],ridge*grain)
      }
    })
    if (world?.draw(bed,bank,output)) return
    image.data.fill(0)
    for (let y = 1; y < rows-1; y++) {
      for (let x = 1; x < cols-1; x++) {
        const i = y*cols+x
        const depth = bed[i]
        const ridge = bank[i]
        if (!depth && !ridge) continue
        const left = bed[i-1]+bank[i-1]
        const right = bed[i+1]+bank[i+1]
        const above = bed[i-cols]+bank[i-cols]
        const below = bed[i+cols]+bank[i+cols]
        // Relight the photographed surface in place so the crystalline texture
        // and local color carry through the compressed floor of the groove.
        const slope = (right-left)*.22+(below-above)*.34
        const packed = Math.max(sand ? -72 : -111,depth*(sand ? 15 : 26))
        const grainContrast = (texture[i]-.5)*(ridge ? 13 : sand ? 10 : 5)
        const wallLight = Math.max(-40,Math.min(40,slope*(sand ? 26 : 24)))
        // A narrow snow ridge catches the sky light, with a shaded face
        // opposite the light. The exposed groove receives mostly cool bounce.
        const crest = sand ? 0 : Math.min(1,ridge)*28
        const light = packed + wallLight + grainContrast + crest
        const pixel = i*4
        const exposed = sand ? 0 : Math.min(1,-depth/2.4)
        for (let channel=0; channel<3; channel++) {
          const original = albedo[pixel+channel]
          image.data[pixel+channel] = original + light*(original/225) + cooling[channel]*exposed
        }
        const foreground = Math.min(1,(y-foregroundLine)/9)
        image.data[pixel+3] = foreground*Math.min(255,Math.abs(depth)*200+ridge*215)
      }
    }
    ctx.putImageData(image,0,0)
    output.drawImage(surface,0,0,width,height)
  }
}
