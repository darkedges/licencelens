import {parseLicence,readLines} from './parsers.js'

// Validate a minimal i8x16.splat / popcnt module before selecting the SIMD core.
export const simd=WebAssembly.validate(new Uint8Array([
  0,97,115,109,1,0,0,0,1,5,1,96,0,1,123,3,2,1,0,10,10,1,8,0,65,0,253,15,253,98,11
]))
const local=file=>new URL(file,import.meta.url).href
export async function recognise(images,engine,signal,report) {
  const canvas=document.createElement('canvas')
  let worker
  const terminate=()=>worker?.terminate()
  const cancelled=new Promise((_,reject)=>signal.addEventListener('abort',()=>{
    terminate()
    reject(new Error('Recognition stopped'))
  },{once:true}))
  async function run(){
    report('Loading local OCR…')
    worker=await window.Tesseract.createWorker('eng',1,{
      workerPath:local('worker.min.js'),workerBlobURL:false,
      corePath:local(simd?'tesseract-core-simd-lstm.js':'tesseract-core-lstm.js'),
      langPath:local('.'),cacheMethod:'none',errorHandler:()=>{}
    })
    if(signal.aborted){await terminate();return}
    await worker.setParameters({tessedit_pageseg_mode:'6',user_defined_dpi:'300'})
    const lines=[]
    for(const side of images.back?['front','back']:['front']){
      signal.throwIfAborted()
      report('Reading '+side+' on device…')
      let img=images[side]
      if(typeof img==='string'){
        img=new Image()
        img.src=images[side]
        await img.decode()
      }
      canvas.width=img.width
      canvas.height=img.height
      const ctx=canvas.getContext('2d',{willReadFrequently:true})
      if(img instanceof Image)ctx.drawImage(img,0,0)
      else ctx.putImageData(new ImageData(img.data,img.width,img.height),0,0)
      const frame=await engine.normalise(canvas)
      signal.throwIfAborted()
      ctx.putImageData(new ImageData(frame.data,frame.width,frame.height),0,0)
      const {data}=await worker.recognize(canvas,{}, {blocks:true})
      lines.push(readLines(data,side))
    }
    return parseLicence(...lines)
  }
  try{return await Promise.race([run(),cancelled])}
  finally {canvas.width=0;if(!signal.aborted)await terminate()}
}
