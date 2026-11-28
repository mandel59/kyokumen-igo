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
import {read,plan,incumbent,digest,checkModel,exec,pool,restore,apply,topology,seedFor,saveBytes,storeResult} from './common.mjs';

const [out,roundArg,shardArg]=process.argv.slice(2),round=Number(roundArg);
assert.ok(Number.isInteger(round)&&round>=1&&round<=plan.rounds);
const champion=incumbent(out,round),dir=join(out,'r'+round,'games');fs.mkdirSync(dir,{recursive:true});
checkModel(champion);checkModel({model:plan.baseline,hash:plan.baseModel});
const bytes=fs.readFileSync('dist/ai-v3.wasm');assert.equal(digest(bytes),plan.wasm);
if(shardArg===undefined){
  await pool(Array.from({length:plan.jobs},(_,i)=>i),i=>exec(process.execPath,[fileURLToPath(import.meta.url),out,roundArg,String(i)]));
  const split={trainGames:[],validationGames:[]};
  const starts=new Set(round>1?read(join(out,'r'+(round-1),'decision.json')).usedOpenings:[]);
  for(let wave=1;wave<=round;wave++)for(let i=0;i<plan.games;i++){
    const base=join(out,'r'+wave,'games',String(i)),g=read(base+'.json');
    assert.equal(digest(fs.readFileSync(base+'.jsonl.gz')),g.dataHash);
    assert.ok(restore(plan.komi,g.moves).ended);
    const key=JSON.stringify(g.moves.slice(0,4));assert.ok(!starts.has(key));starts.add(key);
    split[i%5===4?'validationGames':'trainGames'].push(g.id);
  }
  storeResult(join(out,'r'+round,'split.json'),split);
  console.log('round',round,'cumulative train games',split.trainGames.length,'held-out',split.validationGames.length);
}else{
  const shard=Number(shardArg);assert.ok(Number.isInteger(shard)&&shard>=0&&shard<plan.jobs);
  const teacher=await createTopologyNodeInference(plan.baseline,{initialKind:'sphere',threads:1});
  const student=champion.hash===plan.baseModel?teacher:await createTopologyNodeInference(champion.model,{initialKind:'sphere',threads:1});
  const search=await createV3Search({load:async()=>bytes}),adj=adjacencyFor(topology);
  try{
    for(let i=shard;i<plan.games;i+=plan.jobs){
      const base=join(dir,String(i)),id='sphere4-expert-'+plan.collectSeed+'-'+round+'-'+i;
      if(fs.existsSync(base+'.json')){
        const g=read(base+'.json');assert.equal(g.id,id);assert.equal(g.champion,champion.hash);assert.equal(g.teacher,plan.baseModel);
        assert.equal(g.dataHash,digest(fs.readFileSync(base+'.jsonl.gz')));continue;
      }
      const g=restore(plan.komi,[]),random=createRandom(seedFor('opening',plan.collectSeed,round,i)),moves=[],samples=[];
      for(let k=0;k<4;k++){
        const legal=Array.from(g.board.keys()).filter(a=>g.analyze(a).ok),m=legal[Math.floor(random()*legal.length)];
        apply(g,m);moves.push(m);
      }
      while(!g.ended){
        assert.ok(g.moves<20*topology.vertices.length);
        const ply=g.moves,full=(ply+i)%3===0,visits=full?plan.expert:plan.student;
        const seed=seedFor('turn',plan.collectSeed,round,i,ply);
        search.start(aiPosition(g),{seed,fpu:1,rootNoise:false});
        const r=await runTrainingSearch(search,full?teacher:student,adj,{visits});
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
              expertAction:r.move??160,searchSeed:seed,moveModel:plan.baseModel,replayGeneration:round});
          }
        }
        apply(g,action===160?-1:action);moves.push(action===160?-1:action);
      }
      const rows=finishGame(g,samples,{gameId:id,kind:'sphere',size:4});assert.ok(rows.length>0);
      const packed=gzipSync(rows.map(r=>JSON.stringify(r)).join('\n')+'\n');saveBytes(base+'.jsonl.gz',packed);
      storeResult(base+'.json',{id,round,index:i,teacher:plan.baseModel,champion:champion.hash,wasm:plan.wasm,komi:plan.komi,moves,
        winner:g.score().winner,margin:g.score().black-g.score().white,rows:rows.length,dataHash:digest(packed)});
    }
  }finally{search.dispose();if(student!==teacher)await student.dispose();await teacher.dispose();}
}
