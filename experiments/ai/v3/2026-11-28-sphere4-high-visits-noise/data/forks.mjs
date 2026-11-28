import assert from 'node:assert/strict';
import fs from 'node:fs';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {createRandom} from '../../../../../tools/ai-gnn/selfplay-policy.mjs';
import {read,restore,apply,storeResult,seedFor,topology,player as continuation} from '../../2026-11-28-sphere4-forced-moves/data/common.mjs';
import {plan,createPlayer} from './player.mjs';
const [out,stage='run']=process.argv.slice(2),dir=join(out,'forks');
fs.mkdirSync(dir,{recursive:true});
const spec=read(new URL('fork-plan.json',import.meta.url));
const prev=read(join(plan.previous,'../../plan.json'));
const follow=read(join(plan.previous,'../sampling-plan.json'));
const roots=prev.freshSeeds.flatMap((seed,i)=>{
  const src=read(join(plan.previous,'sources','fresh-'+i+'.json'));
  return src.positions.map(root=>({src,root,seed}));
});
assert.equal(roots.length,spec.rootCount);
const filename=i=>join(dir,i+'.json');
function original(src,root){
  const old=read(join(plan.previous,'sampled',src.id+'-'+root.ply+'.json'));
  assert.equal(old.config.komi,src.komi);assert.equal(old.config.id,src.id);
  assert.equal(old.config.low,root.low);assert.equal(old.config.deep,root.deep);
  assert.deepEqual(old.trials.map(t=>[t.visits,t.replicate]),follow.replicateSeeds.map(s=>[follow.visits,s]));
  return Object.fromEntries(['low','deep'].map(k=>[root[k],old.trials.map(t=>t.branches[k])]));
}
const avg=a=>a.reduce((s,n)=>s+n,0)/a.length;
if(stage==='run'){
  const execute=promisify(execFile);
  for(let start=0;start<plan.jobs;start+=4){
    await Promise.all(Array.from({length:Math.min(4,plan.jobs-start)},(_,k)=>
      execute(process.execPath,[fileURLToPath(import.meta.url),out,String(start+k)])));
  }
  const byArm={},allNew=[],counts={};
  for(const [i,{src,root}] of roots.entries()){
    const r=read(filename(i)),archive=original(src,root),outcomes={...archive,...r.newBranches};
    assert.deepEqual(r.root,root);assert.equal(r.gameId,src.id);
    const prefix=src.moves.slice(0,root.ply),mover=restore(src.komi,prefix).turn;
    for(const [a,bs] of Object.entries(outcomes)){
      assert.equal(bs.length,follow.replicateSeeds.length);
      for(const b of bs){
        assert.equal(b.moves[0],Number(a));const g=restore(src.komi,[...prefix,...b.moves]);assert.ok(g.ended);
        const s=g.score();assert.equal(b.points,s.winner===0?.5:Number(s.winner===mover));
      }
    }
    allNew.push(...Object.values(r.newBranches).flat());
    for(const [name,actions] of Object.entries(r.choices)){
      const score=avg(actions.map(a=>avg(outcomes[a].map(b=>b.points))));
      (byArm[name]??=[]).push({id:src.id,score,delta:score-avg(outcomes[root.low].map(b=>b.points))});
      const c=counts[name]??={proposals:0,changedFrom64:0,novelVs64And256:0,changedBetweenSeeds:0};
      c.proposals+=actions.length;c.changedFrom64+=actions.filter(a=>a!==root.low).length;
      c.novelVs64And256+=actions.filter(a=>a!==root.low&&a!==root.deep).length;
      c.changedBetweenSeeds+=Number(new Set(actions).size>1);
    }
  }
  const summary={};
  for(const [name,rows] of Object.entries(byArm)){
    const groups=[...Map.groupBy(rows,r=>r.id).values()];
    const gameDeltas=groups.map(rs=>avg(rs.map(r=>r.delta)));
    const rng=createRandom(spec.bootstrapSeed),samples=[];
    for(let j=0;j<10000;j++)samples.push(avg(groups.map(()=>gameDeltas[Math.floor(rng()*groups.length)])));
    samples.sort((a,b)=>a-b);
    summary[name]={...counts[name],sourceGames:groups.length,score:avg(groups.map(rs=>avg(rs.map(r=>r.score)))),
      delta:avg(gameDeltas),interval95:[samples[249],samples[9749]]};
  }
  storeResult(join(out,'fork-summary.json'),{roots:roots.length,newCompletions:allNew.length,summary});
}else{
  const shard=Number(stage);assert.ok(Number.isInteger(shard)&&shard>=0&&shard<plan.jobs);
  const ai=await createPlayer(),followAI=await continuation();
  try{
    for(const [i,{src,root,seed}] of roots.entries()){
      if(i%plan.jobs!==shard||fs.existsSync(filename(i)))continue;
      const prefix=src.moves.slice(0,root.ply),g=restore(src.komi,prefix),mover=g.turn;
      const searchSeed=seedFor('probe',seed,root.ply);
      assert.equal((await ai.choose(g,plan.arms.current,searchSeed,0)).move,root.low);
      assert.equal((await ai.choose(g,{visits:256,fraction:0},searchSeed,0)).move,root.deep);
      const choices={base64:[root.low],base256:[root.deep]};
      for(const arm of spec.conditions){
        choices[arm.name]=[];
        for(const s of (arm.fraction?spec.noiseSeeds:[0])){
          const result=await ai.choose(g,arm,searchSeed,seedFor('fork-noise',s,src.id,root.ply));
          choices[arm.name].push(result.move);
        }
      }
      const old=original(src,root),newBranches={};
      for(const action of new Set(Object.values(choices).flat())){
        if(Object.hasOwn(old,action))continue;
        const branches=[];
        for(const rep of follow.replicateSeeds){
          const replay=restore(src.komi,prefix),moves=[action];apply(replay,action);
          while(!replay.ended){
            assert.ok(root.ply+moves.length<topology.vertices.length*20);
            const s=seedFor('finish',rep,src.id,root.ply,moves.length);
            const sampling=moves.length<=follow.sampledPliesAfterFork?{random:createRandom(seedFor('sample',s)),temperature:follow.temperature}:null;
            const r=await followAI.move(replay,s,follow.visits,'halving',sampling);
            apply(replay,r.move);moves.push(r.move);
          }
          const score=replay.score();branches.push({moves,points:score.winner===0?.5:Number(score.winner===mover)});
        }
        newBranches[action]=branches;
      }
      storeResult(filename(i),{gameId:src.id,root,choices,newBranches});
    }
  }finally{await followAI.dispose();await ai.dispose();}
}
