import {compactBoardInputs,expandBoardOutput,hasCompactModel} from './ai-v3-compact.js';
import {createFixedBoardRunner} from './ai-v3-fixed-board.js';
export function adjacencyFor(topology){
 const a=new Float32Array(160*160);
 if(topology.neighbors.length>160)throw new Error('v3 board too large');
 topology.neighbors.forEach((ns,p)=>ns.forEach(q=>{a[p*160+q]=1/ns.length;}));return a;
}
export function validateManifest(m){
 if(!m||m.architecture!=='v3'||m.featureVersion!==1||m.points!==160||m.channels!==32||m.globals!==8||
  m.hidden!==64||m.blocks!==6||m.status!=='experimental'||!Number.isInteger(m.parameters)||m.parameters<100000||m.parameters>150000||
  !/^[a-f0-9]{64}$/.test(m.sha256)||m.model!=='model.onnx'||!(m.trainPositions>0))throw new Error('Incompatible v3 model manifest');
 if(m.search!==undefined&&(!m.search||typeof m.search!=='object'||!Number.isInteger(m.search.fpu)||m.search.fpu<0||m.search.fpu>2))throw new Error('Invalid v3 search manifest');
}
function validateFeatures(request,adjacency,batchSize){
 const count=request.count;
 if(!Number.isInteger(count)||count<1||count>batchSize||adjacency.length!==160*160||request.x.length!==count*160*32||
  request.mask.length!==count*160||request.global_features.length!==count*8)throw new Error('Invalid v3 features');
}
// MCTS waits for a readback after every neural batch. A four-byte copy isolates
// that fixed cost from model size, shader compilation and search speed.
async function slowGPUReadback(gpu){
 const adapter=await gpu.requestAdapter();
 if(!adapter)return false;
 const device=await adapter.requestDevice();
 try{
  const source=device.createBuffer({size:4,usage:GPUBufferUsage.COPY_SRC});
  const target=device.createBuffer({size:4,usage:GPUBufferUsage.COPY_DST|GPUBufferUsage.MAP_READ});
  let slow=0,fast=0;
  for(let sample=0;slow<2&&fast<2;sample++){
   const encoder=device.createCommandEncoder();
   encoder.copyBufferToBuffer(source,0,target,0,4);
   const commands=encoder.finish(),start=performance.now();
   device.queue.submit([commands]);
   await target.mapAsync(GPUMapMode.READ);
   const elapsed=performance.now()-start;
   target.unmap();
   if(sample===0)continue; // Exclude the first submission on the new device.
   if(elapsed>=60)slow++;
   else fast++;
  }
  return slow===2;
 }finally{device.destroy();}
}
// Each Worker shares one measurement across routed models and concurrent initializations.
let readbackCheck;
function prefersWasm(gpu){
 readbackCheck??=slowGPUReadback(gpu).catch(()=>{
  readbackCheck=undefined;
  return false; // Let normal backend initialization handle an inconclusive probe.
 });
 return readbackCheck;
}
const runtimeBinaries=new Map();
async function loadRuntimeBinary(variant){
 if(!runtimeBinaries.has(variant))runtimeBinaries.set(variant,(async()=>{
  const suffix=variant==='wasm'?'':'.asyncify';
  const r=await fetch(new URL('./vendor/onnxruntime/ort-wasm-simd-threaded'+suffix+'.wasm.gz',import.meta.url));
  if(!r.ok)throw new Error('v3 inference runtime HTTP '+r.status);
  const bytes=new Uint8Array(await r.arrayBuffer());
  // Also tolerate servers that already decoded a gzip Content-Encoding.
  return bytes[0]===0x1f&&bytes[1]===0x8b
   ?new Response(new Blob([bytes]).stream().pipeThrough(new DecompressionStream('gzip'))).arrayBuffer():bytes.buffer;
 })().catch(error=>{runtimeBinaries.delete(variant);throw error;}));
 return runtimeBinaries.get(variant);
}
// Start the largest download while discovering which board model to use.
export function preloadWasmRuntime(){
 void loadRuntimeBinary('wasm').catch(()=>{}); // A failed preload can retry during initialization.
}
export async function createV3Inference({
 manifestURL=new URL('./models/v3/manifest.json',import.meta.url),manifest:prefetchedManifest,expectedModelSha256,backend='auto',batchSize=8,accelerator=true,probeReadback=true,
 importRuntime=variant=>variant==='wasm'?import('./vendor/onnxruntime/ort.wasm.min.js'):import('./vendor/onnxruntime/ort.webgpu.min.js'),
}={}) {
 if(!['auto','webgpu','wasm'].includes(backend)||![1,4,8].includes(batchSize))throw new Error('Invalid v3 inference options');
 manifestURL=new URL(manifestURL,import.meta.url);
 let manifest=prefetchedManifest;
 if(!manifest){const response=await fetch(manifestURL,{cache:'no-cache'});if(!response.ok)throw new Error('v3 model manifest HTTP '+response.status);manifest=await response.json();}
 validateManifest(manifest);
 if(expectedModelSha256&&manifest.sha256!==expectedModelSha256)throw new Error('v3 routed model checksum mismatch');
 let selected=backend==='auto'?(globalThis.navigator?.gpu?'webgpu':'wasm'):backend;
 if(backend==='auto'&&probeReadback&&selected==='webgpu'&&await prefersWasm(navigator.gpu)){
  try{
   return await createV3Inference({manifestURL,manifest,expectedModelSha256,backend:'wasm',batchSize,importRuntime});
  }catch(error){
   console.warn('v3 WASM unavailable after slow GPU readback; trying GPU:',error.message);
  }
 }
 if(accelerator&&selected==='webgpu'&&manifest.webgpu){
  let gpu;
  try{const {createV3WebGPU}=await import('./ai-v3-webgpu.js');gpu=await createV3WebGPU(manifest,manifestURL,batchSize);}
  catch(error){console.warn('v3 dedicated GPU unavailable:',error.message);}
  if(gpu){
   let fallback=null,job=null,disposed=false;
   return {
    manifest,batchSize,get backend(){return fallback?.backend??'webgpu';},get runtime(){return fallback?.runtime??'wgsl';},
    async evaluate(request,adjacency,options){
     if(disposed)throw new Error('v3 inference disposed');if(job)throw new Error('v3 inference already running');validateFeatures(request,adjacency,batchSize);
     job=(async()=>{
      if(fallback)return fallback.evaluate(request,adjacency,options);
      try{
       const result=await gpu.evaluate(request,adjacency,options);
       if(Object.values(result).some(values=>!values.every(Number.isFinite)))throw new Error('Nonfinite v3 inference');return result;
      }catch(error){
       if(disposed)throw error;await gpu.dispose();
       fallback=await createV3Inference({manifestURL,expectedModelSha256,backend,batchSize,accelerator:false,probeReadback,importRuntime});
       return fallback.evaluate(request,adjacency,options);
      }
     })();
     try{return await job;}finally{job=null;}
    },
    async dispose(){if(!disposed){disposed=true;await job?.catch(()=>{});await gpu.dispose();await fallback?.dispose();}}
   };
  }
 }
 let compact=selected==='wasm'&&hasCompactModel(manifest);
 async function modelBytes(descriptor,signal){
  const url=new URL(descriptor.model,manifestURL);url.searchParams.set('sha256',descriptor.sha256);
  const response=await fetch(url,{signal});if(!response.ok)throw Error('v3 model HTTP '+response.status);
  const data=new Uint8Array(await response.arrayBuffer());
  const hash=Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',data)),v=>v.toString(16).padStart(2,'0')).join('');
  if(hash!==descriptor.sha256)throw Error('v3 model checksum mismatch');
  return data;
 }
 async function loadModel(){
  if(compact){
   try{return await modelBytes(manifest.compact);}catch{compact=false;}
  }
  return modelBytes(manifest);
 }
 const boardCache={};
 const variant=selected==='wasm'?'wasm':'asyncify';
 const [model,ort,binary]=await Promise.all([loadModel(),Promise.resolve().then(()=>importRuntime(variant)),loadRuntimeBinary(variant)]);
 let bytes=model;
 // Some static servers send .mjs as text/plain. Both ES module imports must use a JS MIME type.
 const glue=variant==='wasm'?'ort-wasm-simd-threaded.js':'ort-wasm-simd-threaded.asyncify.js';
 ort.env.wasm.wasmPaths={mjs:new URL('./vendor/onnxruntime/'+glue,import.meta.url).href};
 ort.env.wasm.wasmBinary=binary;
 ort.env.wasm.numThreads=1; // No cross-origin isolation requirement.
 let session,disposed=false,evaluating=false,gpuInputs=null,lastAdjacency=null;
 const storage={x:new Float32Array(batchSize*160*32),mask:new Float32Array(batchSize*160),global_features:new Float32Array(batchSize*8)};
 function releaseGPU(){
  if(gpuInputs){for(const t of Object.values(gpuInputs.feeds))t.dispose();for(const b of gpuInputs.buffers)b.destroy();gpuInputs=null;}
  lastAdjacency=null;
 }
 function gpuFeeds(adjacency){
  const device=ort.env.webgpu.device;
  if(!gpuInputs){
   const feeds={},buffers=[];
   for(const [key,dims,length]of [['x',[batchSize,160,32],batchSize*160*32],['mask',[batchSize,160,1],batchSize*160],
    ['global_features',[batchSize,8],batchSize*8],['adjacency',[1,160,160],160*160]]){
    const buffer=device.createBuffer({size:length*4,usage:GPUBufferUsage.STORAGE|GPUBufferUsage.COPY_DST});
    buffers.push(buffer);feeds[key]=ort.Tensor.fromGpuBuffer(buffer,{dataType:'float32',dims});
   }
   gpuInputs={feeds,buffers};
  }
  for(const [key,values]of Object.entries(storage))device.queue.writeBuffer(gpuInputs.feeds[key].gpuBuffer,0,values);
  if(lastAdjacency!==adjacency){device.queue.writeBuffer(gpuInputs.feeds.adjacency.gpuBuffer,0,adjacency);lastAdjacency=adjacency;}
  return gpuInputs.feeds;
 }
 async function open(provider){return ort.InferenceSession.create(bytes,{executionProviders:[provider],
  ...(provider==='webgpu'?{freeDimensionOverrides:{batch:batchSize}}:{})});}
 try{session=await open(selected);}catch(error){
  if(compact){compact=false;bytes=await modelBytes(manifest);}
  else if(backend==='auto'&&selected==='webgpu')selected='wasm';
  else throw error;
  session=await open(selected);
 }
 const compactWeights=compact?bytes:null;
 const fixedBoard=compact?createFixedBoardRunner(manifest,async (descriptor,signal)=>{
  const options={executionProviders:['wasm']};
  if(descriptor.compactSha256)options.externalData=[{path:'compact.onnx',data:compactWeights}];
  return ort.InferenceSession.create(await modelBytes(descriptor,signal),options);
 }):null;
 let disposal,finishEvaluation;
 return {
  get backend(){return selected;},runtime:variant,get compact(){return Boolean(compact);},manifest,batchSize,
  prepareBoard(kind,size){if(!disposed&&compact)fixedBoard?.prepare(kind,size);},
  async evaluate(request,adjacency,{auxiliary=false}={}){
   if(disposed)throw new Error('v3 inference disposed');
   if(evaluating)throw new Error('v3 inference already running');
   const count=request.count;validateFeatures(request,adjacency,batchSize);
   evaluating=true;
   let gpu=selected==='webgpu',feeds,outputs;
   try{
   if(gpu)for(const [key,values]of Object.entries(storage)){values.set(request[key]);values.fill(0,request[key].length);}
   let points=160;
   const cpuFeeds=()=>{
    const input=compact?compactBoardInputs(request,adjacency,boardCache):{...request,adjacency,points:160};
    points=input.points;
    return {x:new ort.Tensor('float32',input.x,[count,points,32]),adjacency:new ort.Tensor('float32',input.adjacency,[1,points,points]),
     mask:new ort.Tensor('float32',input.mask,[count,points,1]),global_features:new ort.Tensor('float32',input.global_features,[count,8])};
   };
   const keys=auxiliary?['policy','wdl','score','ownership']:['policy','wdl'];
   try{
    feeds=gpu?gpuFeeds(adjacency):cpuFeeds();
    if(compact&&fixedBoard)outputs=await fixedBoard.run(feeds,keys);
    outputs??=await session.run(feeds,keys);
   }
   catch(error){
    if(compact){
     compact=false;for(const t of Object.values(feeds??{}))t.dispose();feeds=null;
     bytes=await modelBytes(manifest);
    }else if(backend!=='auto'||selected==='wasm')throw error;
    releaseGPU();await session.release();selected='wasm';session=await open(selected);gpu=false;feeds=cpuFeeds();
    outputs=await session.run(feeds,keys);
   }
   const result={};
   for(const [key,tensor] of Object.entries(outputs)){
    const width=key==='policy'?161:key==='wdl'?3:key==='ownership'?160*3:1;
    result[key]=compact?expandBoardOutput(key,tensor.data,count,points):Float32Array.from(tensor.data.subarray(0,count*width));
    if(!result[key].every(Number.isFinite))throw new Error('Nonfinite v3 inference');
   }
   return result;
   }finally{
    for(const t of Object.values(outputs??{}))t.dispose();
    if(!gpu)for(const t of Object.values(feeds??{}))t.dispose();
    evaluating=false;finishEvaluation?.();
   }
  },
  dispose(){
   if(!disposal){
    disposed=true;
    disposal=(async()=>{
     if(evaluating)await new Promise(resolve=>{finishEvaluation=resolve;});
     releaseGPU();try{await fixedBoard?.dispose();}finally{await session.release();}
    })();
   }
   return disposal;
  }
 };
}
