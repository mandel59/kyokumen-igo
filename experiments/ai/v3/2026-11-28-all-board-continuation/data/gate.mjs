import assert from 'node:assert/strict';
import fs from 'node:fs';
import {join} from 'node:path';
import {boardSpec,digest,opening,plan,previousOpenings,read,storeResult} from './common.mjs';
import {measure} from './assessment.mjs';

const [out,stage,boardFilter]=process.argv.slice(2);
if(boardFilter!==undefined)assert.ok(plan.boards.includes(boardFilter));
assert.ok(['screen','confirm'].includes(stage));

function signTest(scores){
  const wins=scores.filter(x=>x===1).length,losses=scores.filter(x=>x===0).length;
  const n=wins+losses;
  let term=2**(-n),p=0;
  for(let k=0;k<=n;k++){
    if(k>=wins)p+=term;
    term*= (n-k)/(k+1);
  }
  return {pairWins:wins,pairLosses:losses,oneSidedP:Math.min(1,p)};
}
for(const boardName of boardFilter?[boardFilter]:plan.boards){
  const root=join(out,boardName),{group,parent}=boardSpec(boardName);
  const directory=join(out,'models',group,'candidate'),m=read(join(directory,'manifest.json'));
  assert.equal(m.baseModel,parent.model);assert.equal(m.sha256,digest(fs.readFileSync(join(directory,'model.onnx'))));
  const model={model:directory,hash:m.sha256},opponent={model:plan.public,hash:parent.model};
  const excluded=previousOpenings(boardName);
  for(let i=0;i<plan.games;i++)excluded.add(opening(read(join(root,'games',i+'.json')).moves));
  let pairs=plan.screenPairs;
  if(stage==='confirm'){
    const pilot=read(join(root,'screen.json'));assert.equal(pilot.model,model.hash);assert.equal(pilot.opponent,opponent.hash);
    if(!pilot.advance)continue;
    for(const o of pilot.openings)excluded.add(o);
    pairs=plan.confirmPairs;
  }
  const {stats,openings}=await measure({model,opponent,root,boardName,stage,pairs,excluded});
  const result={board:boardName,stage,visits:plan.student,model:model.hash,opponent:opponent.hash,stats,openings};
  if(stage==='screen')result.advance=stats.capped===0&&stats.scoreRate>.5;
  else{
    Object.assign(result,signTest(stats.boards[0].pairScores));
    result.passed=stats.capped===0&&stats.pairedBootstrap.interval95[0]>.5&&result.oneSidedP<=plan.alpha;
  }
  storeResult(join(root,stage+'.json'),result);
  console.log(boardName,stage,stats.wins,stats.losses,stage==='screen'?result.advance:result.passed);
}
