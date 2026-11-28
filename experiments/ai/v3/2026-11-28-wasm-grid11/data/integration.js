import * as ort from '/vendor/onnxruntime/ort.wasm.min.js';
import {createV3AI} from '/ai-v3.js';

const insist=(ok,why)=>{if (!ok) throw Error(why);};
const identical=(a,b)=>a.length===b.length&&a.every((x,i)=>x===b[i]);
async function verify({kind,moves}) {
 const controls=new Map();
 const counts={requests:0,opened:0,runs:0,released:0};
 const path='/'+kind+'11.onnx';
 const originalFetch=self.fetch.bind(self);
 let corrupt=false;
 self.fetch=async(url,...args)=>{
  if (new URL(url,location.href).pathname.endsWith(path)) {
   counts.requests++;
   if (corrupt) return new Response(new Uint8Array([0,1,2,3]));
  }
  return originalFetch(url,...args);
 };
 const importRuntime=async()=>({...ort,InferenceSession:{create:async(bytes,options)=>{
  const session=await ort.InferenceSession.create(bytes,options);
  if(session.inputNames.length!==2) return session;
  counts.opened++;
  return {release:()=>{counts.released++;return session.release();},run:(...args)=>{counts.runs++;return session.run(...args);}};
 }}});
 async function standard(k) {
  const root=k==='plane'?'plane/':'';
  if(!controls.has(root)) {
   const manifestURL=new URL('/models/v3/'+root+'manifest.json',location.origin);
   const manifest=await (await fetch(manifestURL)).json();
   delete manifest.sphere5;delete manifest.grid11;
   controls.set(root,await createV3AI({backend:'wasm',discoverModels:false,manifest,manifestURL}));
  }
  return controls.get(root);
 }
 async function turn(player,pos,visits) {
  const start=performance.now();
  const result=await player.chooseMove(pos,{seed:17,maxSimulations:visits});
  const ms=performance.now()-start;
  insist(result.backend==='v3-wasm'&&result.simulations===visits,'wrong visits or backend');
  return {move:result.move,policy:result.policy,ms};
 }
 const pos={kind,size:11,komi:6.5,moves:Int32Array.from(moves.slice(0,Math.floor(moves.length/2)))};
 const rows=[];
 let fast;
 async function compare(position,visits,fastFirst,phase) {
  const control=await standard(position.kind);
  let a,b;
  if(fastFirst){a=await turn(fast,position,visits);b=await turn(control,position,visits);}
  else {b=await turn(control,position,visits);a=await turn(fast,position,visits);}
  insist(a.move===b.move&&identical(a.policy,b.policy),'integrated move or policy differs');
  rows.push({phase,kind:position.kind,size:position.size,visits,move:a.move,newMs:a.ms,oldMs:b.ms});
 }
 try {
  fast=await createV3AI({backend:'wasm',initialKind:kind,importRuntime});
  insist(counts.requests===0,'unexpected download at startup');
  await compare(pos,64,true,'first');
  for(const visits of [64,4096]) for(let i=0;i<(visits===64?6:2);i++) await compare(pos,visits,i%2===1,'warm');
  insist(counts.requests===1&&counts.runs>0&&counts.opened===1,'specialization was not used');
  for(const [k,size] of [[kind==='torus'?'plane':'torus',11],['sphere',5],['torus',7],[kind,11]]) {
   await compare({kind:k,size,komi:6.5,moves:new Int32Array()},64,true,'switch');
  }
  await fast.dispose();
  const before={...counts};corrupt=true;
  fast=await createV3AI({backend:'wasm',initialKind:kind,importRuntime});
  await compare(pos,64,true,'checksum');
  await compare(pos,64,false,'checksum');
  insist(counts.requests===before.requests+1&&counts.opened===before.opened,'bad artifact accepted or retried');
 } finally {
  await fast?.dispose();for(const control of controls.values()) await control.dispose();
  self.fetch=originalFetch;
 }
 insist(counts.released===counts.opened,'session leak');
 return {rows,counts};
}
onmessage=async({data})=>{
 try{postMessage({result:await verify(data)});}
 catch(e){postMessage({error:e.stack??String(e)});}
};
