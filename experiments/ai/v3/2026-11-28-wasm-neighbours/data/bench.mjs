// Run at the repository root after build.py, passing a fresh output path.
import assert from 'node:assert/strict';
import {existsSync,readFileSync,writeFileSync} from 'node:fs';
import {createServer} from 'node:http';
import {createRequire} from 'node:module';
import {cpus} from 'node:os';
import {resolve,sep,extname} from 'node:path';
const output=process.argv[2];
assert.ok(output&&!existsSync(output),'supply a new results file');
const engine=process.argv[3]??'edge';
assert.ok(['edge','firefox','firefox-release'].includes(engine),'expected edge, firefox or firefox-release');
const {chromium,firefox,_bidiFirefox}=createRequire(resolve('tools/ai-gnn/package.json'))('playwright-core');
const games=JSON.parse(readFileSync('experiments/ai/v3/2026-11-27-search-budgets/data/deep-standard.json'));
const mode=process.argv[4]??'screen';
assert.ok(['screen','holdout','deep'].includes(mode));
const boards=games.boards.map(b=>({kind:b.kind,size:b.size,opening:mode==='holdout'?4:0,
 moves:b.games[mode==='holdout'?2:0].moves}));
async function measure(boards){
 const ort=await import('/vendor/onnxruntime/ort.wasm.min.js');
 const {createV3Search,runV3Search}=await import('/ai-v3-search.js');
 const {createV3Inference,adjacencyFor}=await import('/ai-v3-inference.js');
 const {createTopology}=await import('/engine.js');
 const search=await createV3Search(),variants=['dense','sparse','packed'];
 const rows=[],parity=[],micro=[];
 const bytes=async path=>{const r=await fetch(path);if(!r.ok)throw Error(path);return r.arrayBuffer();};
 function sparseSession(session){
  let last,indices,weights;
  return {release:()=>session.release(),async run(feeds,keys){
   const {adjacency,...rest}=feeds,p=adjacency.dims[1];
   if(last!==adjacency.data){
    indices=new Int32Array(p*4);weights=new Float32Array(p*4);
    for(let i=0;i<p;i++){
     let k=0;
     for(let j=0;j<p;j++){const weight=adjacency.data[i*p+j];if(weight===0)continue;
      if(k===4)throw Error('more than four neighbours');
      indices[i*4+k]=j;weights[i*4+k++]=weight;
     }
    }
    last=adjacency.data;
   }
   const edges=new ort.Tensor('int32',indices,[p,4]),edge_weights=new ort.Tensor('float32',weights,[p,4,1]);
   try{return await session.run({...rest,edges,edge_weights},keys);}
   finally{edges.dispose();edge_weights.dispose();}
  }};
 }
 const maxDiff=(a,b)=>{if(a.length!==b.length)throw Error('shape mismatch');let max=0;
  for(let i=0;i<a.length;i++)max=Math.max(max,Math.abs(a[i]-b[i]));if(!Number.isFinite(max))throw Error('nonfinite');return max;};
 const sessions={};
 try{
  for(const board of boards){
   const {kind,size,moves}=board,route=kind==='plane'?'plane':'curve';
   const adj=adjacencyFor(createTopology(kind,size)),tag=kind+size;
   const position=n=>({kind,size,komi:6.5,moves:Int32Array.from(moves.slice(0,n))});
   const nets={};
   try{
    for(const v of variants){
     const model=v==='dense'?null:await bytes('/trial/'+route+'/'+v+'.onnx');
     nets[v]=await createV3Inference({backend:'wasm',manifestURL:new URL('/models/v3/'+(route==='plane'?'plane/':'')+'manifest.json',location.origin),
      importRuntime:async()=>({...ort,InferenceSession:{create:async(original,opts)=>{
       const session=await ort.InferenceSession.create(model??original,opts);return v==='sparse'?sparseSession(session):session;
      }}})});
     if(!nets[v].compact)throw Error('compact graph required');
    }
    const leaves=[];
    for(let j=0;j<8;j++){search.start(position(j+1));leaves.push(search.collect(1));search.cancel();}
    for(const count of [1,8]){
     const batch={count};
     for(const key of ['x','mask','global_features'])batch[key]=Float32Array.from(leaves.slice(0,count).flatMap(r=>Array.from(r[key])));
     const ref=await nets.dense.evaluate(batch,adj,{auxiliary:true});
     for(const v of variants.slice(1)){
      const result=await nets[v].evaluate(batch,adj,{auxiliary:true});
      parity.push({tag,v,count,errors:Object.fromEntries(Object.keys(ref).map(key=>[key,maxDiff(ref[key],result[key])]))});
     }
     if(['torus7','sphere5','plane11'].includes(tag)){
      const points=Math.min(160,createTopology(kind,size).neighbors.length+1);
      const values=new Float32Array(points*points);
      for(let i=0;i<points;i++)values.set(adj.subarray(i*160,i*160+points),i*points);
      const h=new ort.Tensor('float32',Float32Array.from({length:count*points*64},(_,i)=>Math.sin(i)),[count,points,64]);
      const a=new ort.Tensor('float32',values,[1,points,points]);
      try{
       for(const name of ['identity','adj','linear','full']){
        if(name!=='full'&&!sessions[name])sessions[name]=await ort.InferenceSession.create(await bytes('/trial/'+name+'.onnx'),{executionProviders:['wasm']});
        const run=async()=>{
         if(name==='full'){await nets.dense.evaluate(batch,adj);return;}
         const result=await sessions[name].run(name==='adj'?{h,adjacency:a}:{h});
         for(const tensor of Object.values(result))tensor.dispose();
        };
        await run();const timings=[];
        for(let r=0;r<3;r++){const start=performance.now();for(let i=0;i<12;i++)await run();timings.push((performance.now()-start)/12);}
        micro.push({tag,count,name,ms:timings});
       }
      }finally{a.dispose();h.dispose();}
     }
    }
    for(const ply of [board.opening,Math.floor(moves.length/2),Math.floor(moves.length*.75)]){
     const pos=position(ply);let reference;
     for(let repeat=-1;repeat<3;repeat++){
      for(let i=0;i<3;i++){
       const v=variants[(i+repeat+3)%3],start=performance.now();
       search.start(pos,{seed:17,fpu:nets[v].manifest.search?.fpu??1});
       const result=await runV3Search(search,nets[v],adj,{maxSimulations:64,start,yieldToWorker:true});
       search.cancel();const ms=performance.now()-start;
       if(result.simulations!==64&&!result.provenLoss)throw Error('budget');
       if(repeat===-1){if(v==='dense')reference=result;continue;}
       rows.push({tag,ply,v,repeat,ms,move:result.move,visits:result.simulations,match:result.move===reference.move,
        policyError:maxDiff(reference.policy,result.policy),stop:result.stopReason});
      }
     }
    }
    if(Object.values(nets).some(net=>!net.compact))throw Error('compact graph fell back on '+tag);
    postMessage({progress:tag});
   }finally{for(const net of Object.values(nets))await net.dispose();}
  }
  return {rows,parity,micro};
 }finally{search.dispose();for(const session of Object.values(sessions))await session.release();}
}
async function measureDeep(boards) {
 const {createV3AI} = await import('/ai-v3.js');
 const ai = await createV3AI({backend:'wasm'});
 const rows = [];
 try {
  for (const {kind,size,moves} of boards) {
   const tag = kind+size;
   if (!['torus7','sphere5','plane11'].includes(tag)) continue;
   const ply = Math.floor(moves.length/2);
   const position = {kind,size,komi:6.5,moves:Int32Array.from(moves.slice(0,ply))};
   await ai.chooseMove(position,{seed:17,maxSimulations:64});
   for (let repeat=0; repeat<2; repeat++) {
    const start = performance.now();
    const result = await ai.chooseMove(position,{seed:17,maxSimulations:4096});
    const ms = performance.now()-start;
    if (result.simulations!==4096 || result.backend!=='v3-wasm') throw Error('unexpected backend or budget');
    rows.push({tag,ply,repeat,ms,move:result.move,visits:result.simulations,batches:result.batches});
   }
   postMessage({progress:tag});
  }
  return {visits:4096,rows};
 } finally { await ai.dispose(); }
}
const dist=resolve('dist'),trial=resolve('tools/ai-gnn/target/wasm-neighbours');
const server=createServer((req,res)=>{
 const url=new URL(req.url,'http://localhost').pathname;
 if(url==='/'){res.end('<title>WASM study</title>');return;}
 if(url==='/measure.js'){res.setHeader('content-type','text/javascript');res.end('onmessage=async e=>{try{postMessage({result:await ('+(mode==='deep'?measureDeep:measure).toString()+')(e.data)})}catch(e){postMessage({error:e.stack})}}');return;}
 const staged=url.startsWith('/trial/'),root=staged?trial:dist,file=resolve(root,'.'+(staged?url.slice(6):url));
 if(!file.startsWith(root+sep)||!existsSync(file)){res.writeHead(404).end();return;}
 res.setHeader('content-type',({'.js':'text/javascript','.json':'application/json','.wasm':'application/wasm'})[extname(file)]??'application/octet-stream');
 res.end(readFileSync(file));
});
await new Promise(r=>server.listen(0,'127.0.0.1',r));let browser;
try{
 if(engine==='edge') browser=await chromium.launch({channel:'msedge',headless:true});
 else if(engine==='firefox') browser=await firefox.launch({executablePath:process.env.FIREFOX_PATH,headless:true});
 else browser=await _bidiFirefox.launch({executablePath:process.env.FIREFOX_RELEASE_PATH??'C:/Program Files/Mozilla Firefox/firefox.exe',headless:true});
 const page=await browser.newPage();await page.exposeFunction('progress',tag=>console.log(tag));
 await page.goto('http://127.0.0.1:'+server.address().port);
 const result=await page.evaluate(boards=>new Promise((resolve,reject)=>{
  const worker=new Worker('/measure.js',{type:'module'});
  worker.onmessage=({data})=>{if(data.progress){window.progress(data.progress);return;}
   worker.terminate();data.error?reject(Error(data.error)):resolve(data.result);};
  worker.onerror=e=>reject(Error(e.message));worker.postMessage(boards);
 }),boards);
 writeFileSync(output,JSON.stringify({engine,mode,browser:browser.version(),cpu:cpus()[0].model.trim(),...result})+'\n');
}finally{await browser?.close();await new Promise(r=>server.close(r));}
