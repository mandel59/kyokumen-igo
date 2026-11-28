import assert from 'node:assert/strict';
import fs from 'node:fs';
import {join} from 'node:path';
import {cpus} from 'node:os';
import {performance} from 'node:perf_hooks';
import {aiPosition} from '../../../../../dist/ai-position.js';
import {adjacencyFor} from '../../../../../dist/ai-v3-inference.js';
import {createV3Search,runV3Search} from '../../../../../dist/ai-v3-search.js';
import {createNodeInference} from '../../../../../tools/ai-gnn/node-inference.mjs';
import {plan,prior,boardSpec,specialist,read,apply,seedFor,storeResult} from './common.mjs';
const [out]=process.argv.slice(2),file=join(out,'latency.json');
const median=xs=>{const a=[...xs].sort((x,y)=>x-y),i=Math.floor(a.length/2);return a.length%2?a[i]:(a[i-1]+a[i])/2;};
if(!fs.existsSync(file)){
 const samples=[],w=fs.readFileSync('dist/ai-v3.wasm');
 for(const b of plan.boards){
  const {kind,size,topology,newGame}=boardSpec(b),adj=adjacencyFor(topology);
  const players=[],search=await createV3Search({load:async()=>w});
  try{
   for(const directory of [specialist(b).model,join(out,'student')])players.push(await createNodeInference(directory,{kind,size,threads:1}));
   async function turn(player,pos,seed){
    const start=performance.now();search.start(pos,{seed,fpu:1,rootNoise:false});
    const r=await runV3Search(search,player,adj,{maxSimulations:plan.visits});
    return {ms:performance.now()-start,visits:r.simulations};
   }
   for(const p of players)await turn(p,aiPosition(newGame()),1);
   for(let k=0;k<8;k++){
    const game=newGame(),record=read(join(prior,b,'games',(5*k+4)+'.json'));
    const ply=Math.max(4,Math.floor(record.moves.length*(.2+.2*(k%3))));
    for(const m of record.moves.slice(0,ply))apply(game,m);
    const seed=seedFor('latency',plan.seed,b,k),pos=aiPosition(game);
    for(let rep=0;rep<4;rep++){
     const row={board:b,k,ply,rep};
     for(const i of ((k+rep)%2?[1,0]:[0,1]))row[i?'student':'specialist']=await turn(players[i],pos,seed);
     samples.push(row);
    }
   }
  }finally{search.dispose();for(const p of players)await p.dispose();}
 }
 const full=samples.filter(r=>r.student.visits===plan.visits&&r.specialist.visits===plan.visits);
 assert.ok(plan.boards.every(b=>full.some(r=>r.board===b)));
 storeResult(file,{cpu:cpus()[0].model,backend:'native ONNX CPU, single thread, warmed',totalPairs:samples.length,
  fullPairs:full.length,specialistMedianMs:median(full.map(r=>r.specialist.ms)),studentMedianMs:median(full.map(r=>r.student.ms)),samples});
}
