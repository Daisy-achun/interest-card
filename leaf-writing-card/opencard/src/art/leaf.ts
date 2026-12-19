export const SIZE = 400
export type Leaf = 'ginkgo' | 'maple'
export type Point = { x: number; y: number }
export type Stroke = { ink: string; points: Point[] }

const maple = [
  [202,318],[169,337],[132,331],[104,351],[110,318],[57,315],[38,303],[15,298],
  [54,274],[78,246],[54,232],[26,181],[11,151],[49,163],[80,161],[113,181],
  [130,176],[122,136],[136,143],[132,108],[156,119],[169,86],[181,63],[197,26],
  [211,63],[228,88],[239,123],[260,112],[253,148],[268,142],[258,179],
  [277,177],[301,160],[342,162],[385,139],[370,181],[349,221],[328,244],
  [347,264],[387,276],[360,296],[311,301],[293,328],[264,321],[236,333],
]

function outline(ctx: CanvasRenderingContext2D, leaf: Leaf) {
  ctx.beginPath()
  if (leaf === 'maple') {
    maple.forEach(([x, y], index) => index ? ctx.lineTo(x, y) : ctx.moveTo(x, y))
  } else {
    ctx.moveTo(208, 309)
    ctx.bezierCurveTo(169, 259, 86, 278, 30, 238)
    ctx.bezierCurveTo(2, 221, 35, 194, 31, 177)
    ctx.bezierCurveTo(26, 163, 54, 152, 57, 130)
    ctx.bezierCurveTo(63, 108, 85, 115, 97, 94)
    ctx.bezierCurveTo(107, 80, 126, 101, 144, 80)
    ctx.bezierCurveTo(156, 66, 179, 83, 191, 79)
    ctx.bezierCurveTo(205, 68, 202, 105, 217, 88)
    ctx.bezierCurveTo(237, 65, 245, 83, 258, 81)
    ctx.bezierCurveTo(276, 77, 278, 95, 296, 97)
    ctx.bezierCurveTo(313, 93, 319, 118, 337, 122)
    ctx.bezierCurveTo(356, 128, 352, 152, 367, 159)
    ctx.bezierCurveTo(391, 180, 371, 207, 369, 216)
    ctx.bezierCurveTo(362, 246, 242, 253, 208, 309)
  }
  ctx.closePath()
}

function trace(ctx: CanvasRenderingContext2D, from: number[], to: number[], bend: number, width: number) {
  ctx.beginPath()
  ctx.moveTo(from[0], from[1])
  ctx.quadraticCurveTo((from[0] + to[0]) / 2 + bend, (from[1] + to[1]) / 2, to[0], to[1])
  ctx.lineWidth = width
  ctx.stroke()
}

export function drawLeaf(ctx: CanvasRenderingContext2D, leaf: Leaf) {
  ctx.clearRect(0, 0, SIZE, SIZE)
  const gold = leaf === 'ginkgo'
  const base = [204, gold ? 301 : 317]
  ctx.save()
  ctx.strokeStyle = gold ? '#aa702c' : '#793826'
  trace(ctx, base, [181, 382], 12, 4)
  ctx.strokeStyle = '#f4c272'
  trace(ctx, base, [181, 382], 12, 1)
  outline(ctx, leaf)
  const color = ctx.createLinearGradient(72, 79, 305, 313)
  color.addColorStop(0, gold ? '#f9cd63' : '#e99c51')
  color.addColorStop(.48, gold ? '#ecab32' : '#c96839')
  color.addColorStop(1, gold ? '#bd7127' : '#923a28')
  ctx.fillStyle = color
  ctx.shadowColor = '#181509'
  ctx.shadowBlur = 15
  ctx.shadowOffsetY = 7
  ctx.fill()
  ctx.shadowBlur = 0
  ctx.shadowOffsetY = 0
  ctx.clip()

  const light = ctx.createRadialGradient(110, 110, 4, 136, 134, 250)
  light.addColorStop(0, gold ? 'rgba(255,238,156,.46)' : 'rgba(255,199,132,.38)')
  light.addColorStop(1, 'rgba(255,226,149,0)')
  ctx.fillStyle = light
  ctx.fillRect(0, 0, SIZE, SIZE)

  if (gold) {
    for (let i = 0; i <= 85; i += 1) {
      const angle = (i / 85) * Math.PI
      const edge = [204 + Math.cos(angle) * 209, 270 - Math.sin(angle) * 226]
      ctx.strokeStyle = i % 3 ? 'rgba(143,92,30,.17)' : 'rgba(255,242,179,.39)'
      trace(ctx, base, edge, Math.cos(angle) * 18, i % 7 === 0 ? 1.35 : .65)
    }
  } else {
    const tips = [[18,153],[130,122],[197,26],[265,122],[389,140],[380,282],[27,295]]
    for (const tip of tips) {
      ctx.strokeStyle = 'rgba(91,29,15,.59)'
      trace(ctx, base, tip, 7, 2.1)
      for (let i = 2; i <= 6; i += 1) {
        const fraction = i / 8
        const x = base[0] + (tip[0] - base[0]) * fraction + 3
        const y = base[1] + (tip[1] - base[1]) * fraction
        ctx.strokeStyle = 'rgba(105,37,18,.33)'
        trace(ctx, [x, y], [x - 50 + i * 2, y - 30], -12, .9)
        trace(ctx, [x, y], [x + 54 - i * 2, y - 25], 12, .9)
      }
    }
  }
  ctx.restore()
}

export function drawInk(ctx: CanvasRenderingContext2D, leaf: Leaf, strokes: Stroke[], seal: boolean, words = '', inscription = '', inscriptionInk = '#321d12') {
  ctx.save()
  outline(ctx, leaf)
  ctx.clip()
  ctx.lineCap = 'round'
  for (const { ink, points } of strokes) {
    const [first, ...rest] = points
    ctx.fillStyle = ink
    ctx.beginPath()
    ctx.arc(first.x, first.y, 2.4, 0, Math.PI * 2)
    ctx.fill()
    let previous = first
    ctx.strokeStyle = ink
    for (const point of rest) {
      const distance = Math.hypot(point.x - previous.x, point.y - previous.y)
      trace(ctx, [previous.x, previous.y], [point.x, point.y], 0, Math.max(2, 5.5 - distance / 10))
      previous = point
    }
  }
  ctx.fillStyle = '#321d12'
  ctx.font = '42px KaiTi, STKaiti, serif'
  const top = leaf === 'ginkgo' ? 154 : 161
  Array.from(words).forEach((character, index) => {
    ctx.fillText(character, index < 2 ? 220 : 159, top + (index % 2) * 53)
  })
  if (inscription) {
    const letters = Array.from(inscription)
    const columns = Math.ceil(letters.length / 3)
    const size = columns > 2 ? 25 : 36
    ctx.fillStyle = inscriptionInk
    ctx.font = `${size}px KaiTi, STKaiti, serif`
    ctx.textAlign = 'center'
    letters.forEach((letter, index) => {
      const column = Math.floor(index / 3)
      const row = index % 3
      const rows = Math.min(3, letters.length - column * 3)
      ctx.fillText(letter, 199 + ((columns - 1) / 2 - column) * (size + 10),
        193 + (row - (rows - 1) / 2) * (size + 7))
    })
  }
  if (seal) {
    ctx.translate(265, leaf === 'ginkgo' ? 209 : 233)
    ctx.rotate(-.09)
    ctx.strokeStyle = '#a72f22'
    ctx.fillStyle = '#a72f22'
    ctx.lineWidth = 2
    ctx.strokeRect(0, 0, 35, 35)
    ctx.font = '22px serif'
    ctx.textAlign = 'left'
    ctx.fillText('秋', 7, 25)
  }
  ctx.restore()
}
