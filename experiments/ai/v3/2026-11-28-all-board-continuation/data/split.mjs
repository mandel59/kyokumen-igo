import assert from 'node:assert/strict';
import fs from 'node:fs';
import {join} from 'node:path';
import {plan,read,opening,previousOpenings,digest,storeResult} from './common.mjs';
export function finalize(out,board){
  const split={trainGames:[],validationGames:[]},seen=previousOpenings(board);
  for(let i=0;i<plan.games;i++){
    const path=join(out,board,'games',String(i)),g=read(path+'.json');
    assert.equal(g.dataHash,digest(fs.readFileSync(path+'.jsonl.gz')));
    const key=opening(g.moves);assert.ok(!seen.has(key),'duplicate opening '+board);seen.add(key);
    split[i%5===4?'validationGames':'trainGames'].push(g.id);
  }
  storeResult(join(out,board,'split.json'),split);
  return split;
}
