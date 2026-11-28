import assert from 'node:assert/strict';
import fs from 'node:fs';
import {join} from 'node:path';
import {randomUUID} from 'node:crypto';
import {gzipSync,gunzipSync} from 'node:zlib';
import {matchStatistics} from '../../../../../tools/ai-gnn/match-statistics.mjs';
import {plan,exec,pool,apply,boardSpec,seedFor,saveBytes} from './common.mjs';
const opening=g=>JSON.stringify(g.moves.slice(0,4));
export async function measure({model,opponent,root,boardName,stage,pairs,excluded}){
  const {kind,size,newGame}=boardSpec(boardName),visits=plan.student;
  const dir=join(root,'matches',stage),count=plan.pairsPerChunk,parts=[];
  assert.equal(pairs%count,0);
  fs.mkdirSync(dir,{recursive:true});
  await pool(Array.from({length:pairs/count},(_,i)=>i),async i=>{
    const seed=seedFor('gate',plan.gateSeed,boardName,stage,i);
    const path=join(dir,i+'.json.gz');
    if(!fs.existsSync(path)){
      const tmp=path+'.'+randomUUID()+'.partial';
      try{
        await exec(process.execPath,['tools/ai-gnn/match.mjs','--player','offline','--board',boardName,
          '--a',model.model,'--b',opponent.model,'--a-fpu','1','--b-fpu','1','--onnx-threads','1',
          '--simulations',String(visits),'--pairs',String(count),'--seed',String(seed),'--output',tmp]);
        saveBytes(path,gzipSync(fs.readFileSync(tmp)));
      }finally{if(fs.existsSync(tmp))fs.unlinkSync(tmp);}
    }
    const r=JSON.parse(gunzipSync(fs.readFileSync(path)));
    assert.equal(r.seed,seed);assert.equal(r.komi,plan.komi);assert.equal(r.openingMoves,4);
    assert.equal(r.pairsPerBoard,count);assert.equal(r.playerMode,'offline');assert.equal(r.onnxThreads,1);
    for(const c of [r.aConfig,r.bConfig]){
      assert.equal(c.wasmSha256,plan.wasm);assert.equal(c.fpu,1);assert.equal(c.visits,visits);assert.equal(c.tactics,'safe');
    }
    const [b]=r.boards;assert.equal(r.boards.length,1);assert.equal(b.kind+b.size,boardName);
    assert.equal(b.aModel,model.hash);assert.equal(b.bModel,opponent.hash);
    assert.equal(b.games.length,count*2);assert.equal(b.pairScores.length,count);
    parts[i]=b;
  });
  const board={kind,size,games:[],pairScores:[]},openings=new Set();
  for(const b of parts)for(let i=0;i<count;i++){
    const pair=b.games.slice(i*2,i*2+2),key=opening(pair[0]);
    assert.equal(key,opening(pair[1]));assert.deepEqual(pair.map(g=>[g.pair,g.aColor]),[[i,1],[i,2]]);
    assert.ok(!excluded.has(key)&&!openings.has(key),'repeated assessment opening');openings.add(key);
    for(const g of pair){
      const replay=newGame();for(const move of g.moves)apply(replay,move);
      const score=replay.score();
      assert.equal(replay.ended,g.ended);assert.equal(g.aScore,g.ended?(score.winner===0?.5:Number(score.winner===g.aColor)):null);
      board.games.push({pair:board.pairScores.length,ended:g.ended,aScore:g.aScore});
    }
    board.pairScores.push(b.pairScores[i]);
  }
  return {stats:matchStatistics({boards:[board]},{seed:plan.bootstrapSeed}),openings:[...openings]};
}
