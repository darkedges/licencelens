// RGBA8, origin at top left. Geometry is independent of document text or jurisdiction.
export const RATIO = 85.6 / 53.98
export const clamp = x => Math.max(0,Math.min(1,x))
export const distance = (a,b) => Math.hypot(a.x-b.x,a.y-b.y)
const cross = (a,b) => a.x*b.y-a.y*b.x
const minus = (a,b) => ({x:a.x-b.x,y:a.y-b.y})
export const validQuad = p => p.length === 4 && p.every((a,i) =>
  cross(minus(p[(i+1)%4],a),minus(p[(i+2)%4],a)) > 4)
export const area = q => Math.abs(q.reduce((v,p,i)=>v+cross(p,q[(i+1)%4]),0))/2

export function cardGeometry(points) {
  if (points.length !== 4) return null
  const cx=points.reduce((s,p)=>s+p.x,0)/4, cy=points.reduce((s,p)=>s+p.y,0)/4
  const angle = p => Math.atan2(p.y-cy,p.x-cx)
  const q = [...points].sort((a,b)=>angle(a)-angle(b))
  if (!validQuad(q)) return null
  const lengths = q.map((p,i)=>distance(p,q[(i+1)%4]))
  if (lengths[0]+lengths[2] < lengths[1]+lengths[3]) {
    q.push(q.shift())
    lengths.push(lengths.shift())
  }
  if (q[1].x < q[0].x) q.push(...q.splice(0,2))
  const [a,b,c,d]=lengths
  const ratio=(a+c)/(b+d)
  const skew=Math.max(...q.map((p,i)=>{
    const u=minus(q[(i+1)%4],p),v=minus(q[(i+3)%4],p)
    return Math.abs(u.x*v.x+u.y*v.y)/(lengths[i]*lengths[(i+3)%4])
  }))
  const error=Math.abs(Math.log(ratio/RATIO))
  const keystone=Math.max(Math.abs(Math.log(a/c)),Math.abs(Math.log(b/d)))
  if(error>.18 || skew>.48 || keystone>.48) return null
  const orientation=Math.atan2(q[1].y-q[0].y,q[1].x-q[0].x)*180/Math.PI
  return {points:q,ratio,orientation,shape:clamp(1-error*1.8-skew*.45-keystone*.32)}
}

function intersect(a,b) {
  const det=cross(a.u,b.u)
  if(Math.abs(det)<.25) return null
  const t=cross(minus(b.p,a.p),b.u)/det
  return {x:a.p.x+t*a.u.x,y:a.p.y+t*a.u.y}
}

// Sample image gradients along the normal, fit total least squares and discard outliers.
function fitEdge(p,end,data,w,h,color,weak=false) {
  const len=distance(p,end), ux=(end.x-p.x)/len, uy=(end.y-p.y)/len
  const radius=weak?5:Math.max(3,Math.min(10,Math.round(len*.02)))
  const n=Math.max(20,Math.min(100,Math.floor(len/4)))
  const samples=[]
  for(let j=0;j<n;j++) {
    const t=(.04+.92*(j+.5)/n)*len
    const x=p.x+t*ux,y=p.y+t*uy
    const threshold=weak?7:11
    let best=threshold,offset=0
    for(let k=-radius;k<=radius;k++) {
      const xx=x-uy*k, yy=y+ux*k
      if(xx<3||yy<3||xx>=w-3||yy>=h-3) continue
      const a=Math.round(yy+ux*2)*w+Math.round(xx-uy*2)
      const b=Math.round(yy-ux*2)*w+Math.round(xx+uy*2)
      let gradient=Math.abs(data[a]-data[b])
      if(color){
        const r=color[4*a]-color[4*b],g=color[4*a+1]-color[4*b+1],blue=color[4*a+2]-color[4*b+2]
        gradient=weak?Math.sqrt(r*r+g*g+blue*blue):Math.max(Math.abs(r),Math.abs(g),Math.abs(blue))
      }
      gradient/=1+(weak?.3:.065)*Math.abs(k)
      if(gradient>best) {best=gradient;offset=k}
    }
    if(best>threshold) samples.push({x:x-uy*offset,y:y+ux*offset})
  }
  let line={p,u:{x:ux,y:uy}}, inliers=samples
  for(let iter=0;iter<2 && inliers.length>=8;iter++) {
    let x=0,y=0,xx=0,xy=0,yy=0
    for(const a of inliers){x+=a.x;y+=a.y}
    x/=inliers.length;y/=inliers.length
    for(const a of inliers){xx+=(a.x-x)**2;xy+=(a.x-x)*(a.y-y);yy+=(a.y-y)**2}
    const theta=Math.atan2(2*xy,xx-yy)/2
    line={p:{x,y},u:{x:Math.cos(theta),y:Math.sin(theta)}}
    inliers=samples.filter(a=>Math.abs(cross(minus(a,line.p),line.u))<2.5)
  }
  return {...line,support:inliers.length/n}
}

function houghCandidates(cv,edges,lines,accept) {
  const min=Math.min(edges.rows,edges.cols)
  cv.HoughLinesP(edges,lines,1,Math.PI/180,Math.round(min*.09),min*.18,min*.04)
  const segments=[]
  const raw=lines.data32S
  for(let i=0;i<raw.length;i+=4) {
    const p={x:raw[i],y:raw[i+1]},v={x:raw[i+2]-p.x,y:raw[i+3]-p.y}
    const l=Math.hypot(v.x,v.y)
    segments.push({p,u:{x:v.x/l,y:v.y/l},l})
  }
  joinSegments(segments,min,accept)
}

function joinSegments(segments,min,accept) {
  const top=segments.sort((a,b)=>b.l-a.l).slice(0,18)
  const pairs=[]
  for(const [i,a] of top.entries()) for(const b of top.slice(i+1)){
    if(Math.abs(cross(a.u,b.u))<.34 && Math.abs(cross(a.u,minus(b.p,a.p)))>min*.2) pairs.push([a,b])
  }
  for(const [i,[a,b]] of pairs.entries()) for(const [c,d] of pairs.slice(i+1)) {
    if(Math.abs(cross(a.u,c.u))<.88) continue
    const q=[intersect(a,c),intersect(a,d),intersect(b,d),intersect(b,c)]
    if(q.every(Boolean)) accept(q)
  }
}

export class Detector {
  constructor(cv) {
    this.cv=cv
    this.buffers=new Map()
  }
  mat(id) {
    if(!this.buffers.has(id)) this.buffers.set(id,new this.cv.Mat())
    return this.buffers.get(id)
  }
  dispose() {for(const mat of this.buffers.values()) mat.delete();this.buffers.clear()}
  detect({data,width:w,height:h},method='hybrid') {
    const start=performance.now(), cv=this.cv
    if(!Number.isInteger(w)||!Number.isInteger(h)||w<32||h<32||w*h>12000000||
      !(data instanceof Uint8Array || data instanceof Uint8ClampedArray)||data.length!==w*h*4)
      throw new RangeError('Expected packed RGBA8 pixels')
    const src=this.mat('src'),gray=this.mat('gray'),smooth=this.mat('smooth'),edges=this.mat('edges')
    src.create(h,w,cv.CV_8UC4)
    src.data.set(data)
    cv.cvtColor(src,gray,cv.COLOR_RGBA2GRAY)
    cv.GaussianBlur(gray,smooth,new cv.Size(5,5),0)
    const enhanced=method==='enhanced',cascade=enhanced||method==='hybrid'
    const reasons=new Set(), candidates=[]
    const inside=p=>p.x>=2&&p.y>=2&&p.x<w-2&&p.y<h-2
    let best=null
    function accept(q,segment=false) {
      const coverage=area(q)/(w*h)
      if(coverage<.065 || coverage>.97) { reasons.add('size');return }
      if(!q.every(inside)) {reasons.add('clipped');return}
      const shape=cardGeometry(q)
      if(!shape) {reasons.add('shape');return}
      if(segment&&candidates.some(c=>c.points.every((p,i)=>distance(p,shape.points[i])<4)))return
      candidates.push({...shape,coverage,segment})
    }
    const pass = mode => {
      const recover=enhanced&&mode==='color'
      const segments=[]
      if(mode==='color'){
        const rgb=this.mat('rgb')
        cv.cvtColor(src,rgb,cv.COLOR_RGBA2RGB)
        cv.GaussianBlur(rgb,rgb,new cv.Size(5,5),0)
        if(recover)cv.Canny(rgb,edges,8,18)
        else cv.Canny(rgb,edges,18,42)
      } else if(mode==='adaptive') cv.adaptiveThreshold(smooth,edges,255,cv.ADAPTIVE_THRESH_GAUSSIAN_C,cv.THRESH_BINARY_INV,31,5)
      else if(mode==='sobel') {
        const dx=this.mat('dx'),dy=this.mat('dy')
        cv.Sobel(smooth,dx,cv.CV_16S,1,0)
        cv.Sobel(smooth,dy,cv.CV_16S,0,1)
        cv.convertScaleAbs(dx,dx)
        cv.convertScaleAbs(dy,dy)
        cv.addWeighted(dx,.5,dy,.5,0,edges)
        cv.threshold(edges,edges,42,255,cv.THRESH_BINARY)
      } else cv.Canny(smooth,edges,32,90)
      if(mode==='hough') houghCandidates(cv,edges,this.mat('lines'),accept)
      else {
        const contours=new cv.MatVector()
        try {
          const poly=this.mat('poly'),hull=this.mat('hull')
          if(!this.buffers.has('kernel')) this.buffers.set('kernel',cv.Mat.ones(3,3,cv.CV_8U))
          cv.morphologyEx(edges,edges,cv.MORPH_CLOSE,this.mat('kernel'))
          cv.findContours(edges,contours,this.mat('hierarchy'),cv.RETR_LIST,cv.CHAIN_APPROX_SIMPLE)
          for(let i=0;i<contours.size();i++){
            const c=contours.get(i)
            try{
              // Gaps can collapse the signed area of an otherwise long border.
              // A hull is only a proposal: all four fitted sides still need pixel support.
              if(Math.abs(cv.contourArea(c))<w*h*.05 &&
                  !(recover&&cv.arcLength(c,false)>Math.min(w,h)*.4)) continue
              if(recover) {
                // Split the original outline before a hull can absorb background clutter.
                cv.approxPolyDP(c,poly,Math.max(2,Math.min(w,h)*.006),true)
                const xy=poly.data32S
                for(let j=0;j<xy.length;j+=2){
                  const k=(j+2)%xy.length
                  const p={x:xy[j],y:xy[j+1]},dx=xy[k]-p.x,dy=xy[k+1]-p.y
                  const l=Math.hypot(dx,dy)
                  if(l>Math.min(w,h)*.16)segments.push({p,l,u:{x:dx/l,y:dy/l}})
                }
              }
              if(cascade) cv.convexHull(c,hull)
              const contour=cascade?hull:c
              cv.approxPolyDP(contour,poly,.023*cv.arcLength(contour,true),true)
              if(poly.rows!==4||!cv.isContourConvex(poly)) {reasons.add('non-quadrilateral');continue}
              const d=poly.data32S
              accept([0,2,4,6].map(j=>({x:d[j],y:d[j+1]})))
            } finally {c.delete()}
          }
        } finally {contours.delete()}
        if(recover)joinSegments(segments,Math.min(w,h),q=>accept(q,true))
      }
      candidates.sort((a,b)=>Number(a.segment)-Number(b.segment)||b.coverage*b.shape-a.coverage*a.shape)
      for(const candidate of candidates.splice(0,12)){
        const edges=candidate.points.map((p,i)=>fitEdge(p,candidate.points[(i+1)%4],smooth.data,w,h,mode==='color'?data:null,enhanced&&mode==='color'))
        const support=edges.map(e=>e.support)
        const boundary=Math.min(...support)
        // Extrapolated intersections can span two unrelated objects. Require
        // continuous support on every recovered side, even before quality gating.
        if(boundary<(recover?.8:.48)) {reasons.add('weak-boundary');continue}
        const refined=edges.map((e,i)=>intersect(edges[(i+3)%4],e))
        if(refined.some(p=>!p||!inside(p))) {reasons.add('clipped');continue}
        const shape=cardGeometry(refined)
        if(!shape) {reasons.add('shape');continue}
        if(cascade && !hasDetail(shape.points,gray.data,w)) {reasons.add('featureless');continue}
        const confidence=.55*shape.shape+.45*support.reduce((s,n)=>s+n)/4
        const coverage=area(shape.points)/(w*h)
        const rank=confidence+.18*coverage
        if(confidence<.6) {reasons.add('low-confidence');continue}
        if(!best||rank>best.rank) best={...shape,confidence,boundary,coverage,rank,method:mode}
      }
    }
    if(cascade) {
      pass('canny')
      if(!best&&!reasons.has('featureless')) pass('adaptive')
      if(!best&&!reasons.has('featureless')) pass('color')
    } else pass(method)
    return {detected:!!best,corners:best?.points??[],confidence:best?.confidence??0,
      orientation:best?.orientation??null,coverage:best?.coverage??0,boundary:best?.boundary??0,
      method:best?.method??null,durationMs:performance.now()-start,
      reasons:best?[]:reasons.size?[...reasons]:['no-candidate']}
  }
}

// A blank screen can have exactly the right aspect ratio. Sample the proposed interior
// in card-relative coordinates, looking for local structure rather than a fixed layout.
function hasDetail([a,b,c,d],gray,w) {
  let detail=0
  for(let i=2;i<30;i++) for(let j=2;j<50;j++) {
    const u=j/52,v=i/32
    const x=(1-v)*(a.x+u*(b.x-a.x))+v*(d.x+u*(c.x-d.x))
    const y=(1-v)*(a.y+u*(b.y-a.y))+v*(d.y+u*(c.y-d.y))
    const k=Math.round(y)*w+Math.round(x)
    if(Math.abs(gray[k+2]-gray[k-2])+Math.abs(gray[k+2*w]-gray[k-2*w])>16 && ++detail>=5) return true
  }
  return false
}
