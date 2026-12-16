export const RATIO = 85.6 / 53.98
export const HOLD_MS = 1500
const distance = (a, b) => Math.hypot(b.x - a.x, b.y - a.y)

export function guide(width, height) {
  const w = Math.min(width, height * RATIO) * 0.84
  const h = w / RATIO
  return [[-1,-1], [1,-1], [1,1], [-1,1]].map(([x,y]) =>
    ({ x: (width + x * w) / 2, y: (height + y * h) / 2 }))
}

// Sort around the centroid, starting at the top left for a landscape card.
function order(points) {
  const cx = points.reduce((v,p) => v + p.x, 0) / 4
  const cy = points.reduce((v,p) => v + p.y, 0) / 4
  const angle = p => Math.atan2(p.y - cy, p.x - cx)
  points.sort((a,b) => angle(a) - angle(b))
  const first = points.reduce((i,p,j) => p.x+p.y < points[i].x+points[i].y ? j : i, 0)
  return [...points.slice(first), ...points.slice(0,first)]
}

export function validQuad(points) {
  return points.every((p,i) => {
    const a = points[(i+1)%4], b = points[(i+2)%4]
    return (a.x-p.x)*(b.y-p.y) - (a.y-p.y)*(b.x-p.x) > 4
  })
}

export function cardGeometry(points) {
  const q = order(points)
  if (!validQuad(q)) return null
  const [top,right,bottom,left] = q.map((p,i) => distance(p, q[(i+1)%4]))
  const ratio = (top + bottom) / (left + right)
  // Average opposite edges for perspective, then allow foreshortening in either axis.
  if (Math.abs(ratio / RATIO - 1) > 0.18 ||
      Math.max(top/bottom, bottom/top, left/right, right/left) > 1.48) return null
  for (let i = 0; i < 4; i++) {
    const p = q[i], a = q[(i+1)%4], b = q[(i+3)%4]
    const cos = ((a.x-p.x)*(b.x-p.x)+(a.y-p.y)*(b.y-p.y)) / (distance(a,p)*distance(b,p))
    if (Math.abs(cos) > 0.43) return null
  }
  return { points:q, ratio }
}

// Track every owned Embind handle, including MatVector.get() and ROI headers.
// No Mats survive a call, even on a rejected contour or a WASM exception.
function scope(run) {
  const handles = []
  const own = obj => { handles.push(obj); return obj }
  try { return run(own) }
  finally {
    for (let i = handles.length - 1; i >= 0; i--) handles[i].delete()
  }
}

function focusScore(cv, gray, points, own) {
  const xs = points.map(p => p.x), ys = points.map(p => p.y)
  const x = Math.min(...xs), y = Math.min(...ys)
  const w = Math.max(...xs)-x, h = Math.max(...ys)-y
  // Exclude the strong outer border so it cannot make a blurry interior look sharp.
  const region = own(gray.roi(new cv.Rect(Math.round(x+w*.17), Math.round(y+h*.22),
    Math.floor(w*.66), Math.floor(h*.56))))
  const lap = own(new cv.Mat()), mean = own(new cv.Mat()), std = own(new cv.Mat())
  cv.Laplacian(region, lap, cv.CV_64F)
  cv.meanStdDev(lap, mean, std)
  return std.data64F[0] ** 2
}

export function detect(cv, canvas) {
  return scope(own => {
    const src = own(cv.imread(canvas))
    const gray = own(new cv.Mat()), edges = own(new cv.Mat()), blurred = own(new cv.Mat())
    const contours = own(new cv.MatVector()), hierarchy = own(new cv.Mat())
    const polygon = own(new cv.Mat()), kernel = own(cv.Mat.ones(3, 3, cv.CV_8U))
    cv.cvtColor(src, gray, cv.COLOR_RGBA2GRAY)
    cv.GaussianBlur(gray, blurred, new cv.Size(5,5), 0)
    cv.Canny(blurred, edges, 38, 110)
    cv.morphologyEx(edges, edges, cv.MORPH_CLOSE, kernel)
    cv.findContours(edges, contours, hierarchy, cv.RETR_LIST, cv.CHAIN_APPROX_SIMPLE)
    let best = null, score = 0
    for (let i = 0; i < contours.size(); i++) {
      const c = contours.get(i)
      try {
        const area = Math.abs(cv.contourArea(c)) / (src.cols * src.rows)
        if (area < .16 || area > .97 || area <= score) continue
        cv.approxPolyDP(c, polygon, .022 * cv.arcLength(c, true), true)
        if (polygon.rows !== 4 || !cv.isContourConvex(polygon)) continue
        const data = polygon.data32S
        const card = cardGeometry([0,2,4,6].map(j => ({x:data[j], y:data[j+1]})))
        if (!card || card.points.some(p => p.x < 2 || p.y < 2 ||
          p.x > src.cols-3 || p.y > src.rows-3)) continue
        const rank = area * (1 - Math.abs(card.ratio / RATIO - 1))
        if (rank > score) {
          best = { points: card.points, area }
          score = rank
        }
      } finally { c.delete() }
    }
    if (best) best.sharp = focusScore(cv, gray, best.points, own) >= 75
    return best
  })
}

export class Stability {
  reset() { this.anchor = null }
  update(card, now, width) {
    if (!card?.sharp || card.area < .32) {
      this.reset()
      return 0
    }
    if (!this.anchor || now - this.last > 350 ||
        card.points.some((p,i) => distance(p,this.anchor[i]) > width * .016)) {
      this.anchor = card.points
      this.start = now
    }
    this.last = now
    return Math.min(1, (now - this.start) / HOLD_MS)
  }
}

export function warp(cv, canvas, points, output) {
  if (!validQuad(points)) throw new Error('Keep all four corners in clockwise order.')
  scope(own => {
    const src = own(cv.imread(canvas)), dst = own(new cv.Mat())
    const w = Math.min(1920, Math.max(1200, Math.round(Math.max(
      distance(points[0],points[1]),distance(points[2],points[3])))))
    const h = Math.round(w / RATIO)
    const from = own(cv.matFromArray(4,1,cv.CV_32FC2,points.flatMap(p => [p.x,p.y])))
    const to = own(cv.matFromArray(4,1,cv.CV_32FC2,[0,0,w-1,0,w-1,h-1,0,h-1]))
    const transform = own(cv.getPerspectiveTransform(from, to))
    cv.warpPerspective(src, dst, transform, new cv.Size(w,h), cv.INTER_CUBIC, cv.BORDER_REPLICATE)
    output.width = w
    output.height = h
    output.getContext('2d').putImageData(new ImageData(new Uint8ClampedArray(dst.data), w, h), 0, 0)
  })
}
