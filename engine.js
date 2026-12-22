export async function createEngine() {
  const worker=new Worker(new URL('./scan-worker.js',import.meta.url))
  let counter=0,closed=false
  const pending=new Map()
  function close() {
    closed=true
    worker.terminate()
    for(const p of pending.values()){
      clearTimeout(p.timer)
      p.reject(new Error('Scanner unavailable'))
    }
    pending.clear()
  }
  worker.onerror=worker.onmessageerror=close
  worker.onmessage=({data:{id,value,error}})=>{
    const job=pending.get(id)
    if(!job)return
    clearTimeout(job.timer)
    pending.delete(id)
    if(error)job.reject(new Error(error))
    else job.resolve(value)
  }
  function run(op,canvas,points,side,radius) {
    if(closed)return Promise.reject(new Error('Scanner closed'))
    const frame=canvas?.getContext('2d',{willReadFrequently:true}).getImageData(0,0,canvas.width,canvas.height)
    return new Promise((resolve,reject)=>{
      const id=++counter
      pending.set(id,{resolve,reject,timer:setTimeout(close,30000)})
      worker.postMessage({id,op,frame,points,side,radius},frame?[frame.data.buffer]:[])
    })
  }
  const {verifier}=await run('init')
  return {verifier,detect:(canvas,side='front')=>run('detect',canvas,null,side),warp:(canvas,points)=>run('warp',canvas,points),
    normalise:(canvas,radius)=>run('normalise',canvas,null,null,radius),release:()=>run('release').catch(()=>{}),close}
}
