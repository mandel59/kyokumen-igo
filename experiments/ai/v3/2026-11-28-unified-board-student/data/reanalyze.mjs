import assert from 'node:assert/strict';
import fs from 'node:fs';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {gzipSync,gunzipSync} from 'node:zlib';
import {aiPosition} from '../../../../../dist/ai-position.js';
import {adjacencyFor} from '../../../../../dist/ai-v3-inference.js';
import {createV3Search} from '../../../../../dist/ai-v3-search.js';
import {createNodeInference} from '../../../../../tools/ai-gnn/node-inference.mjs';
import {trainingTarget,runTrainingSearch} from '../../../../../tools/ai-gnn/training-search.mjs';
import {finishGame} from '../../../../../tools/ai-gnn/selfplay-records.mjs';
import {plan,prior,boardSpec,specialist,apply,exec,pool,saveBytes,seedFor,digest} from './common.mjs';

const [out,board,chunk]=process.argv.slice(2);
if(!board){
 const tasks=plan.boards.flatMap(b=>Array.from({length:6},(_,i)=>[b,String(i)]));
 await pool(tasks,([b,i])=>exec(process.execPath,[fileURLToPath(import.meta.url),out,b,i]));
}else{
 const {kind,size,newGame,topology}=boardSpec(board),teacher=specialist(board);
 const source=join(prior,board,'matches','screen',chunk+'.json.gz'),packed=fs.readFileSync(source);
 const r=JSON.parse(gunzipSync(packed)),[b]=r.boards;
 assert.equal(b.kind+b.size,board);assert.equal(b.games.length,8);assert.equal(r.komi,6.5);
 const infer=await createNodeInference(teacher.model,{kind,size,threads:1});
 assert.equal(infer.manifest.sha256,teacher.hash);
 const wasm=fs.readFileSync('dist/ai-v3.wasm');assert.equal(digest(wasm),r.aConfig.wasmSha256);
 const search=await createV3Search({load:async()=>wasm}),adj=adjacencyFor(topology),rows=[];
 try{
  for(const [index,g] of b.games.entries()){
   assert.ok(g.ended);const game=newGame(),samples=[];
   const id=['unified',board,chunk,index].join('-'),n=Math.min(plan.rootsPerGame,g.moves.length-4);
   const selected=new Set(Array.from({length:n},(_,j)=>4+Math.floor((j+.5)*(g.moves.length-4)/n)));
   for(const [ply,move] of g.moves.entries()){
    if(selected.has(ply)){
     const seed=seedFor(plan.seed,'reanalyze',id,ply);search.start(aiPosition(game),{seed,fpu:1,rootNoise:false});
     const result=await runTrainingSearch(search,infer,adj,{visits:plan.expertVisits});
     if(!result.provenLoss&&['normal','tactics-pruned'].includes(result.decisionReason)){
      assert.equal(result.simulations,plan.expertVisits);
      const {rawVisits,rootQ}=result.diagnostics,total=rawVisits.reduce((a,b)=>a+b,0);
      if(total>0){
       const q=rootQ.reduce((s,x,i)=>s+x*rawVisits[i],0)/total;assert.ok(Math.abs(q)<=1.000001);
       const root=result.root;
       samples.push({turn:game.turn,ply,x:Array.from(root.x.subarray(0,topology.vertices.length*32)),global:Array.from(root.global_features.subarray(0,8)),
        legal:Array.from(root.legal.subarray(0,161),Boolean),action:move===-1?160:move,source:'selfplay',decisionReason:result.decisionReason,policyEligible:true,
        policy:trainingTarget(result.policy,result.prior,.2).policy,validationPolicy:Array.from(result.policy),
        teacherValue:{winrate:Math.min(1,Math.max(0,(1+q)/2)),perspective:'side-to-move'},targetVisits:result.simulations,moveModel:teacher.hash,
        sourceReportSha256:digest(packed),searchSeed:seed});
      }
     }
    }
    apply(game,move);
   }
   assert.ok(game.ended);const score=game.score();
   assert.equal(g.marginForA,(score.black-score.white)*(g.aColor===1?1:-1));
   rows.push(...finishGame(game,samples,{gameId:id,kind,size}));
  }
 }finally{search.dispose();await infer.dispose();}
 assert.ok(rows.length>0);const dir=join(out,'replay',board);fs.mkdirSync(dir,{recursive:true});
 saveBytes(join(dir,chunk+'.jsonl.gz'),gzipSync(rows.map(row=>JSON.stringify(row)).join('\n')+'\n'));
}
