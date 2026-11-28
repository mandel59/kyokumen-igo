// Reconstruct every teacher position using the actual WASM feature encoder.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {join} from 'node:path';
import {gunzipSync} from 'node:zlib';
import {aiPosition} from '../../../../../dist/ai-position.js';
import {createV3Search} from '../../../../../dist/ai-v3-search.js';
import {assertSameFeatures,finalOwners} from '../../../../../tools/ai-gnn/selfplay-records.mjs';
import {finalize} from './split.mjs';
import {read,boardSpec,apply,plan,digest,seedFor,storeResult} from './common.mjs';

const [out,board]=process.argv.slice(2),root=join(out,board);
const {newGame,parent,kind,size}=boardSpec(board);
const wasm=fs.readFileSync('dist/ai-v3.wasm');assert.equal(digest(wasm),plan.wasm);
const search=await createV3Search({load:async()=>wasm});
const split=finalize(out,board),summary={games:0,trainPositions:0,validationPositions:0};
try{
  for(let i=0;i<plan.games;i++){
    const path=join(root,'games',String(i)),g=read(path+'.json'),packed=fs.readFileSync(path+'.jsonl.gz');
    assert.equal(digest(packed),g.dataHash);assert.equal(g.teacher,parent.model);assert.equal(g.board,board);
    const rows=gunzipSync(packed).toString().trimEnd().split('\n').map(line=>JSON.parse(line));
    assert.equal(rows.length,g.rows);
    const game=newGame(),byPly=new Map(rows.map(row=>[row.ply,row]));assert.equal(byPly.size,g.rows);
    for(const [ply,move] of g.moves.entries()){
      const row=byPly.get(ply);
      if(row){
        assert.equal(row.kind,kind);assert.equal(row.size,size);assert.equal(row.moveModel,parent.model);assert.equal(row.gameId,g.id);assert.equal(row.originGameId,g.id);
        assert.equal(row.positionId,g.id+':'+ply);assert.equal(row.toPlay,game.turn);
        assert.equal(row.action,move===-1?160:move);assert.equal(row.targetVisits,plan.expert);
        assert.ok(ply>=4&&(ply+i)%plan.stride===0);assert.ok(row.legal[row.action]&&row.legal[row.expertAction]);
        assert.equal(row.searchSeed,seedFor('turn',plan.collectSeed,board,i,ply));
        assert.ok(row.teacherValue.perspective==='side-to-move'&&row.teacherValue.winrate>=0&&row.teacherValue.winrate<=1);
        search.start(aiPosition(game),{seed:row.searchSeed,fpu:1,rootNoise:false});
        const leaves=search.collect(8,plan.expert);
        assert.equal(leaves.count,1);assertSameFeatures(row,leaves,game.board.length);
        for(const prob of [row.policy,row.validationPolicy]){
          assert.equal(prob.length,161);assert.ok(prob.every((v,j)=>Number.isFinite(v)&&v>=0&&(row.legal[j]||v===0)));
          assert.ok(Math.abs(prob.reduce((a,b)=>a+b,0)-1)<1e-5);
        }
      }
      apply(game,move);
    }
    assert.ok(game.ended&&rows.every(row=>row.ply<game.moves));
    const score=game.score(),owners=finalOwners(game);
    assert.equal(score.winner,g.winner);assert.equal(score.black-score.white,g.margin);
    for(const row of rows){
      assert.equal(row.wdl,score.winner===0?1:score.winner===row.toPlay?0:2);
      assert.equal(row.score,g.margin*(row.toPlay===1?1:-1));
      assert.deepEqual(row.ownership,owners.map(owner=>owner===0?1:owner===row.toPlay?0:2));
    }
    const group=i%5===4?'validation':'train';assert.ok(split[group+'Games'].includes(g.id));
    summary[group+'Positions']+=rows.length;summary.games++;
  }
}finally{search.dispose();}
storeResult(join(root,'data-audit.json'),summary);console.log(board,summary);
