// Classic bootstrap for the UMD OpenCV build. One worker owns all detector Mats.
importScripts('./opencv.js')
const ready = Promise.all([
  new Promise(resolve=>cv.then(()=>resolve(true))),
  import('./detector.js'),import('./vision.js'),import('./focus.js')
]).then(async ([,lib,vision,focus])=>{
  const engine=new lib.Detector(cv)
  try{
    const bytes=await (await fetch('./focus.wasm')).arrayBuffer()
    engine.energy=await focus.makeEnergy(bytes)
  }catch{engine.energy=focus.scalarEnergy}
  return {engine,vision}
})
self.onmessage=async ({data:{id,op,frame,points}})=>{
  try {
    const {engine,vision}=await ready
    if(op==='init') return postMessage({id,value:true})
    if(op==='release') {
      engine.dispose()
      return postMessage({id,value:true})
    }
    if(op==='normalise'){
      const {normalise}=await import('./normalise.js')
      const value=normalise(frame)
      return postMessage({id,value},[value.data.buffer])
    }
    if(op==='warp') {
      const value=vision.warp(cv,frame,points)
      return postMessage({id,value},[value.data.buffer])
    }
    const value=engine.detect(frame)
    value.quality=vision.quality(engine,value)
    postMessage({id,value})
  } catch {postMessage({id,error:'Image processing failed'})}
}
