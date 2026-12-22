// Classic bootstrap for the UMD OpenCV build. One worker owns all detector Mats.
importScripts('./opencv.js')
const ready = Promise.all([
  new Promise(resolve=>cv.then(()=>resolve(true))),
  import('./detector.js'),import('./vision.js'),import('./focus.js'),import('./verifier.js')
]).then(async ([,lib,vision,focus,layout])=>{
  const engine=new lib.Detector(cv)
  try{
    const bytes=await (await fetch('./focus.wasm')).arrayBuffer()
    engine.energy=await focus.makeEnergy(bytes)
  }catch{engine.energy=focus.scalarEnergy}
  // If the browser cannot run the model, keep manual capture available.
  const verifier=await layout.loadVerifier().catch(()=>null)
  return {engine,vision,layout,verifier}
})
async function processJob({id,op,frame,points,side,radius}){
  try {
    const {engine,vision,layout,verifier}=await ready
    if(op==='init') return postMessage({id,value:{verifier:!!verifier}})
    if(op==='release') {
      engine.dispose()
      return postMessage({id,value:true})
    }
    if(op==='normalise'){
      const {normalise}=await import('./normalise.js')
      const value=normalise(frame,radius)
      return postMessage({id,value},[value.data.buffer])
    }
    if(op==='warp') {
      const value=vision.warp(cv,frame,points)
      return postMessage({id,value},[value.data.buffer])
    }
    let value=engine.detect(frame,'enhanced')
    // Reverse layouts can be sparse. Only use the neural filter on the front.
    if(verifier&&side!=='back')value=await layout.verify(engine,value,verifier,layout.ACCEPT_SCORE,true)
    value.quality??=vision.quality(engine,value)
    if(!verifier)value.quality={...value.quality,ready:false,score:0,reasons:['Manual capture only']}
    postMessage({id,value})
  } catch {postMessage({id,error:'Image processing failed'})}
}
// Awaiting ONNX yields control. Never allow another detection or disposal to
// replace the grayscale Mat until quality scoring has consumed that frame.
let queue=Promise.resolve()
self.onmessage=({data})=>{queue=queue.then(()=>processJob(data))}
