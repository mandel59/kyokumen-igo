// Reconstruct game scores and audit the predeclared decision from the stored logs.
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {AI_BOARDS} from '../../../../../dist/ai-position.js';
import {createTopology,Game} from '../../../../../dist/engine.js';
import {matchStatistics} from '../../../../../tools/ai-gnn/match-statistics.mjs';
const read=name=>JSON.parse(readFileSync(new URL(name,import.meta.url)));
const plan=read('../plan.json');
function quantile(values,q){
 const sorted=values.toSorted((a,b)=>a-b);
 return sorted[Math.ceil(q*sorted.length)-1];
}
function audit(stage,variant){
 const app=stage==='application';
 const report=read(stage+'-'+variant+'.json'),config=app?read('application-plan.json'):plan[stage];
 assert.deepEqual(report.config,config);assert.equal(report.base,app?read('application-build.json').commit:plan.base);
 assert.equal(report.variant,variant);assert.equal(report.stage,stage);
 const boards=config.boards==='all'?AI_BOARDS.map(([k,s])=>k+s):config.boards;
 assert.deepEqual(report.boards.map(b=>b.kind+b.size).sort(),[...boards].sort());
 for(const board of report.boards){
  assert.equal(board.games.length,2*config.pairs);
  for(let i=0;i<config.pairs;i++){
   const games=board.games.filter(g=>g.pair===i);
   assert.deepEqual(games.map(g=>g.aColor).sort(),[1,2]);
   assert.deepEqual(games[0].moves.slice(0,4),games[1].moves.slice(0,4));
  }
  for(const g of board.games){
   const game=new Game(createTopology(board.kind,board.size),6.5);
   assert.equal(g.moves.length,g.turns.length+4);
   for(const [ply,action] of g.moves.entries()){
    if(ply>=4){
     const turn=g.turns[ply-4];
     assert.equal(turn.candidate,game.turn===g.aColor);assert.ok(turn.ms>=0);
     assert.ok(turn.visits>=1&&turn.visits<=turn.planned&&turn.planned<=plan.maxVisits);
    }
    assert.ok((action<0?game.pass():game.play(action)).ok);
   }
   assert.equal(game.ended,g.ended);
   const winner=game.score().winner;
   assert.equal(g.aScore,game.ended?(winner===0?.5:Number(winner===g.aColor)):null);
  }
 }
 const stats=matchStatistics(report,{seed:config.seed+1});
 for(const [key,value] of Object.entries(stats))assert.deepEqual(report.summary[key],value);
 for(const [key,candidate] of [['candidate',true],['baseline',false]]){
  const turns=report.boards.flatMap(b=>b.games.flatMap(g=>g.turns)).filter(t=>t.candidate===candidate);
  const p95=quantile(turns.map(t=>t.ms),.95);
  assert.deepEqual(report.summary[key],{turns:turns.length,p95,meanVisits:turns.reduce((s,t)=>s+t.visits,0)/turns.length});
 }
 return report.summary;
}
const screen=Object.fromEntries(plan.screen.variants.map(v=>[v,audit('screen',v)]));
const selected=plan.screen.variants.filter(v=>screen[v].completed===12).sort((a,b)=>screen[b].score-screen[a].score)[0];
assert.ok(selected);
const holdout=audit('holdout',selected);
function gates(s){
 return {completed:s.completed===36,points:s.score>=21,lowerBound:(s.pairedBootstrap?.interval95[0]??0)>.5,
  everyBoard:s.boards.every(b=>b.score>=1),latency:s.candidate.p95<=s.baseline.p95*1.1+3};
}
const criteria=gates(holdout),application=audit('application','application'),applicationCriteria=gates(application);
const applicationTurns=read('application-application.json').boards.flatMap(b=>b.games.flatMap(g=>g.turns));
const reachedReducedCap=t=>t.reason==='visits'&&t.visits<plan.maxVisits;
assert.ok(applicationTurns.some(t=>t.candidate&&reachedReducedCap(t)));
assert.ok(applicationTurns.every(t=>t.candidate||!reachedReducedCap(t)));
const reducedCapTurns=applicationTurns.filter(t=>t.candidate&&reachedReducedCap(t)).length;
const forced=read('forced.json');
assert.equal(forced.boards.length,AI_BOARDS.length);
assert.ok(AI_BOARDS.every(([k,s])=>forced.rows.some(r=>r.kind===k&&r.size===s)));
for(const row of forced.rows){
 assert.equal(row.baseline.move,row.candidate.move);assert.equal(row.candidate.visits,1);
 assert.equal(row.candidate.batches,1);assert.equal(row.candidate.stop,'forced-move');
}
const profiles=sample=>Object.fromEntries(['baseline','candidate'].map(key=>{
 const rows=sample.map(r=>r[key]);
 return [key,{medianVisits:quantile(rows.map(r=>r.visits),.5),medianMs:quantile(rows.map(r=>r.ms),.5),p95Ms:quantile(rows.map(r=>r.ms),.95)}];
}));
console.log(JSON.stringify({screen,selected,holdout,criteria,application,applicationCriteria,reducedCapTurns,adoptStrategy:[...Object.values(criteria),...Object.values(applicationCriteria)].every(Boolean),
 forced:{positions:forced.boards.reduce((s,b)=>s+b.plies,0),eligible:forced.boards.reduce((s,b)=>s+b.eligible,0),
 fixtures:forced.rows.length/6,comparisons:forced.rows.length,...profiles(forced.rows),
  timeOnly:profiles(forced.rows.filter(r=>r.limits.maxSimulations===undefined)),
  combined:profiles(forced.rows.filter(r=>r.limits.maxSimulations!==undefined))}},null,2));
