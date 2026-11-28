// Label a bounded set of positions from complete, training-only native self-play games.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {createHash,randomUUID} from 'node:crypto';
import {join} from 'node:path';
import {gzipSync} from 'node:zlib';
import {Game,createTopology} from '../../dist/engine.js';
import {createV3Search} from '../../dist/ai-v3-search.js';
import {aiPosition} from '../../dist/ai-position.js';
import {assertSameFeatures,finalOwners} from './selfplay-records.mjs';
import {createKataGoAnalysis,analysisPolicy,analysisPosition} from './katago-analysis.mjs';

const [planFile,prefix,output]=process.argv.slice(2);
assert.ok(output && !fs.existsSync(output),'Choose a fresh output directory');
const read=file=>JSON.parse(fs.readFileSync(file));
const digest=bytes=>createHash('sha256').update(bytes).digest('hex');
const plan=read(planFile), provenance=read(plan.provenance);
assert.equal(digest(fs.readFileSync(provenance.model.path)),plan.teacherHash);
assert.equal(digest(fs.readFileSync(provenance.engine.path)),provenance.engine.sha256);
assert.equal(digest(fs.readFileSync(join(plan.baseline,'model.onnx'))),plan.modelHash);
const bytes=fs.readFileSync('dist/ai-v3.wasm'), wasm=digest(bytes);
const engine=createKataGoAnalysis({exe:provenance.engine.path,model:provenance.model.path,config:plan.teacherConfig,
  overrides:['forDeterministicTesting=true','reportAnalysisWinratesAs=SIDETOMOVE']});
async function label(board,seed) {
  const report=read(prefix+board+'.json');
  assert.equal(report.seed,seed);assert.equal(report.model,plan.modelHash);
  assert.equal(report.searchHash,wasm);assert.equal(report.requestedVisits,plan.studentVisits);
  assert.equal(report.capped,0);assert.equal(report.completedGames,plan.gamesPerBoard);
  const groups=Map.groupBy(fs.readFileSync(prefix+board+'.jsonl','utf8').trim().split('\n').map(line=>JSON.parse(line)),r=>r.gameId);
  assert.equal(groups.size,plan.gamesPerBoard);
  const search=await createV3Search({load:async()=>bytes});
  const games=[],rows=[];
  try {
    const size=report.boards[0].size;
    for(let idx=0;idx<plan.gamesPerBoard;idx++) {
      const id='selfplay-'+plan.modelHash.slice(0,12)+'-'+seed+'-'+board+'-'+idx;
      const samples=groups.get(id);assert.ok(samples);
      const candidates=samples.filter(r=>r.ply>=4 && r.policyEligible && ['normal','tactics-pruned'].includes(r.decisionReason));
      const count=Math.min(plan.rootsPerGame,candidates.length);assert.ok(count>0);
      const selected=new Set(Array.from({length:count},(_,i)=>candidates[Math.floor((i+0.5)*candidates.length/count)].ply));
      const g=new Game(createTopology('plane',size),Math.round(-samples[0].global[0]*size*size*2)/2);
      const moves=[],labels=[];
      for(const r of samples) {
        assert.equal(r.ply,moves.length);assert.equal(r.kind+r.size,board);
        assert.equal(r.generatorModelHash,plan.modelHash);assert.equal(r.searchHash,wasm);
        if(selected.has(r.ply)) {
          search.start(aiPosition(g),{seed:r.searchSeed,fpu:1});
          assertSameFeatures(r,search.collect(1),size*size);
          const answer=await engine.query(analysisPosition(g),{maxVisits:plan.teacherVisits,analysisPVLen:1});
          assert.equal(answer.rootInfo.visits,plan.teacherVisits);
          assert.equal(answer.rootInfo.currentPlayer,g.turn===1?'B':'W');
          const winrate=answer.rootInfo.winrate;
          assert.ok(Number.isFinite(winrate) && winrate>=0 && winrate<=1);
          const policy=Array.from(analysisPolicy(answer,g));
          labels.push({schemaVersion:1,kind:'plane',size,gameId:id,originGameId:id,positionId:r.positionId,ply:r.ply,toPlay:g.turn,
            x:r.x,global:r.global,legal:r.legal,policy,validationPolicy:policy,wdl:r.wdl,score:r.score,ownership:r.ownership,
            action:r.action,playedAction:r.playedAction,source:'selfplay',decisionReason:r.decisionReason,policyEligible:true,
            replayGeneration:1,teacherModel:plan.teacherHash,generatorModelHash:plan.modelHash,searchHash:wasm,
            teacherValue:{perspective:'side-to-move',winrate},
            policyOrigin:'katago-edge-visits',targetSearch:{engine:'katago',requestedVisits:plan.teacherVisits,completedVisits:answer.rootInfo.visits}});
        }
        const move=r.action===160?-1:r.action;
        assert.ok((move===-1?g.pass():g.play(move)).ok);moves.push(move);
      }
      assert.ok(g.ended);
      const score=g.score(), owners=finalOwners(g);
      for(const r of labels) {
        assert.equal(r.wdl,score.winner===0?1:score.winner===r.toPlay?0:2);
        assert.equal(r.score,(score.black-score.white)*(r.toPlay===1?1:-1));
        assert.deepEqual(r.ownership,owners.map(s=>s===0?1:s===r.toPlay?0:2));
      }
      games.push({id,board,komi:g.komi,moves,selected:[...selected],partition:plan.validationIndices.includes(idx)?'validation':'train'});
      rows.push(...labels);
    }
    return {games,rows};
  } finally {search.dispose();}
}
try {
  const results=await Promise.allSettled(Object.entries(plan.seeds).map(([board,seed])=>label(board,seed)));
  for(const r of results)if(r.status==='rejected')throw r.reason;
  const games=results.flatMap(r=>r.value.games),rows=results.flatMap(r=>r.value.rows);
  const temp=output+'.'+randomUUID()+'.tmp';
  fs.mkdirSync(temp,{recursive:true});
  fs.writeFileSync(join(temp,'targets.jsonl.gz'),gzipSync(rows.map(r=>JSON.stringify(r)).join('\n')+'\n'));
  fs.writeFileSync(join(temp,'games.json'),JSON.stringify({planSha256:digest(fs.readFileSync(planFile)),
    configSha256:digest(fs.readFileSync(plan.teacherConfig)),teacher:plan.teacherHash,wasm,games},null,2)+'\n');
  fs.renameSync(temp,output);
  console.log(games.length,'completed games,',rows.length,'teacher positions');
} finally {await engine.dispose();}
