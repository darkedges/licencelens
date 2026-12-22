import { Stability, guide, RATIO } from './vision.js'
import {recognise} from './ocr.js'
import {titleBand} from './normalise.js'

export function scalePoints(points, src, dst) {
  return points.map(p => ({x:p.x * dst.width/src.width, y:p.y * dst.height/src.height}))
}

function sample(input, output) {
  const w = input.videoWidth || input.width, h = input.videoHeight || input.height
  const width = Math.min(w, h * (output.width / output.height))
  const height = width * (output.height / output.width)
  output.getContext('2d', {willReadFrequently:true}).drawImage(input,
    (w-width)/2, (h-height)/2, width, height, 0, 0, output.width, output.height)
}

export function outline(canvas, points, color, progress = 0) {
  const ctx = canvas.getContext('2d')
  ctx.clearRect(0,0,canvas.width,canvas.height)
  ctx.beginPath()
  ctx.rect(0,0,canvas.width,canvas.height)
  ctx.moveTo(points[0].x,points[0].y)
  for (const {x,y} of points) ctx.lineTo(x,y)
  ctx.closePath()
  ctx.fillStyle = '#08142b68'
  ctx.fill('evenodd')
  ctx.beginPath()
  for (const {x,y} of points) ctx.lineTo(x,y)
  ctx.closePath()
  ctx.strokeStyle = color
  ctx.lineWidth = 4
  ctx.lineJoin = 'round'
  ctx.stroke()
  if (progress) {
    ctx.fillStyle = color
    ctx.fillRect(0,0,canvas.width * progress,7)
  }
}

export function camera(engine,video,overlay,status,source,onFrame,onError) {
  const small = document.createElement('canvas')
  small.width = overlay.width = 720
  small.height = overlay.height = Math.round(720/RATIO)
  const stability = new Stability()
  let side='front',headingCheck,unconfirmed=false
  let generation = 0, raf, stream, lastTime, lastVideoTime, capturing=false, averageMs=45

  function stop() {
    generation++
    headingCheck?.abort()
    headingCheck=null
    unconfirmed=false
    capturing=false
    cancelAnimationFrame(raf)
    stream?.getTracks().forEach(t => t.stop())
    stream = null
    video.srcObject = null
    stability.reset()
    overlay.getContext('2d').clearRect(0,0,overlay.width,overlay.height)
  }

  function fail(message) {
    stop()
    onError(message)
  }


  function detectSmall(){
    return engine.detect(small,side)
  }

  async function capture(automatic=false) {
    if(capturing||!stream||!video.videoWidth||video.readyState<2) return
    const id=generation
    capturing=true
    cancelAnimationFrame(raf)
    try {
      source.width=Math.round(Math.min(1920,video.videoWidth,video.videoHeight*RATIO))
      source.height=Math.round(source.width/RATIO)
      sample(video,source)
      sample(source,small)
      const d=await detectSmall()
      if(id!==generation)return
      if(automatic && (!d.quality.ready || stability.update(d,d.quality,performance.now(),small.width).progress<1)){
        capturing=false
        stability.reset()
        raf=requestAnimationFrame(tick)
        return
      }
      const points=d.detected?scalePoints(d.corners,small,source):null
      let prepared
      if(automatic&&side==='front'){
        status.textContent='Checking licence heading…'
        prepared=await engine.warp(source,points)
        if(id!==generation)return
        const controller=new AbortController()
        headingCheck=controller
        const timer=setTimeout(()=>controller.abort(),15000)
        try {
          const fields=await recognise({front:prepared},engine,controller.signal,()=>{},{headingOnly:true})
          unconfirmed=!fields.document_type.value
        } catch {
          if(id===generation)unconfirmed=true
        } finally {clearTimeout(timer)}
        if(id!==generation)return
        headingCheck=null
        if(unconfirmed){
          // Avoid an endless OCR loop on a stationary non-licence. A fresh
          // candidate or a deliberate manual capture starts a new attempt.
          source.width=0
          capturing=false
          stability.reset()
          raf=requestAnimationFrame(tick)
          return
        }
      }
      stop()
      onFrame(points,prepared)
    } catch {
      if(id===generation)fail('Could not process this frame. Try again or choose a photo.')
    }
  }

  async function tick(now) {
    if(!stream||capturing)return
    const id=generation
    if(now-lastTime>=Math.max(80,averageMs*1.2)&&video.readyState>=2&&video.currentTime!==lastVideoTime){
      lastTime=now
      lastVideoTime=video.currentTime
      try{
        sample(video,small)
        const d=await detectSmall()
        if(id!==generation||capturing)return
        if(!d.detected)unconfirmed=false
        averageMs=averageMs*.8+.2*d.durationMs
        const progress=unconfirmed?0:stability.update(d,d.quality,now,small.width).progress
        const pts=d.detected?scalePoints(d.corners,small,overlay):guide(overlay.width,overlay.height)
        outline(overlay,pts,progress>0?'#36ed93':'#ffbd44',progress)
        status.textContent=unconfirmed?'Heading unclear · retry or capture manually':
          d.reasons.includes('unclear-licence-title')?'Show the driver licence heading':
          d.reasons.includes('non-licence-layout')?'Check the licence or capture manually':
          !d.detected?'Align all four corners':!d.quality.ready?
          d.quality.reasons[0]||'Improve image quality':'Hold still · '+Math.round(progress*100)+'%'
        if(progress>=1)return capture(true)
        // Do not resize during a lock. Hysteresis prevents oscillating between resolutions.
        if(!progress){
          const next=averageMs>70?480:averageMs<30?720:small.width
          if(next!==small.width){small.width=next;small.height=Math.round(next/RATIO)}
        }
      } catch {
        if(id===generation) fail('Scanner processing failed. Reload the page.')
        return
      }
    }
    raf=requestAnimationFrame(tick)
  }

  async function start(nextSide='front') {
    stop()
    side=nextSide
    const id = generation
    if (!navigator.mediaDevices?.getUserMedia)
      return fail('Camera unavailable. Open this page over HTTPS or localhost, or choose a photo.')
    try {
      const next = await navigator.mediaDevices.getUserMedia({
        video:{facingMode:'environment',width:{ideal:2560},height:{ideal:1440}}, audio:false
      })
      if (id !== generation) return next.getTracks().forEach(t => t.stop())
      stream = next
      stream.getVideoTracks()[0].onended = () => {
        if (generation === id) fail('Camera disconnected. Please restart it.')
      }
      video.srcObject = stream
      await video.play()
      if (generation !== id) return
      lastTime = -Infinity
      lastVideoTime = -1
      raf = requestAnimationFrame(tick)
    } catch (e) {
      if (generation !== id) return
      fail(e.name === 'NotAllowedError' ? 'Camera access denied. Allow camera access in site settings or choose a photo.'
        : e.name === 'NotFoundError' ? 'No camera found. Choose a photo instead.'
        : 'Camera unavailable. Close other camera apps, then retry or choose a photo.')
    }
  }
  return {start,stop,capture}
}

// A long printed stripe can outvote the actual border on textured surfaces.
// If the crop ends on the stripe, measure the intact opposite inset and
// recover just the missing margin before rendering the full-resolution crop.
export function restoreInset(frame,points,source){
  const band=titleBand(frame)
  if(!band)return points
  const {width:w,height:h,data}=frame
  const fromBottom=band.inverted
  const gap=fromBottom?h-band.end:band.start
  if(gap>w*.012)return points
  const blue=x=>{
    let n=0
    for(let y=band.start;y<band.end;y++){
      const p=4*(y*w+x)
      if(data[p+2]-data[p+1]>26&&data[p+2]-data[p]>18)n++
    }
    return n>(band.end-band.start)*.55
  }
  let l=0,r=0
  while(l<w&&!blue(l))l++
  while(r<w&&!blue(w-1-r))r++
  const inset=Math.max(l,r)
  if(inset<w*.02||inset>w*.075)return points
  const pixels=source.getContext('2d').getImageData(0,0,source.width,source.height).data
  // The detected line may cut through the stripe itself. Walk outwards
  // on the source image until the coloured ink ends.
  function overshoot(left){
    const edge=left?[0,3]:[1,2]
    const row=(band.start+band.end)/(2*h)
    const point=(a,b)=>({x:a.x+row*(b.x-a.x),y:a.y+row*(b.y-a.y)})
    const p=point(...edge.map(i=>points[i])),q=point(...edge.map(i=>points[i^1]))
    let d=0
    for(;d<inset;d++){
      const x=Math.round(p.x+d*(p.x-q.x)/w),y=Math.round(p.y+d*(p.y-q.y)/w)
      const i=4*(y*source.width+x)
      if(x<0||y<0||x>=source.width||y>=source.height||pixels[i+2]-pixels[i+1]<26)break
    }
    return d
  }
  if(!l)l=-overshoot(true)
  if(!r)r=-overshoot(false)
  const expanded=points.map((p,i)=>{
    const across=points[i^1],opposite=points[3-i]
    const dx=(inset-(i===0||i===3?l:r))/w
    const dy=(i>=2)===fromBottom?(inset-gap)/h:0
    return {x:p.x+dx*(p.x-across.x)+dy*(p.x-opposite.x),
      y:p.y+dx*(p.y-across.y)+dy*(p.y-opposite.y)}
  })
  return expanded.every(p=>p.x>=0&&p.y>=0&&p.x<source.width&&p.y<source.height)?expanded:points
}

export async function loadImage(file,engine,source,side='front') {
  const url = URL.createObjectURL(file)
  try {
    const image = new Image()
    image.src = url
    await image.decode()
    const scale = Math.min(1,2240/Math.max(image.naturalWidth,image.naturalHeight))
    source.width = Math.round(image.naturalWidth * scale)
    source.height = Math.round(image.naturalHeight * scale)
    source.getContext('2d',{willReadFrequently:true}).drawImage(image,0,0,source.width,source.height)
    const small = document.createElement('canvas')
    // Keep more edge detail on stills. A paper edge can otherwise win over
    // the card boundary after downsampling. Retry geometry misses only.
    const longest=Math.max(source.width,source.height)
    const shortest=Math.min(source.width,source.height)
    // Downsampling suppresses short, high-frequency edges on fabric. Only
    // try smaller scales when no quadrilateral reached the classifier.
    let previous=Infinity
    for(const ratio of [Math.min(1,1024/longest),850/longest,448/shortest,320/shortest]){
      if(ratio>=previous)continue
      previous=ratio
      small.width=Math.round(source.width*ratio)
      small.height=Math.round(source.height*ratio)
      small.getContext('2d').drawImage(source,0,0,small.width,small.height)
      const card=await engine.detect(small,side)
      if(card.detected){
        const points=scalePoints(card.corners,small,source)
        if(side==='front'&&ratio<=448/shortest)
          return restoreInset(await engine.warp(source,points),points,source)
        return points
      }
      if(card.licenceScore!==undefined)break
    }
    return null
  } finally { URL.revokeObjectURL(url) }
}
