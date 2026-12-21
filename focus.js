export function scalarEnergy(a,w,h) {
  let sum=0
  for(let y=8;y<h-8;y++)for(let x=8;x<w-8;x++){
    const k=y*w+x
    sum+=(4*a[k]-a[k-1]-a[k+1]-a[k-w]-a[k+w])**2
  }
  return sum
}

export async function makeEnergy(bytes) {
  if(!WebAssembly.validate(bytes))return scalarEnergy
  const {instance}=await WebAssembly.instantiate(bytes)
  const {memory,energy}=instance.exports
  const buffer=new Uint8Array(memory.buffer)
  return (a,w,h)=>{
    if(w%8||w<24||w>2048||h<17||w*h!==a.length||a.length>buffer.length)return scalarEnergy(a,w,h)
    buffer.set(a)
    return Number(energy(w,h))
  }
}
