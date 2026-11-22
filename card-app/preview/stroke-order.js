export async function loadStrokeOrder(text) {
  const response = await fetch('/api/writing/strokes?'+new URLSearchParams({text}))
  if (!response.ok) return {}
  return response.json()
}

export function strokeCount(text,data) {
  return Array.from(text.replace(/\r?\n/gu,'')).reduce((total,char)=>total+(data[char]?.length || 1),0)
}

// Map each typeface's ink to the nearest point on the ordered centerlines.
// The mask still comes from the chosen font, so stroke animation does not replace its shape.
export function writingSamples(medians,preserveAspect=false) {
  if (!medians?.length) return []
  const points = medians.flat()
  const xs=points.map(point=>point[0]), ys=points.map(point=>point[1])
  const minX=Math.min(...xs), maxY=Math.max(...ys)
  const dx=Math.max(1,Math.max(...xs)-minX), dy=Math.max(1,maxY-Math.min(...ys))
  const extent=Math.max(dx,dy)
  const scaleX=preserveAspect ? extent : dx, scaleY=preserveAspect ? extent : dy
  const padX=(1-dx/scaleX)/2, padY=(1-dy/scaleY)/2
  const samples=[]
  medians.forEach((stroke,index)=>{
    const parts=stroke.slice(1).map(([x,y],i)=>Math.hypot(x-stroke[i][0],y-stroke[i][1]))
    const length=parts.reduce((sum,value)=>sum+value,0)
    let travelled=0
    stroke.slice(1).forEach(([x,y],i)=>{
      const [a,b]=stroke[i]
      const n=Math.max(1,Math.ceil(parts[i]/38))
      for(let j=0;j<=n;j++) {
        const t=j/n
        samples.push([(a+(x-a)*t-minX)/scaleX+padX,(maxY-b-(y-b)*t)/scaleY+padY,index+(travelled+parts[i]*t)/Math.max(1,length)*.87])
      }
      travelled+=parts[i]
    })
  })
  return samples
}

export function phaseAt(samples,x,y,fallback) {
  let best=Infinity
  let phase=fallback
  for(const [sx,sy,at] of samples) {
    const distance=(sx-x)**2+(sy-y)**2
    if(distance<best) { best=distance; phase=at }
  }
  return phase
}
