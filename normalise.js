// Local illumination normalisation. Use a summed-area table so each window costs O(1).
export function normalise({data,width:w,height:h}) {
  const stride=w+1,r=Math.round(w*.023)
  const gray=new Uint8Array(w*h),sum=new Uint32Array(stride*(h+1))
  for(let y=0;y<h;y++){
    let acc=0
    for(let x=0;x<w;x++){
      const k=y*w+x,p=k*4
      gray[k]=(77*data[p]+150*data[p+1]+29*data[p+2])>>8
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
