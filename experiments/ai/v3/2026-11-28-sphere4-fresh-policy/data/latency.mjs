// Single-process, warm CPU timings on the same held-out positions for every setting.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import {join} from 'node:path';
import {createHash} from 'node:crypto';
import {Game,createTopology} from '../../../../../dist/engine.js';
import {aiPosition} from '../../../../../dist/ai-position.js';
import {createV3Search} from '../../../../../dist/ai-v3-search.js';
import {createOfflineAI} from '../../../../../tools/ai-gnn/offline-player.mjs';
import {createTopologyNodeInference} from '../../../../../tools/ai-gnn/node-topology-inference.mjs';
const [data,dest]=process.argv.slice(2);
const plan=JSON.parse(fs.readFileSync(new URL('../plan.json',import.meta.url)));
const games=JSON.parse(fs.readFileSync(join(data,'games.json'))).filter(g=>g.validation);
const positions=[];
for(const g of games){
  const selected=g.selected.filter((s,i,all)=>{
    const peers=all.filter(t=>t.phase===s.phase);
    return [Math.floor(peers.length/4),Math.floor(3*peers.length/4)].some(k=>peers[k]===s);
  });
  const replay=new Game(createTopology('sphere',4),g.spec.komi);
  for(const [ply,move] of g.moves.entries()){
    const s=selected.find(s=>s.ply===ply);
    if(s)positions.push({position:aiPosition(replay),seed:s.seed,game:g.spec.gameId,ply});
    assert.ok((move===-1?replay.pass():replay.play(move)).ok);
  }
}
const bytes=fs.readFileSync('dist/ai-v3.wasm');
assert.equal(createHash('sha256').update(bytes).digest('hex'),plan.wasm);
const arms=[{name:'current',fpu:1,visits:64},{name:'reduced-fpu',fpu:2,visits:64},{name:'double-budget',fpu:1,visits:128}];
const players=[],measurements=[];
try{
  for(const arm of arms){
    const ai=await createOfflineAI({fpu:arm.fpu,createSearch:()=>createV3Search({load:async()=>bytes}),
      createInference:async()=>{
        const inf=await createTopologyNodeInference(plan.baseline,{initialKind:'sphere',threads:1});
        assert.equal(inf.manifest.sha256,plan.model);return inf;
      }});
    players.push(ai);
  }
  const run=async (k,p)=>players[k].chooseMove(p.position,{seed:p.seed,maxSimulations:arms[k].visits});
  for(let k=0;k<3;k++)for(const p of positions.slice(0,4))await run(k,p);
  for(const [i,p] of positions.entries())for(let rep=0;rep<3;rep++){
    for(let j=0;j<3;j++){
      const k=(i+rep+j)%3;
      const start=performance.now(),result=await run(k,p);
      const ms=performance.now()-start;
      assert.equal(result.simulations,arms[k].visits);
      measurements.push({game:p.game,ply:p.ply,rep,arm:arms[k].name,ms});
    }
  }
}finally{for(const player of players)await player.dispose();}
const stats={};
for(const {name} of arms){
  const times=measurements.filter(m=>m.arm===name).map(m=>m.ms).sort((a,b)=>a-b);
  const q=p=>times[Math.ceil(p*times.length)-1];
  stats[name]={calls:times.length,p50:q(.5),p95:q(.95)};
}
fs.writeFileSync(dest,JSON.stringify({cpu:os.cpus()[0].model,node:process.version,threads:1,positions:positions.length,stats,measurements},null,2)+'\n',{flag:'wx'});
console.log(stats);
