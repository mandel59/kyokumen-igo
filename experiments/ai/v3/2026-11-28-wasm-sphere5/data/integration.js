import * as ort from '/vendor/onnxruntime/ort.wasm.min.js';
import {createV3AI} from '/ai-v3.js';
import {createV3Inference,adjacencyFor} from '/ai-v3-inference.js';
import {createV3Search} from '/ai-v3-search.js';
import {createTopology} from '/engine.js';

function check(condition,message) {if (!condition) throw Error(message);}
function identical(a,b) {
 return a.length===b.length && a.every((v,i)=>v===b[i]);
}

async function verify({moves}) {
 const base=await (await fetch('/models/v3/manifest.json')).json();
 const reference={...base};
 delete reference.sphere5;
 const counters={opened:0,runs:0,released:0,fetches:0};
 let failRun=false,corrupt=false;
 const realFetch=self.fetch.bind(self);
 self.fetch=async (url,options)=>{
  if (new URL(url,location.href).pathname.endsWith('/sphere5.onnx')) {
   counters.fetches++;
   if (corrupt) return new Response(new Uint8Array([1,2,3]));
  }
  return realFetch(url,options);
 };
 const importRuntime=async()=>({...ort,InferenceSession:{create:async(bytes,opts)=>{
  const session=await ort.InferenceSession.create(bytes,opts);
  if (session.inputNames.length!==2 || !session.inputNames.includes('global_features')) return session;
  counters.opened++;
  return {release:()=>{counters.released++;return session.release();},run:(feeds,keys)=>{
   counters.runs++;
   if (failRun) throw Error('Injected specialized session failure');
   return session.run(feeds,keys);
  }};
 }}});
 const position={kind:'sphere',size:5,komi:6.5,moves:Int32Array.from(moves.slice(0,Math.floor(moves.length/2)))};
 const rows=[];
 const standard=await createV3AI({backend:'wasm',manifest:reference,importRuntime});
 const fast=await createV3AI({backend:'wasm',manifest:base,importRuntime});
 async function turn(player,pos,visits) {
  const start=performance.now();
  const r=await player.chooseMove(pos,{seed:17,maxSimulations:visits});
  const ms=performance.now()-start;
  check(r.backend==='v3-wasm'&&r.simulations===visits,'wrong backend or count');
  return {ms,move:r.move,policy:r.policy};
 }
 try {
  const runsBefore=counters.runs;
  check(counters.fetches===0,'specialized model fetched on startup for torus7');
  const first=await turn(fast,position,64),ref=await turn(standard,position,64);
  check(first.move===ref.move&&identical(first.policy,ref.policy),'first turn changed');
  rows.push({visits:64,phase:'first sphere5 turn',fastMs:first.ms,denseMs:ref.ms});
  for (const visits of [64,4096]) {
   for (let i=0;i<(visits===64?6:2);i++) {
    const players=i%2?[fast,standard]:[standard,fast];
    const times=new Map();
    for (const player of players) times.set(player,await turn(player,position,visits));
    const a=times.get(fast),b=times.get(standard);
    check(a.move===b.move&&identical(a.policy,b.policy),'integrated search changed');
    rows.push({visits,phase:'warm',repeat:i,move:a.move,fastMs:a.ms,denseMs:b.ms});
   }
  }
  check(counters.runs>runsBefore,'specialized session never ran');
  for (const [kind,size] of [['torus',11],['plane',11],['sphere',4],['sphere',5]]) {
   const p={kind,size,komi:6.5,moves:new Int32Array()};
   const a=await turn(fast,p,64),b=await turn(standard,p,64);
   check(a.move===b.move&&identical(a.policy,b.policy),'board switch changed '+kind+size);
  }
 } finally {await fast.dispose();await standard.dispose();}
 const search=await createV3Search();
 const adj=adjacencyFor(createTopology('sphere',5));
 search.start(position);
 const batch=search.collect(1);
 search.dispose();
 const dense=await createV3Inference({backend:'wasm',manifest:reference,importRuntime});
 try {
  for (const fault of ['shape','run','checksum']) {
   corrupt=fault==='checksum';
   const net=await createV3Inference({backend:'wasm',manifest:base,importRuntime});
   const starts={...counters};
   try {
    let matrix=adj,features=batch;
    if (fault==='shape') {
     matrix=adj.slice();
     matrix[1]=.75;
     features={...batch,mask:batch.mask.slice()};
     features.mask[27]=0;
    }
    const compare=async (input,edges)=>{
     const a=await net.evaluate(input,edges,{auxiliary:true});
     const b=await dense.evaluate(input,edges,{auxiliary:true});
     for(const k of Object.keys(b)) check(identical(a[k],b[k]),fault+' output '+k);
    };
    if (fault==='shape') {
     await compare(batch,matrix);
     await compare(features,adj);
     check(counters.fetches===starts.fetches,'special model requested on a nonmatching input');
    } else {
     failRun=fault==='run';
     for (let i=0;i<32;i++) {
      await compare(batch,adj);
      if (counters.released>starts.released || (corrupt&&i>=2)) break;
      await new Promise(r=>setTimeout(r,2));
     }
     await compare(batch,adj);
     check(counters.fetches===starts.fetches+1,'missing or repeated specialized load');
     if (corrupt) check(counters.opened===starts.opened,'corrupt model accepted');
     else check(counters.runs===starts.runs+1 && counters.released===starts.released+1,'failed session retained');
    }
   } finally {failRun=false;await net.dispose();}
  }
 } finally {await dense.dispose();self.fetch=realFetch;}
 check(counters.opened===counters.released,'session leak');
 return {rows,counters,checks:['first turn','warm 64 and 4096','board switches','topology and mask guards','run failure','checksum failure','release']};
}
onmessage=async ({data})=>{
 try {postMessage({result:await verify(data)});}
 catch(e) {postMessage({error:e.stack??String(e)});}
};
