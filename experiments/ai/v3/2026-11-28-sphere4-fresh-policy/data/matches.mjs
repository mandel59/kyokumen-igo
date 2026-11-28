import assert from 'node:assert/strict';
import {execFile} from 'node:child_process';
import {createHash,randomUUID} from 'node:crypto';
import fs from 'node:fs';
import {join} from 'node:path';
import {promisify} from 'node:util';
import {Game,createTopology} from '../../../../../dist/engine.js';
import {matchStatistics} from '../../../../../tools/ai-gnn/match-statistics.mjs';

const [stage,output,trainedModel]=process.argv.slice(2);
const plan=JSON.parse(fs.readFileSync(new URL('../plan.json',import.meta.url)));
const read=p=>JSON.parse(fs.readFileSync(p));
const hash=p=>createHash('sha256').update(fs.readFileSync(p)).digest('hex');
const budgetPlan=JSON.parse(fs.readFileSync(new URL('budget-plan.json',import.meta.url)));
const run=promisify(execFile);
assert.equal(hash(join(plan.baseline,'model.onnx')),plan.model);
assert.equal(hash('dist/ai-v3.wasm'),plan.wasm);
const topology=createTopology('sphere',4);
const opening=g=>JSON.stringify(g.moves.slice(0,4));
const reportPath=(arm,round,seed)=>join(output,arm+'-'+round+'-'+seed+'.json');
const save=(p,data)=>{if(fs.existsSync(p))assert.deepEqual(read(p),data);else fs.writeFileSync(p,JSON.stringify(data,null,2)+'\n',{flag:'wx'});};
fs.mkdirSync(output,{recursive:true});

async function play(arm,round,seeds,pairs,excluded=new Set()) {
  assert.ok(['fresh-policy','reduced-fpu','double-budget'].includes(arm));
  const candidateVisits=arm==='double-budget'?budgetPlan.visits:plan.studentVisits;
  const model=arm==='fresh-policy'?trainedModel:plan.baseline;
  const identity=hash(join(model,'model.onnx'));
  assert.equal(identity,read(join(model,'manifest.json')).sha256);
  if(arm==='fresh-policy')assert.notEqual(identity,plan.model);
  const fpu=arm==='reduced-fpu'?2:1;
  const aggregate={kind:'sphere',size:4,games:[],pairScores:[]};
  const openings=[];
  async function chunk(seed) {
    const path=reportPath(arm,round,seed);
    if(!fs.existsSync(path)){
      const tmp=path+'.'+randomUUID()+'.partial';
      try{
        await run(process.execPath,['tools/ai-gnn/match.mjs','--player','offline','--board',plan.board,
          '--a',model,'--b',plan.baseline,'--a-fpu',String(fpu),'--b-fpu','1','--onnx-threads','1',
          '--simulations',String(plan.studentVisits),'--a-simulations',String(candidateVisits),'--pairs',String(pairs),'--seed',String(seed),'--output',tmp]);
        fs.linkSync(tmp,path);
      }finally{if(fs.existsSync(tmp))fs.unlinkSync(tmp);}
    }
    const r=read(path);
    assert.equal(r.seed,seed);assert.equal(r.pairsPerBoard,pairs);assert.equal(r.playerMode,'offline');
    assert.equal(r.komi,6.5);assert.equal(r.openingMoves,4);assert.equal(r.onnxThreads,1);
    for(const [c,mode,visits] of [[r.aConfig,fpu,candidateVisits],[r.bConfig,1,plan.studentVisits]]){
      assert.equal(c.wasmSha256,plan.wasm);assert.equal(c.fpu,mode);assert.equal(c.visits,visits);assert.equal(c.tactics,'safe');
    }
    assert.equal(r.boards.length,1);
    const [b]=r.boards;
    assert.equal(b.kind+b.size,plan.board);assert.equal(b.aModel,identity);assert.equal(b.bModel,plan.model);
    assert.equal(b.games.length,pairs*2);assert.equal(b.pairScores.length,pairs);
    return b;
  }
  for(const b of await Promise.all(seeds.map(chunk))){
    for(let i=0;i<pairs;i++){
      const games=b.games.slice(2*i,2*i+2);
      assert.deepEqual(games.map(g=>[g.pair,g.aColor]),[[i,1],[i,2]]);
      const key=opening(games[0]);assert.equal(key,opening(games[1]));
      assert.ok(!excluded.has(key)&&!openings.includes(key),'Duplicate opening');
      openings.push(key);
      for(const g of games){
        const replay=new Game(topology,6.5);
        for(const move of g.moves)assert.ok((move===-1?replay.pass():replay.play(move)).ok);
        assert.equal(replay.ended,g.ended);
        const win=replay.score().winner;assert.equal(g.aScore,g.ended?(win===0?.5:Number(win===g.aColor)):null);
        aggregate.games.push({...g,pair:aggregate.pairScores.length});
      }
      aggregate.pairScores.push(b.pairScores[i]);
    }
  }
  return {stats:matchStatistics({boards:[aggregate]},{seed:plan.bootstrapSeed}),openings};
}
if(stage==='reduced-fpu'||stage==='fresh-policy'){
  const pilot=await play(stage,'pilot',plan.pilotSeeds,plan.pilotPairsPerSeed);
  save(join(output,stage+'-pilot.json'),pilot);
  console.log(stage,pilot.stats.wins,pilot.stats.losses);
}else if(stage==='budget'){
  const primary=read(join(output,'summary.json'));
  const excluded=new Set(read(join(output,'../games.json')).map(opening));
  for(const seed of plan.pilotSeeds){
    for(const g of read(reportPath('fresh-policy','pilot',seed)).boards[0].games)excluded.add(opening(g));
  }
  if(primary.selected)for(const seed of plan.holdoutSeeds){
    for(const g of read(reportPath(primary.selected,'confirm',seed)).boards[0].games)excluded.add(opening(g));
  }
  const comparison=await play('double-budget','fixed',budgetPlan.seeds,budgetPlan.pairsPerSeed,excluded);
  save(join(output,'budget.json'),comparison);
  console.log('128 vs 64:',comparison.stats.wins,comparison.stats.losses);
}else{
  assert.equal(stage,'decide');
  const arms=['fresh-policy','reduced-fpu'];
  const pilots=Object.fromEntries(await Promise.all(arms.map(async arm=>[arm,await play(arm,'pilot',plan.pilotSeeds,plan.pilotPairsPerSeed)])));
  assert.deepEqual(pilots[arms[0]].openings,pilots[arms[1]].openings);
  const trainingGames=read(join(output,'../games.json'));
  const trainingOpenings=new Set(trainingGames.map(opening));
  assert.ok(pilots[arms[0]].openings.every(key=>!trainingOpenings.has(key)));
  const eligible=arms.filter(a=>pilots[a].stats.capped===0&&pilots[a].stats.score>=26);
  eligible.sort((a,b)=>pilots[b].stats.score-pilots[a].stats.score);
  const selected=eligible[0]??null;
  const summary={pilot:Object.fromEntries(arms.map(a=>[a,pilots[a].stats])),selected};
  if(selected){
    const excluded=new Set([...trainingOpenings,...pilots[selected].openings]);
    summary.independent=(await play(selected,'confirm',plan.holdoutSeeds,plan.holdoutPairsPerSeed,excluded)).stats;
  }
  summary.eligibleForProductValidation=Boolean(summary.independent&&!summary.independent.capped&&summary.independent.pairedBootstrap.interval95[0]>.5);
  save(join(output,'summary.json'),summary);
  console.log(JSON.stringify(summary));
}
