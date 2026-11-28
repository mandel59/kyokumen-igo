import fs from 'node:fs';
import {join} from 'node:path';
import assert from 'node:assert/strict';
import {createRandom} from '../../../../../tools/ai-gnn/selfplay-policy.mjs';
import {matchStatistics} from '../../../../../tools/ai-gnn/match-statistics.mjs';
import {plan,read,restore,apply,seedFor,storeResult,player,topology} from './common.mjs';
const spec=read(new URL('schedule-plan.json',import.meta.url));
const [out,arg]=process.argv.slice(2),dir=join(out,'schedule');
fs.mkdirSync(dir,{recursive:true});
function opening(pair){
  const random=createRandom(seedFor('schedule-opening',spec.seed,pair));
  const g=restore(spec.komi,[]),moves=[];
  for(let i=0;i<spec.openingPlies;i++){
    const legal=Array.from(g.board.keys()).filter(a=>g.analyze(a).ok);
    const move=legal[Math.floor(random()*legal.length)];apply(g,move);moves.push(move);
  }
  return moves;
}
const budget=(ply,scheduled)=>scheduled?(spec.intervals.find(i=>ply<i.endPlyExclusive)?.visits??spec.defaultVisits):spec.defaultVisits;
if(arg==='assess'){
  const starts=new Set();
  const remember=m=>starts.add(JSON.stringify(m.slice(0,spec.openingPlies)));
  for(const g of read(join(plan.archive,'games.json')))remember(g.moves);
  for(const n of fs.readdirSync(join(plan.archive,'matches'))){
    const r=read(join(plan.archive,'matches',n));if(Array.isArray(r.boards))for(const b of r.boards)for(const g of b.games)remember(g.moves);
  }
  for(const [i] of plan.freshSeeds.entries())remember(read(join(out,'sources','fresh-'+i+'.json')).moves);
  const board={kind:'sphere',size:4,games:[],pairScores:[]},usage={scheduled:{turns:0,actual:0,requested:0},fixed:{turns:0,actual:0,requested:0}};
  for(let pair=0;pair<spec.pairs;pair++){
    const record=read(join(dir,pair+'.json')),prefix=opening(pair);assert.deepEqual(record.opening,prefix);
    assert.ok(!starts.has(JSON.stringify(prefix)));remember(prefix);
    assert.deepEqual(record.games.map(g=>g.aColor),[1,2]);
    const scores=[];
    for(const g of record.games){
      const replay=restore(spec.komi,prefix);
      for(const t of g.turns){
        const ply=replay.moves,scheduled=g.aColor===replay.turn,stats=usage[scheduled?'scheduled':'fixed'];
        assert.equal(t.requested,budget(ply,scheduled));assert.ok(t.actual<=t.requested&&t.actual>=1);
        if(!t.certified)assert.equal(t.actual,t.requested);
        stats.turns++;stats.actual+=t.actual;stats.requested+=t.requested;
        apply(replay,t.move);
      }
      assert.ok(replay.ended);
      const winner=replay.score().winner,aScore=winner===0?.5:Number(winner===g.aColor);
      assert.equal(g.aScore,aScore);scores.push(aScore);board.games.push({pair,aScore,ended:true});
    }
    board.pairScores.push((scores[0]+scores[1])/2);
  }
  const stats=matchStatistics({boards:[board]},{seed:spec.bootstrapSeed});
  for(const u of Object.values(usage)){u.meanActual=u.actual/u.turns;u.meanRequested=u.requested/u.turns;}
  const ratio=usage.scheduled.meanActual/usage.fixed.meanActual;
  storeResult(join(out,'schedule-summary.json'),{stats,usage,ratio,qualifies:stats.pairedBootstrap.interval95[0]>.5&&ratio<=1.05});
  console.log(stats.wins,stats.losses,stats.pairedBootstrap.interval95,ratio);
}else{
  const shard=Number(arg);assert.ok(Number.isInteger(shard)&&shard>=0&&shard<plan.shards);
  const ai=await player();
  try{
    for(let pair=shard;pair<spec.pairs;pair+=plan.shards){
      const dest=join(dir,pair+'.json');if(fs.existsSync(dest))continue;
      const prefix=opening(pair),games=[];
      for(const aColor of [1,2]){
        const g=restore(spec.komi,prefix),turns=[];
        while(!g.ended){
          assert.ok(g.moves<20*topology.vertices.length);
          const requested=budget(g.moves,g.turn===aColor);
          const result=await ai.move(g,seedFor('schedule-turn',spec.seed,pair,g.moves),requested);
          turns.push({move:result.move,requested,actual:result.visits,certified:result.certified});
          apply(g,result.move);
        }
        const winner=g.score().winner;
        games.push({aColor,turns,aScore:winner===0?.5:Number(aColor===winner)});
      }
      storeResult(dest,{pair,opening:prefix,games});
    }
  }finally{await ai.dispose();}
}
