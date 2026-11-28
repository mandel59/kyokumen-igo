import assert from 'node:assert/strict';
import fs from 'node:fs';
import {join} from 'node:path';
import {measure,opening} from './assessment.mjs';
import {read,plan,incumbent,checkModel,digest,storeResult} from './common.mjs';

const [out,roundArg]=process.argv.slice(2),round=Number(roundArg),root=join(out,'r'+round);
assert.ok(Number.isInteger(round)&&round>=1&&round<=plan.rounds);
const parent=incumbent(out,round),arms=['policy','joint'],models={},kl={};
checkModel(parent);
const excluded=new Set(round>1?read(join(out,'r'+(round-1),'decision.json')).usedOpenings:[]);
for(let w=1;w<=round;w++)for(let i=0;i<plan.games;i++){
  const key=opening(read(join(out,'r'+w,'games',i+'.json')));
  assert.ok(!excluded.has(key),'collection/assessment overlap');excluded.add(key);
}
for(const arm of arms){
  const model=join(root,arm),m=read(join(model,'manifest.json'));
  models[arm]={model,weights:join(model,'weights.pt'),hash:m.sha256};
  checkModel(models[arm]);assert.equal(digest(fs.readFileSync(models[arm].weights)),m.weightsSha256);
  assert.equal(m.baseModel,parent.hash);assert.notEqual(m.sha256,parent.hash);
  kl[arm]=m.selectionMetrics.policyKL;assert.ok(Number.isFinite(kl[arm]));
}

function assess(arm,opponent,stage,start,end){
  return measure({model:models[arm],opponent,root,arm,stage,start,end,round,excluded,visits:plan.student,gateSeed:plan.gateSeed});
}
const usedOpenings=round>1?[...read(join(out,'r'+(round-1),'decision.json')).usedOpenings]:[];
function remember(openings){for(const key of openings){assert.ok(!excluded.has(key));excluded.add(key);usedOpenings.push(key);}}
const screen={};let screenOpenings;
for(const arm of arms){
  const r=await assess(arm,parent,'screen',0,plan.screenChunks);
  if(screenOpenings)assert.deepEqual(screenOpenings,r.openings);else screenOpenings=r.openings;
  screen[arm]=r.stats;
}
remember(screenOpenings);
const selected=[...arms].sort((a,b)=>screen[b].score-screen[a].score||kl[a]-kl[b]||arms.indexOf(a)-arms.indexOf(b))[0];
async function confirm(opponent,stage){
  const first=await assess(selected,opponent,stage,0,plan.interimChunks);
  const stopped=first.stats.scoreRate<plan.minInterim;
  const result=stopped?first:await assess(selected,opponent,stage,0,plan.confirmChunks);
  remember(result.openings);
  return {interim:first.stats,independent:result.stats,futility:stopped,
    passed:!stopped&&result.stats.capped===0&&result.stats.pairedBootstrap.interval95[0]>.5};
}
const test=await confirm(parent,'confirm'),promoted=test.passed;
let headToOriginal=null;
if(promoted&&parent.hash!==plan.baseModel)headToOriginal=await confirm(incumbent(out,1),'original');
const decision={round,comparedTo:parent,screen,validationPolicyKL:kl,selected,...test,promoted,
  champion:promoted?models[selected]:parent,headToOriginal,usedOpenings};
storeResult(join(root,'decision.json'),decision);
console.log('round',round,'selected',selected,'independent W/L',test.independent.wins,test.independent.losses,'promoted',promoted);
