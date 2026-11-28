import assert from 'node:assert/strict';
import fs from 'node:fs';
import {join} from 'node:path';
import {gzipSync,gunzipSync} from 'node:zlib';
import {createHash} from 'node:crypto';
import {Game,createTopology} from '../../../../../dist/engine.js';
import {aiPosition} from '../../../../../dist/ai-position.js';
import {adjacencyFor} from '../../../../../dist/ai-v3-inference.js';
import {createV3Search} from '../../../../../dist/ai-v3-search.js';
import {createTopologyNodeInference} from '../../../../../tools/ai-gnn/node-topology-inference.mjs';
import {runTrainingSearch,trainingTarget} from '../../../../../tools/ai-gnn/training-search.mjs';
import {finishGame,validateSavedGame} from '../../../../../tools/ai-gnn/selfplay-records.mjs';

const plan=JSON.parse(fs.readFileSync(new URL('../plan.json',import.meta.url)));
const [action,out,arg]=process.argv.slice(2);
const read=p=>JSON.parse(fs.readFileSync(p));
const sha=b=>createHash('sha256').update(b).digest('hex');
const features=r=>sha(JSON.stringify([r.x,r.global,r.legal]));
const write=(file,data)=>fs.writeFileSync(join(out,file),JSON.stringify(data,null,2)+'\n',{flag:'wx'});
const topo=createTopology('sphere',4),n=topo.vertices.length;
const wasm=fs.readFileSync('dist/ai-v3.wasm');
assert.equal(sha(wasm),plan.wasm);
assert.equal(sha(fs.readFileSync(join(plan.baseline,'model.onnx'))),plan.model);
fs.mkdirSync(out,{recursive:true});
if(action==='pack'){
  const games=[];
  const parent=JSON.parse(gunzipSync(fs.readFileSync(join(plan.parent,'manifest.json.gz'))));
  const old=new Set([...parent.trainGames,...parent.validationGames]);
  for(const seed of plan.selfplaySeeds){
    const prefix=arg+seed,meta=read(prefix+'.json');
    assert.equal(meta.seed,seed);assert.equal(meta.completedGames,plan.gamesPerSeed);assert.equal(meta.capped,0);
    assert.equal(meta.model,plan.model);assert.equal(meta.searchHash,plan.wasm);
    assert.equal(meta.requestedVisits,plan.studentVisits);
    const rows=fs.readFileSync(prefix+'.jsonl','utf8').trim().split('\n').map(line=>JSON.parse(line));
    const groups=Map.groupBy(rows,r=>r.gameId);
    assert.equal(groups.size,plan.gamesPerSeed);
    for(let i=0;i<plan.gamesPerSeed;i++){
      const id='selfplay-'+plan.model.slice(0,12)+'-'+seed+'-'+plan.board+'-'+i;
      assert.ok(!old.has(id));
      const group=groups.get(id);
      const moves=group.map(r=>r.action===160?-1:r.action);
      const spec={gameId:id,kind:'sphere',size:4,komi:[0,3.5,6.5,9.5][i%4]};
      const saved={spec,moves,ended:true,margin:group[0].score};
      validateSavedGame(saved,group.map(r=>({...r,toPlay:1+r.ply%2})));
      const selected=[];
      for(let phase=0;phase<3;phase++){
        const eligible=group.filter(r=>Math.floor(3*r.ply/group.length)===phase&&r.policyEligible&&r.decisionReason!=='certified-loss');
        const count=Math.min(plan.rootsPerThird,eligible.length);
        for(let j=0;j<count;j++){
          const row=eligible[Math.floor((j+.5)*eligible.length/count)];
          selected.push({ply:row.ply,seed:row.searchSeed,features:features(row),phase});
        }
      }
      games.push({...saved,validation:plan.heldOutIndices.includes(i),selected});
    }
  }
  write('games.json',games);
  write('split.json',{trainGames:games.filter(g=>!g.validation).map(g=>g.spec.gameId),validationGames:games.filter(g=>g.validation).map(g=>g.spec.gameId)});
}else{
  assert.equal(action,'label');
  const shard=Number(arg);assert.ok(Number.isInteger(shard)&&shard>=0&&shard<4);
  const games=read(join(out,'games.json')).filter((_,i)=>i%4===shard);
  const inference=await createTopologyNodeInference(plan.baseline,{initialKind:'sphere',threads:1});
  assert.equal(inference.manifest.sha256,plan.model);
  const search=await createV3Search({load:async()=>wasm}),adj=adjacencyFor(topo);
  const labeled=[],diagnostics=[];
  try{
    for(const g of games){
      const selected=new Map(g.selected.map(s=>[s.ply,s]));
      const replay=new Game(topo,g.spec.komi),samples=[];
      for(const [ply,m] of g.moves.entries()){
        const s=selected.get(ply);
        if(s){
          const evaluate=async visits=>{
            search.start(aiPosition(replay),{fpu:1,seed:s.seed,rootNoise:false});
            return runTrainingSearch(search,inference,adj,{visits});
          };
          const low=await evaluate(plan.studentVisits),high=await evaluate(plan.teacherVisits);
          const item={game:g.spec.gameId,ply,phase:s.phase,validation:g.validation,certified:low.provenLoss||high.provenLoss};
          if(!item.certified){
            assert.equal(low.simulations,plan.studentVisits);assert.equal(high.simulations,plan.teacherVisits);
            const root=high.root,deep=high.move??160;
            const r={x:Array.from(root.x.subarray(0,n*32)),global:Array.from(root.global_features.subarray(0,8)),legal:Array.from(root.legal.subarray(0,161),Boolean)};
            assert.equal(features(r),s.features);
            Object.assign(item,{shallowMove:low.move??160,deepMove:deep,
              deepMoveShallowVisits:low.diagnostics.rawVisits[deep],priorRank:1+high.prior.filter(p=>p>high.prior[deep]).length});
            samples.push({...r,ply,turn:replay.turn,action:m<0?160:m,source:'selfplay',policyEligible:true,
              decisionReason:high.decisionReason,policy:trainingTarget(high.policy,high.prior,plan.teacherPolicyPriorMix).policy,
              validationPolicy:Array.from(high.policy),policyOrigin:'sphere4-noise-free-256',generatorModelHash:plan.model,searchHash:plan.wasm});
          }
          diagnostics.push(item);
        }
        assert.ok((m===-1?replay.pass():replay.play(m)).ok);
      }
      assert.ok(replay.ended);assert.equal(replay.score().black-replay.score().white,g.margin);
      labeled.push(...finishGame(replay,samples,g.spec));
    }
  }finally{search.dispose();await inference.dispose();}
  fs.writeFileSync(join(out,'targets-'+shard+'.jsonl.gz'),gzipSync(labeled.map(r=>JSON.stringify(r)).join('\n')+'\n'),{flag:'wx'});
  write('diagnostics-'+shard+'.json',diagnostics);
  console.log('labeled',labeled.length,'of',diagnostics.length,'sampled roots');
}
