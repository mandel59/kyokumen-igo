// Real Edge + Worker + ONNX WebGPU test. No external server or browser profile required.
import assert from 'node:assert/strict';
import {createServer} from 'node:http';
import {readFileSync,existsSync,writeFileSync} from 'node:fs';
import {cpus} from 'node:os';
import {createHash} from 'node:crypto';
import {resolve,extname,sep} from 'node:path';
import {fileURLToPath} from 'node:url';
import {chromium} from 'playwright-core';
const root=fileURLToPath(new URL('../../',import.meta.url));
const modelArgument=process.argv.indexOf('--model');
if(modelArgument>=0&&!process.argv[modelArgument+1])throw new Error('--model requires a model directory');
const modelDirectory=modelArgument>=0?resolve(process.argv[modelArgument+1]):resolve(root,'dist/models/v3');
const wasmArgument=process.argv.indexOf('--wasm');
if(wasmArgument>=0&&!process.argv[wasmArgument+1])throw new Error('--wasm requires a search binary');
const wasmBytes=wasmArgument>=0?readFileSync(resolve(process.argv[wasmArgument+1])):null;
const golden=readFileSync(modelArgument>=0?resolve(modelDirectory,'golden.json'):resolve(root,'tests/fixtures/ai/v3-golden.json'));
// Match the Windows Python static server: ES modules served as .mjs cannot execute as text/plain.
const mime={'.js':'text/javascript','.mjs':'text/plain','.wasm':'application/wasm','.json':'application/json','.html':'text/html','.css':'text/css','.onnx':'application/octet-stream'};
const server=createServer((req,res)=>{
 try{
  const name=new URL(req.url,'http://localhost').pathname;
  if(name==='/favicon.ico'){res.writeHead(204);res.end();return;}
  if(name==='/'){res.setHeader('content-type','text/html');res.end('<!doctype html><title>Kyokugo v3 verification</title>');return;}
  if(name==='/dist/ai-v3.wasm'&&wasmBytes){res.setHeader('content-type','application/wasm');res.end(wasmBytes);return;}
  if(name==='/golden.json'){res.setHeader('content-type','application/json');res.end(golden);return;}
  if(name==='/endgame.json'){res.setHeader('content-type','application/json');res.end(readFileSync(new URL('../../tests/fixtures/ai/v3-endgame.json',import.meta.url)));return;}
  if(name==='/plane-endgame.json'){res.setHeader('content-type','application/json');res.end(readFileSync(new URL('../../tests/fixtures/ai/v3-plane-endgame.json',import.meta.url)));return;}
  if(name==='/dist/models/v3/bad-gpu-manifest.json'){
   const manifest=JSON.parse(readFileSync(resolve(modelDirectory,'manifest.json')));
   manifest.webgpu.sha256='0'.repeat(64);res.setHeader('content-type','application/json');res.end(JSON.stringify(manifest));return;
  }
  if(name.startsWith('/dist/models/v3/')){
   const file=resolve(modelDirectory,decodeURIComponent(name.slice('/dist/models/v3/'.length)));
   if(!file.startsWith(modelDirectory+sep)||!existsSync(file)){res.writeHead(404);res.end();return;}
   res.setHeader('content-type',mime[extname(file)]??'application/octet-stream');res.end(readFileSync(file));return;
  }
  const path=resolve(root,'.'+decodeURIComponent(name));
  if(!name.startsWith('/dist/')||!path.startsWith(root.endsWith(sep)?root:root+sep)||!existsSync(path)){res.writeHead(404);res.end();return;}
  res.setHeader('content-type',mime[extname(path)]??'application/octet-stream');res.end(readFileSync(path));
 }catch{res.writeHead(500);res.end();}
});
await new Promise(r=>server.listen(0,'127.0.0.1',r));
const base='http://127.0.0.1:'+server.address().port;
const browser=await chromium.launch({executablePath:process.env.EDGE_PATH??'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
 headless:true,args:['--enable-unsafe-webgpu','--no-first-run']});
try{
 const page=await browser.newPage();page.on('console',message=>{if(['error','warning'].includes(message.type()))console.error(message.text());});
 await page.goto(base);
 const result=await page.evaluate(async(base)=>{
  const run=async function({base,backend}){
   const {createV3Inference,adjacencyFor}=await import(base+'/dist/ai-v3-inference.js');
   const {createV3Search}=await import(base+'/dist/ai-v3-search.js');
   const {createV3AI,V3_DEFAULT_SIMULATIONS}=await import(base+'/dist/ai-v3.js');
   const {Game,createTopology}=await import(base+'/dist/engine.js');
   const {decodeRecord}=await import(base+'/dist/record.js');
   const {aiPosition,AI_BOARDS}=await import(base+'/dist/ai-position.js');
   const golden=await(await fetch(base+'/golden.json')).json();
   const input=Object.fromEntries(Object.entries(golden.inputs).map(([k,v])=>[k,Float32Array.from(v.data)]));
   const begin=performance.now();
   const ai=await createV3Inference({manifestURL:base+'/dist/models/v3/manifest.json',backend});
   if(backend==='wasm'&&ai.manifest.compact){
    if(!ai.compact)throw Error('Compact WASM graph did not load');
    const invalid={...ai.manifest,compact:{...ai.manifest.compact,sha256:'0'.repeat(64)}};
    const fallback=await createV3Inference({manifestURL:base+'/dist/models/v3/manifest.json',manifest:invalid,backend});
    try{
     if(fallback.compact)throw Error('Damaged compact asset accepted');
     const req={count:golden.inputs.x.shape[0],...input};
     const a=await ai.evaluate(req,input.adjacency,{auxiliary:true}),b=await fallback.evaluate(req,input.adjacency,{auxiliary:true});
     for(const key of Object.keys(a))if(a[key].length!==b[key].length||a[key].some((v,i)=>Math.abs(v-b[key][i])>1e-4))throw Error('Compact fallback output mismatch: '+key);
    }finally{await fallback.dispose();}
   }
   const output=await ai.evaluate({count:golden.inputs.x.shape[0],...input},input.adjacency,{auxiliary:true});
   const differences={};
   for(const [key,target]of Object.entries(golden.outputs)){
    if(output[key].length!==target.data.length)throw new Error('Output shape '+key);
    differences[key]=Math.max(...output[key].map((v,i)=>Math.abs(v-target.data[i])));
   }
   const coldMs=performance.now()-begin;
   const times=[];for(let k=0;k<5;k++){
    const start=performance.now();await ai.evaluate({count:golden.inputs.x.shape[0],...input},input.adjacency);times.push(performance.now()-start);
   }
   const selected=ai.backend,runtime=ai.runtime;
   // Exercise changing real batch counts and data after buffer reuse, not just repeated inputs.
   const widths={policy:161,wdl:3,score:1,ownership:480},batchParity=[];
   for(const count of [8,1,4,8]){
    const request={count};
    for(const [key,width]of [['x',160*32],['mask',160],['global_features',8]]){
     request[key]=new Float32Array(count*width);
     for(let b=0;b<count;b++)request[key].set(input[key].subarray((b%2)*width,(b%2+1)*width),b*width);
    }
    const result=await ai.evaluate(request,input.adjacency,{auxiliary:true});let max=0;
    for(const [key,width]of Object.entries(widths))for(let b=0;b<count;b++)for(let j=0;j<width;j++)max=Math.max(max,Math.abs(result[key][b*width+j]-golden.outputs[key].data[(b%2)*width+j]));
    if(max>2e-4)throw new Error('Real batch '+count+' changed outputs: '+max);batchParity.push({count,maxError:max});
   }
   // The specialized kernels must preserve graph permutation equivariance, including padding.
   const permutation=Array.from({length:160},(_,p)=>(p*37+13)%160),permuted={count:1,global_features:input.global_features.slice(0,8),x:new Float32Array(160*32),mask:new Float32Array(160)};
   const permutedAdjacency=new Float32Array(160*160);
   for(let p=0;p<160;p++){
    permuted.x.set(input.x.subarray(permutation[p]*32,(permutation[p]+1)*32),p*32);permuted.mask[p]=input.mask[permutation[p]];
    for(let q=0;q<160;q++)permutedAdjacency[p*160+q]=input.adjacency[permutation[p]*160+permutation[q]];
   }
   const permutedOutput=await ai.evaluate(permuted,permutedAdjacency,{auxiliary:true});let permutationError=0;
   for(const [key,width]of Object.entries(widths))for(let i=0;i<width;i++){
    const source=key==='policy'&&i<160?permutation[i]:key==='ownership'?permutation[Math.floor(i/3)]*3+i%3:i;
    permutationError=Math.max(permutationError,Math.abs(permutedOutput[key][i]-golden.outputs[key].data[source]));
   }
   if(permutationError>2e-4)throw new Error('Graph permutation changed outputs: '+permutationError);
   const waitingEvaluation=ai.evaluate({count:golden.inputs.x.shape[0],...input},input.adjacency);let concurrentRejected=false;
   try{await ai.evaluate({count:golden.inputs.x.shape[0],...input},input.adjacency);}catch(error){concurrentRejected=/already running/.test(error.message);}
   await waitingEvaluation;if(!concurrentRejected)throw new Error('Concurrent inference was not rejected');
   // Compare real plane features, including degree-two corners and captured stones.
   const planeParity=[];
   if(backend==='webgpu'){
    const search=await createV3Search(),reference=await createV3Inference({manifestURL:base+'/dist/models/v3/manifest.json',backend:'wasm'});
    try{
     for(const size of [7,9,11]){
      const game=new Game(createTopology('plane',size),6.5);
      for(const move of [1,0,size])if(!game.play(move).ok)throw new Error('Invalid plane capture fixture');
      search.start(aiPosition(game));const request=search.collect(1),adjacency=adjacencyFor(game.topology);
      const actual=await ai.evaluate(request,adjacency,{auxiliary:true}),expected=await reference.evaluate(request,adjacency,{auxiliary:true});
      let maxError=0;
      for(const key of Object.keys(widths))for(let i=0;i<actual[key].length;i++)maxError=Math.max(maxError,Math.abs(actual[key][i]-expected[key][i]));
      if(maxError>2e-4)throw new Error('Plane '+size+' WebGPU/WASM mismatch: '+maxError);
      planeParity.push({size,maxError});search.cancel();
     }
    }finally{search.dispose();await reference.dispose();}
   }
   await ai.dispose();
   const capacityParity=[];
   if(backend==='webgpu')for(const batchSize of [1,4]){
    const small=await createV3Inference({manifestURL:base+'/dist/models/v3/manifest.json',backend,batchSize}),request={count:batchSize};
    for(const [key,width]of [['x',160*32],['mask',160],['global_features',8]]){
     request[key]=new Float32Array(batchSize*width);for(let b=0;b<batchSize;b++)request[key].set(input[key].subarray((b%2)*width,(b%2+1)*width),b*width);
    }
    const result=await small.evaluate(request,input.adjacency,{auxiliary:true});let error=0;
    for(const [key,width]of Object.entries(widths))for(let b=0;b<batchSize;b++)for(let j=0;j<width;j++)error=Math.max(error,Math.abs(result[key][b*width+j]-golden.outputs[key].data[(b%2)*width+j]));
    if(small.runtime!=='wgsl'||error>2e-4)throw new Error('GPU capacity '+batchSize+' failed: '+error);capacityParity.push({batchSize,maxError:error});await small.dispose();
   }
   let gpuChecksumFallback=false,gpuExecutionFallback=false;
   if(backend==='webgpu'){
    const fallback=await createV3Inference({manifestURL:base+'/dist/models/v3/bad-gpu-manifest.json',backend});
    const result=await fallback.evaluate({count:golden.inputs.x.shape[0],...input},input.adjacency);
    const error=Math.max(...result.policy.map((v,i)=>Math.abs(v-golden.outputs.policy.data[i])));
    gpuChecksumFallback=fallback.backend==='webgpu'&&fallback.runtime==='asyncify'&&error<2e-4;
    await fallback.dispose();if(!gpuChecksumFallback)throw new Error('Corrupt GPU sidecar did not fall back to the verified ONNX model');
    const unusual=input.adjacency.slice();
    const row=Array.from({length:160},(_,p)=>p).find(p=>unusual.subarray(p*160,(p+1)*160).filter(Boolean).length===4);
    const extra=Array.from({length:160},(_,q)=>q).find(q=>unusual[row*160+q]===0);unusual[row*160+extra]=.1;
    const native=await createV3Inference({manifestURL:base+'/dist/models/v3/manifest.json',backend});
    await native.evaluate({count:golden.inputs.x.shape[0],...input},input.adjacency);
    const actual=await native.evaluate({count:golden.inputs.x.shape[0],...input},unusual);
    const reference=await createV3Inference({manifestURL:base+'/dist/models/v3/manifest.json',backend:'wasm'});
    const expected=await reference.evaluate({count:golden.inputs.x.shape[0],...input},unusual);
    const max=Math.max(...actual.policy.map((v,i)=>Math.abs(v-expected.policy[i])),...actual.wdl.map((v,i)=>Math.abs(v-expected.wdl[i])));
    gpuExecutionFallback=native.runtime==='asyncify'&&native.backend==='webgpu'&&max<2e-4;
    await native.dispose();await reference.dispose();if(!gpuExecutionFallback)throw new Error('Unsupported graph did not switch from dedicated GPU to ONNX');
   }
   const player=await createV3AI({manifestURL:base+'/dist/models/v3/manifest.json',backend});
   const binary=await (await fetch(base+'/dist/ai-v3.wasm')).arrayBuffer();
   const supportsForcedStop=WebAssembly.Module.exports(await WebAssembly.compile(binary)).some(entry=>entry.name==='v3_single_root_action');
   const turns=[];
   for(const [kind,size] of AI_BOARDS){
    const position={kind,size,komi:6.5,moves:new Int32Array()};
    const chosen=await player.chooseMove(position,{seed:3});
    if(chosen.simulations!==V3_DEFAULT_SIMULATIONS)throw new Error('Default visit budget changed on '+backend+' '+kind+size+': '+chosen.simulations);
    const game=new Game(createTopology(kind,size));
    if(chosen.move!==null&&!game.analyze(chosen.move).ok)throw new Error('Illegal neural move');
    // A winning second pass has exactly one root edge, even with misleading priors.
    const forced={kind,size,komi:6.5,moves:Int32Array.of(0,-1)};
    const timed=await player.chooseMove(forced,{budgetMs:100,maxSimulations:256,seed:3});
    const fixed=await player.chooseMove(forced,{maxSimulations:64,seed:3});
    if(timed.move!==null||timed.policy[160]!==1||(supportsForcedStop&&(timed.simulations!==1||timed.stopReason!=='forced-move'))||
     fixed.simulations!==64||fixed.policy.some((v,i)=>v!==timed.policy[i]))throw Error('Forced root budget regression');
    turns.push({kind,size,forcedVisits:timed.simulations,forcedElapsedMs:timed.elapsedMs,simulations:chosen.simulations,elapsedMs:chosen.elapsedMs,batches:chosen.batches});
   }
   const odd=await player.chooseMove({kind:'torus',size:7,komi:6.5,moves:new Int32Array()},{maxSimulations:17,seed:3});
   if(odd.simulations!==17)throw new Error('Batch overshot odd visit budget: '+odd.simulations);
   const pocket={kind:'torus',size:7,komi:6.5,moves:Int32Array.from([-1,16,-1,30,-1,22,-1,17,-1,31,-1,18,-1,32,-1,26])};
   const pocketResult=await player.chooseMove(pocket,{budgetMs:100,maxSimulations:64,seed:3});
   if(pocketResult.move===24||pocketResult.avoidedInvasions<1)throw new Error('Doomed pocket invasion was not guarded');
   const holes=new Set([16,17,18,23,24,25,40]);
   const eyeMoves=Array.from({length:49},(_,p)=>p).filter(p=>!holes.has(p)).flatMap(p=>[-1,p]);
   const eyesResult=await player.chooseMove({kind:'torus',size:7,komi:6.5,moves:Int32Array.from(eyeMoves)},{budgetMs:100,maxSimulations:64,seed:3});
   if(eyesResult.move!==null||eyesResult.avoidedInvasions!==6)throw new Error('Pass-alive eye invasions were not guarded');
   const {game:record}=decodeRecord((await(await fetch(base+'/endgame.json')).json()).code);
   const replay=new Game(record.topology,record.komi),endgame=[];
   for(let ply=1;ply<record.history.length;ply++){
    const move=record.history[ply].lastMove;
    if([164,166,168,184,210,228].includes(ply)){
     const result=await player.chooseMove(aiPosition(replay),{budgetMs:100,maxSimulations:64,seed:3});
     if(ply>=166&&(result.move!==null||!result.provenLoss||result.policy[160]!==1))throw new Error('Futile continuation on reported move '+ply);
     if(ply===164&&result.provenLoss)throw new Error('Premature loss certificate');
     endgame.push({ply,move:result.move,provenLoss:result.provenLoss,lossMarginLowerBound:result.lossMarginLowerBound,batches:result.batches,elapsedMs:result.elapsedMs});
    }
    if(!(move===null?replay.pass():replay.play(move)).ok)throw new Error('Invalid reported game');
   }
   const {game:planeRecord}=decodeRecord((await(await fetch(base+'/plane-endgame.json')).json()).code),planeEndgame=[];
   for(const ply of [149,153,155,157]){
    const game=Game.fromJSON({...planeRecord.toJSON(),history:planeRecord.history.slice(0,ply+1)});
    const result=await player.chooseMove(aiPosition(game),{maxSimulations:64,seed:3});
    if(result.move!==null||!result.settledPass||result.policy[160]!==1||result.simulations!==64)throw new Error('Settled plane game did not pass after '+ply+' on '+backend);
    game.pass();if(!game.ended||game.score().winner!==1||game.score().margin!==0.5)throw new Error('Settled plane score changed');
    planeEndgame.push({after:ply,move:result.move,reason:result.decisionReason,margin:game.score().margin});
   }
   const waiting=player.chooseMove({kind:'torus',size:7,komi:6.5,moves:new Int32Array()});
   player.cancel();let cancelled=false;try{await waiting;}catch(error){cancelled=/cancelled/.test(error.message);}
   if(!cancelled)throw new Error('Cancellation did not reject the stale result');
   await player.dispose();
   const adapter=backend==='webgpu'?await navigator.gpu.requestAdapter():null;
   const adapterInfo=adapter?Object.fromEntries(['vendor','architecture','device','description'].map(k=>[k,adapter.info[k]])):null;
   return {selected,runtime,adapterInfo,differences,coldMs,warmBatchMs:times,batchParity,planeParity,capacityParity,permutationError,concurrentRejected,gpuChecksumFallback,gpuExecutionFallback,turns,cancelled,
    tactics:{pocketAvoided:pocketResult.avoidedInvasions,eyePointsAvoided:eyesResult.avoidedInvasions},endgame,planeEndgame};
  };
  const runWorker=backend=>new Promise((resolve,reject)=>{
   const source='self.onmessage=async({data})=>{try{const run='+run.toString()+';self.postMessage({result:await run(data)});}catch(e){self.postMessage({error:e.stack});}}';
   const blob=URL.createObjectURL(new Blob([source],{type:'text/javascript'}));
   const worker=new Worker(blob,{type:'module'});
   worker.onmessage=({data})=>{worker.terminate();URL.revokeObjectURL(blob);data.error?reject(new Error(data.error)):resolve(data.result);};
   worker.onerror=e=>{worker.terminate();reject(new Error(e.message));};worker.postMessage({base,backend});
  });
  const cpu=await runWorker('wasm'),gpu=await runWorker('webgpu');
  // Simulate recurrent readback latency on the tiny probe, independent of the test GPU.
  const {createV3Inference}=await import(base+'/dist/ai-v3-inference.js');
  const originalMap=GPUBuffer.prototype.mapAsync;
  let probeReads=0;
  GPUBuffer.prototype.mapAsync=async function(...args){
   await originalMap.apply(this,args);
   if(this.size===4){probeReads++;await new Promise(resolve=>setTimeout(resolve,80));}
  };
  try{
   const options={manifestURL:base+'/dist/models/v3/manifest.json'};
   const check=async(extra,expected)=>{
    const inference=await createV3Inference({...options,...extra});
    try{if(inference.backend!==expected)throw Error('Readback probe selected '+inference.backend+' instead of '+expected);}
    finally{await inference.dispose();}
   };
   await check({backend:'webgpu'},'webgpu');
   await check({backend:'wasm'},'wasm');
   await check({backend:'auto',probeReadback:false},'webgpu');
   if(probeReads)throw Error('Explicit backend performed an automatic probe');
   await check({},'wasm');
   if(probeReads!==3)throw Error('Expected a warm-up and two slow readbacks');
   await check({},'wasm');
   await check({importRuntime:()=>{throw Error('Simulated unavailable WASM runtime');}},'webgpu');
   if(probeReads!==3)throw Error('Readback probe repeated in the same execution context');
  }finally{GPUBuffer.prototype.mapAsync=originalMap;}

  // The actual production Worker must wait for v3 even on its first turn.
  const worker=new Worker(base+'/dist/ai-worker.js?ai=v3',{type:'module'});
  let production;const productionTurns=[];
  try{
   for(const [index,[kind,size]]of [['plane',7],['plane',9],['plane',11],['torus',7]].entries()){
    const id=index+1;
    production=await new Promise((resolve,reject)=>{worker.onmessage=e=>{if(e.data.id===id)resolve(e.data);};worker.onerror=e=>reject(new Error(e.message));
     worker.postMessage({id,position:{kind,size,komi:6.5,moves:new Int32Array()}});});
    productionTurns.push({kind,size,...production});
   }
  }finally{worker.terminate();}
  const pacedWorker=new Worker(base+'/dist/ai-worker.js?ai=v3&backend=wasm',{type:'module'});
  const {Game,createTopology}=await import(base+'/dist/engine.js');
  const {aiPosition}=await import(base+'/dist/ai-position.js');
  const game=new Game(createTopology('plane',7),6.5),initial=aiPosition(game);
  const ask=(id,position)=>new Promise((resolve,reject)=>{
   pacedWorker.onmessage=({data})=>{if(data.id===id)data.error?reject(Error(data.error)):resolve(data);};
   pacedWorker.onerror=e=>reject(Error(e.message));
   pacedWorker.postMessage({id,position,searchPrefs:{visits:256,time:100}});
  });
  let pacedTurns;
  try{
   const first=await ask(1,initial);
   if(!(first.move===null?game.pass():game.play(first.move)).ok)throw Error('Illegal first move');
   game.play(Array.from(game.board.keys()).find(p=>game.analyze(p).ok));
   const second=await ask(2,aiPosition(game)),restart=await ask(3,initial);
   pacedTurns=[first,second,restart];
   if(pacedTurns.some(t=>t.backend!=='v3-wasm'||t.searchStats.requestedVisits!==256||t.simulations>t.searchStats.plannedVisits)||
    first.searchStats.plannedVisits!==256||restart.searchStats.plannedVisits!==256)throw Error('Worker pacing reset or cap regression');
   if(first.simulations>=18){
    const expected=Math.max(8,Math.min(256,8*Math.round(first.simulations/Math.max(1,first.searchStats.elapsedMs)*105/8)));
    if(second.searchStats.plannedVisits!==expected)throw Error('Worker pacing did not use its preceding turn');
   }
  }finally{pacedWorker.terminate();}
  return {cpu,gpu,production:productionTurns[0],productionTurns,pacedTurns};
 },base);
 for(const backend of ['cpu','gpu'])for(const [key,difference]of Object.entries(result[backend].differences))assert.ok(difference<1e-3,backend+' '+key+': '+difference);
 assert.equal(result.cpu.selected,'wasm');assert.equal(result.gpu.selected,'webgpu');
 assert.equal(result.cpu.runtime,'wasm');assert.equal(result.gpu.runtime,'wgsl');assert.equal(result.gpu.gpuChecksumFallback,true);assert.equal(result.gpu.gpuExecutionFallback,true);
 assert.equal(result.production.backend,'v3-webgpu');assert.equal(result.production.error,undefined);
 assert.equal(result.production.id,1,'First v3 turn must wait for initialization instead of using v2');
 assert.equal(result.production.simulations,64,'Production Worker must use the Pixel 8a-calibrated shared visit budget');
 for(const turn of result.productionTurns){
  assert.equal(turn.backend,'v3-webgpu',turn.kind+turn.size+' must use v3');
  assert.equal(turn.error,undefined);assert.equal(turn.simulations,64);
 }
 result.environment={node:process.version,browser:browser.version(),platform:process.platform,arch:process.arch,cpu:cpus()[0].model,
  modelSha256:JSON.parse(readFileSync(resolve(modelDirectory,'manifest.json'))).sha256,
  searchSha256:createHash('sha256').update(wasmBytes??readFileSync(resolve(root,'dist/ai-v3.wasm'))).digest('hex')};
 if(process.argv.includes('--output'))writeFileSync(process.argv[process.argv.indexOf('--output')+1],JSON.stringify(result,null,2)+'\n');
 console.log(JSON.stringify(result,null,2));
 console.log('Real browser Worker: WebGPU/WASM numerical parity, nine-board MCTS, cancellation and production v3 routing passed.');
}finally{await browser.close();await new Promise(r=>server.close(r));}
