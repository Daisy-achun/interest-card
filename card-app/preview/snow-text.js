import { phaseAt, writingSamples } from './stroke-order'
export const MAX_SNOW_TEXT = 21
export const writingFonts = [
  { id:'natural', name:'自然手写', family:'LetterHand' },
  { id:'soft', name:'圆润手写', family:'SnowHand' },
  { id:'ink', name:'细笔行楷', family:'SandHand' },
  { id:'casual', name:'随性手记', family:'LetterHand' },
]
const sandFont = '"SandHand", "Kaiti SC", KaiTi, serif'
const handFont = '"SnowHand", "Kaiti SC", KaiTi, serif'

function fontFor(material,style) {
  const chosen = writingFonts.find(font => font.id === style)
  return chosen ? `"${chosen.family}", ${handFont}` : material === 'sand' ? sandFont : handFont
}

export function loadSnowTypeface(text,material,style) {
  return document.fonts.load(`400 32px ${fontFor(material,style)}`,text)
}

export function revealOpacity(at,progress) {
  if (progress === undefined || at === undefined) return 1
  return Math.max(0,Math.min(1,(progress-at)*8))
}

function snowTextLines(value,limit) {
  return value.trim().split(/\r?\n/u).flatMap(line => {
    const characters = Array.from(line.trim())
    const lines = []
    while (characters.length) lines.push(characters.splice(0,limit).join(''))
    return lines
  })
}

export function createSnowTextRelief(text,width,height,foregroundLine,velvet,material,style,strokeData={}) {
  const sand = material === 'sand'
  const natural = style === 'natural'
  const font = fontFor(material,style)
  const lines = snowTextLines(text,sand ? 10 : 7)
  const mask = document.createElement('canvas')
  mask.width = Math.ceil(width)
  mask.height = 1
  const ctx = mask.getContext('2d')
  const short = lines.length <= 2 && lines.every(line => Array.from(line).length <= 4)
  const maxSize = velvet && short ? Math.min(133,width*.32,height*.16) : Math.min(65,width*(sand ? .14 : .17),height*.085)
  ctx.font = `400 ${maxSize}px ${font}`
  const longest = Math.max(...lines.map(line => ctx.measureText(line).width))
  const size = maxSize*Math.min(1,width*.72/longest)
  const leading = size*(velvet && short ? 1.11 : 1.27)
  const slantMargin = width*.034
  mask.height = Math.ceil(leading*lines.length+2*slantMargin+12)
  const top = Math.max(foregroundLine+10,Math.round(height*(sand ? .65 : velvet ? .56 : .58)-mask.height/2))
  ctx.font = `400 ${size}px ${font}`
  ctx.textAlign = 'center'
  ctx.textBaseline = 'middle'
  ctx.lineJoin = 'round'
  ctx.lineWidth = Math.max(.4,size*(velvet ? .026 : .012))
  ctx.translate(width/2,mask.height/2)
  const angle = velvet ? -.105 : -.06
  ctx.rotate(angle)
  if (velvet) ctx.filter = 'blur(0.7px)'
  let nextGlyph = 0
  const lineMetrics = lines.map(line => {
    const glyphs = Array.from(line)
    const steps = glyphs.map(character => {
      const start = nextGlyph
      const medians = strokeData[character]
      nextGlyph += medians?.length || 1
      return {start,samples:writingSamples(medians,natural)}
    })
    return { steps, width:ctx.measureText(line).width,
      edges:glyphs.map((_,i) => ctx.measureText(glyphs.slice(0,i+1).join('')).width) }
  })
  const penTimes = natural ? new Float32Array(mask.width*mask.height).fill(Infinity) : null

  function markInk(x,y,radius,at) {
    ctx.beginPath()
    ctx.arc(x,y,radius,0,Math.PI*2)
    ctx.fill()
    const cos=Math.cos(angle), sin=Math.sin(angle)
    const cx=width/2+x*cos-y*sin, cy=mask.height/2+x*sin+y*cos
    for (let sy=Math.max(0,Math.floor(cy-radius));sy<Math.min(mask.height,cy+radius);sy++) {
      for (let sx=Math.max(0,Math.floor(cx-radius));sx<Math.min(mask.width,cx+radius);sx++) {
        if (Math.hypot(sx+.5-cx,sy+.5-cy)>radius) continue
        const pixel=sy*mask.width+sx
        penTimes[pixel]=Math.min(penTimes[pixel],at)
      }
    }
  }

  lines.forEach((line,index) => {
    const y = leading*(index-(lines.length-1)/2)
    if (!natural) {
      ctx.fillText(line,0,y)
      if (!sand) ctx.strokeText(line,0,y)
      return
    }
    const metrics=lineMetrics[index]
    Array.from(line).forEach((character,glyph) => {
      const left=metrics.edges[glyph-1] ?? 0
      const advance=metrics.edges[glyph]-left
      const center=left+advance/2-metrics.width/2
      const {start,samples}=metrics.steps[glyph]
      const lean=.047*Math.sin(start*1.39+glyph*.65)
      const baseline=y+size*.047*Math.sin(start*1.27+index*.8)
      if (!samples.length) {
        ctx.save()
        ctx.translate(center,baseline)
        ctx.rotate(lean)
        ctx.fillText(character,0,0)
        ctx.restore()
        return
      }
      const span=Math.min(advance*.79,size*.75)
      const tall=size*(.73+.05*Math.sin(start*.77))
      let previous
      for (const [u,v,phase] of samples) {
        const hash=phase+start*7
        const x=center+(u-.5)*span+(v-.5)*size*lean+size*.014*Math.sin(hash*10.2)
        const py=baseline+(v-.5)*tall+size*.013*Math.cos(hash*13)
        const at=start+phase
        const along=(phase%1)/.87
        const taper=.64+.36*Math.sin(Math.PI*Math.min(1,along))
        const radius=Math.max(.72,size*(sand ? .020 : .030))*taper*(.90+.13*Math.cos(hash*11))
        if (previous && previous.stroke===Math.floor(phase)) {
          const distance=Math.hypot(x-previous.x,py-previous.y)
          const count=Math.max(1,Math.ceil(distance/(radius*.58)))
          for (let j=1;j<count;j++) {
            const t=j/count
            markInk(previous.x+(x-previous.x)*t,previous.y+(py-previous.y)*t,
              previous.radius+(radius-previous.radius)*t,previous.at+(at-previous.at)*t)
          }
        }
        markInk(x,py,radius,at)
        previous={x,y:py,at,radius,stroke:Math.floor(phase)}
      }
    })
  })

  const {data} = ctx.getImageData(0,0,mask.width,mask.height)
  const stride = mask.width
  const relief = []
  const reach = (size > 90 ? 5 : size > 48 ? 4 : 3)+(velvet ? 2 : 0)
  const neighbors = []
  for (let dy=-reach; dy<=reach; dy++) {
    for (let dx=-reach; dx<=reach; dx++) {
      const distance = Math.hypot(dx,dy)
      if (distance > 0 && distance <= reach) neighbors.push({offset:dy*stride+dx,distance})
    }
  }
  for (let y=reach; y<mask.height-reach; y++) {
    for (let x=reach; x<mask.width-reach; x++) {
      const index = y*stride+x
      const alpha = data[index*4+3]/255
      let outer = 0
      let inside = 0
      let penTime = penTimes?.[index] ?? Infinity
      for (const {offset,distance} of neighbors) {
        const nearby = data[(index+offset)*4+3]/255
        const weight = 1-distance/(reach+.7)
        outer = Math.max(outer,nearby*weight)
        if (penTimes && alpha < .5) penTime = Math.min(penTime,penTimes[index+offset]+distance*.055)
        inside = Math.max(inside,(1-nearby)*weight)
      }
      if (!alpha && !outer) continue
      const variation = .78+.22*Math.sin(x*.4+y*.29)*Math.cos(y*.47)
      const roundedFloor = velvet ? alpha*alpha*(3-2*alpha) : alpha
      const depth = roundedFloor*(sand ? 2.0+2.4*(1-inside) : 1.75+1.5*(1-inside))
      const ridge = outer*(1-alpha)*(sand ? 2.9 : velvet ? 3.35 : 2.7)*variation
      const dx=x-width/2, dy=y-mask.height/2
      const localX=dx*Math.cos(angle)+dy*Math.sin(angle)
      const localY=-dx*Math.sin(angle)+dy*Math.cos(angle)
      const line=Math.max(0,Math.min(lines.length-1,Math.round(localY/leading+(lines.length-1)/2)))
      const metrics=lineMetrics[line]
      const letterX=localX+metrics.width/2
      const match=metrics.edges.findIndex(edge => letterX<=edge)
      const glyph=match<0 ? metrics.edges.length-1 : match
      const startX=metrics.edges[glyph-1] ?? 0
      const within=Math.max(0,Math.min(1,(letterX-startX)/Math.max(1,metrics.edges[glyph]-startX)))
      const vertical=Math.max(0,Math.min(1,localY/leading+(lines.length-1)/2-line+.5))
      const step=metrics.steps[glyph]
      const at=Number.isFinite(penTime) ? penTime : step.start+phaseAt(step.samples,within,vertical,within*.58+vertical*.34)
      relief.push({x,y:top+y,depth,ridge,at})
    }
  }
  return relief
}
