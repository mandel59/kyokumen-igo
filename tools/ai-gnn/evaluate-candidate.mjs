// Screen a frozen pair of models and run a disjoint confirmation with a single futility look.
import assert from 'node:assert/strict';
import {createHash, randomUUID} from 'node:crypto';
import {execFile} from 'node:child_process';
import fs from 'node:fs';
import {join} from 'node:path';
import {promisify} from 'node:util';
import {Game, createTopology} from '../../dist/engine.js';
import {matchStatistics} from './match-statistics.mjs';

const [planFile, output, jobsArg = '3'] = process.argv.slice(2);
const read = file => JSON.parse(fs.readFileSync(file));
const hash = file => createHash('sha256').update(fs.readFileSync(file)).digest('hex');
const plan = read(planFile), jobs = Number(jobsArg), spec = plan.independent;
assert.ok(Number.isInteger(jobs) && jobs >= 1 && jobs <= 16);
assert.ok(new Set(plan.boards).size === plan.boards.length && plan.boards.length);
assert.ok([spec.chunkPairs,spec.interimPairs,spec.pairsPerBoard,plan.screen.pairsPerBoard].every(n => Number.isInteger(n) && n >= 1));
assert.ok(spec.interimPairs < spec.pairsPerBoard && spec.interimPairs % spec.chunkPairs === 0);
assert.ok(spec.pairsPerBoard % spec.chunkPairs === 0);
for (const model of [plan.candidate,plan.baseline]) {
  assert.equal(read(join(model.path,'manifest.json')).sha256, model.sha256);
  assert.equal(hash(join(model.path,'model.onnx')), model.sha256);
}
assert.equal(hash('dist/ai-v3.wasm'), plan.wasmSha256);
const execute = promisify(execFile);
fs.mkdirSync(output,{recursive:true});
function publish(file, data) {
  const tmp = file + '.' + randomUUID() + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(data,null,2) + '\n');
  try {
    try { fs.linkSync(tmp,file); }
    catch (e) {
      if (e.code !== 'EEXIST') throw e;
      assert.deepEqual(read(file), data, 'Conflicting output: ' + file);
    }
  } finally { fs.unlinkSync(tmp); }
}
const sources = ['evaluate-candidate.mjs','match.mjs','match-statistics.mjs','offline-player.mjs','node-inference.mjs','node-topology-inference.mjs'];
publish(join(output,'registration.json'), {planSha256:hash(planFile),sources:Object.fromEntries(sources.map(s => [s,hash('tools/ai-gnn/'+s)])),
  pilot:Object.fromEntries(plan.boards.map(name => [name,hash(join(plan.pilot,name+'.json'))]))});

function validate(report, name, count, seed) {
  assert.equal(report.playerMode,'offline'); assert.equal(report.simulations,plan.visits);
  assert.equal(report.seed,seed); assert.equal(report.pairsPerBoard,count);
  assert.equal(report.komi,6.5); assert.equal(report.openingMoves,4);
  for (const config of [report.aConfig,report.bConfig]) {
    assert.equal(config.visits,plan.visits); assert.equal(config.fpu,plan.fpu);
    assert.equal(config.wasmSha256,plan.wasmSha256); assert.equal(config.tactics,'safe');
  }
  assert.equal(report.boards.length,1);
  const [b] = report.boards;
  assert.equal(b.kind+b.size,name);
  assert.equal(b.aModel,plan.candidate.sha256); assert.equal(b.bModel,plan.baseline.sha256);
  assert.equal(b.games.length,2*count); assert.equal(b.pairScores.length,count);
  const topology = createTopology(b.kind,b.size);
  for (let pair = 0; pair < count; pair++) {
    const games=b.games.slice(2*pair,2*pair+2);
    assert.deepEqual(games.map(g=>[g.pair,g.aColor]),[[pair,1],[pair,2]]);
    assert.deepEqual(games[0].moves.slice(0,4),games[1].moves.slice(0,4));
    for (const g of games) {
      const game=new Game(topology,report.komi);
      for(const move of g.moves) assert.ok((move===-1?game.pass():game.play(move)).ok);
      assert.equal(game.ended,g.ended);
      const winner=game.score().winner;
      assert.equal(g.aScore,!game.ended?null:winner===0?.5:Number(winner===g.aColor));
    }
    assert.equal(b.pairScores[pair],games.every(g=>g.ended)?(games[0].aScore+games[1].aScore)/2:null);
  }
  return b;
}
const pilotSeeds=new Set(), openings=new Set();
function addOpenings(b) {
  for (const game of b.games.filter(g=>g.aColor===1)) {
    const key=JSON.stringify([b.kind,b.size,...game.moves.slice(0,4)]);
    assert.ok(!openings.has(key),'Repeated opening: '+key); openings.add(key);
  }
}
const pilot=plan.boards.map(name=>{
  const report=read(join(plan.pilot,name+'.json'));
  const b=validate(report,name,plan.screen.pairsPerBoard,report.seed);
  pilotSeeds.add(report.seed); addOpenings(b); return b;
});
const stats=boards=>matchStatistics({boards},{seed:spec.bootstrapSeed});
const dev=stats(pilot);
const advances=!dev.capped && dev.scoreRate>=plan.screen.minOverall && dev.boards.every(b=>b.score/b.games>=plan.screen.minBoard);
const result={pilot:dev,screenPassed:advances};
const boards=pilot.map(({kind,size})=>({kind,size,games:[],pairScores:[]}));
async function stage(start, end) {
  const tasks=[];
  for(let offset=start;offset<end;offset+=spec.chunkPairs) {
    for(let index=0;index<boards.length;index++) {
      const sequence=spec.firstSeed+(offset/spec.chunkPairs)*boards.length+index;
      // An odd 32-bit multiplier permutes seeds across the generator's range.
      const seed=Math.imul(sequence,0x9e3779b1)>>>0;
      assert.ok(Number.isSafeInteger(seed)&&seed>0&&seed<=0xffffffff&&!pilotSeeds.has(seed));
      tasks.push({index,offset,seed});
    }
  }
  async function run({index,offset,seed}) {
    const name=plan.boards[index],file=join(output,name+'-'+offset+'.json');
    if(!fs.existsSync(file)) {
      const tmp=file+'.'+randomUUID()+'.partial';
      try {
        await execute(process.execPath,['tools/ai-gnn/match.mjs','--player','offline','--onnx-threads','1',
          '--a',plan.candidate.path,'--b',plan.baseline.path,'--board',name,'--pairs',String(spec.chunkPairs),
          '--seed',String(seed),'--simulations',String(plan.visits),'--a-fpu',String(plan.fpu),'--b-fpu',String(plan.fpu),'--output',tmp]);
        const report=read(tmp);validate(report,name,spec.chunkPairs,seed);
        try {fs.linkSync(tmp,file);} catch(e) {if(e.code!=='EEXIST')throw e;}
      } finally {if(fs.existsSync(tmp))fs.unlinkSync(tmp);}
    }
    const report=read(file);assert.equal(report.onnxThreads,1);
    const b=validate(report,name,spec.chunkPairs,seed);
    console.log(name,'completed pairs',offset+'..'+(offset+spec.chunkPairs-1));return b;
  }
  // Preserve plan order in aggregation even when chunks complete in a different order.
  const chunks=new Array(tasks.length); let next=0, failure;
  async function worker() {
    while(!failure && next<tasks.length) {
      const i=next++;
      try {chunks[i]=await run(tasks[i]);} catch(e){failure=e;}
    }
  }
  await Promise.all(Array.from({length:Math.min(jobs,tasks.length)},worker));
  if(failure)throw failure;
  for(const [i,b] of chunks.entries()) {
    addOpenings(b);
    const {index,offset}=tasks[i];
    boards[index].games.push(...b.games.map(g=>({...g,pair:g.pair+offset})));
    boards[index].pairScores.push(...b.pairScores);
  }
  return stats(boards);
}
if(advances) {
  result.interim=await stage(0,spec.interimPairs);
  if(result.interim.capped || result.interim.scoreRate<spec.minInterim) result.decision='stop-at-interim';
  else {
    result.independent=await stage(spec.interimPairs,spec.pairsPerBoard);
    const r=result.independent;
    result.decision=!r.capped && r.pairedBootstrap.interval95[0]>.5 && r.boards.every(b=>b.score/b.games>=spec.minBoard)
      ? 'eligible-for-product-validation':'hold';
  }
} else result.decision='stop-at-screen';
publish(join(output,'summary.json'),result);
console.log(result.decision);
