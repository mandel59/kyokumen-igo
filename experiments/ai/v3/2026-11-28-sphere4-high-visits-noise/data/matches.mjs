import assert from 'node:assert/strict';
import fs from 'node:fs';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {createRandom} from '../../../../../tools/ai-gnn/selfplay-policy.mjs';
import {matchStatistics} from '../../../../../tools/ai-gnn/match-statistics.mjs';
import {restore,apply,read,storeResult,seedFor,topology} from '../../2026-11-28-sphere4-forced-moves/data/common.mjs';
import {plan,createPlayer} from './player.mjs';

const [out,step='run',shardArg]=process.argv.slice(2);
fs.mkdirSync(out,{recursive:true});
const selection=()=>read(join(out,'selection.json')).selected;
function tasks(stage){
  const arms=stage==='screen'?plan.screen.tieOrder:[selection()].filter(Boolean);
  return Array.from({length:plan[stage].pairs},(_,pair)=>arms.map(arm=>({arm,pair}))).flat();
}
function opening(stage,pair){
  const g=restore(plan.komi,[]),moves=[],random=createRandom(seedFor('opening',plan[stage].seed,pair));
  while(moves.length<plan.openingPlies){
    const legal=Array.from(g.board.keys()).filter(p=>g.analyze(p).ok),move=legal[Math.floor(random()*legal.length)];
    apply(g,move);moves.push(move);
  }
  return moves;
}
const file=(stage,arm,pair)=>join(out,stage+'-'+arm+'-'+pair+'.json');
async function work(stage,shard){
  const ai=await createPlayer();
  try{
    for(const [i,{arm,pair}] of tasks(stage).entries()){
      if(i%plan.jobs!==shard||fs.existsSync(file(stage,arm,pair)))continue;
      const prefix=opening(stage,pair),games=[];
      for(const aColor of [1,2]){
        const g=restore(plan.komi,prefix),turns=[];
        while(!g.ended){
          assert.ok(g.moves<topology.vertices.length*20);
          const config=plan.arms[aColor===g.turn?arm:'current'];
          const result=await ai.choose(g,config,seedFor('search',plan[stage].seed,pair,g.moves),seedFor('noise',plan[stage].seed,pair,g.moves));
          turns.push(result);apply(g,result.move);
        }
        const winner=g.score().winner;games.push({aColor,turns,aScore:winner===0?.5:Number(aColor===winner)});
      }
      storeResult(file(stage,arm,pair),{arm,pair,stage,prefix,games});
    }
  }finally{await ai.dispose();}
}
function assess(stage,arm){
  const board={kind:'sphere',size:4,games:[],pairScores:[]},usage={turns:0,visits:0,injected:0};
  for(let pair=0;pair<plan[stage].pairs;pair++){
    const r=read(file(stage,arm,pair));assert.equal(r.stage,stage);assert.equal(r.arm,arm);assert.equal(r.pair,pair);
    assert.deepEqual(r.prefix,opening(stage,pair));assert.deepEqual(r.games.map(g=>g.aColor),[1,2]);
    let score=0;
    for(const g of r.games){
      const replay=restore(plan.komi,r.prefix);
      for(const t of g.turns){
        const candidate=g.aColor===replay.turn,config=plan.arms[candidate?arm:'current'];
        assert.ok(t.actual>=1&&t.actual<=config.visits);
        if(!t.certified)assert.equal(t.actual,config.visits);
        if(!config.fraction)assert.ok(!t.injected);
        if(candidate){usage.turns++;usage.visits+=t.actual;usage.injected+=Number(t.injected);}
        apply(replay,t.move);
      }
      assert.ok(replay.ended);
      const winner=replay.score().winner;
      assert.equal(g.aScore,winner===0?.5:Number(winner===g.aColor));
      score+=g.aScore;board.games.push({pair,aScore:g.aScore,ended:true});
    }
    board.pairScores.push(score/2);
  }
  if(plan.arms[arm].fraction)assert.ok(usage.injected>0);
  return {stats:matchStatistics({boards:[board]},{seed:plan.bootstrapSeed}),usage};
}
if(step==='run'){
  const execute=promisify(execFile);
  const previous=new Set();
  for(const n of fs.readdirSync(join(plan.previous,'schedule')))previous.add(JSON.stringify(read(join(plan.previous,'schedule',n)).opening));
  for(const n of fs.readdirSync(join(plan.previous,'sources'))){
    const data=read(join(plan.previous,'sources',n));
    for(const g of [].concat(data))previous.add(JSON.stringify(g.moves.slice(0,4)));
  }
  for(const g of read(join(plan.previousPolicy,'games.json')))previous.add(JSON.stringify(g.moves.slice(0,4)));
  for(const n of fs.readdirSync(join(plan.previousPolicy,'matches'))){
    const report=read(join(plan.previousPolicy,'matches',n));
    if(report.boards)for(const b of report.boards)for(const g of b.games)previous.add(JSON.stringify(g.moves.slice(0,4)));
  }
  for(const stage of ['screen','confirm']){
    for(let pair=0;pair<plan[stage].pairs;pair++){
      const key=JSON.stringify(opening(stage,pair));assert.ok(!previous.has(key));previous.add(key);
    }
    if(stage==='confirm'&&!selection())break;
    await Promise.all(Array.from({length:plan.jobs},(_,i)=>execute(process.execPath,[fileURLToPath(import.meta.url),out,stage,String(i)])));
    if(stage==='screen'){
      const arms=Object.fromEntries(plan.screen.tieOrder.map(arm=>[arm,assess(stage,arm)]));
      const passing=plan.screen.tieOrder.filter(arm=>arms[arm].stats.score>=plan.screen.minScore);
      passing.sort((a,b)=>arms[b].stats.score-arms[a].stats.score);
      storeResult(join(out,'selection.json'),{arms,selected:passing[0]??null});
    }
  }
  const pilot=read(join(out,'selection.json')),confirmation=pilot.selected?assess('confirm',pilot.selected):null;
  storeResult(join(out,'matches.json'),{...pilot,confirmation,qualifies:!!confirmation&&confirmation.stats.pairedBootstrap.interval95[0]>.5});
}else{
  assert.ok(['screen','confirm'].includes(step));
  const shard=Number(shardArg);assert.ok(Number.isInteger(shard)&&shard>=0&&shard<plan.jobs);
  await work(step,shard);
}
