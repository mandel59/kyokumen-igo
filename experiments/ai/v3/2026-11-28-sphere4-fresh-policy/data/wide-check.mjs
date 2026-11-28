// Held-out diagnosis: allow PUCT to consider every legal root action at the same 256 visits.
import fs from 'node:fs';
import {join} from 'node:path';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {Game,createTopology} from '../../../../../dist/engine.js';
import {aiPosition} from '../../../../../dist/ai-position.js';
import {adjacencyFor} from '../../../../../dist/ai-v3-inference.js';
import {createV3Search} from '../../../../../dist/ai-v3-search.js';
import {runTrainingSearch} from '../../../../../tools/ai-gnn/training-search.mjs';
import {createTopologyNodeInference} from '../../../../../tools/ai-gnn/node-topology-inference.mjs';
const [data,dest]=process.argv.slice(2);
const read=p=>JSON.parse(fs.readFileSync(p));
const plan=JSON.parse(fs.readFileSync(new URL('../plan.json',import.meta.url)));
const bytes=fs.readFileSync('dist/ai-v3.wasm');
assert.equal(createHash('sha256').update(bytes).digest('hex'),plan.wasm);
const topology=createTopology('sphere',4),adj=adjacencyFor(topology);
const original=[0,1,2,3].flatMap(i=>read(join(data,'diagnostics-'+i+'.json')));
const heldOut=new Map(original.filter(r=>r.validation&&!r.certified).map(r=>[r.game+':'+r.ply,r]));
const search=await createV3Search({load:async()=>bytes});
const inference=await createTopologyNodeInference(plan.baseline,{initialKind:'sphere',threads:1});
const results=[];
try{
  assert.equal(inference.manifest.sha256,plan.model);
  for(const g of read(join(data,'games.json')).filter(g=>g.validation)){
    const selected=new Map(g.selected.map(s=>[s.ply,s]));
    const replay=new Game(topology,g.spec.komi);
    for(const [ply,move] of g.moves.entries()){
      const prev=heldOut.get(g.spec.gameId+':'+ply);
      if(prev){
        async function evaluate(mode,visits){
          search.start(aiPosition(replay),{seed:selected.get(ply).seed,rootNoise:false,fpu:1});
          return runTrainingSearch(search,inference,adj,{mode,visits});
        }
        const low=await evaluate('halving',plan.studentVisits);
        assert.equal(low.move??160,prev.shallowMove);
        const wide=await evaluate('puct',plan.teacherVisits);
        if(!wide.provenLoss)assert.equal(wide.simulations,plan.teacherVisits);
        const action=wide.move??160;
        results.push({game:prev.game,ply,phase:prev.phase,certified:wide.provenLoss,shallow:prev.shallowMove,
          deep:prev.deepMove,wide:action,shallowVisits:low.diagnostics.rawVisits[action],
          priorRank:1+low.prior.filter(v=>v>low.prior[action]).length});
      }
      assert.ok((move===-1?replay.pass():replay.play(move)).ok);
    }
  }
}finally{search.dispose();await inference.dispose();}
assert.equal(results.length,heldOut.size);
fs.writeFileSync(dest,JSON.stringify(results,null,2)+'\n',{flag:'wx'});
