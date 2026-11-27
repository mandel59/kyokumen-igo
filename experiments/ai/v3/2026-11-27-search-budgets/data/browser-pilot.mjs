// Run from the repository root. Compare the committed baseline with the working tree.
import {createServer} from 'node:http';
import {execFileSync} from 'node:child_process';
import {readFileSync,writeFileSync,existsSync} from 'node:fs';
import {resolve,sep,extname} from 'node:path';
import {cpus} from 'node:os';
import {createRequire} from 'node:module';
const require=createRequire(resolve('tools/ai-gnn/package.json'));
const {chromium}=require('playwright-core');
const {matchStatistics}=await import(new URL('../../../../../tools/ai-gnn/match-statistics.mjs',import.meta.url));
const baseCommit='b865784b8cb8699c14fe0aa4d37b7aa9a491a25d',directory=resolve('dist');
const output=process.argv[2],representative=process.argv[3]==='representative300';
if(!output||existsSync(output))throw Error('Specify a new output file');
const assets=new Map();
for(const name of ['ai-v3.js','ai-v3-search.js','ai-v3.wasm','ai-v3-inference.js','models/v3/manifest.json','models/v3/plane/manifest.json']){
 assets.set(name,execFileSync('git',['show',baseCommit+':dist/'+name],{maxBuffer:4e6}));
}
const types={'.mjs':'text/javascript','.js':'text/javascript','.wasm':'application/wasm','.json':'application/json'};
const server=createServer((req,res)=>{
 const path=new URL(req.url,'http://localhost').pathname;
 if(path==='/'){res.end('<title>Search budget pilot</title>');return;}
 const match=path.match(/^\/(old|current)\/(.+)$/);
 if(!match){res.writeHead(404);res.end();return;}
 const [,side,name]=match,file=resolve(directory,name);
 if(!file.startsWith(directory+sep)||!existsSync(file)){res.writeHead(404);res.end();return;}
 res.setHeader('content-type',types[extname(file)]??'application/octet-stream');
 res.end(side==='old'&&assets.has(name)?assets.get(name):readFileSync(file));
});
await new Promise(r=>server.listen(0,'127.0.0.1',r));
let browser;
try{
 browser=await chromium.launch({channel:'msedge',headless:true});
 const page=await browser.newPage();
 await page.goto('http://127.0.0.1:'+server.address().port);
 const report={baseCommit,browser:browser.version(),cpu:cpus()[0].model,budgetMs:representative?300:100,representative,seed:representative?2026112722:2026112702,rows:[],boards:[]};
 await page.exposeFunction('recordRow',(kind,row)=>{
  report[kind].push(row);writeFileSync(output,JSON.stringify(report)+'\n');
  if(kind==='boards')console.log(row.kind,row.size,row.pairScores);
 });
 async function measure(base,seed,fixtures,budgetMs,representative){
  const {Game,createTopology}=await import(base+'/current/engine.js');
  const {aiPosition,AI_BOARDS}=await import(base+'/current/ai-position.js');
  const players={};
  const send=(kind,row)=>postMessage({kind,row});
  let state=seed;
  function random(){state^=state<<13;state^=state>>>17;state^=state<<5;return state>>>0;}
  try{
   for(const side of ['old','current']){
    const {createV3AI}=await import(base+'/'+side+'/ai-v3.js');
    players[side]=await createV3AI({backend:'wasm'});
   }
   for(const [kind,size] of AI_BOARDS){
    if(representative&&size!==(kind==='sphere'?4:9))continue;
    const topology=createTopology(kind,size);
    const openingGame=new Game(topology,6.5),opening=[];
    for(let i=0;i<4;i++){
     const legal=Array.from(openingGame.board,(_,p)=>p).filter(p=>openingGame.analyze(p).ok);
     const move=legal[random()%legal.length];openingGame.play(move);opening.push(move);
    }
    const turnSeeds=Array.from({length:topology.vertices.length*6},random);
    const positions=fixtures.filter(p=>p.kind===kind&&p.size===size);
    for(const p of positions){
     const position={...p,moves:Int32Array.from(p.moves)};
     for(const key of ['old','current'])await players[key].chooseMove(position,{maxSimulations:16,seed});
     for(let i=0;i<4;i++){
      const row={kind,size,phase:p.phase,repeat:i},policies={};
      for(const side of i%2?['current','old']:['old','current']){
       const before=performance.now();
       const r=await players[side].chooseMove(position,{seed:seed+i,maxSimulations:64});
       row[side]={ms:performance.now()-before,move:r.move,visits:r.simulations,batches:r.batches};
       if(r.backend!=='v3-wasm'||(!r.provenLoss&&r.simulations!==64))throw Error('Incorrect player or visit count');
       policies[side]=r.policy;
      }
      if(row.old.move!==row.current.move||row.old.visits!==row.current.visits||policies.old.some((v,k)=>v!==policies.current[k]))throw Error('Fixed-budget parity');
      send('rows',row);
     }
    }
    const board={kind,size,games:[],pairScores:[]};
    for(const aColor of [1,2]){
     const game=new Game(topology,6.5);
     for(const move of opening)game.play(move);
     const work={old:{turns:0,visits:0,ms:0},current:{turns:0,visits:0,ms:0}};
     while(!game.ended&&game.moves<turnSeeds.length){
      const side=game.turn===aColor?'current':'old',start=performance.now();
      const r=await players[side].chooseMove(aiPosition(game),{seed:turnSeeds[game.moves],budgetMs,maxSimulations:256});
      const m=work[side];m.ms+=performance.now()-start;m.visits+=r.simulations;m.turns++;
      if(r.backend!=='v3-wasm'||!(r.move===null?game.pass():game.play(r.move)).ok)throw Error('Invalid match turn');
     }
     const winner=game.score().winner;
     board.games.push({pair:0,aColor,aScore:winner===0?.5:Number(winner===aColor),ended:game.ended,work,moves:game.history.slice(1).map(h=>h.lastMove??-1)});
    }
    board.pairScores.push(board.games.reduce((s,g)=>s+g.aScore,0)/2);send('boards',board);
   }
  }finally{for(const player of Object.values(players))await player.dispose();}
 }
 const fixtures=JSON.parse(readFileSync('dist/ai-benchmark-positions.json')).positions;
 const match=JSON.parse(readFileSync(new URL('width-match.json',import.meta.url)));
 for(const b of match.boards.filter(b=>b.kind==='plane')){
  const moves=b.games[0].moves;
  for(const [phase,fraction] of [['opening',.1],['middle',.5],['late',.85]])fixtures.push({kind:b.kind,size:b.size,komi:6.5,phase,moves:moves.slice(0,Math.floor(fraction*moves.length))});
 }
 await page.evaluate(({source,seed,fixtures,budgetMs,representative})=>new Promise((resolve,reject)=>{
  const url=URL.createObjectURL(new Blob(['onmessage=async({data})=>{try{await ('+source+')(...data);postMessage({done:true});}catch(e){postMessage({error:e.stack});}}'],{type:'text/javascript'}));
  const worker=new Worker(url,{type:'module'});URL.revokeObjectURL(url);
  let pending=Promise.resolve();
  worker.onerror=e=>reject(Error(e.message));
  worker.onmessage=({data})=>{
   if(data.error){worker.terminate();reject(Error(data.error));}
   else if(data.done){worker.terminate();pending.then(resolve,reject);}
   else pending=pending.then(()=>window.recordRow(data.kind,data.row));
  };
  worker.postMessage([location.origin,seed,fixtures,budgetMs,representative]);
 }),{source:measure.toString(),seed:report.seed,fixtures,budgetMs:report.budgetMs,representative});
 report.match=matchStatistics(report,{seed:2026112703});
 writeFileSync(output,JSON.stringify(report)+'\n');
}finally{await browser?.close();await new Promise(r=>server.close(r));}
