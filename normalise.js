function luminance(data,p){
  return (77*data[p]+150*data[p+1]+29*data[p+2])>>8
}

// Locate an isolated, broad dark stripe relative to the card's own paper
// tone. A stripe gives an orientation hint only. OCR must still read the title.
export function titleBand({data,width:w,height:h}){
  const step=Math.max(1,Math.floor(w/96)),rows=[]
  for(let y=0;y<h;y++){
    const samples=[]
    let blue=0
    for(let x=step>>1;x<w;x+=step){
      const p=4*(y*w+x)
      samples.push(luminance(data,p))
      if(data[p+2]-data[p+1]>26&&data[p+2]-data[p]>18)blue++
    }
    samples.sort((a,b)=>a-b)
    rows.push(blue>samples.length*.55?0:samples[Math.floor(samples.length*.6)])
  }
  const paper=rows.slice().sort((a,b)=>a-b)[Math.floor(h*.6)]
  const limit=Math.min(112,paper*.68)
  let start=-1,end=-1,best=null
  for(let y=0;y<=h;y++){
    if(rows[y]<limit){
      if(start<0)start=y
      end=y+1
    }
    if(start<0||y<h&&y-end<h*.04)continue
    const height=end-start
    if(height>=h*.04&&height<=h*.22&&(start+end<h*.65||start+end>h*1.35)){
      if(best)return null
      best={start,end,inverted:start+end>h}
    }
    start=-1
  }
  return best
}

// White text on a navy background disappears under document illumination
// normalisation. Invert and stretch just the detected band with white margins.
export function titlePixels({data,width:w},band){
  const pad=Math.ceil(w*.015),h=band.end-band.start+2*pad
  const out=new Uint8ClampedArray(w*h*4).fill(255)
  const floor=[]
  for(let y=band.start;y<band.end;y+=3)
    for(let x=0;x<w;x+=8)floor.push(luminance(data,4*(y*w+x)))
  floor.sort((a,b)=>a-b)
  const bg=floor[Math.floor(floor.length*.3)]
  const inset=Math.ceil((band.end-band.start)*.045)
  for(let y=band.start+inset;y<band.end-inset;y++){
    // Find the horizontal extent of the dark background on this scanline.
    const gray=x=>luminance(data,4*(y*w+x))
    let l=0,r=w-1
    while(l<r&&gray(l)>bg+22)l++
    while(r>l&&gray(r)>bg+22)r--
    for(let x=l;x<=r;x++){
      const i=4*((y-band.start+pad)*w+x)
      out[i]=out[i+1]=out[i+2]=255-(gray(x)-bg-14)*5
    }
  }
  return {data:out,width:w,height:h}
}

// Local illumination normalisation. Use a summed-area table so each window costs O(1).
export function normalise({data,width:w,height:h},radius=.023) {
  const stride=w+1,r=Math.round(w*radius)
  const gray=new Uint8Array(w*h),sum=new Uint32Array(stride*(h+1))
  for(let y=0;y<h;y++){
    let acc=0
    for(let x=0;x<w;x++){
      const k=y*w+x,p=k*4
      gray[k]=luminance(data,p)
      acc+=gray[k]
      sum[(y+1)*stride+x+1]=sum[y*stride+x+1]+acc
    }
  }
  const out=new Uint8ClampedArray(data.length)
  for(let y=0;y<h;y++){
    const t=Math.max(y-r,0),b=Math.min(y+r+1,h)
    for(let x=0;x<w;x++){
      const k=y*w+x,l=Math.max(x-r,0),u=Math.min(x+r+1,w)
      const mean=(sum[b*stride+u]-sum[b*stride+l]-sum[t*stride+u]+sum[t*stride+l])/((b-t)*(u-l))
      const v=Math.min(x,y,w-x,h-y)<w*.015?255:(gray[k]/Math.max(1,mean)-.33)*420
      out[k*4]=out[k*4+1]=out[k*4+2]=v
      out[k*4+3]=255
    }
  }
  return {data:out,width:w,height:h}
}
