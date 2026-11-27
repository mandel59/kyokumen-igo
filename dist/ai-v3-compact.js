export function hasCompactModel(manifest){
 const compact=manifest.compact;
 return compact?.model==='compact.onnx'&&compact.sourceSha256===manifest.sha256&&/^[a-f0-9]{64}$/.test(compact.sha256);
}

// Keep one masked point: its neural outputs reconstruct every padded point exactly.
export function compactBoardInputs(request,adjacency,cache){
 const {count,x,mask,global_features}=request;
 let lastPoint=-1;
 for(let b=0;b<count;b++){
  for(let p=159;p>lastPoint;p--)if(mask[b*160+p]!==0){lastPoint=p;break;}
 }
 const points=Math.min(160,lastPoint+2);
 if(cache.source!==adjacency||cache.points!==points){
  const matrix=new Float32Array(points*points);
  for(let p=0;p<points;p++)matrix.set(adjacency.subarray(p*160,p*160+points),p*points);
  Object.assign(cache,{source:adjacency,points,matrix});
 }
 const pack=(values,width)=>{
  if(points===160)return values;
  const packed=new Float32Array(count*points*width);
  for(let b=0;b<count;b++)packed.set(values.subarray(b*160*width,(b*160+points)*width),b*points*width);
  return packed;
 };
 return {points,x:pack(x,32),mask:pack(mask,1),adjacency:cache.matrix,global_features};
}

export function expandBoardOutput(key,values,count,points){
 if(points===160||(key!=='policy'&&key!=='ownership'))return Float32Array.from(values);
 const policy=key==='policy',channels=policy?1:3;
 const stride=points*channels+Number(policy),full=160*channels+Number(policy);
 const result=new Float32Array(count*full);
 for(let b=0;b<count;b++){
  const src=b*stride,dst=b*full;
  result.set(values.subarray(src,src+points*channels),dst);
  for(let p=points;p<160;p++){
   for(let c=0;c<channels;c++)result[dst+p*channels+c]=values[src+(points-1)*channels+c];
  }
  if(policy)result[dst+160]=values[src+points];
 }
 return result;
}
