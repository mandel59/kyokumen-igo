import assert from 'node:assert/strict';
import fs from 'node:fs';
import {join} from 'node:path';
import {createRandom} from '../../../../../tools/ai-gnn/selfplay-policy.mjs';
import {read,plan,restore,storeResult} from './common.mjs';
const [out]=process.argv.slice(2);
const dir=join(out,'sources');
const cohorts={archive:read(join(dir,'archive.json')),fresh:plan.freshSeeds.map((_,i)=>read(join(dir,'fresh-'+i+'.json')))};
const key=m=>JSON.stringify(m.slice(0,4));
const openings=new Set(read(join(plan.archive,'games.json')).map(g=>key(g.moves)));
const priorMatches=join(plan.archive,'matches');
for(const file of fs.readdirSync(priorMatches)){
  const r=read(join(priorMatches,file));
  if(Array.isArray(r.boards))for(const b of r.boards)for(const g of b.games)openings.add(key(g.moves));
}
for(const g of cohorts.fresh){
  const k=key(g.moves);assert.ok(!openings.has(k));openings.add(k);assert.equal(g.komi,plan.freshKomi);
  assert.ok(restore(g.komi,g.moves).ended);
}
const mean=a=>a.reduce((s,x)=>s+x,0)/a.length;
function aggregate(rows){
  if(!rows.length)return null;
  const groups=Map.groupBy(rows,r=>r.source),byGame=[];
  for(const [id,roots] of groups){
    const games=roots.flatMap(r=>r.trials);
    byGame.push({id,roots:roots.length,low:mean(games.map(t=>t.low)),deep:mean(games.map(t=>t.deep)),
      delta:mean(games.map(t=>t.deep-t.low)),marginDelta:mean(games.map(t=>t.dm))});
  }
  const rng=createRandom(plan.bootstrapSeed),resamples=[];
  for(let i=0;i<10000;i++){
    let sum=0;for(let k=0;k<byGame.length;k++)sum+=byGame[Math.floor(rng()*byGame.length)].delta;
    resamples.push(sum/byGame.length);
  }
  resamples.sort((a,b)=>a-b);
  const trials=rows.flatMap(r=>r.trials);
  return {roots:rows.length,sourceGames:byGame.length,pairedRuns:trials.length,
    lowScore:mean(byGame.map(g=>g.low)),deepScore:mean(byGame.map(g=>g.deep)),delta:mean(byGame.map(g=>g.delta)),
    marginDelta:mean(byGame.map(g=>g.marginDelta)),descriptiveCluster95:[resamples[249],resamples[9749]],
    deepBetter:trials.filter(t=>t.deep>t.low).length,deepWorse:trials.filter(t=>t.deep<t.low).length,
    tied:trials.filter(t=>t.deep===t.low).length,allReplicatePairsIdentical:rows.filter(r=>r.identical).length,byGame};
}
const sensitivity=read(new URL('sampling-plan.json',import.meta.url));
cohorts.sampled=cohorts.fresh;
const summary={};
for(const [cohort,sources] of Object.entries(cohorts)){
  const budgets=cohort==='sampled'?[sensitivity.visits]:plan.continuations;
  const seeds=cohort==='sampled'?sensitivity.replicateSeeds:plan.replicateSeeds;
  const perBudget=new Map(budgets.map(v=>[v,[]]));
  for(const s of sources)for(const r of s.positions){
    const prefix=s.moves.slice(0,r.ply),mover=restore(s.komi,prefix).turn;
    const report=read(join(out,cohort,s.id+'-'+r.ply+'.json'));
    assert.deepEqual(report.config,{cohort,id:s.id,komi:s.komi,mover,...r});
    assert.equal(report.trials.length,budgets.length*seeds.length);
    for(const visits of budgets){
      const trials=report.trials.filter(t=>t.visits===visits);
      assert.deepEqual(trials.map(t=>t.replicate),seeds);
      const values=trials.map(({branches})=>{
        for(const arm of ['low','deep']){
          const b=branches[arm];assert.equal(b.moves[0],r[arm]);
          const g=restore(s.komi,[...prefix,...b.moves]);assert.ok(g.ended);
          const v=g.score();// JSON records both signed zeros as 0 on drawn games.
          assert.ok(b.margin===(v.black-v.white)*(mover===1?1:-1));
          assert.equal(b.points,v.winner===0?.5:Number(v.winner===mover));
        }
        return {low:branches.low.points,deep:branches.deep.points,dm:branches.deep.margin-branches.low.margin};
      });
      const identical=['low','deep'].every(arm=>new Set(trials.map(t=>JSON.stringify(t.branches[arm].moves))).size===1);
      perBudget.get(visits).push({source:s.id,phase:r.phase,wide:r.wide===null?'certified':r.wide===r.deep?'deep':r.wide===r.low?'low':'third',trials:values,identical});
    }
  }
  summary[cohort]={sources:sources.length,positions:sources.reduce((n,g)=>n+g.positions.length,0),budgets:{}};
  for(const [visits,rows] of perBudget)summary[cohort].budgets[visits]={overall:aggregate(rows),
    thirds:[0,1,2].map(i=>aggregate(rows.filter(r=>r.phase===i))),
    wideAgreement:Object.fromEntries(['deep','low','third','certified'].map(k=>[k,aggregate(rows.filter(r=>r.wide===k))]))};
}
storeResult(join(out,'forced-summary.json'),summary);
for(const [c,r] of Object.entries(summary))for(const [v,b] of Object.entries(r.budgets))console.log(c,v,b.overall.delta,b.overall.descriptiveCluster95,b.thirds.map(t=>t?.delta));
