import assert from 'node:assert/strict';
import fs from 'node:fs';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {gzipSync} from 'node:zlib';
import {aiPosition} from '../../../../../dist/ai-position.js';
import {adjacencyFor} from '../../../../../dist/ai-v3-inference.js';
import {createV3Search} from '../../../../../dist/ai-v3-search.js';
import {createTopologyNodeInference} from '../../../../../tools/ai-gnn/node-topology-inference.mjs';
import {runTrainingSearch,trainingTarget} from '../../../../../tools/ai-gnn/training-search.mjs';
import {createRandom,sampleVisits} from '../../../../../tools/ai-gnn/selfplay-policy.mjs';
import {finishGame} from '../../../../../tools/ai-gnn/selfplay-records.mjs';
import {finalize} from './split.mjs';
import {read,plan,boardSpec,digest,exec,pool,apply,seedFor,saveBytes,storeResult} from './common.mjs';

const [out,shardArg]=process.argv.slice(2);
const bytes=fs.readFileSync('dist/ai-v3.wasm');assert.equal(digest(bytes),plan.wasm);
const workers=8;
if(shardArg===undefined){
  await pool(Array.from({length:workers},(_,i)=>i),i=>exec(process.execPath,[fileURLToPath(import.meta.url),out,String(i)]));
  for(const board of plan.boards)finalize(out,board);
}else{
  const shard=Number(shardArg);assert.ok(Number.isInteger(shard)&&shard>=0&&shard<workers);
  const teacher=await createTopologyNodeInference(plan.public,{threads:1});
  const search=await createV3Search({load:async()=>bytes});
  try{
    for(const board of plan.boards){
      const {kind,size,parent,topology,newGame}=boardSpec(board),dir=join(out,board,'games');
      fs.mkdirSync(dir,{recursive:true});await teacher.setKind(kind,size);
      assert.equal(teacher.manifest.sha256,parent.model);
      const adj=adjacencyFor(topology);
      for(let i=shard;i<plan.games;i+=workers){
        const base=join(dir,String(i)),id='all-expert-'+plan.collectSeed+'-'+board+'-'+i;
        if(fs.existsSync(base+'.json')){
          const g=read(base+'.json');assert.equal(g.id,id);assert.equal(g.teacher,parent.model);
          assert.equal(g.dataHash,digest(fs.readFileSync(base+'.jsonl.gz')));continue;
        }
        const g=newGame(),random=createRandom(seedFor('opening',plan.collectSeed,board,i)),moves=[],samples=[];
        for(let k=0;k<4;k++){
          const legal=Array.from(g.board.keys()).filter(a=>g.analyze(a).ok),m=legal[Math.floor(random()*legal.length)];
          apply(g,m);moves.push(m);
        }
        while(!g.ended){
          assert.ok(g.moves<20*topology.vertices.length);
          const ply=g.moves,full=(ply+i)%plan.stride===0,visits=full?plan.expert:plan.student;
          const seed=seedFor('turn',plan.collectSeed,board,i,ply);
          search.start(aiPosition(g),{seed,fpu:1,rootNoise:false});
          const r=await runTrainingSearch(search,teacher,adj,{visits});
          const action=ply<20&&!r.provenLoss?sampleVisits(r.policy,createRandom(seedFor('sample',seed)),.8):r.move??160;
          if(full&&!r.provenLoss&&['normal','tactics-pruned'].includes(r.decisionReason)){
            assert.equal(r.simulations,plan.expert);
            const {rawVisits,rootQ}=r.diagnostics,total=rawVisits.reduce((s,v)=>s+v,0);
            if(total>0){
              const q=rootQ.reduce((s,v,j)=>s+v*rawVisits[j],0)/total;
              assert.ok(Number.isFinite(q)&&Math.abs(q)<=1.000001);
              const root=r.root;
              samples.push({turn:g.turn,ply,x:Array.from(root.x.subarray(0,topology.vertices.length*32)),global:Array.from(root.global_features.subarray(0,8)),
                legal:Array.from(root.legal.subarray(0,161),Boolean),action,source:'selfplay',decisionReason:r.decisionReason,policyEligible:true,
                policy:trainingTarget(r.policy,r.prior,.2).policy,validationPolicy:Array.from(r.policy),
                teacherValue:{winrate:Math.max(0,Math.min(1,(1+q)/2)),perspective:'side-to-move'},targetVisits:r.simulations,
                expertAction:r.move??160,searchSeed:seed,moveModel:parent.model,replayGeneration:3});
            }
          }
          apply(g,action===160?-1:action);moves.push(action===160?-1:action);
        }
        const rows=finishGame(g,samples,{gameId:id,kind,size});assert.ok(rows.length>0);
        const packed=gzipSync(rows.map(r=>JSON.stringify(r)).join('\n')+'\n');saveBytes(base+'.jsonl.gz',packed);
        storeResult(base+'.json',{id,board,index:i,teacher:parent.model,wasm:plan.wasm,komi:plan.komi,moves,
          winner:g.score().winner,margin:g.score().black-g.score().white,rows:rows.length,dataHash:digest(packed)});
      }
    }
  }finally{search.dispose();await teacher.dispose();}
}
