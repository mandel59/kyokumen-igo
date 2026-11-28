import assert from 'node:assert/strict';
import os from 'node:os';
import {join} from 'node:path';
import {read,restore,seedFor,storeResult,player as referencePlayer} from '../../2026-11-28-sphere4-forced-moves/data/common.mjs';
import {plan,createPlayer} from './player.mjs';
const [out]=process.argv.slice(2),positions=[];
for(let i=0;i<12;i++){
  const g=read(join(plan.previous,'sources','fresh-'+i+'.json'));
  const phase=i%3,ply=Math.max(plan.openingPlies,Math.floor(g.moves.length*(phase+.5)/3));
  positions.push({id:g.id,phase,ply,game:restore(g.komi,g.moves.slice(0,ply))});
}
const arms=plan.probe.visits.flatMap(visits=>[0,.25].map(fraction=>({visits,fraction})));
const ai=await createPlayer(),ref=await referencePlayer(),raw=[];
try{
  for(const [i,p] of positions.entries()){
    const s=seedFor('check',plan.probe.seed,i);
    assert.equal((await ai.choose(p.game,plan.arms.current,s,42)).move,(await ref.move(p.game,s,64)).move);
  }
  for(const arm of arms)await ai.choose(positions[0].game,arm,123,456);
  for(const [i,p] of positions.entries()){
    for(let rep=0;rep<plan.probe.replicates;rep++)for(let t=0;t<arms.length;t++){
      const arm=arms[(i+rep+t)%arms.length];
      const searchSeed=seedFor('probe-search',plan.probe.seed,i,rep),noiseSeed=seedFor('probe-noise',plan.probe.seed,i,rep);
      const start=performance.now(),r=await ai.choose(p.game,arm,searchSeed,noiseSeed);
      raw.push({id:p.id,phase:p.phase,ply:p.ply,rep,...arm,...r,ms:performance.now()-start});
    }
  }
}finally{await ref.dispose();await ai.dispose();}
const base=raw.filter(r=>r.fraction===0&&r.visits===64);
const stats=arms.map(arm=>{
  const rows=raw.filter(r=>r.visits===arm.visits&&r.fraction===arm.fraction);
  const times=rows.map(r=>r.ms).sort((a,b)=>a-b);
  const groups=[...Map.groupBy(rows,r=>r.id).values()];
  return {...arm,calls:rows.length,p50:times[Math.ceil(times.length*.5)-1],p95:times[Math.ceil(times.length*.95)-1],
    reachedBudget:rows.filter(r=>r.actual===arm.visits).length,changedAcrossSeeds:groups.filter(rs=>new Set(rs.map(r=>r.move)).size>1).length,
    differsFrom64:rows.filter(r=>base.find(b=>b.id===r.id&&b.rep===r.rep).move!==r.move).length};
});
storeResult(join(out,'probe.json'),{cpu:os.cpus()[0].model.trim(),node:process.version,threads:1,positions:positions.length,stats,raw});
console.log(stats);
