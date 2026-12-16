import { detect, Stability, guide, RATIO } from './vision.js'

export function loadOpenCV() {
  return new Promise((resolve,reject) => {
    const timer = setTimeout(() => reject(new Error('Scanner timed out.')), 45000)
    const script = document.createElement('script')
    script.async = true
    script.src = './opencv.js'
    script.onerror = reject
    script.onload = () => {
      const ready = cv => {
        clearTimeout(timer)
        // This OpenCV build is itself a thenable. Wrap it to avoid Promise recursion.
        if (cv?.Mat) resolve({cv})
        else reject(new Error('OpenCV unavailable.'))
      }
      if (window.cv?.then) window.cv.then(ready, reject)
      else if (window.cv?.Mat) ready(window.cv)
      else if (window.cv) window.cv.onRuntimeInitialized = () => ready(window.cv)
      else reject(new Error('No WASM runtime.'))
    }
    document.head.append(script)
  })
}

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

export function camera(cv,video,overlay,status,source,onFrame,onError) {
  const small = document.createElement('canvas')
  small.width = overlay.width = 720
  small.height = overlay.height = Math.round(720/RATIO)
  const stability = new Stability()
  let generation = 0, raf, stream, lastTime, lastVideoTime

  function stop() {
    generation++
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

  function capture() {
    if (!stream || !video.videoWidth || video.readyState < 2) return
    try {
      source.width = Math.round(Math.min(1920,video.videoWidth,video.videoHeight * RATIO))
      source.height = Math.round(source.width/RATIO)
      sample(video,source)
      // Re-detect on this exact still, never reuse stale corners from a previous frame.
      sample(source,small)
      const card = detect(cv,small)
      stop()
      onFrame(card ? scalePoints(card.points,small,source) : null)
    } catch {
      fail('Could not process this frame. Try again or upload a photo.')
    }
  }

  function tick(now) {
    if (!stream) return
    if (now - lastTime >= 90 && video.readyState >= 2 && video.currentTime !== lastVideoTime) {
      lastTime = now
      lastVideoTime = video.currentTime
      try {
        sample(video,small)
        const card = detect(cv,small)
        const progress = stability.update(card,now,small.width)
        outline(overlay,card?.points || guide(small.width,small.height),progress > 0 ? '#36ed93' : '#ffbd44',progress)
        status.textContent = !card ? 'Align all four corners' : card.area < .32 ? 'Move closer'
          : !card.sharp ? 'Hold steady to focus' : 'Hold still · ' + Math.round(progress * 100) + '%'
        if (progress >= 1) return capture()
      } catch {
        return fail('Scanner processing failed. Try reloading the page.')
      }
    }
    raf = requestAnimationFrame(tick)
  }

  async function start() {
    stop()
    const id = generation
    if (!navigator.mediaDevices?.getUserMedia)
      return fail('Camera unavailable. Open this page over HTTPS or localhost, or upload a photo.')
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
      fail(e.name === 'NotAllowedError' ? 'Camera access denied. Allow camera access in site settings or upload a photo.'
        : e.name === 'NotFoundError' ? 'No camera found. Upload a photo instead.'
        : 'Camera unavailable. Close other camera apps, then retry or upload a photo.')
    }
  }
  return {start,stop,capture}
}

export async function loadImage(file,cv,source) {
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
    const ratio = Math.min(1,850/Math.max(source.width,source.height))
    small.width = Math.round(source.width*ratio)
    small.height = Math.round(source.height*ratio)
    small.getContext('2d').drawImage(source,0,0,small.width,small.height)
    const card = detect(cv, small)
    return card ? scalePoints(card.points,small,source) : null
  } finally { URL.revokeObjectURL(url) }
}
