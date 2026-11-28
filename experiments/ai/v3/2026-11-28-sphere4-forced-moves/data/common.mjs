import assert from 'node:assert/strict';
import fs from 'node:fs';
import {createHash,randomUUID} from 'node:crypto';
import {join} from 'node:path';
import {Game,createTopology} from '../../../../../dist/engine.js';
import {aiPosition} from '../../../../../dist/ai-position.js';
import {createV3Search,runV3Search} from '../../../../../dist/ai-v3-search.js';
import {sampleVisits} from '../../../../../tools/ai-gnn/selfplay-policy.mjs';
import {adjacencyFor} from '../../../../../dist/ai-v3-inference.js';
import {createTopologyNodeInference} from '../../../../../tools/ai-gnn/node-topology-inference.mjs';
export const read=path=>JSON.parse(fs.readFileSync(path));
export const plan=read(new URL('../plan.json',import.meta.url));
export const topology=createTopology('sphere',4);
export function storeResult(path,data){
  if(fs.existsSync(path)){assert.deepEqual(read(path),data);return;}
  const tmp=path+'.'+randomUUID()+'.tmp';
  try{
    fs.writeFileSync(tmp,JSON.stringify(data,null,2)+'\n',{flag:'wx'});
    try{fs.linkSync(tmp,path);}catch(e){if(e.code!=='EEXIST')throw e;assert.deepEqual(read(path),data);}
  }finally{if(fs.existsSync(tmp))fs.unlinkSync(tmp);}
}
export function apply(g,move){
  assert.ok((move===-1?g.pass():g.play(move)).ok,'Illegal move '+move);
}
export function restore(komi,moves){
  const g=new Game(topology,komi);
  for(const m of moves)apply(g,m);
  return g;
}
export function seedFor(...parts){
  return createHash('sha256').update(JSON.stringify(parts)).digest().readUInt32LE(0)||1;
}
export async function player(){
  const bytes=fs.readFileSync('dist/ai-v3.wasm');
  const sha=b=>createHash('sha256').update(b).digest('hex');
  assert.equal(sha(bytes),plan.wasm);
  assert.equal(sha(fs.readFileSync(join(plan.baseline,'model.onnx'))),plan.model);
  const inf=await createTopologyNodeInference(plan.baseline,{initialKind:'sphere',threads:1});
  assert.equal(inf.manifest.sha256,plan.model);
  const search=await createV3Search({load:async()=>bytes});
  const adjacency=adjacencyFor(topology);
  return {
    async move(g,seed,visits,mode='halving',sampling=null){
      search.start(aiPosition(g),{seed,fpu:1,rootNoise:false});
      const r=await runV3Search(search,inf,adjacency,{maxSimulations:visits,mode});
      if(!r.provenLoss)assert.equal(r.simulations,visits);
      let move=r.move??-1;
      if(sampling&&!r.provenLoss){
        const action=sampleVisits(r.policy,sampling.random,sampling.temperature);
        move=action===160?-1:action;
      }
      return {move,certified:r.provenLoss,visits:r.simulations};
    },
    async dispose(){search.dispose();await inf.dispose();}
  };
}
