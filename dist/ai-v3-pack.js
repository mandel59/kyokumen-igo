// Browser-compatible decoder. read(name) supplies a Uint8Array, e.g. from fetch or local disk.
export async function createWeightPack(index,read){
 async function inflate(file){
  const payload=await read(file);
  if(payload[0]!==0x1f||payload[1]!==0x8b)return payload; // HTTP content decoding may already have inflated the file.
  const stream=new Blob([payload]).stream().pipeThrough(new DecompressionStream('gzip'));
  return new Uint8Array(await new Response(stream).arrayBuffer());
 }
 async function check(bytes,expected){
  const h=await crypto.subtle.digest('SHA-256',bytes);
  const actual=Array.from(new Uint8Array(h),x=>x.toString(16).padStart(2,'0')).join('');
  if(actual!==expected)throw Error('Weight pack checksum mismatch');
  return bytes;
 }
 async function unshuffle(file){
  const raw=await inflate(file);
  if(raw.length!==120905*4)throw Error('Invalid FP32 length');
  const bytes=new Uint8Array(raw.length),n=raw.length/4;
  for(let k=0;k<4;k++)for(let i=0;i<n;i++)bytes[4*i+k]=raw[k*n+i];
  return bytes;
 }
 const baseSpec=index.models[index.baseModel];
 const base=await check(await unshuffle(baseSpec.packed),baseSpec.weightsHash);
 return async function materialize(model,format){
  const spec=index.models[model];
  if(!spec||!['weights.f32','model.onnx','compact.onnx'].includes(format))throw Error('Unknown model or format');
  const weights=model===index.baseModel?base.slice():await unshuffle(spec.packed);
  if(model!==index.baseModel)for(let i=0;i<weights.length;i++)weights[i]^=base[i];
  await check(weights,spec.weightsHash);
  if(format==='weights.f32')return weights;
  const graph=spec.graphs[format],template=index.templates[graph.template];
  const output=await check(await inflate(template.file),graph.template);
  for(const [dest,source,len,rows,cols] of template.layout){
   if(rows===0){output.set(weights.subarray(source,source+len),dest);continue;}
   const words=new Uint32Array(weights.buffer,source,len/4),copy=new Uint32Array(words.length);
   for(let r=0;r<rows;r++)for(let c=0;c<cols;c++)copy[c*rows+r]=words[r*cols+c];
   output.set(new Uint8Array(copy.buffer),dest);
  }
  return check(output,graph.hash);
 };
}

const packs=new Map();

async function download(url,signal){
 const response=await fetch(url,{signal});
 if(!response.ok)throw Error('v3 asset HTTP '+response.status);
 return new Uint8Array(await response.arrayBuffer());
}

async function openPack(url){
 const response=await fetch(url);
 if(!response.ok)throw Error('v3 weight pack HTTP '+response.status);
 const index=await response.json();
 return createWeightPack(index,name=>download(new URL(name,url)));
}

export async function loadV3Asset(manifest,manifestURL,descriptor,signal){
 let bytes;
 if(manifest.weightPack&&['model.onnx','compact.onnx','weights.f32'].includes(descriptor.model)){
  const url=new URL(manifest.weightPack,manifestURL).href;
  if(!packs.has(url))packs.set(url,openPack(url).catch(error=>{packs.delete(url);throw error;}));
  const materialize=await packs.get(url);
  bytes=await materialize(manifest.sha256,descriptor.model);
 }else{
  const url=new URL(descriptor.model,manifestURL);
  url.searchParams.set('sha256',descriptor.sha256);
  bytes=await download(url,signal);
 }
 const digest=await crypto.subtle.digest('SHA-256',bytes);
 const hash=Array.from(new Uint8Array(digest),v=>v.toString(16).padStart(2,'0')).join('');
 if(hash!==descriptor.sha256)throw Error('v3 model checksum mismatch');
 return bytes;
}
