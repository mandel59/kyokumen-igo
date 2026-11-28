import assert from 'node:assert/strict';
import {join} from 'node:path';
import {plan,qualified,read,storeResult} from './common.mjs';

const [out]=process.argv.slice(2),primary=read(join(out,'summary.json')),partial=read(join(out,'partial.json'));
const meta=read(join(out,'student','manifest.json'));
assert.equal(meta.sha256,primary.model);
const mode=primary.passed?'unified':partial.tested&&partial.passed?'partial':'specialists';
const boards={};
for(const board of plan.boards){
 const useStudent=mode==='unified'||(mode==='partial'&&partial.routes[board]===meta.sha256);
 boards[board]=useStudent?{hash:meta.sha256,weights:join(out,'student','weights.pt').replaceAll('\\','/'),
  evidence:mode==='unified'?'summary.json':'partial.json'}:qualified[board];
 if(!useStudent)boards[board]={...boards[board],evidence:plan.previous+'/data/results/'+boards[board].evidence};
}
const uniqueModels=new Set(Object.values(boards).map(x=>x.hash)).size;
assert.equal(uniqueModels,mode==='unified'?1:mode==='partial'?partial.uniqueModels:5);
storeResult(join(out,'qualified.json'),{mode,visits:plan.visits,uniqueModels,boards});
const latency=read(join(out,'latency.json')),pack=read(join(out,'pack-stats.json')),proof=read(join(out,'pack-verification.json'));
assert.equal(Object.keys(proof.verified).length,plan.boards.length);
for(const b of plan.boards)assert.equal(proof.verified[b],qualified[b].hash);
storeResult(join(out,'report.json'),{model:meta.sha256,trainPositions:meta.trainPositions,validationPositions:meta.validationPositions,
 primary,partial,qualified:{mode,uniqueModels},latency:{cpu:latency.cpu,pairs:latency.fullPairs,
 specialistMedianMs:latency.specialistMedianMs,studentMedianMs:latency.studentMedianMs},losslessPack:pack});
console.log(mode,uniqueModels,'sets of weights');
