import { Stability, guide, RATIO } from './vision.js'
import {recognise} from './ocr.js'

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
    for(const limit of longest>850?[1024,850]:[850]){
      const ratio=Math.min(1,limit/longest)
      small.width=Math.round(source.width*ratio)
      small.height=Math.round(source.height*ratio)
      small.getContext('2d').drawImage(source,0,0,small.width,small.height)
      const card=await engine.detect(small,side)
      if(card.detected)return scalePoints(card.corners,small,source)
      if(card.licenceScore!==undefined)break
    }
    return null
  } finally { URL.revokeObjectURL(url) }
}
