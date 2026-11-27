// Measure actual and padded graph dimensions with the same FP32 weights and leaves.
import assert from 'node:assert/strict';
import {readFileSync,writeFileSync} from 'node:fs';
import {createRequire} from 'node:module';
import {resolve,join} from 'node:path';
import {cpus} from 'node:os';
import {createHash} from 'node:crypto';
import {createV3Search} from '../../../../../dist/ai-v3-search.js';
import {adjacencyFor} from '../../../../../dist/ai-v3-inference.js';
import {createTopology} from '../../../../../dist/engine.js';
const ort=createRequire(resolve('tools/ai-gnn/package.json'))('onnxruntime-node');
const [models,out]=process.argv.slice(2);
if(!models||!out)throw Error('Specify compact model directory and output file');
const widthMatch=JSON.parse(readFileSync(new URL('width-match.json',import.meta.url)));
const encoder=await createV3Search({load:()=>readFileSync('dist/ai-v3.wasm')});
const report={backend:'onnxruntime-node CPU, 1 intra-op thread',cpu:cpus()[0].model,models:{},rows:[]};
for(const name of ['curve','plane']){
 const paths=[(name==='plane'?'dist/models/v3/plane':'dist/models/v3')+'/model.onnx',join(models,name+'.onnx')];
 report.models[name]=paths.map(p=>createHash('sha256').update(readFileSync(p)).digest('hex'));
 const sessions=[];
 try{
  for(const p of paths)sessions.push(await ort.InferenceSession.create(p,{executionProviders:['cpu'],intraOpNumThreads:1}));
  for(const {kind,size,games} of widthMatch.boards.filter(b=>(b.kind==='plane')===(name==='plane'))){
   const topology=createTopology(kind,size),points=topology.vertices.length,moves=games[0].moves;
   const adjacency=adjacencyFor(topology),leaves=[];
   for(let b=0;b<8;b++){
    encoder.start({kind,size,komi:6.5,moves:moves.slice(0,Math.floor((.1+b*.1)*moves.length))});
    leaves.push(encoder.collect(1));encoder.cancel();
   }
   for(const count of [1,8]){
    const feeds=[160,points].map(n=>{
     const features=(key,width)=>Float32Array.from(leaves.slice(0,count).flatMap(r=>Array.from(r[key].subarray(0,n*width))));
     return {x:new ort.Tensor('float32',features('x',32),[count,n,32]),mask:new ort.Tensor('float32',features('mask',1),[count,n,1]),
      adjacency:new ort.Tensor('float32',Float32Array.from({length:n*n},(_,i)=>adjacency[Math.floor(i/n)*160+i%n]),[1,n,n]),
      global_features:new ort.Tensor('float32',Float32Array.from(leaves.slice(0,count).flatMap(r=>Array.from(r.global_features))),[count,8])};
    });
    const row={kind,size,points,count,baselineMs:[],compactMs:[],maxAbsError:0};
    for(let i=-2;i<12;i++){
     const results=[];
     for(const side of (i%2?[1,0]:[0,1])){
      const before=performance.now();
      const outputs=await sessions[side].run(feeds[side],i===-2?['policy','wdl','score','ownership']:['policy','wdl']);
      if(i>=0)(side?row.compactMs:row.baselineMs).push(performance.now()-before);
      results[side]=outputs;
     }
     try{
      for(const [key,t] of Object.entries(results[1])){
       const values=t.data,reference=results[0][key].data;
       for(let j=0;j<values.length;j++){
        const p=j%(points+1);
        const index=key==='policy'?Math.floor(j/(points+1))*161+(p===points?160:p):
         key==='ownership'?Math.floor(j/(points*3))*160*3+j%(points*3):j;
        row.maxAbsError=Math.max(row.maxAbsError,Math.abs(values[j]-reference[index]));
       }
      }
     }finally{for(const result of results)for(const tensor of Object.values(result))tensor.dispose();}
    }
    assert.ok(row.maxAbsError<1e-4,JSON.stringify(row));
    for(const feed of feeds)for(const tensor of Object.values(feed))tensor.dispose();
    report.rows.push(row);
   }
  }
 }finally{for(const session of sessions)await session.release();}
}
encoder.dispose();
writeFileSync(out,JSON.stringify(report)+'\n');
