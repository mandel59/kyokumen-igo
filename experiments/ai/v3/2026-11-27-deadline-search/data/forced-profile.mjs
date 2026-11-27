// Replay the first game on each board. Classification uses the legal edge count,
// which is independent of NN logits. Timing uses the actual routed ONNX model.
import assert from 'node:assert/strict';
import {readFileSync,writeFileSync,existsSync} from 'node:fs';
import {cpus} from 'node:os';
import {createTopology,Game} from '../../../../../dist/engine.js';
import {aiPosition} from '../../../../../dist/ai-position.js';
import {createV3Search,runV3Search} from '../../../../../dist/ai-v3-search.js';
import {adjacencyFor} from '../../../../../dist/ai-v3-inference.js';
import {createNodeInference} from '../../../../../tools/ai-gnn/node-inference.mjs';
const input='experiments/ai/v3/2026-11-27-search-budgets/data/deep-standard.json';
const records=JSON.parse(readFileSync(input)),output=process.argv[2];
assert.ok(output&&!existsSync(output));
const search=await createV3Search({load:()=>readFileSync('dist/ai-v3.wasm')});
const report={cpu:cpus()[0].model,backend:'native CPU ONNX + WASM search',input,boards:[],rows:[]};
const blank={policy:new Float32Array(161),wdl:new Float32Array(3)};
try{
 for(const {kind,size,games} of records.boards){
  const topology=createTopology(kind,size),adj=adjacencyFor(topology),game=new Game(topology,6.5);
  const forced=[],moves=games[0].moves;
  for(const action of moves){
   const pos=aiPosition(game);search.start(pos,{fpu:1});
   const batch=search.collect(1);assert.equal(batch.count,1);search.submit(batch,blank);
   if(search.singleRootAction()&&!search.provenLoss())forced.push(pos);
   search.cancel();assert.ok((action<0?game.pass():game.play(action)).ok);
  }
  report.boards.push({kind,size,plies:moves.length,eligible:forced.length});
  const synthetic=new Game(topology,6.5);synthetic.play(0);synthetic.pass();
  const picked=[...new Set([forced[0],forced[Math.floor(forced.length/2)],forced.at(-1)].filter(Boolean))];
  const fixtures=[['winning-pass',aiPosition(synthetic)],...picked.map(p=>['record',p])];
  const net=await createNodeInference('dist/models/v3',{kind});
  async function run(pos,enabled,limits){
   search.start(pos,{seed:27112735,fpu:1});
   try{return await runV3Search(search,net,adj,{...limits,stopOnForcedMove:enabled});}
   finally{search.cancel();}
  }
  try{
   const ordinary=aiPosition(new Game(topology,6.5));
   for(const enabled of [false,true]){
    const result=await run(ordinary,enabled,{maxSimulations:16,budgetMs:10000});
    assert.equal(result.stopReason,'visits');assert.equal(result.simulations,16);
   }
   for(const [origin,pos] of fixtures){
    const fixed=await run(pos,true,{maxSimulations:64});assert.equal(fixed.simulations,64);
    for(const limits of [{budgetMs:30,maxSimulations:256},{budgetMs:30}]){
     for(let i=0;i<3;i++){
      const row={kind,size,origin,ply:pos.moves.length,limits,i};
      for(const enabled of i%2?[true,false]:[false,true]){
       const r=await run(pos,enabled,limits);
       assert.equal(r.move,fixed.move);assert.deepEqual(r.policy,fixed.policy);
       if(enabled){assert.equal(r.simulations,1);assert.equal(r.batches,1);assert.equal(r.stopReason,'forced-move');}
       row[enabled?'candidate':'baseline']={visits:r.simulations,batches:r.batches,ms:r.elapsedMs,stop:r.stopReason,move:r.move};
      }
      report.rows.push(row);
     }
    }
   }
  }finally{await net.dispose();}
 }
}finally{search.dispose();}
writeFileSync(output,JSON.stringify(report)+'\n');
console.log(report.boards,report.rows.length+' paired comparisons');
