import assert from 'node:assert/strict';
import {join} from 'node:path';
import {read,plan,incumbent,storeResult} from './common.mjs';

const [out,file]=process.argv.slice(2);
const brief=stats=>({games:stats.games,wins:stats.wins,losses:stats.losses,draws:stats.draws,capped:stats.capped,
  rate:stats.scoreRate,interval95:stats.pairedBootstrap?.interval95??null});
const rounds=[];
const metrics=m=>({policyKL:m.policyKL,policyTop1:m.policyTop1,wdlBrier:m.wdlBrier,scoreMAE:m.scoreMAE});
let trainPositions=0,validationPositions=0;
for(let w=1;w<=plan.rounds;w++){
  const dir=join(out,'r'+w),split=read(join(dir,'split.json')),audit=read(join(dir,'data-audit.json'));
  const d=read(join(dir,'decision.json')),arms={};
  trainPositions+=audit.trainPositions;validationPositions+=audit.validationPositions;
  for(const arm of ['policy','joint']){
    const m=read(join(dir,arm,'manifest.json'));
    assert.equal(m.trainPositions,trainPositions);assert.equal(m.validationPositions,validationPositions);
    assert.equal(m.baseModel,incumbent(out,w).hash);assert.equal(m.baseModel,d.comparedTo.hash);
    arms[arm]={hash:m.sha256,trainableParameters:m.trainableParameters,parameters:m.parameters,
      before:metrics(m.initialSelectionMetrics),after:metrics(m.selectionMetrics),screen:brief(d.screen[arm])};
  }
  rounds.push({round:w,newPositions:audit,trainingGames:split.trainGames.length,validationGames:split.validationGames.length,
    trainPositions,validationPositions,arms,selected:d.selected,interim:brief(d.interim),independent:brief(d.independent),
    searchAgreement:read(join(dir,'search-agreement.json')).counts,
    futility:d.futility,promoted:d.promoted,champion:d.champion.hash,
    headToOriginal:d.headToOriginal?brief(d.headToOriginal.independent):null});
}
const final=read(join(out,'champion.json'));assert.equal(final.champion.hash,rounds.at(-1).champion);
const low=read(join(out,'r'+plan.rounds,'low-budget.json'));
const replication=read(join(out,'r'+plan.rounds,'replication.json'));
function fixedResult(test){
  return {visits:test.visits,candidate:test.model.hash,opponent:test.opponent.hash,independent:brief(test.stats),
    decisive:test.decisive,sweeps:test.sweeps,oneSidedP:test.oneSidedP,passed:test.passed};
}
function checkpoint(model){
  return {...model,model:model.model.replaceAll('\\','/'),weights:model.weights.replaceAll('\\','/')};
}
const qualified={board:plan.board,byVisits:{
  [low.visits]:{model:checkpoint(low.passed?low.model:low.opponent),evidence:'r'+plan.rounds+'/low-budget.json'},
  [replication.visits]:{model:checkpoint(replication.passed?replication.model:final.champion),
    evidence:replication.passed?'r'+plan.rounds+'/replication.json':'champion.json'}
}};
storeResult(join(out,'qualified.json'),qualified);
storeResult(file,{board:plan.board,teacherVisits:plan.expert,matchVisits:plan.student,original:plan.baseModel,
  primaryChampion:final.champion,lowBudget:fixedResult(low),replication:fixedResult(replication),qualified,rounds});
