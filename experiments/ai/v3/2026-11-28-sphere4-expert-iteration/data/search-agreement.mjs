// Post-decision diagnostic. Compare the actual 64-visit moves at held-out teacher roots.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {join} from 'node:path';
import {gunzipSync} from 'node:zlib';
import {aiPosition} from '../../../../../dist/ai-position.js';
import {adjacencyFor} from '../../../../../dist/ai-v3-inference.js';
import {createV3Search,runV3Search} from '../../../../../dist/ai-v3-search.js';
import {createTopologyNodeInference} from '../../../../../tools/ai-gnn/node-topology-inference.mjs';
import {read,plan,restore,apply,topology,storeResult,checkModel,digest} from './common.mjs';

const [out,roundArg]=process.argv.slice(2),round=Number(roundArg),root=join(out,'r'+round);
const decision=read(join(root,'decision.json')),model=join(root,decision.selected),parent=decision.comparedTo;
checkModel(parent);checkModel({model,hash:read(join(model,'manifest.json')).sha256});
const baseline=await createTopologyNodeInference(parent.model,{initialKind:'sphere',threads:1});
const candidate=await createTopologyNodeInference(model,{initialKind:'sphere',threads:1});
const wasm=fs.readFileSync('dist/ai-v3.wasm');assert.equal(digest(wasm),plan.wasm);
const search=await createV3Search({load:async()=>wasm}),adj=adjacencyFor(topology);
const batch=()=>({roots:0,parentMatches:0,candidateMatches:0,changed:0,towardExpert:0,awayFromExpert:0});
const counts=batch(),byGame=[];
try{
  for(let w=1;w<=round;w++)for(let i=4;i<plan.games;i+=5){
    const path=join(out,'r'+w,'games',String(i)),saved=read(path+'.json'),game=restore(plan.komi,[]);
    const rows=gunzipSync(fs.readFileSync(path+'.jsonl.gz')).toString().trimEnd().split('\n').map(line=>JSON.parse(line));
    const byPly=new Map(rows.map(row=>[row.ply,row])),stats=batch();
    for(const [ply,move] of saved.moves.entries()){
      const row=byPly.get(ply);
      if(row){
        const choices=[];
        for(const player of [baseline,candidate]){
          search.start(aiPosition(game),{seed:row.searchSeed,fpu:1,rootNoise:false});
          const r=await runV3Search(search,player,adj,{maxSimulations:plan.student});
          const action=r.move??160;assert.ok(row.legal[action]);choices.push(action);
        }
        const a=choices[0]===row.expertAction,b=choices[1]===row.expertAction;
        stats.roots++;stats.parentMatches+=a;stats.candidateMatches+=b;
        stats.changed+=choices[0]!==choices[1];stats.towardExpert+=!a&&b;stats.awayFromExpert+=a&&!b;
      }
      apply(game,move);
    }
    for(const k of Object.keys(counts))counts[k]+=stats[k];byGame.push({game:saved.id,...stats});
  }
}finally{search.dispose();await candidate.dispose();await baseline.dispose();}
storeResult(join(root,'search-agreement.json'),{selected:decision.selected,counts,byGame});
console.log('round',round,counts);
