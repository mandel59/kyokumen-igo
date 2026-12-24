// Compare the actual browser binaries. Run from the repository root.
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import {readFileSync,mkdirSync,writeFileSync} from 'node:fs';
import {join} from 'node:path';
import {Worker,isMainThread,parentPort,workerData} from 'node:worker_threads';
import {Game,createTopology} from '../../../../../dist/engine.js';
import {aiPosition,AI_BOARDS} from '../../../../../dist/ai-position.js';
import {createWasmAI} from '../../../../../dist/ai-wasm.js';
import {matchStatistics} from '../../../../../tools/ai-gnn/match-statistics.mjs';

const plan=JSON.parse(readFileSync(new URL('../plan.json',import.meta.url)));
const boardPlan=JSON.parse(readFileSync(new URL('board-plan.json',import.meta.url)));
const digest=b=>createHash('sha256').update(b).digest('hex');
if(isMainThread){
 const [stage,variant,file,out]=process.argv.slice(2);
 const independent=stage==='boards'||stage==='release';
 if(independent)assert.equal(variant,boardPlan.variant);
 else assert.ok(['development','confirmation'].includes(stage)&&plan.variants.includes(variant));
 const candidate=readFileSync(file),baseline=execFileSync('git',['show',plan.base+':dist/ai-engine.wasm']);
 assert.equal(digest(baseline),plan.baseline);
 const start=performance.now(),{pairs,seed}=independent?boardPlan:plan[stage];
 const boards=AI_BOARDS.map(([kind,size])=>({kind,size,pairScores:[],games:[]}));
 assert.deepEqual(boards.map(b=>b.kind+b.size),plan.boards);
 const tasks=[];
 for(let pair=0;pair<pairs;pair++)for(const [id,{kind,size}] of boards.entries()){
  tasks.push({pair,id,kind,size,seed: createHash('sha256').update(JSON.stringify([seed,kind,size,pair])).digest().readUInt32LE()});
 }
 let next=0;
 await Promise.all(Array.from({length:independent?10:6},()=>new Promise((resolve,reject)=>{
  const worker=new Worker(new URL(import.meta.url),{workerData:{candidate,baseline}});
  function send(){if(next<tasks.length)worker.postMessage(tasks[next++]);else worker.postMessage(null);}
  worker.on('error',reject).on('exit',code=>code?reject(Error('worker '+code)):resolve()).on('message',({id,pair,games})=>{
   boards[id].games[2*pair]=games[0];boards[id].games[2*pair+1]=games[1];
   boards[id].pairScores[pair]=(games[0].aScore+games[1].aScore)/2;
   send();
  });
  send();
 })));
 for(const board of boards){
  const openings=new Set();
  for(const g of board.games){
   const key=JSON.stringify(g.moves.slice(0,4));
   if(g.aColor===1){assert.ok(!openings.has(key));openings.add(key);}
   else assert.equal(key,JSON.stringify(board.games[2*g.pair].moves.slice(0,4)));
  }
 }
 const bootstrap={seed:independent?boardPlan.bootstrapSeed:plan.bootstrapSeed};
 const stats=matchStatistics({boards},bootstrap);
 if(independent)for(const board of boards){
  const {pairedBootstrap,wins,losses,capped}=matchStatistics({boards:[board]},bootstrap);
  const won=board.pairScores.filter(x=>x===1).length,lost=board.pairScores.filter(x=>x===0).length;
  const n=won+lost;
  let term=2**-n,p=0;
  for(let i=0;i<=n;i++){if(i>=won)p+=term;term*=(n-i)/(i+1);}
  const accepted=!capped&&pairedBootstrap.interval95[0]>.5&&p<=.05/boards.length;
  board.decision={wins,losses,won,lost,p,interval95:pairedBootstrap?.interval95,accepted};
  console.log(board.kind+board.size,wins,losses,p,accepted);
 }
 const report={stage,variant,seed,baseline:plan.baseline,candidate:digest(candidate),
  elapsedSeconds:(performance.now()-start)/1000,node:process.version,boards,stats};
 mkdirSync(out,{recursive:true});
 if(stage==='release'){
  const tested=JSON.parse(readFileSync(join(out,'boards-'+variant+'.json')));
  const adopted=[];
  for(const [i,b] of boards.entries()){
   const reference=tested.boards[i];
   if(reference.decision.accepted){
    assert.deepEqual(b.games,reference.games);
    adopted.push(b);
   }else{
    for(let j=0;j<b.games.length;j+=2)assert.deepEqual(b.games[j].moves,b.games[j+1].moves);
   }
  }
  report.adopted=matchStatistics({boards:adopted},bootstrap);
  report.boards=boards.map(b=>({kind:b.kind,size:b.size,verifiedGames:b.games.length,adopted:adopted.includes(b)}));
 }
 writeFileSync(join(out,stage+'-'+variant+'.json'),JSON.stringify(report)+'\n');
 console.log(stage,variant,stats.wins,stats.losses,stats.capped,stats.pairedBootstrap?.interval95,stats.boards.map(b=>b.score),report.elapsedSeconds);
}else{
 const players=await Promise.all([workerData.candidate,workerData.baseline].map(bytes=>createWasmAI({load:async()=>bytes})));
 parentPort.on('message',task=>{
  if(!task){for(const p of players)p.dispose();parentPort.close();return;}
  const {pair,id,kind,size,seed}=task,t=createTopology(kind,size);
  let state=seed||1;
  function random(){state^=state<<13;state^=state>>>17;state^=state<<5;return state>>>0;}
  const game=new Game(t,plan.komi),opening=[];
  for(let k=0;k<4;k++){
   const legal=Array.from(game.board,(_,i)=>i).filter(i=>game.analyze(i).ok);
   const p=legal[random()%legal.length];assert.ok(game.play(p).ok);opening.push(p);
  }
  const seeds=Array.from({length:t.vertices.length*20},random);
  const games=[1,2].map(aColor=>{
   const g=new Game(t,plan.komi),moves=opening.slice();
   for(const p of moves)assert.ok(g.play(p).ok);
   while(!g.ended&&moves.length<seeds.length){
    const move=players[Number(g.turn!==aColor)].chooseMove(aiPosition(g),{depth:plan.depth,seed:seeds[moves.length]});
    assert.ok((move===null?g.pass():g.play(move)).ok);
    moves.push(move??-1);
   }
   const score=g.score(),aScore=g.ended?(score.winner===0?.5:Number(score.winner===aColor)):null;
   return {pair,aColor,moves,ended:g.ended,aScore,margin:(score.black-score.white)*(aColor===1?1:-1)};
  });
  parentPort.postMessage({pair,id,games});
 });
}
