import {project,cardPatch,quality,focusScore,MIN_FOCUS} from './vision.js'

// A small, contrast-normalised description of the rectified interior. Bins cover
// the entire card and require no assumptions about the location of text or photos.
export const WIDTH=192, HEIGHT=120
export function describe(pixels) {
  if(pixels.length!==WIDTH*HEIGHT) throw new RangeError('Expected a 192 x 120 luminance patch')
  const rows=new Float32Array(HEIGHT),cols=new Float32Array(WIDTH)
  const bins=new Float32Array(40)
  let energy=0
  for(let y=4;y<HEIGHT-4;y++)for(let x=4;x<WIDTH-4;x++){
    const i=y*WIDTH+x
    const dx=Math.abs(pixels[i+1]-pixels[i-1]),dy=Math.abs(pixels[i+WIDTH]-pixels[i-WIDTH])
    energy+=dx+dy
  }
  const unit=Math.max(9,energy/(WIDTH*HEIGHT)*1.25)
  let sx=0,sy=0
  for(let y=4;y<HEIGHT-4;y++)for(let x=4;x<WIDTH-4;x++){
    const i=y*WIDTH+x
    const dx=Math.min(1,Math.abs(pixels[i+1]-pixels[i-1])/unit)
    const dy=Math.min(1,Math.abs(pixels[i+WIDTH]-pixels[i-WIDTH])/unit)
    sx+=dx;sy+=dy
    const v=Math.max(dx,dy)
    bins[Math.floor(y/24)*8+Math.floor(x/24)]+=v/576
    rows[y]+=v/WIDTH
    cols[x]+=v/HEIGHT
  }
  const f=[sx/1000,sy/1000,sx/(1+sx+sy)]
  for(const values of [rows,cols,bins]){
    let mean=0,sq=0,max=0,diff=0,prev=0,runs=0
    for(const v of values){
      mean+=v;sq+=v*v;max=Math.max(max,v)
      diff+=Math.abs(v-prev)
      if(v>.09&&prev<=.09)runs++
      prev=v
    }
    const n=values.length
    f.push(mean/n,sq/n,max,diff/n,runs/10)
    for(const t of [.025,.07,.15,.3,.5])f.push(values.reduce((s,v)=>s+Number(v>t),0)/n)
  }
  // Symmetric pooling preserves the score when the card is upside down.
  for(let i=0;i<20;i++)f.push(bins[i]+bins[39-i],Math.abs(bins[i]-bins[39-i]))
  return Float32Array.from(f)
}

export function descriptor(engine,corners) {
  const patch=engine.mat('verifier')
  project(engine.cv,engine.mat('gray'),corners,patch,WIDTH,HEIGHT)
  return describe(patch.data)
}

// Find wide, dark printed bands independently of position. A brief run of
// dark rows can be text, and a wholly dim card has no bright background for
// comparison. Invert only the title tensor, leaving the OCR and quality
// inputs intact. No additional full-card inference is needed.
export function prepareTitle(gray,pixels,rows){
  let bright=0
  for(let y=0;y<242;y++){
    let dark=0,light=0
    for(let i=y*384+3;i<(y+1)*384;i+=6){
      if(gray[i]<112)dark++
      else if(gray[i]>152)light++
    }
    if(light>=40)bright++
    rows[y]=Number(dark>=42)
  }
  for(let i=0;i<gray.length;i++)pixels[i]=(gray[i]-128)/128
  if(bright<24)return
  // A row crossing the white strokes can briefly dip below the majority.
  // Close short gaps between two solid anchors before flipping polarity.
  let last=-1
  for(let y=0;y<242;y++){
    if(!rows[y])continue
    if(last>=0&&y-last<=12)rows.fill(1,last+1,y)
    last=y
  }
  for(let y=0;y<242;){
    if(!rows[y]){y++;continue}
    const first=y
    while(y<242&&rows[y])y++
    if(y-first>=8){
      for(let i=first*384;i<y*384;i++)pixels[i]=-pixels[i]
    }
  }
}

export async function createVerifier(ort,bytes,titleBytes) {
  ort.env.wasm.numThreads=1
  ort.env.wasm.proxy=false
  const session=await ort.InferenceSession.create(bytes,{executionProviders:['wasm']})
  let title
  try{
    if(titleBytes)title=await ort.InferenceSession.create(titleBytes,{executionProviders:['wasm']})
  }catch(error){await session.release();throw error}
  const pixels=title?new Float32Array(384*242):null
  const rows=title?new Uint8Array(242):null
  return {
    title:title?async function(gray) {
      if(gray.length!==pixels.length)throw new RangeError('Expected a 384 x 242 title patch')
      prepareTitle(gray,pixels,rows)
      const input=new ort.Tensor('float32',pixels,[1,1,242,384])
      let output
      try{
        output=await title.run({pixels:input})
        const logit=output.logit.data[0]
        if(!Number.isFinite(logit))throw new Error('Invalid heading score')
        return logit
      }finally{
        pixels.fill(0)
        rows.fill(0)
        input.dispose()
        output?.logit.dispose()
      }
    }:null,
    async score(features) {
      const input=new ort.Tensor('float32',features,[1,features.length])
      let output
      try{
        output=await session.run({features:input})
        const score=output.score.data[0]
        if(!Number.isFinite(score))throw new Error('Invalid verifier score')
        return score
      }finally{input.dispose();output?.score.dispose()}
    },
    close:()=>Promise.all([session.release(),title?.release()])
  }
}

export async function loadVerifier(){
  const url=file=>new URL(file,import.meta.url)
  const ort=await import('./ort.wasm.min.mjs')
  const [model,wasm,title]=await Promise.all(['licence.onnx','ort.wasm.gz','title.onnx'].map(async file=>{
    const response=await fetch(url(file))
    if(!response.ok)throw new Error('Local model files unavailable')
    return new Uint8Array(await response.arrayBuffer())
  }))
  const compressed=wasm[0]===31&&wasm[1]===139
  ort.env.wasm.wasmBinary=compressed
    ?await new Response(new Blob([wasm]).stream().pipeThrough(new DecompressionStream('gzip'))).arrayBuffer()
    :wasm.buffer
  ort.env.wasm.wasmPaths={mjs:url('ort-wasm-simd-threaded.mjs').href}
  return createVerifier(ort,model,title)
}

// Front-only v2 model. Lowest validation FPR at >= 99.5% crop recall.
export const ACCEPT_SCORE=.02

// Use bounded layout evidence so a convincing portrait alone cannot override
// a clearly negative title. Soft frames get more layout weight for tracking.
// They still cannot start a capture hold until the quality gate sees focus.
export function acceptHeading(score,logit,focus){
  const layout=Math.min(10,Math.log(score/(1-score)))
  if(focus<MIN_FOCUS)return logit+.30*layout>=.75
  return logit+.05*layout>=.50
}

export async function verify(engine,d,verifier,threshold=ACCEPT_SCORE,withQuality=false) {
  if(!d.detected)return d
  const start=performance.now()
  const score=await verifier.score(descriptor(engine,d.corners))
  let patch,titleLogit,focus
  if(score>=threshold&&verifier.title){
    patch=cardPatch(engine,d.corners)
    focus=focusScore(engine,patch)
    titleLogit=await verifier.title(patch.data)
  }
  const verifierMs=performance.now()-start
  const verdict={...d,licenceScore:score,titleLogit,verifierMs,durationMs:d.durationMs+verifierMs}
  if(score>=threshold&&(titleLogit===undefined||acceptHeading(score,titleLogit,focus))){
    if(withQuality)verdict.quality=quality(engine,d,patch,focus)
    return verdict
  }
  return {...verdict,detected:false,corners:[],confidence:0,orientation:null,coverage:0,boundary:0,
    reasons:[titleLogit===undefined?'non-licence-layout':'unclear-licence-title']}
}
