import assert from 'node:assert/strict';
import fs from 'node:fs';
import {Game,createTopology} from '../../../../../dist/engine.js';
import {AI_BOARDS} from '../../../../../dist/ai-position.js';
import {read} from '../../2026-11-28-sphere4-expert-iteration/data/common.mjs';
export {read,saveBytes,digest,exec,pool,seedFor,storeResult,apply} from '../../2026-11-28-sphere4-expert-iteration/data/common.mjs';
export const plan=read(new URL('../plan.json',import.meta.url));
assert.deepEqual(plan.boards,AI_BOARDS.map(([k,n])=>k+n));
export function boardSpec(board){
 const [kind,size]=AI_BOARDS.find(([k,n])=>k+n===board);
 const matches=Object.entries(plan.groups).filter(([,g])=>g.boards.includes(board));
 assert.equal(matches.length,1);
 const [group,parent]=matches[0],topology=createTopology(kind,size);
 return {kind,size,group,parent,topology,newGame:()=>new Game(topology,plan.komi)};
}
export function opening(moves){return JSON.stringify(moves.slice(0,4));}
export function previousOpenings(board){
 const seen=new Set();if(board!=='sphere4')return seen;
 const root=plan.priorReplay;
 for(const file of ['r2/decision.json','r2/low-budget.json','r2/replication.json']){
  const r=read(root+'/'+file);for(const key of r.usedOpenings??r.openings)seen.add(key);
 }
 for(const wave of [1,2])for(const name of fs.readdirSync(root+'/r'+wave+'/games').filter(n=>n.endsWith('.json')))
  seen.add(opening(read(root+'/r'+wave+'/games/'+name).moves));
 return seen;
}
