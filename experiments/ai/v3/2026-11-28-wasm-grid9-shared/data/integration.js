import * as ort from '/vendor/onnxruntime/ort.wasm.min.js';
import {createV3AI} from '/ai-v3.js';

function check(condition,message) {if(!condition) throw Error(message);}
const identical=(a,b)=>a.length===b.length && a.every((n,i)=>n===b[i]);
const compactRequests=()=>performance.getEntriesByType('resource').filter(r=>new URL(r.name).pathname.endsWith('/compact.onnx')).length;

async function verify({kind,checks}) {
 const root='/models/v3/'+(kind==='plane'?'plane/':'');
 const manifestURL=new URL(root+'manifest.json',location.origin);
 const manifest=await (await fetch(manifestURL)).json(), generic={...manifest};
 delete generic.grid9;delete generic.grid11;delete generic.sphere5;
 const control=await createV3AI({backend:'wasm',manifest:generic,manifestURL,discoverModels:false});
 let cached,corrupt,readyCount=0,releaseCount=0,runs=0;
 const originalFetch=self.fetch.bind(self);
 self.fetch=(url,...args)=>new URL(url,location.href).pathname===corrupt?Promise.resolve(new Response(Uint8Array.of(0))):originalFetch(url,...args);
 const importRuntime=async()=>({...ort,InferenceSession:{create:async(bytes,options)=>{
  if(!options.externalData){cached=bytes;return ort.InferenceSession.create(bytes,options);}
  const [file]=options.externalData;
  check(file.path==='compact.onnx' && file.data===cached,'weights did not reuse the same verified byte buffer');
  const session=await ort.InferenceSession.create(bytes,options);
  readyCount++;
  return {release:()=>{releaseCount++;return session.release();},run:(...args)=>{runs++;return session.run(...args);}};
 }}});
 const rows=[],requests=[],outputs=[];
 let fast;
 async function turn(player,pos,visits) {
  const start=performance.now();
  const r=await player.chooseMove(pos,{seed:17,maxSimulations:visits});
  const ms=performance.now()-start;
  check(r.simulations===visits&&r.backend==='v3-wasm','wrong search count/backend');
  return {...r,ms};
 }
 async function compare(pos,visits,reverse,phase) {
  let a,b;
  if(reverse){b=await turn(control,pos,visits);a=await turn(fast,pos,visits);}
  else {a=await turn(fast,pos,visits);b=await turn(control,pos,visits);}
  check(a.move===b.move&&identical(a.policy,b.policy),'changed move or search policy');
  rows.push({kind:pos.kind,size:pos.size,visits,phase,move:a.move,oldMs:b.ms,newMs:a.ms});
 }
 try {
  performance.setResourceTimingBufferSize(2000);
  fast=await createV3AI({backend:'wasm',initialKind:kind,importRuntime});
  const compactAtStart=compactRequests();
  check(compactAtStart>=1,'missing compact model resource timing');
  for(const board of checks) {
   const pos={kind:board.kind,size:board.size,komi:6.5,moves:Int32Array.from(board.moves.slice(0,Math.floor(board.moves.length/2)))};
   const previous=runs;
   await compare(pos,64,false,'first');
   for(let rep=0;rep<4;rep++) await compare(pos,64,rep%2===0,'warm');
   if(board.size===9) for(let rep=0;rep<2;rep++) await compare(pos,4096,rep%2===0,'warm');
   check(runs>previous,'fixed graph never executed: '+board.kind+board.size);
   check(compactRequests()===compactAtStart,'extra compact model download');
   requests.push({board:board.kind+board.size,extraCompactRequests:compactRequests()-compactAtStart});
   // Compare all four heads of the actual shipped graph with the previous full
   // graph (or the generic compact graph for new boards), outside search timing.
   const desc=board.size===5?manifest.sphere5:manifest['grid'+board.size];
   const previousFull=board.size!==9;
   const refBytes=previousFull?await (await fetch('/trial/'+board.kind+board.size+'-original.onnx')).arrayBuffer():cached;
   const ref=await ort.InferenceSession.create(refBytes,{executionProviders:['wasm']});
   const specialized=await ort.InferenceSession.create(await (await fetch(root+desc.model)).arrayBuffer(),{executionProviders:['wasm'],externalData:[{path:'compact.onnx',data:cached}]});
   try {
    const {createV3Search}=await import('/ai-v3-search.js');
    const {adjacencyFor}=await import('/ai-v3-inference.js');
    const {compactBoardInputs}=await import('/ai-v3-compact.js');
    const {createTopology}=await import('/engine.js');
    const search=await createV3Search(),leaves=[];
    try {
     for(let i=0;i<8;i++){search.start({...pos,moves:Int32Array.from(board.moves.slice(0,12+i))});leaves.push(search.collect(1));search.cancel();}
    } finally {search.dispose();}
    for(const count of [1,4,8]){
     const batch={count};
     for(const key of ['x','mask','global_features'])batch[key]=Float32Array.from(leaves.slice(0,count).flatMap(l=>Array.from(l[key])));
     const q=compactBoardInputs(batch,adjacencyFor(createTopology(pos.kind,pos.size)),{}),p=q.points;
     const tensor=(values,dims)=>new ort.Tensor('float32',values,dims);
     const inputs={x:tensor(q.x,[count,p,32]),global_features:tensor(q.global_features,[count,8])};
     const extra=previousFull?{}:{adjacency:tensor(q.adjacency,[1,p,p]),mask:tensor(q.mask,[count,p,1])};
     const a=await specialized.run(inputs),b=await ref.run({...inputs,...extra});
     try {
      for(const key of ['policy','wdl','score','ownership'])check(identical(a[key].data,b[key].data),'changed '+key);
      outputs.push({board:pos.kind+pos.size,count,maxAbsError:0});
     } finally {for(const t of [...Object.values(inputs),...Object.values(extra),...Object.values(a),...Object.values(b)])t.dispose();}
    }
   } finally {await specialized.release();await ref.release();}
  }
  await fast.dispose();
  corrupt=root+manifest.grid9.model;
  const opened=readyCount;
  fast=await createV3AI({backend:'wasm',initialKind:kind,importRuntime});
  await compare({kind,size:9,komi:6.5,moves:new Int32Array()},64,false,'checksum fallback');
  check(readyCount===opened,'corrupt shared graph was accepted');
 } finally {await fast?.dispose();await control.dispose();self.fetch=originalFetch;}
 check(releaseCount===readyCount,'specialized session leaked');
 return {rows,requests,outputs,readyCount,releaseCount};
}
onmessage=async({data})=>{try{postMessage({result:await verify(data)});}catch(e){postMessage({error:e.stack??String(e)});}};
