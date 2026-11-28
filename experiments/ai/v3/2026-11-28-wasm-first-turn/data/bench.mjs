// Run at the repo root: node bench.mjs edge|firefox fresh-output.json
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {readFileSync,writeFileSync,existsSync} from 'node:fs';
import {createServer} from 'node:http';
import {createRequire} from 'node:module';
import {cpus} from 'node:os';
import {extname,resolve,sep} from 'node:path';

const [engine,output]=process.argv.slice(2);
assert.ok(['edge','firefox'].includes(engine)&&output&&!existsSync(output));
const plan=JSON.parse(readFileSync(new URL('../plan.json',import.meta.url)));
const {chromium,_bidiFirefox}=createRequire(resolve('tools/ai-gnn/package.json'))('playwright-core');
const games=JSON.parse(readFileSync('experiments/ai/v3/2026-11-27-search-budgets/data/deep-standard.json'));
const roots=Object.fromEntries(['torus','plane'].map(kind=>{
 const gamesForBoard=games.boards.find(b=>b.kind===kind&&b.size===9).games;
 return [kind,[0,2].map(i=>gamesForBoard[i].moves.slice(0,Math.floor(gamesForBoard[i].moves.length/2)))];
}));
const old=new Map();
for(const name of ['ai-worker.js','ai-v3-routing.js','ai-v3-fixed-board.js','ai-v3-inference.js','ai-v3.js'])
 old.set(name,execFileSync('git',['show',plan.base+':dist/'+name]));
const dist=resolve('dist');
const server=createServer((req,res)=>{
 const route=new URL(req.url,'http://localhost').pathname;
 if(route==='/') return res.end('<title>First v3 turn timing</title>');
 const match=route.match(/^\/(lazy|board-hint)\/(.+)$/);
 if(!match)return res.writeHead(404).end();
 const [,variant,name]=match;
 if(name==='bootstrap.js'){
  res.setHeader('Content-Type','text/javascript');
  return res.end("import './instrument.js';import './ai-worker.js';");
 }
 if(name==='instrument.js'){
  res.setHeader('Content-Type','text/javascript');
  res.end(`Math.random=()=>17/4294967296;
const originalFetch=self.fetch.bind(self);
self.fetch=(url,...args)=>{
 const path=new URL(url,location.href).pathname;
 if(path.endsWith('.onnx')) self.postMessage({type:'fetch',path});
 return originalFetch(url,...args);
};`);
  return;
 }
 const file=resolve(dist,name);
 if(!file.startsWith(dist+sep)||!existsSync(file))return res.writeHead(404).end();
 res.setHeader('Content-Type',({'.js':'text/javascript','.wasm':'application/wasm','.json':'application/json'})[extname(file)]??'application/octet-stream');
 res.end(variant==='lazy'&&old.has(name)?old.get(name):readFileSync(file));
});
await new Promise(r=>server.listen(0,'127.0.0.1',r));
let browser;
try {
 browser=engine==='edge'?await chromium.launch({channel:'msedge',headless:true}):
  await _bidiFirefox.launch({headless:true,executablePath:process.env.FIREFOX_RELEASE_PATH??'C:/Program Files/Mozilla Firefox/firefox.exe'});
 const page=await browser.newPage();
 await page.goto('http://127.0.0.1:'+server.address().port);
 const rows=[];
 for(let rep=0;rep<8;rep++){
  for(let c=0;c<plan.cases.length;c++){
   const scenario=plan.cases[(c+rep)%plan.cases.length];
   // Balance order for each scenario, even as scenarios rotate.
   const pair=(Math.floor(rep/2)+rep)%2===0?plan.variants:[...plan.variants].reverse();
   for(const variant of pair){
    const kind=scenario==='torus9-idle'?'torus':'plane';
    const input={variant,scenario,kind,moves:roots[kind][rep%2]};
    const row=await page.evaluate(async({variant,scenario,kind,moves})=>{
     const start=performance.now(),switchBoard=scenario.startsWith('switch-'),hint=variant==='board-hint';
     const board=switchBoard?'torus9':kind+'9';
     const worker=new Worker('/'+variant+'/bootstrap.js?ai=v3&backend=wasm'+(hint?'&board='+board:''),{type:'module'});
     const loads=[];let firstAt,readyAt,resolveReady,pending,rejectWait;
     const failure=new Promise((_,reject)=>{rejectWait=reject;});
     const timer=setTimeout(()=>rejectWait(Error('Worker timeout '+[scenario,variant,readyAt,firstAt,loads.length].join(' '))),30000);
     const ready=new Promise(resolve=>{resolveReady=resolve;});
     worker.onmessage=({data})=>{
      if(data.type==='fetch'){loads.push({path:data.path.split('/').slice(2).join('/'),ms:performance.now()-start});return;}
      if(data.type==='info'){
       if(data.backend!=='v3-wasm'){rejectWait(Error('backend '+JSON.stringify(data)));return;}
       readyAt=performance.now()-start;resolveReady();return;
      }
      if(data.error){rejectWait(Error(data.error));return;}
      if(pending)pending(data);
     };
     worker.onerror=e=>rejectWait(Error(e.message));
     async function turn(id,boardKind=kind,history=moves){
      const wall=performance.now();
      if(id===1)firstAt=wall-start;
      const answer=new Promise(resolve=>{pending=resolve;});
      worker.postMessage({id,position:{kind:boardKind,size:9,komi:6.5,moves:Int32Array.from(history)},searchPrefs:{
       visits:scenario.endsWith('deadline')?0:64,time:scenario.endsWith('deadline')?100:0,depth:4}});
      const r=await Promise.race([answer,failure]);
      if(r.backend!=='v3-wasm'||r.simulations<1||(!scenario.endsWith('deadline')&&r.simulations!==64))throw Error('unexpected result');
      return {ms:performance.now()-wall,move:r.move,visits:r.simulations,stop:r.searchStats.stopReason};
     }
     try{
      if(scenario!=='plane9-immediate'){
       await Promise.race([ready,failure]);
       if(switchBoard){
        await turn(0,'torus',[]);
        if(hint)worker.postMessage({type:'prepare',board:'plane9'});
       }
       await Promise.race([new Promise(r=>setTimeout(r,300)),failure]);
      }
      const first=await turn(1),launchToFirst=performance.now()-start,second=await turn(2);
      return {readyMs:readyAt,firstAt,launchToFirst,first,second,loads};
     }finally{clearTimeout(timer);worker.terminate();}
    },input);
    rows.push({rep,scenario,variant,...row});
   }
  }
  console.log(engine+' pair '+(rep+1));
 }
 writeFileSync(output,JSON.stringify({engine,browser:browser.version(),cpu:cpus()[0].model,rows})+'\n',{flag:'wx'});
}finally{await browser?.close();await new Promise(r=>server.close(r));}
