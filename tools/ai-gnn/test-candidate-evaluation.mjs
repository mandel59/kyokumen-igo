import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import fs from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';

const archive='experiments/ai/v3/2026-11-28-plane-promotion';
const fixture=join(archive,'data/matches');
const config=JSON.parse(fs.readFileSync(join(archive,'plan.json')));
const scratch=fs.mkdtempSync(join(tmpdir(),'kyokugo-evaluation-'));
function run(name, overrides={}, corrupt=false) {
  const out=join(scratch,name);fs.mkdirSync(out);
  const plan={...config,independent:{...config.independent,interimPairs:4,pairsPerBoard:8,minInterim:0},...overrides};
  const file=join(out,'plan.json');fs.writeFileSync(file,JSON.stringify(plan));
  for (const b of plan.boards) for(const offset of [0,4]) {
    const chunk=b+'-'+offset+'.json',data=JSON.parse(fs.readFileSync(join(fixture,chunk)));
    if(corrupt&&b===plan.boards[0]&&offset===0)data.boards[0].games[0].aScore=2;
    fs.writeFileSync(join(out,chunk),JSON.stringify(data));
  }
  const invoke=()=>execFileSync(process.execPath,['tools/ai-gnn/evaluate-candidate.mjs',file,out,'2'],{stdio:'pipe'});
  if(corrupt) {assert.throws(invoke);assert.ok(!fs.existsSync(join(out,'summary.json')));return;}
  invoke();invoke();
  return JSON.parse(fs.readFileSync(join(out,'summary.json')));
}
try {
  const final=run('full');
  assert.equal(final.independent.games,48);
  assert.equal(final.interim.games,24);
  assert.equal(final.pilot.games,48);
  assert.equal(final.decision,'hold');
  const rejected=run('screen',{screen:{...config.screen,minOverall:1}});
  assert.equal(rejected.decision,'stop-at-screen');assert.equal(rejected.interim,undefined);
  run('corrupt',{},true);
  console.log('Verified screen, disjoint full-stage aggregation, cache reuse, and tampered-game rejection.');
} finally { fs.rmSync(scratch,{recursive:true}); }
