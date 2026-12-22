import { RATIO, distance, validQuad, clamp } from './detector.js'
import {scalarEnergy} from './focus.js'
export { RATIO, validQuad }
export const HOLD_MS = 1500
export const MIN_FOCUS = 105

export function guide(width, height) {
  const w = Math.min(width, height * RATIO) * 0.84
  const h = w / RATIO
  return [[-1,-1], [1,-1], [1,1], [-1,1]].map(([x,y]) =>
    ({ x: (width + x * w) / 2, y: (height + y * h) / 2 }))
}


// Explicitly scoped transform allocations. The returned bytes never alias the WASM heap.
export function project(cv,src,points,dst,w,h) {
  if(!validQuad(points)) throw new Error('Invalid corner order')
  const handles=[]
  const own=m=>{handles.push(m);return m}
  try {
    const from=own(cv.matFromArray(4,1,cv.CV_32FC2,points.flatMap(p=>[p.x,p.y])))
    const to=own(cv.matFromArray(4,1,cv.CV_32FC2,[0,0,w-1,0,w-1,h-1,0,h-1]))
    const transform=own(cv.getPerspectiveTransform(from,to))
    cv.warpPerspective(src,dst,transform,new cv.Size(w,h),src.channels()===1?cv.INTER_LINEAR:cv.INTER_CUBIC,cv.BORDER_REPLICATE)
  } finally {for(const m of handles)m.delete()}
}

export function warp(cv,frame,points) {
  const w=Math.min(1920,Math.max(1200,Math.round(Math.max(
    distance(points[0],points[1]),distance(points[2],points[3])))))
  const h=Math.round(w/RATIO)
  const src=cv.matFromImageData(frame)
  let dst
  try {
    dst=new cv.Mat()
    project(cv,src,points,dst,w,h)
    return {data:new Uint8ClampedArray(dst.data),width:w,height:h}
  } finally {dst?.delete();src.delete()}
}

// The title model and quality gates share this rectification on a live frame.
// Borrowed worker-owned Mat, valid up to the next projection or release.
export function cardPatch(engine,corners) {
  const w=384,h=Math.round(w/RATIO),patch=engine.mat('quality')
  project(engine.cv,engine.mat('gray'),corners,patch,w,h)
  return patch
}

export function focusScore(engine,patch){
  const {cols:w,rows:h}=patch
  return (engine.energy||scalarEnergy)(patch.data,w,h)/((w-16)*(h-16))
}

export function quality(engine,d,prepared,measuredFocus) {
  if(!d.detected) return {ready:false,score:0,reasons:d.reasons}
  const patch=prepared??cardPatch(engine,d.corners)
  const w=patch.cols,h=patch.rows
  const a=patch.data
  const focus=measuredFocus??focusScore(engine,patch)
  let count=0,total=0,white=0,dark=0
  const tiles=new Uint32Array(12*8)
  for(let y=8;y<h-8;y++) for(let x=8;x<w-8;x++) {
    const k=y*w+x,v=a[k]
    if(v>=251){white++;tiles[Math.floor(y*8/h)*12+Math.floor(x*12/w)]++}
    if(v<22) dark++
    total+=v;count++
  }
  const exposure=total/count,clipping=white/count
  // Local saturation significantly above the global background suggests specular glare.
  const hotspot=Math.max(...tiles)*96/(w*h)
  const glare=clipping>.006 && hotspot>.55 && hotspot-clipping>.4 && exposure<246
  const reasons=[]
  if(d.coverage<.26) reasons.push('Move closer')
  if(d.boundary<.87) reasons.push('Uncover all edges')
  if(exposure<85||dark/count>.4) reasons.push('Add light')
  if(exposure>246||clipping>.68) reasons.push('Reduce exposure')
  if(glare) reasons.push('Tilt to avoid glare')
  if(focus<MIN_FOCUS) reasons.push('Hold steady to focus')
  if(d.confidence<.74) reasons.push('Square up the card')
  const score=Math.min(d.confidence,clamp(focus/130),clamp(d.coverage/.32),d.boundary,
    clamp(exposure/100),clamp((255-exposure)/14),glare?.25:1)
  return {focus,exposure,clipping,hotspot,glare,score,reasons,ready:!reasons.length && score>=.72}
}

export class Stability {
  reset(){this.anchor=null;this.last=null;this.since=null}
  update(d,q,time,width) {
    const points=d.corners.map(p=>({x:p.x/width,y:p.y/width}))
    if(!d.detected||!q.ready||time-this.time>350||time<=this.time) this.reset()
    this.time=time
    if(!d.detected||!q.ready) return {progress:0,motion:null,score:0}
    const delta=set=>Math.max(...points.map((p,i)=>distance(p,set[i])))
    const motion=this.last?delta(this.last):0
    if(!this.anchor||delta(this.anchor)>.016||motion>.012) {
      this.anchor=points
      this.since=time
    }
    this.last=points
    const progress=clamp((time-this.since)/HOLD_MS)
    return {motion,progress,score:q.score*progress}
  }
}
