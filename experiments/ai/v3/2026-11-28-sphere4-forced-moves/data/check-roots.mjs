import assert from 'node:assert/strict';
import {join} from 'node:path';
import {plan,read,restore,seedFor,player,storeResult} from './common.mjs';
const [out]=process.argv.slice(2);
const sources=join(out,'sources');
const archive=read(join(plan.archive,'games.json'));
const cohorts={archive:read(join(sources,'archive.json')),fresh:plan.freshSeeds.map((_,i)=>read(join(sources,'fresh-'+i+'.json')))};
const ai=await player(),verification={};
try{
  for(const [cohort,games] of Object.entries(cohorts)){
    let count=0;
    for(const [i,g] of games.entries()){
      for(const r of g.positions){
        const position=restore(g.komi,g.moves.slice(0,r.ply));
        const seed=cohort==='archive'?archive.find(a=>a.spec.gameId===g.id).selected.find(s=>s.ply===r.ply).seed:seedFor('probe',plan.freshSeeds[i],r.ply);
        const low=await ai.move(position,seed,plan.shallow),deep=await ai.move(position,seed,plan.deep);
        const wide=await ai.move(position,seed,plan.deep,'puct');
        assert.ok(!low.certified&&!deep.certified);
        assert.equal(low.move,r.low);assert.equal(deep.move,r.deep);assert.equal(wide.certified?null:wide.move,r.wide);
        assert.notEqual(low.move,deep.move);count++;
      }
    }
    verification[cohort]={games:games.length,verifiedRoots:count};
  }
}finally{await ai.dispose();}
storeResult(join(out,'root-verification.json'),verification);
console.log(verification);
