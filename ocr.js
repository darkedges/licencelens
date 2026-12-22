import {parseLicence,readLines,vicColumns} from './parsers.js'
import {titleBand,titlePixels} from './normalise.js'

// Validate a minimal i8x16.splat / popcnt module before selecting the SIMD core.
export const simd=WebAssembly.validate(new Uint8Array([
  0,97,115,109,1,0,0,0,1,5,1,96,0,1,123,3,2,1,0,10,10,1,8,0,65,0,253,15,253,98,11
]))
const local=file=>new URL(file,import.meta.url).href
function turn(frame){
  const data=frame.data.slice()
  new Uint32Array(data.buffer).reverse()
  return {...frame,data,width:frame.width,height:frame.height}
}

// The header pass is shared by automatic capture and final extraction.
// Neither a detected stripe nor a neural score substitutes for the title.
export async function readHeading(frame,prepare,read,headingOnly=false){
  let band=titleBand(frame)
  if(band?.inverted){
    frame=turn(frame)
    band=titleBand(frame)
  }
  const header=band?await read(titlePixels(frame,band),6):[]
  const fields=parseLicence(header)
  if(fields.document_type.value&&(headingOnly||fields.jurisdiction.value))
    return {frame,lines:header,band:true}
  let normal=await prepare(frame)
  let lines=[...header,...await read(normal,6)]
  if(!parseLicence(lines).document_type.value){
    frame=turn(frame)
    normal=await prepare(frame)
    lines=await read(normal,6)
  }
  return {frame,normal,lines,band:false}
}

export async function recognise(images,engine,signal,report,{headingOnly=false}={}) {
  const canvas=document.createElement('canvas')
  const ctx=canvas.getContext('2d',{willReadFrequently:true})
  let worker
  const terminate=()=>worker?.terminate()
  const cancelled=new Promise((_,reject)=>signal.addEventListener('abort',()=>{
    terminate()
    reject(new Error('Recognition stopped'))
  },{once:true}))
  function draw(frame){
    signal.throwIfAborted()
    canvas.width=frame.width
    canvas.height=frame.height
    ctx.putImageData(new ImageData(frame.data,frame.width,frame.height),0,0)
  }
  async function pixels(img){
    if(typeof img!=='string')return img
    const image=new Image()
    image.src=img
    await image.decode()
    signal.throwIfAborted()
    canvas.width=image.width
    canvas.height=image.height
    ctx.drawImage(image,0,0)
    return ctx.getImageData(0,0,canvas.width,canvas.height)
  }
  function prepare(frame,radius){
    draw(frame)
    return engine.normalise(canvas,radius)
  }
  async function read(frame,mode,side='front',whitelist=''){
    draw(frame)
    await worker.setParameters({tessedit_pageseg_mode:String(mode),user_defined_dpi:'300',
      tessedit_char_whitelist:whitelist})
    signal.throwIfAborted()
    const {data}=await worker.recognize(canvas,{}, {blocks:true})
    return readLines(data,side)
  }
  // Re-read uncertain dates and short name lines in isolation. Keep the
  // original location so a date still needs its own adjacent printed label.
  async function retryLines(frame,lines){
    const dates=lines.filter(l=>l.bbox&&l.confidence<.85&&
      /^\d{1,4}[-./][\dA-Z]{0,2}[-./]?\d{4}$/.test(l.text)).slice(0,2)
    const label=lines.find(l=>l.bbox&&/^LICEN[CS]E (?:NO|NUMBER)\.?$/.test(l.text))
    const names=label?lines.filter(l=>l.bbox&&l.confidence<.68&&/^[A-Z][A-Z' -]+$/.test(l.text)&&
      l.bbox.x1<label.bbox.x0&&Math.abs(l.bbox.y1-label.bbox.y1)<2*(label.bbox.y1-label.bbox.y0)).slice(0,2):[]
    const candidates=[...dates,...names]
    if(!candidates.length)return
    const scaled=document.createElement('canvas'),c=scaled.getContext('2d',{willReadFrequently:true})
    const wide=await prepare(frame,.03)
    for(const line of candidates){
      const {x0,y0,x1,y1}=line.bbox,pad=Math.round((y1-y0)*.1)
      const w=x1-x0+2*pad,h=y1-y0+2*pad
      scaled.width=2*w+40
      scaled.height=2*h+40
      c.fillStyle='white'
      c.fillRect(0,0,scaled.width,scaled.height)
      draw(wide)
      c.drawImage(canvas,x0-pad,y0-pad,w,h,20,20,2*w,2*h)
      const numeric=dates.includes(line)
      const retry=await read(c.getImageData(0,0,scaled.width,scaled.height),7,'front',numeric?'0123456789-/.':'')
      if(retry.length===1&&(numeric||retry[0].text===line.text))lines.push({...retry[0],bbox:line.bbox})
    }
    scaled.width=0
  }
  async function run(){
    report('Loading local OCR…')
    worker=await window.Tesseract.createWorker('eng',1,{
      workerPath:local('worker.min.js'),workerBlobURL:false,
      corePath:local(simd?'tesseract-core-simd-lstm.js':'tesseract-core-lstm.js'),
      langPath:local('.'),cacheMethod:'none',errorHandler:()=>{}
    })
    if(signal.aborted){await terminate();return}
    report('Reading front on device…')
    const {frame,lines,normal,band}=await readHeading(await pixels(images.front),prepare,read,headingOnly)
    const fields=parseLicence(lines)
    if(headingOnly||!fields.document_type.value)return fields
    const columns=[]
    if(band||fields.jurisdiction.value==='VIC'&&!fields.licence_number.value){
      const body=await read(normal??await prepare(frame),11)
      lines.push(...body)
      if(fields.jurisdiction.value==='VIC'){
        await retryLines(frame,body)
        columns.push(...vicColumns(body))
        const first=parseLicence(lines,[],columns)
        if(!first.expiry_date.value||!first.date_of_birth.value){
          const fine=await read(await prepare(frame,.008),11)
          columns.push(...vicColumns(fine))
        }
      }
    }
    let back=[]
    if(images.back){
      report('Reading back on device…')
      back=await read(await prepare(await pixels(images.back)),6,'back')
    }
    return parseLicence(lines,back,columns)
  }
  try{return await Promise.race([run(),cancelled])}
  finally {canvas.width=0;if(!signal.aborted)await terminate()}
}
