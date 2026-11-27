// Run from the repository root with the existing tools/ai-gnn dependencies.
import assert from 'node:assert/strict';
import {readFileSync,writeFileSync,existsSync} from 'node:fs';
import {execFileSync} from 'node:child_process';
import {createServer} from 'node:http';
import {resolve,extname,sep} from 'node:path';
import {createRequire} from 'node:module';
import {cpus} from 'node:os';
import {matchStatistics} from '../../../../../tools/ai-gnn/match-statistics.mjs';
const {chromium}=createRequire(resolve('tools/ai-gnn/package.json'))('playwright-core');
const plan=JSON.parse(readFileSync(new URL('../plan.json',import.meta.url)));
const [stage,variant,output]=process.argv.slice(2),application=stage==='application';
const config=application?JSON.parse(readFileSync(new URL('application-plan.json',import.meta.url))):plan[stage];
const build=application?JSON.parse(readFileSync(new URL('application-build.json',import.meta.url))).commit:plan.base;
assert.ok((application?variant==='application':(['screen','holdout'].includes(stage)&&plan.screen.variants.includes(variant)))&&output&&!existsSync(output));
const root=resolve('dist'),cache=new Map();
function asset(name){
 if(cache.has(name))return cache.get(name);
 const path=resolve(root,name);if(!path.startsWith(root+sep))throw Error('Invalid path');
 const binary= name.startsWith('vendor/')?readFileSync(path):
  execFileSync('git',['show',build+':dist/'+name],{maxBuffer:32*1024*1024});
 let data=binary;
 if(!application&&name==='ai-v3.js'){
  const source=binary.toString(),patch=(s,a,b)=>{assert.ok(s.includes(a));return s.replace(a,b);};
  data=patch(source,'{seed=0,budgetMs,maxSimulations=',"{seed=0,budgetMs,studyPolicy='baseline',maxSimulations=");
  data=patch(data,'maxSimulations,budgetMs,start,yieldToWorker:true,',
   "maxSimulations,budgetMs,start,yieldToWorker:true,mode:studyPolicy==='puct'?'puct':undefined,");
  data=patch(data,'    return {...result,backend:this.backend};',`    if(studyPolicy==='visited'&&result.stopReason==='time'){
     const {rawVisits}=search.result({diagnostics:true}).diagnostics;
     let best=result.move??160;
     for(let i=0;i<result.policy.length;i++)if(result.policy[i]>0&&rawVisits[i]>rawVisits[best])best=i;
     result.move=best===160?null:best;
    }
    return {...result,backend:this.backend};`);
 }
 cache.set(name,data);return data;
}
const types={'.js':'text/javascript','.mjs':'text/javascript','.json':'application/json','.wasm':'application/wasm'};
const server=createServer((req,res)=>{
 const name=new URL(req.url,'http://localhost').pathname.slice(1);
 if(!name){res.end('<title>Deadline search trial</title>');return;}
 try{const data=asset(name);res.setHeader('content-type',types[extname(name)]??'application/octet-stream');res.end(data);}
 catch{res.writeHead(404);res.end();}
});
async function tournament({base,config,variant,cap}){
 const {createV3AI}=await import(base+'/ai-v3.js');
 const {Game,createTopology}=await import(base+'/engine.js');
 const {AI_BOARDS,aiPosition}=await import(base+'/ai-position.js');
 const player=await createV3AI({backend:'wasm'}),boards=[];
 const adaptive=variant==='application'?await createV3AI({backend:'wasm',adaptiveBudget:true}):player;
 let state=config.seed;
 const random=()=>{state^=state<<13;state^=state>>>17;state^=state<<5;return state>>>0;};
 try{
  for(const [kind,size] of AI_BOARDS){
   if(config.boards!=='all'&&!config.boards.includes(kind+size))continue;
   const topology=createTopology(kind,size),board={kind,size,pairScores:[],games:[]};boards.push(board);
   const position=aiPosition(new Game(topology,6.5));
   await player.chooseMove(position,{seed:1,maxSimulations:32});
   const warm=await adaptive.chooseMove(position,{seed:2,maxSimulations:32});
   for(let pair=0;pair<config.pairs;pair++){
    const opening=new Game(topology,6.5);
    for(let i=0;i<4;i++){
     const legal=Array.from(opening.board,(_,p)=>p).filter(p=>opening.analyze(p).ok);
     opening.play(legal[random()%legal.length]);
    }
    const startMoves=Array.from(aiPosition(opening).moves),seeds=Array.from({length:6*opening.board.length},random);
    let pairScore=0;
    for(const aColor of pair%2?[2,1]:[1,2]){
     const game=new Game(topology,6.5);for(const m of startMoves)game.play(m);
     let rate=warm.simulations/Math.max(1,warm.elapsedMs);
     const turns=[];
     while(!game.ended&&game.moves<seeds.length){
      const candidate=game.turn===aColor,policy=candidate?variant:'baseline';
      const planned=policy==='paced'?Math.max(8,Math.min(cap,8*Math.round(rate*config.budgetMs*1.05/8))):cap;
      const before=performance.now(),r=await (candidate?adaptive:player).chooseMove(aiPosition(game),{seed:seeds[game.moves],
       maxSimulations:planned,budgetMs:config.budgetMs,studyPolicy:policy});
      const ms=performance.now()-before;
      if(r.backend!=='v3-wasm'||r.simulations>planned)throw Error('Backend or budget mismatch');
      if(policy==='paced'&&r.batches>=3)rate=.7*rate+.3*r.simulations/Math.max(1,ms);
      if(!(r.move===null?game.pass():game.play(r.move)).ok)throw Error('Illegal move');
      turns.push({candidate,planned,visits:r.simulations,ms,reason:r.stopReason});
     }
     const winner=game.score().winner;
     const aScore=game.ended?(winner===0?.5:Number(winner===aColor)):null;pairScore+=aScore??0;
     board.games.push({pair,aColor,aScore,ended:game.ended,moves:Array.from(aiPosition(game).moves),turns});
    }
    board.pairScores.push(pairScore/2);
   }
   postMessage({board});
  }
 }finally{if(adaptive!==player)await adaptive.dispose();await player.dispose();}
}
await new Promise(r=>server.listen(0,'127.0.0.1',r));let browser;
try{
 browser=await chromium.launch({channel:'msedge',headless:true});
 const page=await browser.newPage();await page.goto('http://127.0.0.1:'+server.address().port);
 const report={base:build,stage,variant,config,cpu:cpus()[0].model,browser:browser.version(),boards:[]};
 await page.exposeFunction('boardDone',board=>{report.boards.push(board);console.log(board.kind,board.size,board.pairScores);});
 await page.evaluate(({source,config,variant,cap})=>new Promise((resolve,reject)=>{
  const blob=URL.createObjectURL(new Blob(['onmessage=async({data})=>{try{await ('+source+')(data);postMessage({done:true});}catch(e){postMessage({error:e.stack});}}'],{type:'text/javascript'}));
  const worker=new Worker(blob,{type:'module'});URL.revokeObjectURL(blob);
  let pending=Promise.resolve();
  worker.onmessage=({data})=>{
   if(data.error){worker.terminate();reject(Error(data.error));}
   else if(data.done){worker.terminate();pending.then(resolve,reject);}
   else pending=pending.then(()=>window.boardDone(data.board));
  };worker.onerror=e=>reject(Error(e.message));worker.postMessage({base:location.origin,config,variant,cap});
 }),{source:tournament.toString(),config,variant,cap:plan.maxVisits});
 report.summary=matchStatistics(report,{seed:config.seed+1});
 for(const [key,isCandidate] of [['candidate',true],['baseline',false]]){
  const turns=report.boards.flatMap(b=>b.games.flatMap(g=>g.turns)).filter(t=>t.candidate===isCandidate);
  const times=turns.map(t=>t.ms).sort((a,b)=>a-b);
  report.summary[key]={turns:turns.length,p95:times[Math.ceil(times.length*.95)-1],meanVisits:turns.reduce((s,t)=>s+t.visits,0)/turns.length};
 }
 writeFileSync(output,JSON.stringify(report)+'\n');console.log(JSON.stringify(report.summary));
}finally{await browser?.close();await new Promise(r=>server.close(r));}
