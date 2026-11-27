import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {gunzipSync} from 'node:zlib';
import {Game,createTopology} from '../../../../../dist/engine.js';
const json=name=>JSON.parse(readFileSync(new URL(name,import.meta.url)));
const jsonl=name=>gunzipSync(readFileSync(new URL(name,import.meta.url))).toString().trimEnd().split('\n').map(s=>JSON.parse(s));
const quantile=(values,q)=>[...values].sort((a,b)=>a-b)[Math.ceil(q*values.length)-1];
const summary={matches:{},browser:{},training:{}};
for(const name of ['width-match','standard-easy','deep-standard','edge-wasm','edge-compact','edge-300ms']){
 const report=json(name+'.json');
 let wins=0,losses=0,draws=0;
 for(const board of report.boards){
  const topology=createTopology(board.kind,board.size);
  for(const g of board.games){
   const game=new Game(topology,6.5);
   for(const action of g.moves)assert.ok((action<0?game.pass():game.play(action)).ok);
   assert.ok(game.ended&&g.ended);
   const {winner}=game.score(),score=winner===0?.5:Number(winner===g.aColor);
   assert.equal(score,g.aScore);
   if(score===1)wins++;else if(score===0)losses++;else draws++;
  }
 }
 const scanned=report.summary??report.match;
 assert.equal(wins,scanned.wins);assert.equal(losses,scanned.losses);assert.equal(draws,scanned.draws);
 summary.matches[name]={wins,losses,draws,paired95:scanned.pairedBootstrap?.interval95??null};
 if(!report.rows)continue;
 const stats={};
 for(const side of ['old','current']){
  const samples=report.rows.map(row=>row[side].ms);
  const work=report.boards.flatMap(b=>b.games.map(g=>g.work[side]));
  const turns=work.reduce((s,r)=>s+r.turns,0);
  stats[side]={samples:samples.length,medianMs:quantile(samples,.5),p95Ms:quantile(samples,.95),
   matchMeanVisits:work.reduce((s,r)=>s+r.visits,0)/turns,matchMeanMs:work.reduce((s,r)=>s+r.ms,0)/turns};
 }
 assert.ok(report.rows.every(r=>r.old.move===r.current.move&&r.old.visits===r.current.visits));
 summary.browser[name]=stats;
}
const selfplay=jsonl('selfplay.jsonl.gz'),combined=jsonl('combined.jsonl.gz'),targets=jsonl('reanalysis-t2.jsonl.gz');
for(const rows of [selfplay,combined])for(const r of rows){
 assert.ok(r.visits>=1&&Number.isFinite(r.elapsedMs)&&r.elapsedMs>=0&&r.budgetMs>0);
 if(r.requestedVisits!==null)assert.ok(r.visits<=r.requestedVisits);
 assert.ok(['visits','time','certified-loss'].includes(r.stopReason));
}
for(const r of targets.filter(r=>r.policyEligible)){
 assert.equal(r.targetSearch.requestedVisits,65);assert.ok(r.targetSearch.completedVisits<=65);
 assert.ok(Number.isFinite(r.targetSearch.elapsedMs));
}
const training=json('training-result.json');
assert.ok(training.trainGames.every(id=>!training.validationGames.includes(id)));
assert.equal(training.trainPositions+training.validationPositions,selfplay.length+combined.length);
summary.training={trainPositions:training.trainPositions,validationPositions:training.validationPositions,trainGames:training.trainGames.length,
 validationGames:training.validationGames.length,teacherPositions:targets.filter(r=>r.policyEligible).length};
console.log(JSON.stringify(summary,null,2));
