import assert from 'node:assert/strict';
import fs from 'node:fs';
import {gunzipSync} from 'node:zlib';
import {join} from 'node:path';
import {measure} from '../../2026-11-28-all-board-continuation/data/assessment.mjs';
import {matchStatistics} from '../../../../../tools/ai-gnn/match-statistics.mjs';
import {plan,prior,specialist,previousOpenings,opening,read,digest,storeResult,seedFor,boardSpec} from './common.mjs';
const [out,mode='primary']=process.argv.slice(2);
assert.ok(['primary','partial'].includes(mode));
const partial=mode==='partial',extra=read(new URL('partial-plan.json',import.meta.url));
const stage=partial?extra.stage:plan.gateStage,pairs=partial?extra.pairs:plan.pairs;
const directory=join(out,'student'),m=read(join(directory,'manifest.json'));
assert.equal(digest(fs.readFileSync(join(directory,'model.onnx'))),m.sha256);
assert.ok(!m.modelRoutes&&!m.boardModelRoutes);
const model={model:directory,hash:m.sha256},aggregate=[],boards={};
function lower95(scores,seed){
 const samples=[];let state=seed>>>0||1;
 for(let t=0;t<10000;t++){
  let sum=0;
  for(let k=0;k<scores.length;k++){
   state^=state<<13;state^=state>>>17;state^=state<<5;
   sum+=scores[Math.floor((state>>>0)/4294967296*scores.length)];
  }
  samples.push(sum/scores.length);
 }
 return samples.sort((a,b)=>a-b)[499];
}
let tested=plan.boards;
if(partial){
 const primary=read(join(out,'summary.json'));
 tested=plan.boards.filter(b=>primary.boards[b].noninferior);
 const replaced=new Set(tested.map(b=>primary.boards[b].opponent));
 const remaining=new Set(plan.boards.filter(b=>!tested.includes(b)).map(b=>primary.boards[b].opponent));
 if(primary.passed||remaining.size+1>=5||replaced.size<2){
  storeResult(join(out,'partial.json'),{tested:false,primaryPassed:primary.passed,eligibleBoards:tested,proposedModelCount:remaining.size+(tested.length?1:0),
   reason:primary.passed?'Single network qualified':'Insufficient reduction under the fixed selection rule'});process.exit(0);
 }
}
for(const boardName of tested){
 const folder=join(prior,boardName),root=join(out,boardName),excluded=previousOpenings(boardName);
 for(const stage of ['screen','confirm']){
  const file=join(folder,stage+'.json');
  if(fs.existsSync(file))for(const key of read(file).openings)excluded.add(key);
 }
 for(let i=0;i<40;i++)excluded.add(opening(read(join(folder,'games',i+'.json')).moves));
 const opponent=specialist(boardName);
 if(partial)for(const key of read(join(root,'gate.json')).openings)excluded.add(key);
 const {stats,openings}=await measure({model,opponent,root,boardName,stage,pairs,excluded});
 const pairScores=stats.boards[0].pairScores;
 assert.equal(stats.games,2*pairs);assert.equal(stats.capped,0);
 const lower=lower95(pairScores,seedFor('ni',plan.seed,boardName));
 const result={board:boardName,opponent:opponent.hash,student:model.hash,wins:stats.wins,losses:stats.losses,draws:stats.draws,
  games:stats.games,scoreRate:stats.scoreRate,interval95:stats.pairedBootstrap.interval95,lowerOneSided95:lower,
  noninferior:lower>plan.niFloor};
 storeResult(join(root,partial?'partial-gate.json':'gate.json'),{...result,pairScores,openings});
 boards[boardName]=result;
 // The aggregate bootstrap needs the original colour scores, including draws.
 const {kind,size}=boardSpec(boardName),games=[];
 const chunks=join(root,'matches',stage);
 for(let i=0;i<pairs/4;i++){
  const r=JSON.parse(gunzipSync(fs.readFileSync(join(chunks,i+'.json.gz'))));
  for(const g of r.boards[0].games)games.push({pair:i*4+g.pair,ended:g.ended,aScore:g.aScore});
 }
 aggregate.push({kind,size,pairScores,games});
 console.log(boardName,stats.wins,stats.losses,'noninferior',result.noninferior);
}
const global=matchStatistics({boards:aggregate},{seed:plan.seed});
const passed=global.pairedBootstrap.interval95[0]>.5&&Object.values(boards).every(b=>b.noninferior);
const assets=new Map();
for(const b of plan.boards){
 const teacher=specialist(b);assets.set(teacher.hash,teacher.model);
}
function bytes(dir){const meta=read(join(dir,'manifest.json'));return fs.statSync(join(dir,meta.webgpu.model)).size;}
const footprint={specialists:assets.size,student:1,specialistFp32Bytes:[...assets.values()].reduce((s,p)=>s+bytes(p),0),
 studentFp32Bytes:bytes(directory),parametersPerMove:m.parameters};
if(partial){
 const routes=Object.fromEntries(plan.boards.map(b=>[b,tested.includes(b)?model.hash:specialist(b).hash]));
 const mix=rate=>(rate*tested.length+.5*(plan.boards.length-tested.length))/plan.boards.length;
 storeResult(join(out,'partial.json'),{tested:true,boards,routes,uniqueModels:new Set(Object.values(routes)).size,
  equalBoardRate:mix(global.scoreRate),interval95:global.pairedBootstrap.interval95.map(mix),passed});
}else storeResult(join(out,'summary.json'),{model:model.hash,visits:plan.visits,footprint,boards,
 total:{games:global.games,wins:global.wins,losses:global.losses,draws:global.draws,scoreRate:global.scoreRate,interval95:global.pairedBootstrap.interval95},passed});
