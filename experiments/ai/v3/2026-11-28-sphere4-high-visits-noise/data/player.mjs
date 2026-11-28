import assert from 'node:assert/strict';
import fs from 'node:fs';
import {createHash} from 'node:crypto';
import {join} from 'node:path';
import {aiPosition} from '../../../../../dist/ai-position.js';
import {adjacencyFor} from '../../../../../dist/ai-v3-inference.js';
import {createV3Search,runV3Search} from '../../../../../dist/ai-v3-search.js';
import {createTopologyNodeInference} from '../../../../../tools/ai-gnn/node-topology-inference.mjs';
import {createRandom,exploreRoot} from '../../../../../tools/ai-gnn/selfplay-policy.mjs';
import {topology} from '../../2026-11-28-sphere4-forced-moves/data/common.mjs';
export const plan=JSON.parse(fs.readFileSync(new URL('../plan.json',import.meta.url)));
export async function createPlayer(){
  const sha=bytes=>createHash('sha256').update(bytes).digest('hex');
  const bytes=fs.readFileSync('dist/ai-v3.wasm');
  assert.equal(sha(bytes),plan.wasm);assert.equal(sha(fs.readFileSync(join(plan.baseline,'model.onnx'))),plan.model);
  const inf=await createTopologyNodeInference(plan.baseline,{initialKind:'sphere',threads:1});
  assert.equal(inf.manifest.sha256,plan.model);
  const search=await createV3Search({load:async()=>bytes}),adj=adjacencyFor(topology);
  return {async choose(game,arm,seed,noiseSeed){
    search.start(aiPosition(game),{seed,fpu:1,rootNoise:arm.fraction>0});
    let injected=false;
    const r=await runV3Search(search,inf,adj,{maxSimulations:arm.visits,mode:'halving',
      onFirstEvaluation:arm.fraction?(evaluation,leaves)=>{
        assert.equal(leaves.count,1);assert.ok(!injected);
        exploreRoot(evaluation.policy.subarray(0,161),leaves.legal.subarray(0,161),createRandom(noiseSeed),
          {fraction:arm.fraction,concentration:plan.concentration});injected=true;
      }:undefined});
    if(!r.provenLoss)assert.equal(r.simulations,arm.visits);
    assert.ok(r.simulations>=1&&r.simulations<=arm.visits);
    return {move:r.move??-1,actual:r.simulations,certified:r.provenLoss,injected};
  },async dispose(){search.dispose();await inf.dispose();}};
}
