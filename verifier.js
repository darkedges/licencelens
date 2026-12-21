import {project} from './vision.js'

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

export async function createVerifier(ort,bytes) {
  ort.env.wasm.numThreads=1
  ort.env.wasm.proxy=false
  const session=await ort.InferenceSession.create(bytes,{executionProviders:['wasm']})
  return {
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
    close:()=>session.release()
  }
}

export async function loadVerifier(){
  const url=file=>new URL(file,import.meta.url)
  const ort=await import('./ort.wasm.min.mjs')
  const [model,wasm]=await Promise.all(['licence.onnx','ort.wasm.gz'].map(async file=>{
    const response=await fetch(url(file))
    if(!response.ok)throw new Error('Local model files unavailable')
    return new Uint8Array(await response.arrayBuffer())
  }))
  const compressed=wasm[0]===31&&wasm[1]===139
  ort.env.wasm.wasmBinary=compressed
    ?await new Response(new Blob([wasm]).stream().pipeThrough(new DecompressionStream('gzip'))).arrayBuffer()
    :wasm.buffer
  ort.env.wasm.wasmPaths={mjs:url('ort-wasm-simd-threaded.mjs').href}
  return createVerifier(ort,model)
}

// Lowest validation FPR at >= 98% recall on the frozen threshold sweep.
export const ACCEPT_SCORE=.35
export async function verify(engine,d,verifier,threshold=ACCEPT_SCORE) {
  if(!d.detected)return d
  const start=performance.now()
  const score=await verifier.score(descriptor(engine,d.corners))
  const verifierMs=performance.now()-start
  const verdict={...d,licenceScore:score,verifierMs,durationMs:d.durationMs+verifierMs}
  if(score>=threshold)return verdict
  return {...verdict,detected:false,corners:[],confidence:0,orientation:null,coverage:0,boundary:0,
    reasons:['non-licence-layout']}
}
